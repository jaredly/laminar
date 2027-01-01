# `keeper`: a value kept across entries, by reference

Stage 4 of the [platform retained value bindings plan](../../../docs/done/platform-retained-value-bindings.md); results
in [stage 4](../../../docs/done/platform-retained-value-bindings-stage4.md). The smallest platform that shows what the
reference interface (ABI 3 on `ts-node` and `ts-browser`) does, with no UI and no schema:

- The application declares `State`, an ordinary compound value (a record holding a list). The platform never looks
  inside it and nothing encodes it.
- The host calls `createProgram(operations)` once per program instance, keeps `step.state` between entries and hands
  it back to `platformStep` unchanged. Passing it costs nothing, whatever its size.
- The host reads one field of each result (`step.summary`) directly, with no accessor and no conversion.
- One hosted callback, `Host.note :: (Reading) ={!Observe}> Int`, takes a compound value. The host receives the
  program's own `Reading` and reads its fields in place.
- The ts-node driver builds **two instances from one imported module**, each with its own implementation of `note`,
  and interleaves them. There is no module-cache busting: each `createProgram` call owns its runtime, entry guard and
  bound operations.

| Path                        | Contents                                                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `platform/`                 | `platform.lm` (the contract), `Host` (the callback), `Driver` (the loop), `entry.lm`, `platform.json`            |
| `platform/host/ts/`         | `driver.ts` (a terminal host) and `host.ts` (the operations, which import the generated contract as a type only) |
| `platform/host/ts-browser/` | `index.ts` (a DOM-free module a page or a test imports) and the same `host.ts`                                   |
| `apps/ledger/`              | The application: `State`, `start`, `advance`, `summary`                                                          |

```sh
bun run laminar build examples/platforms/retained-values/apps/ledger/main.lm --target ts --optimize -o /tmp/keeper
node /tmp/keeper/dist/host/ts/driver.js --inputs 3,0,4
```

An input of zero returns the state it was given, so with an optimized build `kept` is `true` for those entries: the
host got back the very object it passed in.

Tests: `test/boundary/retained-values-conformance.test.ts` (assembly of both adapters, the built host run) and
`test/ts/retained-values-factory.test.ts` (the factory's behavior on a fixture).
