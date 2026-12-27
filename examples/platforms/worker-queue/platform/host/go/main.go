// The worker-queue adapter for Go: an event loop that turns timers, queue messages and signals
// into entries of the program's exported wrappers. Trusted host code (platforms phase 6, stage 7);
// nothing here is a sandbox. The ts-node host (../ts/driver.ts) speaks the same protocol.
//
// Concurrency model (the concurrency contract, decisions 1 to 4):
//
//   - One event is one entry on one fresh instance. Under the `single` policy an instance serves
//     one entry and is then finished, so the host creates an instance per event and destroys it afterwards. Nothing
//     survives an event: no program state, no handle, no borrow (the platform lends no resource).
//   - `-workers N` is the opt-in to concurrency: up to N events run at once, each on its own
//     instance. The default, 1, runs events one at a time in arrival order.
//   - Everything instances share lives in `worker` behind one mutex (the queue, the timers, the
//     counters): its concurrency mode is "synchronized". stdout is written one whole line at a
//     time under its own lock.
//   - Events are data: a timer, a message or a signal is delivered by calling a wrapper; no
//     program waits for the host. `Queue.publish` and `Timer.after` only add events for later.
//   - Shutdown (a command, a handler's `Worker.shutdown`, SIGINT or SIGTERM, or end of input) stops
//     starting events, waits for the entries in flight (up to `-grace`), reports what was not
//     delivered and exits. An entry still running after the grace period is reported as
//     abandoned and never reused; entries cannot be interrupted, so `Worker.cancelled` and
//     `Worker.pause` are the cooperative path.
//   - An unexpected failure ends only its own entry: the event is dead-lettered, the instance is
//     destroyed, nothing else is affected.
package main

import (
	"bufio"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"workerqueue/laminar_generated/bindings"
)

const (
	exitUsage     = 64
	exitAbandoned = 71
	maxAttempts   = 3
	latchTimeout  = 30 * time.Second
)

// ---- protocol helpers -------------------------------------------------------------------------

func esc(text string) string {
	return strings.NewReplacer("\\", "\\\\", "\n", "\\n").Replace(text)
}

func unesc(text string) string {
	var out strings.Builder
	for i := 0; i < len(text); i++ {
		if text[i] == '\\' && i+1 < len(text) {
			i++
			if text[i] == 'n' {
				out.WriteByte('\n')
			} else {
				out.WriteByte(text[i])
			}
			continue
		}
		out.WriteByte(text[i])
	}
	return out.String()
}

// ---- the worker: everything instances share ---------------------------------------------------

type event struct {
	kind    string // message, timer or signal
	id      string // m1, t1, s1
	num     int64
	name    string // topic, timer name or signal name
	body    string
	attempt int64
	due     int64
}

type timerEntry struct {
	name     string
	due, seq int64
}

// latch is a diagnostic hook on `Log.line("wait:<name>")`: a barrier releases when `need` entries
// have arrived; a hold releases on `!release`. Both exist so tests can hold entries in flight
// without sleeping.
type latch struct {
	need, arrived int
	hold          bool
	released      bool
	release       chan struct{}
}

type worker struct {
	mu       sync.Mutex
	now      int64
	msgSeq   int64
	timerSeq int64
	fireSeq  int64
	sigSeq   int64
	ready    []*event
	timers   map[string]*timerEntry
	stats    map[string]int64
	running  map[*event]struct{}
	deadList []string
	unfinish []*event

	inflight  int
	delivered int
	workers   int
	auto      bool
	grace     time.Duration
	reenter   bool
	latches   map[string]*latch
	suspended map[*bindings.Instance]struct{}

	closing  atomic.Bool
	closedCh chan struct{}
	once     sync.Once
	wake     chan struct{}

	created, destroyed atomic.Int64
	outMu              sync.Mutex
}

func newWorker(workers int, auto bool, grace time.Duration) *worker {
	return &worker{
		timers: map[string]*timerEntry{}, stats: map[string]int64{}, running: map[*event]struct{}{},
		latches: map[string]*latch{}, suspended: map[*bindings.Instance]struct{}{},
		workers: workers, auto: auto, grace: grace,
		closedCh: make(chan struct{}), wake: make(chan struct{}, 1),
	}
}

// say writes one whole line to stdout.
func (w *worker) say(format string, args ...any) {
	w.outMu.Lock()
	defer w.outMu.Unlock()
	fmt.Fprintf(os.Stdout, format+"\n", args...)
}

func (w *worker) warn(format string, args ...any) {
	w.outMu.Lock()
	defer w.outMu.Unlock()
	fmt.Fprintf(os.Stderr, format+"\n", args...)
}

func (w *worker) poke() {
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *worker) beginShutdown(why string) {
	w.once.Do(func() {
		w.closing.Store(true)
		close(w.closedCh)
		w.say("shutdown requested (%s)", why)
		w.poke()
	})
}

func (w *worker) enqueueMessage(topic, body string, announce string) {
	w.mu.Lock()
	w.msgSeq++
	ev := &event{kind: "message", num: w.msgSeq, id: "m" + strconv.FormatInt(w.msgSeq, 10), name: topic, body: body, attempt: 1}
	w.ready = append(w.ready, ev)
	w.say("%s %s %s", announce, ev.id, esc(topic))
	w.mu.Unlock()
	w.poke()
}

func (w *worker) enqueueSignal(name string) {
	w.mu.Lock()
	w.sigSeq++
	ev := &event{kind: "signal", num: w.sigSeq, id: "s" + strconv.FormatInt(w.sigSeq, 10), name: name, attempt: 1}
	w.ready = append(w.ready, ev)
	w.say("queued %s %s", ev.id, esc(name))
	w.mu.Unlock()
	w.poke()
}

// setNow moves the clock forward (never back) and moves the timers that are due, in (due, set
// order), to the end of the ready queue. It returns how many fired.
func (w *worker) setNow(t int64) int {
	w.mu.Lock()
	if t > w.now {
		w.now = t
	}
	var due []*timerEntry
	for _, entry := range w.timers {
		if entry.due <= w.now {
			due = append(due, entry)
		}
	}
	sort.Slice(due, func(i, j int) bool {
		if due[i].due != due[j].due {
			return due[i].due < due[j].due
		}
		return due[i].seq < due[j].seq
	})
	for _, entry := range due {
		delete(w.timers, entry.name)
		w.fireSeq++
		w.ready = append(w.ready, &event{
			kind: "timer", num: w.fireSeq, id: "t" + strconv.FormatInt(w.fireSeq, 10),
			name: entry.name, due: entry.due, attempt: 1,
		})
	}
	w.mu.Unlock()
	if len(due) > 0 {
		w.poke()
	}
	return len(due)
}

// ---- the instance's hosted operations ---------------------------------------------------------

// host implements the platform's hosted operations for one instance. `self` is that instance, so
// the diagnostic hooks can attempt a nested entry on it.
type host struct {
	w    *worker
	self *bindings.Instance
}

func lifecycleName(s bindings.Status, f *bindings.Fatal) string {
	if s == bindings.StatusLifecycleError || (f != nil && f.Code == "lifecycle") {
		return "lifecycle"
	}
	if s == bindings.StatusOk && f == nil {
		return "ok"
	}
	return fmt.Sprintf("status-%d", s)
}

func (h *host) WorkerCancelled() bindings.LmWorkerCancelledOutcome {
	return bindings.LmWorkerCancelledOutcome{Status: bindings.StatusOk, Value: h.w.closing.Load()}
}

func (h *host) WorkerShutdown() bindings.LmWorkerShutdownOutcome {
	h.w.beginShutdown("handler")
	return bindings.LmWorkerShutdownOutcome{Status: bindings.StatusOk}
}

func (h *host) WorkerPause(ms int64) bindings.LmWorkerPauseOutcome {
	if ms > 0 {
		select {
		case <-h.w.closedCh:
		case <-time.After(time.Duration(ms) * time.Millisecond):
		}
	}
	return bindings.LmWorkerPauseOutcome{Status: bindings.StatusOk, Value: h.w.closing.Load()}
}

func (h *host) LogLine(text string) bindings.LmLogLineOutcome {
	w := h.w
	w.say("log %s", esc(text))
	if name, ok := strings.CutPrefix(text, "wait:"); ok {
		h.wait(name)
	}
	w.mu.Lock()
	reenter := w.reenter
	w.mu.Unlock()
	if text == "reenter" && reenter {
		// A nested entry on the instance that is running: the lifecycle rejects it, and so it does
		// `Destroy`. Neither disturbs the entry that is in progress.
		nested := h.self.PlatformMessage(bindings.LmPlatformMessageArgs{})
		destroyed := h.self.Destroy()
		w.say("nested entry=%s destroy=%s", lifecycleName(nested.Status, nested.Failure), lifecycleName(bindings.StatusOk, destroyed))
	}
	return bindings.LmLogLineOutcome{Status: bindings.StatusOk}
}

// wait suspends the entry (it is still Running) until its latch releases.
func (h *host) wait(name string) {
	w := h.w
	w.mu.Lock()
	l := w.latches[name]
	if l == nil {
		w.mu.Unlock()
		return
	}
	l.arrived++
	if !l.hold && l.arrived >= l.need && !l.released {
		l.released = true
		close(l.release)
	}
	w.suspended[h.self] = struct{}{}
	release := l.release
	w.mu.Unlock()
	select {
	case <-release:
	case <-time.After(latchTimeout):
		w.say("latch-timeout %s", name)
	}
	w.mu.Lock()
	delete(w.suspended, h.self)
	w.mu.Unlock()
}

// Case numbers of Worker.Error are alphabetical: 1 Closed, 2 Invalid, 3 Reject, 4 Retry.
func workerError(c uint32, message string) (out bindings.LmQueuePublishOutcome) {
	out.Status = bindings.StatusDeclaredError
	out.Error.Case = c
	if c == 2 {
		out.Error.C2V0 = message
	}
	return out
}

func (h *host) QueuePublish(topic, body string) bindings.LmQueuePublishOutcome {
	if topic == "" {
		return workerError(2, "empty topic")
	}
	if h.w.closing.Load() {
		return workerError(1, "")
	}
	h.w.enqueueMessage(topic, body, "published")
	return bindings.LmQueuePublishOutcome{Status: bindings.StatusOk}
}

func (h *host) TimerAfter(name string, delay int64) bindings.LmTimerAfterOutcome {
	if name == "" {
		return bindings.LmTimerAfterOutcome(workerError(2, "empty timer name"))
	}
	if delay < 0 {
		return bindings.LmTimerAfterOutcome(workerError(2, "negative delay"))
	}
	w := h.w
	w.mu.Lock()
	w.timerSeq++
	w.timers[name] = &timerEntry{name: name, due: w.now + delay, seq: w.timerSeq}
	w.mu.Unlock()
	return bindings.LmTimerAfterOutcome{Status: bindings.StatusOk}
}

func (h *host) TimerCancel(name string) bindings.LmTimerCancelOutcome {
	w := h.w
	w.mu.Lock()
	_, found := w.timers[name]
	delete(w.timers, name)
	w.mu.Unlock()
	return bindings.LmTimerCancelOutcome{Status: bindings.StatusOk, Value: found}
}

func (h *host) StatsIncr(key string) bindings.LmStatsIncrOutcome {
	w := h.w
	w.mu.Lock()
	w.stats[key]++
	value := w.stats[key]
	w.mu.Unlock()
	return bindings.LmStatsIncrOutcome{Status: bindings.StatusOk, Value: value}
}

func (h *host) StatsGet(key string) bindings.LmStatsGetOutcome {
	w := h.w
	w.mu.Lock()
	value := w.stats[key]
	w.mu.Unlock()
	return bindings.LmStatsGetOutcome{Status: bindings.StatusOk, Value: value}
}

// ---- delivering events ------------------------------------------------------------------------

// run delivers one event on a fresh instance and records how it ended. It runs in its own
// goroutine; the worker's inflight count was raised by the caller.
func (w *worker) run(ev *event) {
	h := &host{w: w}
	instance, fatal := bindings.New(h)
	var out bindings.LmPlatformMessageOutcome
	if fatal != nil {
		out = bindings.LmPlatformMessageOutcome{Status: bindings.StatusFatal, Failure: fatal}
	} else {
		h.self = instance
		w.created.Add(1)
		switch ev.kind {
		case "message":
			var args bindings.LmPlatformMessageArgs
			args.A0.F_746f706963 = ev.name // topic
			args.A0.F_626f6479 = ev.body   // body
			args.A0.F_6964 = ev.num        // id
			args.A0.F_617474656d7074 = ev.attempt
			out = instance.PlatformMessage(args)
		case "timer":
			var args bindings.LmPlatformTimerArgs
			args.A0.F_6e616d65 = ev.name // name
			args.A0.F_647565 = ev.due    // due
			w.mu.Lock()
			args.A0.F_6e6f77 = w.now // now
			w.mu.Unlock()
			out = instance.PlatformTimer(args)
		default:
			var args bindings.LmPlatformSignalArgs
			args.A0.F_6e616d65 = ev.name // name
			args.A0.F_6964 = ev.num      // id
			out = instance.PlatformSignal(args)
		}
		if instance.Destroy() == nil {
			w.destroyed.Add(1)
		}
	}

	outcome, note := "ack", ""
	if out.Status != bindings.StatusOk {
		outcome = "fatal"
		note = fmt.Sprintf("status %d", out.Status)
		if out.Failure != nil {
			note = fmt.Sprintf("%s: %s", out.Failure.Code, out.Failure.Message)
		}
		w.warn("fatal: %s %s: %s", ev.id, ev.name, note)
		note = ""
	} else {
		note = out.Value.F_6e6f7465
		switch out.Value.F_737461747573 {
		case 0:
			outcome = "ack"
		case 1:
			outcome = "retry"
		case 2:
			outcome = "reject"
		default:
			outcome = "closed"
		}
	}

	w.mu.Lock()
	suffix := ""
	if note != "" {
		suffix = " " + esc(note)
	}
	w.say("done %s %s %s %s%s", ev.id, ev.kind, esc(ev.name), outcome, suffix)
	dead := ""
	switch outcome {
	case "retry":
		if ev.kind == "message" && ev.attempt < maxAttempts {
			ev.attempt++
			w.ready = append(w.ready, ev)
		} else if ev.kind == "message" {
			dead = "retries-exhausted"
		} else {
			dead = "not-retryable"
		}
	case "reject":
		dead = "rejected"
	case "fatal":
		dead = "fatal"
	case "closed":
		w.unfinish = append(w.unfinish, ev)
	}
	if dead != "" {
		w.deadList = append(w.deadList, ev.id)
		w.say("dead %s %s %s", ev.id, esc(ev.name), dead)
	}
	delete(w.running, ev)
	w.inflight--
	w.delivered++
	w.mu.Unlock()
	w.poke()
}

// drain delivers events until none is ready and none is in flight. Once shutdown has begun it
// starts nothing new, waits for the entries in flight and gives up on them after the grace period.
func (w *worker) drain() {
	var graceTimer <-chan time.Time
	for {
		w.mu.Lock()
		closing := w.closing.Load()
		var next *event
		if !closing && w.inflight < w.workers && len(w.ready) > 0 {
			next = w.ready[0]
			w.ready = w.ready[1:]
			w.inflight++
			w.running[next] = struct{}{}
		}
		idle := w.inflight == 0 && (closing || len(w.ready) == 0)
		w.mu.Unlock()
		if next != nil {
			go w.run(next)
			continue
		}
		if idle {
			return
		}
		if closing && graceTimer == nil {
			graceTimer = time.After(w.grace)
		}
		select {
		case <-w.wake:
		case <-graceTimer:
			return
		}
	}
}

// ---- commands ---------------------------------------------------------------------------------

func (w *worker) status() {
	w.mu.Lock()
	w.say("status ready=%d timers=%d inflight=%d now=%d dead=%d", len(w.ready), len(w.timers), w.inflight, w.now, len(w.deadList))
	w.mu.Unlock()
}

// command runs one ordered command. It reports false when the host should stop.
func (w *worker) command(line string) bool {
	line = unesc(line)
	verb, rest, _ := strings.Cut(line, " ")
	switch verb {
	case "push":
		topic, body, _ := strings.Cut(rest, " ")
		if topic == "" {
			w.say("error empty topic")
		} else {
			w.enqueueMessage(topic, body, "queued")
		}
	case "advance":
		ms, err := strconv.ParseInt(strings.TrimSpace(rest), 10, 64)
		if err != nil || ms < 0 {
			w.say("error advance needs a number of milliseconds")
			break
		}
		w.mu.Lock()
		target := w.now + ms
		w.mu.Unlock()
		fired := w.setNow(target)
		w.mu.Lock()
		w.say("now %d fired %d", w.now, fired)
		w.mu.Unlock()
	case "signal":
		if rest == "" {
			w.say("error signal needs a name")
		} else {
			w.enqueueSignal(rest)
		}
	case "drain":
		w.drain()
		if !w.closing.Load() {
			w.mu.Lock()
			w.say("drained delivered=%d", w.delivered)
			w.mu.Unlock()
		}
	case "status":
		w.status()
	case "shutdown", "!stop":
		w.beginShutdown("command")
	case "!latch":
		name, count, _ := strings.Cut(rest, " ")
		need, err := strconv.Atoi(count)
		if name == "" || err != nil || need < 1 {
			w.say("error !latch needs a name and a count")
			break
		}
		w.mu.Lock()
		w.latches[name] = &latch{need: need, release: make(chan struct{})}
		w.mu.Unlock()
		w.say("latch %s %d", name, need)
	case "!hold":
		w.mu.Lock()
		w.latches[rest] = &latch{hold: true, release: make(chan struct{})}
		w.mu.Unlock()
		w.say("hold %s", rest)
	case "!reenter":
		w.mu.Lock()
		w.reenter = rest == "on"
		w.mu.Unlock()
		w.say("reenter %s", rest)
	default:
		w.say("error unknown command %s", esc(verb))
	}
	return !w.closing.Load()
}

// outOfBand handles the commands that act the moment they are read, even while an entry is
// running: they are how a test (or an operator) reaches a worker that is busy.
func (w *worker) outOfBand(line string) bool {
	verb, rest, _ := strings.Cut(line, " ")
	switch verb {
	case "!release":
		w.mu.Lock()
		l := w.latches[rest]
		if l != nil && !l.released {
			l.released = true
			close(l.release)
		}
		w.mu.Unlock()
		w.say("released %s", rest)
	case "!poke":
		// Enter and destroy every instance that is suspended in a hosted operation, from this
		// goroutine, the way a second thread of a buggy host would. Both are lifecycle errors.
		w.mu.Lock()
		var instances []*bindings.Instance
		for instance := range w.suspended {
			instances = append(instances, instance)
		}
		w.mu.Unlock()
		for _, instance := range instances {
			entry := instance.PlatformMessage(bindings.LmPlatformMessageArgs{})
			destroyed := instance.Destroy()
			w.say("poked entry=%s destroy=%s", lifecycleName(entry.Status, entry.Failure), lifecycleName(bindings.StatusOk, destroyed))
		}
		w.say("poked %d", len(instances))
	case "!status":
		w.status()
	case "!stop":
		w.beginShutdown("stop")
	default:
		return false
	}
	return true
}

func (w *worker) finish() int {
	w.beginShutdown("input")
	w.drain() // waits for entries in flight, up to the grace period
	w.mu.Lock()
	var abandoned []*event
	for ev := range w.running {
		abandoned = append(abandoned, ev)
	}
	sort.Slice(abandoned, func(i, j int) bool { return abandoned[i].id < abandoned[j].id })
	var pendingMessages, pendingTicks, pendingSignals []*event
	for _, ev := range w.ready {
		switch ev.kind {
		case "signal":
			pendingSignals = append(pendingSignals, ev)
		case "timer":
			pendingTicks = append(pendingTicks, ev)
		default:
			pendingMessages = append(pendingMessages, ev)
		}
	}
	var pendingTimers []*timerEntry
	for _, entry := range w.timers {
		pendingTimers = append(pendingTimers, entry)
	}
	sort.Slice(pendingTimers, func(i, j int) bool {
		if pendingTimers[i].due != pendingTimers[j].due {
			return pendingTimers[i].due < pendingTimers[j].due
		}
		return pendingTimers[i].seq < pendingTimers[j].seq
	})
	created, destroyed := w.created.Load(), w.destroyed.Load()
	w.say("shutdown: delivered=%d abandoned=%d dead=%d pending-messages=%d pending-ticks=%d pending-timers=%d pending-signals=%d unfinished=%d",
		w.delivered, len(abandoned), len(w.deadList), len(pendingMessages), len(pendingTicks), len(pendingTimers), len(pendingSignals), len(w.unfinish))
	w.say("instances: created=%d live=%d", created, created-destroyed)
	for _, ev := range pendingMessages {
		w.say("pending message %s %s", ev.id, esc(ev.name))
	}
	for _, ev := range pendingTicks {
		w.say("pending tick %s %s", ev.id, esc(ev.name))
	}
	for _, entry := range pendingTimers {
		w.say("pending timer %s due=%d", esc(entry.name), entry.due)
	}
	for _, ev := range pendingSignals {
		w.say("pending signal %s %s", ev.id, esc(ev.name))
	}
	for _, ev := range w.unfinish {
		w.say("unfinished %s %s", ev.id, esc(ev.name))
	}
	for _, ev := range abandoned {
		w.say("abandoned %s %s", ev.id, esc(ev.name))
	}
	w.mu.Unlock()
	if len(abandoned) > 0 {
		w.warn("leaks: abandoned=%d", len(abandoned))
		return exitAbandoned
	}
	return 0
}

func run() int {
	workers := flag.Int("workers", 1, "events in flight at once (1 runs them one at a time, in order)")
	clock := flag.String("clock", "virtual", "virtual (advanced by the `advance` command) or real (wall time)")
	auto := flag.Bool("auto", false, "deliver events as they become ready, without a `drain` command")
	grace := flag.Duration("grace", 5*time.Second, "how long shutdown waits for entries in flight")
	flag.Parse()
	if flag.NArg() != 0 || *workers < 1 || *grace < 0 || (*clock != "virtual" && *clock != "real") {
		fmt.Fprintln(os.Stderr, "usage: worker-queue [-workers n] [-clock virtual|real] [-auto] [-grace duration]")
		return exitUsage
	}
	w := newWorker(*workers, *auto, *grace)

	signals := make(chan os.Signal, 8)
	signal.Notify(signals, syscall.SIGHUP, syscall.SIGUSR2, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		for s := range signals {
			switch s {
			case syscall.SIGHUP:
				w.enqueueSignal("HUP")
			case syscall.SIGUSR2:
				w.enqueueSignal("USR2")
			default:
				w.beginShutdown("signal")
			}
		}
	}()
	if *clock == "real" {
		started := time.Now()
		go func() {
			for range time.Tick(2 * time.Millisecond) {
				w.setNow(time.Since(started).Milliseconds())
			}
		}()
	}

	commands := make(chan string, 64)
	go func() {
		scanner := bufio.NewScanner(os.Stdin)
		scanner.Buffer(make([]byte, 1<<20), 1<<20)
		for scanner.Scan() {
			line := scanner.Text()
			if !w.outOfBand(line) {
				commands <- line
			}
		}
		close(commands)
	}()
	w.say("ready workers=%d clock=%s auto=%t", *workers, *clock, *auto)
loop:
	for {
		select {
		case line, ok := <-commands:
			if !ok || !w.command(line) {
				break loop
			}
		case <-w.wake:
			if *auto {
				w.drain()
			}
		}
		if w.closing.Load() {
			break
		}
	}
	return w.finish()
}

func main() { os.Exit(run()) }
