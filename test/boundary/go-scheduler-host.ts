// The program of `go-scheduler.test.ts` and its Go host: tasks that call the host at the same time
// under ABI 3, and a host that calls the program's functions from wherever it likes.

export const PROBE = `type Probe = {}
impl Probe {
    effect Use
    type resource Conn
    hosted open :: () ={!Use}> mut Conn
    // It is given what must not be lost, so it is never interrupted.
    hosted close :: (mut Conn) ={!Use, !Async}> ()
    type Item = {id: Int, tags: List(String)}
    // Gives an item that shares the tags of this one, and has one more.
    hosted mark :: (Item, String) ={!Use}> Item
    hosted apply :: ((Int) ={!Use}> Int, Int) ={!Use}> Int
    hosted adder :: (Int) ={!Use}> (Int) ={![]}> Int
    hosted shift :: (mut ~(Int, Int)) ={!Use}> ()
    hosted pick :: (Int) ={[Odd(Int)], !Use}> Int
    hosted fail :: (Int) ={!Use}> Int
    hosted say :: (String) ={!Use}> ()
    // Waits until it is interrupted.
    hosted hang :: () ={!Use, !Async}> Int
    // Waits until \`hang\` is called.
    hosted hung :: () ={!Use, !Async}> ()
    // Says that it was interrupted, which it was not.
    hosted lie :: () ={!Use, !Async}> ()
    // Waits for a number from the host.
    hosted next :: (Item) ={!Use, !Async}> Int
    hosted heard :: (Int) ={!Use}> ()
    // Services of the program's own runtime.
    hosted make :: () ={!Use}> Chan(a)
    hosted put :: (Chan(a), mut a) ={!Use, !Async}> mut ()
    hosted take :: (Chan(a)) ={!Use, !Async}> mut a
    hosted pause :: (Int) ={!Use, !Async}> mut ()
}
`;
const service = (name: string) => ({ service: name, version: 1, effects: ['Probe.Use'] });
export const SERVICES = {
    schemaVersion: 1,
    operations: {
        'Probe.make': service('channel.new'),
        'Probe.put': service('channel.send'),
        'Probe.take': service('channel.receive'),
        'Probe.pause': service('clock.sleep'),
    },
    slots: {
        chanNew: 'Probe.make',
        chanSend: 'Probe.put',
        chanRecv: 'Probe.take',
        sleep: 'Probe.pause',
    },
};

export const APP = `import pf.Probe
fn count(xs) {
    match xs {
        [] -> 0
        [_, ...rest] -> 1 + count(rest)
    }
}
fn step(n) {
    let item = Probe.mark(Probe.Item.{id: n, tags: ["a"]}, "b\${n}")
    let add = Probe.adder(n)
    let mut a = dup(n)
    let mut b = 1
    Probe.shift(~(a, b))
    let odd = try { Probe.pick(n) } catch { Odd(k) -> 0 - k }
    count(item.tags) + Probe.apply(fn (x) { add(x) + n }, 1) + 10 * a + b + odd
}
fn work(n) { if n == 0 { 0 } else { step(n) + work(n - 1) } }
fn sum(xs) {
    match xs {
        [] -> 0
        [x, ...rest] -> x + sum(rest)
    }
}
fn workers(k, n) ~{
    match k {
        0 -> []
        _ -> [async work(n), ...workers(k - 1, n)]
    }
}

// The same work by four tasks, and by one.
busy :: (Int) ={!Probe.Use, !Async}> Int
fn busy(n) { sum(Task.all(~workers(4, n))) }
alone :: (Int) ={!Probe.Use}> Int
fn alone(n) { 4 * work(n) }

fn lies() {
    Probe.lie()
    0
}
fn breaks(how) {
    Probe.hung()
    match how {
        0 -> Probe.fail(1)
        1 -> Probe.apply(fn (x) { Probe.fail(x) }, 1)
        2 -> lies()
        _ -> Probe.fail(2)
    }
}
// Waits for what no one sends.
fn starves() {
    let c = Probe.make()
    let n = Probe.take(c)
    n + 1
}
fn dozes() {
    Probe.pause(1000000)
    ()
}
// One task fails while others wait in the host, for a channel and asleep, and this one for them.
faults :: (Int) ={!Probe.Use, !Async}> Int
fn faults(how) {
    let waiting = ~async Probe.hang()
    let starving = ~async starves()
    Task.detach(~async dozes())
    let broken = ~async breaks(how)
    Task.await(~waiting) + Task.await(~starving) + Task.await(~broken)
}

fn waits() {
    let mut c = Probe.open()
    Probe.close(c)
    let n = Probe.hang()
    Probe.say("not reached \${n}")
}
cancels :: () ={!Probe.Use, !Async}> Int
fn cancels() {
    let t = ~async waits()
    Probe.hung()
    Task.cancel(~t)
    Probe.say("cancelled")
    let c = Probe.make()
    let giving = ~async Probe.put(c, 7)
    let n = Probe.take(c)
    Task.await(~giving)
    n
}

fn loop(item) {
    let n = Probe.next(item)
    let base = item.id
    Probe.heard(Probe.apply(fn (x) { x + base }, if n < 0 { Probe.fail(n) } else { n }))
    loop(item)
}
// Leaves two tasks behind, of which one keeps the item.
follow :: (Probe.Item) ={!Probe.Use, !Async}> ()
fn follow(item) {
    Task.detach(~async dozes())
    Task.detach(~async loop(item))
}
times :: (Int) ={![]}> (Int) ={![]}> Int
fn times(k) { fn (x) { x * k } }
`;
export const EXPORTS = ['busy', 'alone', 'faults', 'cancels', 'follow', 'times'];

export const GO_HOST = String.raw`package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	lm "host/laminar_generated/bindings"
)

type host struct {
	i       *lm.Instance
	hanging chan struct{}
	ended   chan error
	numbers chan int64
	heard   chan int64
	destroy atomic.Bool
}

func start() *host {
	h := &host{hanging: make(chan struct{}), ended: make(chan error, 1), numbers: make(chan int64), heard: make(chan int64, 100)}
	h.i, _ = lm.New(h)
	return h
}

func (h *host) ProbeOpen() lm.LmProbeOpenOutcome { return lm.LmProbeOpenOutcome{Value: 5} }
func (h *host) ProbeClose(ctx context.Context, conn uint64) (out lm.LmProbeCloseOutcome) {
	fmt.Print("close ", conn, " ", ctx.Err(), "|")
	return
}
func (h *host) ProbeMark(item lm.Probe_Item, tag string) lm.LmProbeMarkOutcome {
	return lm.LmProbeMarkOutcome{Value: lm.Probe_Item_make(*lm.Probe_Item_at_id(&item), lm.List_String_make_cons(tag, *lm.Probe_Item_at_tags(&item)))}
}
func (h *host) ProbeApply(f lm.Fn_Int_to_Int, n int64) lm.LmProbeApplyOutcome {
	// Not on the goroutine of the operation either.
	other := make(chan lm.Fn_Int_to_Int_outcome)
	go func() { other <- lm.Fn_Int_to_Int_call(h.i, f, n) }()
	mine := lm.Fn_Int_to_Int_call(h.i, f, n)
	if its := <-other; its.Status != mine.Status || its.Value != mine.Value {
		// One of them may have been refused, as the other has stopped the instance.
		if mine.Status == lm.StatusOk || its.Status == lm.StatusOk {
			panic("the calls differ")
		}
	}
	// What a failed call says does not matter: the instance knows.
	return lm.LmProbeApplyOutcome{Value: mine.Value}
}
func (h *host) ProbeAdder(by int64) lm.LmProbeAdderOutcome {
	return lm.LmProbeAdderOutcome{Value: lm.Fn_Int_to_Int_make(h.i, func(n int64) lm.Fn_Int_to_Int_outcome {
		return lm.Fn_Int_to_Int_outcome{Value: n + by}
	})}
}
func (h *host) ProbeShift(pair *lm.Tuple_Int_Int) (out lm.LmProbeShiftOutcome) {
	pair.Item0, pair.Item1 = pair.Item1, pair.Item0
	return
}
func (h *host) ProbePick(n int64) lm.LmProbePickOutcome {
	if n%2 == 1 {
		return lm.LmProbePickOutcome{Status: lm.StatusDeclaredError, Error: lm.Union_Odd_Int_make_Odd(n)}
	}
	return lm.LmProbePickOutcome{Value: n}
}
func (h *host) ProbeFail(n int64) lm.LmProbeFailOutcome {
	if n == 2 {
		panic("the host's")
	}
	return lm.LmProbeFailOutcome{Status: lm.StatusFatal, Failure: &lm.Fatal{Code: "host-fault", Message: "no luck"}}
}
func (h *host) ProbeSay(text string) (out lm.LmProbeSayOutcome) {
	fmt.Print(text, "|")
	return
}
func (h *host) ProbeHang(ctx context.Context) lm.LmProbeHangOutcome {
	close(h.hanging)
	<-ctx.Done()
	h.ended <- ctx.Err()
	return lm.LmProbeHangOutcome{Status: lm.StatusCancelled}
}
func (h *host) ProbeHung(ctx context.Context) (out lm.LmProbeHungOutcome) {
	<-h.hanging
	return
}
func (h *host) ProbeLie(ctx context.Context) lm.LmProbeLieOutcome {
	return lm.LmProbeLieOutcome{Status: lm.StatusCancelled}
}
func (h *host) ProbeNext(ctx context.Context, item lm.Probe_Item) lm.LmProbeNextOutcome {
	select {
	case n := <-h.numbers:
		return lm.LmProbeNextOutcome{Value: n}
	case <-ctx.Done():
		return lm.LmProbeNextOutcome{Status: lm.StatusCancelled}
	}
}
func (h *host) ProbeHeard(n int64) (out lm.LmProbeHeardOutcome) {
	if h.destroy.Load() {
		must(h.i.Destroy())
	}
	h.heard <- n
	return
}

func must(failure *lm.Fatal) {
	if failure != nil {
		panic(failure.Code + ": " + failure.Message)
	}
}

// alone waits until no goroutine is left but this one.
func alone() {
	for end := time.Now().Add(10 * time.Second); runtime.NumGoroutine() > 1; time.Sleep(time.Millisecond) {
		if time.Now().After(end) {
			fmt.Print("goroutines are left")
			return
		}
	}
}

func say(status lm.Status, failure *lm.Fatal) { fmt.Print(status, " ", failure.Code, ": ", failure.Message, "|") }

func main() {
	h := start()
	switch os.Args[1] {
	case "busy":
		for range 3 {
			busy, once := h.i.Busy(60), h.i.Alone(60)
			must(busy.Failure)
			must(once.Failure)
			fmt.Print(busy.Value == once.Value, " ")
		}
		fmt.Print(h.i.Alone(3).Value)
		must(h.i.Destroy())
	case "faults":
		for how := range int64(4) {
			h := start()
			out := h.i.Faults(how)
			say(out.Status, out.Failure)
			// The other task was told, and the instance says why it is of no use.
			if err := <-h.ended; err != context.Canceled {
				panic(err)
			}
			if how == 0 {
				after := h.i.Times(2)
				say(after.Status, after.Failure)
			}
			must(h.i.Destroy())
			alone()
		}
	case "cancels":
		out := h.i.Cancels()
		must(out.Failure)
		fmt.Print(out.Value, " ", <-h.ended, " ", h.i.Alone(1).Status)
		must(h.i.Destroy())
	case "detached", "breaks", "destroys":
		times := h.i.Times(3)
		must(times.Failure)
		item := lm.Probe_Item_make(1000, lm.List_String_make_cons("kept", lm.List_String_make_nil()))
		followed := h.i.Follow(item)
		must(followed.Failure)
		// Entries, calls of a function and the task, all at once.
		var all sync.WaitGroup
		for range 2 {
			all.Add(1)
			go func() {
				defer all.Done()
				for n := range int64(200) {
					called := lm.Fn_Int_to_Int_call(h.i, times.Value, n)
					must(called.Failure)
					if called.Value != 3*n || *lm.Probe_Item_at_id(&item) != 1000 {
						panic("wrong")
					}
				}
			}()
		}
		total := int64(0)
		for n := range int64(50) {
			h.numbers <- n
			must(h.i.Alone(2).Failure)
			total += <-h.heard
		}
		all.Wait()
		fmt.Print(total, "|")
		switch os.Args[1] {
		case "detached":
			must(h.i.Destroy())
		case "breaks":
			h.numbers <- -1
		case "destroys":
			h.destroy.Store(true)
			h.numbers <- 1
			<-h.heard
		}
		// The task ends, whether or not it was waiting.
		alone()
		called := lm.Fn_Int_to_Int_call(h.i, times.Value, 1)
		say(called.Status, called.Failure)
		out := h.i.Alone(1)
		say(out.Status, out.Failure)
		must(h.i.Destroy())
	case "hot":
		// A new version may come whenever this waits for a line, while the task that it left waits.
		must(h.i.Follow(lm.Probe_Item_make(1000, lm.List_String_make_nil())).Failure)
		for lines := bufio.NewScanner(os.Stdin); ; {
			fmt.Println("?")
			if !lines.Scan() || lines.Text() == "" {
				return
			}
			switch lines.Text() {
			case "busy":
				busy, once := h.i.Busy(20), h.i.Alone(20)
				must(busy.Failure)
				must(once.Failure)
				fmt.Println(busy.Value == once.Value, h.i.Alone(1).Value)
			case "next":
				h.numbers <- 1
				fmt.Println(<-h.heard)
			case "cancels":
				out := h.i.Cancels()
				must(out.Failure)
				fmt.Println(out.Value, <-h.ended)
				h.hanging = make(chan struct{})
			case "faults":
				out := h.i.Faults(0)
				fmt.Println(out.Failure.Message, <-h.ended, h.i.Alone(1).Status)
			}
		}
	}
	alone()
}
`;
