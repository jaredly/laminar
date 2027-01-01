# `worker-queue`: host-triggered callbacks

Platforms phase 6, stage 7 ([plan](../../../docs/done/platforms-plan-phase6.md),
[concurrency contract](../../../docs/done/platforms-phase6-concurrency-contract.md)). The platform
`local:worker-queue` runs an application's handlers for **events the host decides on**: queue
messages, timers and signals. The host calls an exported wrapper once per event with the event as
data. Nothing in the program waits for the host, and nothing the host holds is lent to it.

| Directory   | Contents                                                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/` | The package: `Worker`, `Log`, `Queue`, `Timer`, `Stats`, `Driver`, `entry.lm`, `host/go` (Go event loop), `host/ts` (ts-node event loop) |
| `apps/`     | `jobs.lm`, a handler for every behavior the tests drive, and `trap.lm`, with a deliberate unexpected failure in each handler             |

Tests: `test/platforms/phase6-concurrency.test.ts` with the corpus `test/platforms/worker-queue-corpus.ts`
(CI job `platform-extensibility`). Hosts are trusted foreign code; nothing here is a sandbox.

```sh
# from ts/
bun cli/laminar.ts build examples/platforms/worker-queue/apps/jobs.lm --target go -o /tmp/wq-go
printf 'push echo hi\npush later t\ndrain\nadvance 100\ndrain\n' | /tmp/wq-go/bin/program
bun cli/laminar.ts build examples/platforms/worker-queue/apps/jobs.lm --target ts -o /tmp/wq-ts
printf 'push echo hi\n' | node /tmp/wq-ts/dist/host/ts/driver.js
```

## Support

| Adapter     | Product                | Concurrent entries                                  | How an overlapping entry fails                                                                                              |
| ----------- | ---------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `go-native` | executable             | **opt in**: `-workers N` (default 1)                | one instance per event; an entry or `Destroy` on an instance that is running is `LifecycleError` ("entry is not available") |
| `ts-node`   | embedded, `repeatable` | **no**: `-workers n > 1` is a usage error (exit 64) | the generated wrapper throws `LifecycleError("entry is not available")` for a nested entry                                  |

`c-native` and the Wasm profiles are not advertised (no adapter); `--target native` fails before any
toolchain probe with the adapter list.

## Contract

```text
platform "local:worker-queue"
requires {
    onMessage :: (Queue.Message) ={Worker.Error, !Log.Write, !Queue.Publish, !Timer.Schedule, !Worker.Control, !Stats.Count}> ()
    onTimer   :: (Timer.Tick)    ={...same row...}> ()
    onSignal  :: (Worker.Signal) ={...same row...}> ()
}
exposes [Worker, Log, Queue, Timer, Stats, Driver]
```

- **Events are closed records**: `Queue.Message {topic, body, id, attempt}`, `Timer.Tick {name, due, now}`,
  `Worker.Signal {name, id}`. The wrappers (`platformMessage`, `platformTimer`, `platformSignal`) return
  `Worker.Reply {status, note}` and never throw: the driver turns every checked error of a handler into data.
- **Handlers end** by returning (ack) or throwing `Worker.Error = [Closed, Invalid(String), Reject(String),
  Retry(String)]`. `Retry` redelivers a _message_ with `attempt + 1`, at most three deliveries, then it is
  dead-lettered (`retries-exhausted`); `Reject` and `Invalid` dead-letter; `Closed` means a host operation
  was refused because shutdown had begun: the event is reported `unfinished`. Timers and signals are not
  redelivered.
- **Hosted operations**: `Log.line` (a `log <text>` line on the host's output), `Queue.publish` (queues a
  message for _later_; never runs a handler inline), `Timer.after`/`Timer.cancel` (a pending timer of the same
  name is replaced), `Stats.incr`/`Stats.get`, and the cancellation controls `Worker.cancelled`,
  `Worker.shutdown`, `Worker.pause`.

## Concurrency rules (what the tests pin)

1. **One entry per instance, instances in parallel.** A Go event gets a fresh instance (under the
   Go adapter's `single` policy one serves one entry), created and destroyed around the event. Nothing survives an event: no program
   state, no handle, no borrow. The platform declares no resource and the wrappers take plain records, so
   no host can retain a borrow (a test checks the declarations and the generated bindings). With `-workers 1`
   events run one at a time in arrival order; with `-workers N` up to N events run at once.
2. **Shared host state has a declared mode.** The queue, the timers and the `Stats` counters are
   **synchronized**: one mutex in the Go host, and `incr` is atomic (200 entries on 8 workers see each value
   once). stdout is written a whole line at a time. A resource that cannot be shared would declare
   **exclusive** and answer a second user with an error; this platform has none.
3. **Events, not suspension.** Timers, messages and signals are host events. A hosted operation may block
   the host's goroutine (`Worker.pause`, the test latches) but a Laminar task never waits to be woken.
4. **Shutdown with outstanding work** (a `shutdown` command, `!stop`, a handler's `Worker.shutdown`, SIGINT or
   SIGTERM, or end of input): the host stops starting events, lets entries in flight finish, then reports and
   exits. Not delivered events are _dropped and reported_, not persisted (`pending message ...`, `pending tick`,
   `pending signal`, `pending timer <name> due=<n>`, `unfinished ...`). After the first shutdown the host reads no
   more commands, and `Queue.publish` is `Closed`. An entry still running after `-grace` (default 5 s) is
   **abandoned**: reported (`abandoned <id> <name>`, `leaks: abandoned=1`), never reused, exit **71**. Entries
   cannot be interrupted.
5. **Cancellation is cooperative.** `Worker.cancelled()` is true once shutdown has begun; `Worker.pause(ms)` waits
   up to `ms` of real time or until then. On ts-node (one thread) nothing external can happen during an entry:
   `pause` returns at once and cancellation is only observed after the handler itself calls `Worker.shutdown`.
6. **Re-entry.** A nested entry on the same instance from a hosted operation, or `Destroy` of an instance that
   is running (also from another goroutine while the entry is suspended in a host operation), is
   `LifecycleError` on Go and for the ts-node wrappers; the outer entry completes. Entering _another_ instance
   from a hosted operation is unspecified (the contract's re-entry rule) and not tested.
7. **Failure.** A checked error that leaves the handler is data. An unexpected failure (a trap) ends only its own
   entry: the event is dead-lettered (`dead <id> <name> fatal`), its instance is destroyed (`instances: created=N
   live=0`), the cause goes to stderr, and other entries and later events are unaffected, also under `-workers N`.

## The hosts and their protocol

Both hosts (`platform/host/go/main.go`, `platform/host/ts/driver.ts`) speak one line protocol on standard
input and output (`\n` and `\\` are escapes in a body and in the output). Options: `-workers N` (Go),
`-clock virtual|real`, `-auto`, `-grace duration` (Go; accepted and unused on ts-node).

| Input line            | Effect                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `push <topic> [body]` | queue a message: `queued m<id> <topic>`                                                                                                                                  |
| `signal <NAME>`       | queue a signal event: `queued s<id> <NAME>` (the host also turns SIGHUP and SIGUSR2 into `HUP` and `USR2`; SIGINT and SIGTERM are shutdown)                              |
| `advance <ms>`        | move the virtual clock; timers now due are queued in (due, set order): `now <t> fired <n>`                                                                               |
| `drain`               | deliver events until none is ready and none is in flight: `done <id> <kind> <name> <ack\|retry\|reject\|closed\|fatal> [note]`, `dead ...`, then `drained delivered=<n>` |
| `status`              | `status ready=.. timers=.. inflight=.. now=.. dead=..`                                                                                                                   |
| `shutdown`            | begin shutdown (end of input does the same)                                                                                                                              |

The clock is virtual: time moves only by `advance`, so nothing in the corpus waits. `-clock real` drives the same
clock from wall time every 2 ms, and `-auto` delivers events as they become ready (no `drain`).

Diagnostic commands, used by the tests (Go only unless noted): `!reenter on|off` (a handler that logs `reenter`
makes the host attempt a nested entry; both adapters), `!latch <name> <n>` and `!hold <name>` (a handler that
logs `wait:<name>` is suspended inside the host until `<n>` entries have arrived, or until `!release <name>`),
and the out-of-band commands `!release <name>`, `!stop`, `!status` and `!poke`, which act the moment they are
read, even while an entry runs (`!poke` enters and destroys every suspended instance from the reader's
goroutine). Out of band means a script that pipes everything at once should not use them; tests wait for an
output line first.

## Not done, not verified

Nothing runs on Windows or Linux in this stage's own measurements (CI is the first Linux run); `c-native`, Go-side
lending and a ts-node pool of instances (a new process or module reload per concurrent entry) are not built;
timers and signals are not persisted across a restart; a handler cannot be interrupted, so a handler that never
returns is abandoned, not stopped; the real clock and real signals are exercised once each per adapter and assert
ordering only, never elapsed time.
