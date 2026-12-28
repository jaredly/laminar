# Free entry results and hosted-call arguments on C

Status: done (2026-12-25). Bug. Found while revisiting the
[declarative UI note](../spikes/declarative-ui.md#c-leaks-on-every-entry-and-on-hosted-calls), 2026-12-25, against
`b588775`.

## Problem

Two kinds of value stay allocated until `lm_destroy`, so a C program's memory grows with every entry or hosted call.

1. **Entry results.** `addBoundaryExport` in `src/backends/c/boundary-marshal.ts` copies the result into the outcome's
   arena and drops the arguments, but never drops the result (`raised` in the generated code). An entry that returned
   1,000 `{id, title, on}` rows leaked 73 KB per call.
2. **Hosted-call arguments.** A hosted operation owns its arguments, so the `adapt-borrows` wrapper adds a reference
   before the call. The glue from `addHostWrapper` never releases it. A string built at run time leaked whole: 1,120
   bytes per call for 1 KB, 65,632 for 64 KB.

The first matters for `repeatable` adapters: `game-2d` enters once a frame, and `sqlite-repl` once a request. The
second affects any C program that makes hosted calls in a loop, even in a single entry.

A comment in `test/boundary/c-recursive.test.ts` (above `settle_at`) says keeping an entry's result until destroy is
by design. That made sense when an instance ran one entry. It does not with repeatable entries, so change the
comment and the check beside it.

## Reproduce

A platform with `"abiVersion": 2`, `"product": "executable"` and `"entryPolicy": "repeatable"` on `c-native`, one
hosted operation `Log.text :: (String) ={!Write}> ()`, and these entries:

```text
pPass :: (State) ={![]}> State
fn pPass(s) { s }

pLog :: (String, Int) ={!Log.Write}> ()
fn pLog(s, n) {
    if n <= 0 { () } else {
        Log.text("${s}${n}")
        pLog(s, n - 1)
    }
}
```

The host calls `p_pass` many times, releasing each outcome's `owner`, then calls `p_log` with a large `n`. Compare
`mallinfo2().uordblks + hblkhd` before and after. Passing the same string each time hides the second leak, because
only a reference count is lost.

## Work

- **Entry results:** drop the result with `drop(low, ...)` once it has been copied out. Cover all three exits: an entry
  that cannot throw, the success branch of one that can, and a declared error, whose payload has the same problem.
- **Hosted arguments:** drop each argument in the wrapper once the host has returned, on success and on a declared
  error. A borrowed resource (`mut ~Resource`) is lent, not owned, so it must not be dropped. An owned resource holds
  only a handle; its Laminar storage may be freed, but its host release must not run twice.
- **Fatal exits** leave through `longjmp` and may keep what they hold until destroy, as now.

Dropping each result and argument by hand in the generated C stopped the growth in both cases. That covered only
the success path, and was not run under a sanitizer.

## Done when

- A test calls an entry and a hosted operation thousands of times and checks that the instance's live allocations stay
  flat before `lm_destroy`. Cover a list, a string, a boxed record, a declared error and a resource argument, with the
  optimizer off and on.
- The same scenarios pass under AddressSanitizer, to rule out a double free. (The container used for the measurements
  had no ASan runtime.)
- `test/boundary/c-recursive.test.ts` and the C tests in `test/platforms/phase6-sqlite-repl.test.ts` pass.

## Not included

Avoiding the copies themselves. That is [values and functions across C, Go and Wasm](../done/tasks/native-boundary-lending.md), and
the cheaper string and arena fixes are in the
[note](../spikes/declarative-ui.md#work-that-could-be-skipped).
