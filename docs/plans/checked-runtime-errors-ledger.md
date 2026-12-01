# Runtime failure migration ledger

Status: migration through phase 6, 2026-11-30. Companion to
[the implementation plan](checked-runtime-errors-plan.md).

Public payload shapes are defined in `src/runtime-errors.ts`. Contract tests in
`test/runtime-errors.test.ts` exercise all 15 labels through source checking,
reference execution, union erasure, and C/Go emission.

## Decisions

- Use existing throws rows; `/` and `%` conservatively declare DivisionByZero
  even when instantiated at Float. Preserve actual IEEE runtime behavior.
- Reuse fixed lens permissions if they can enforce slice identity/extent through
  generic calls; otherwise add a distinct view capability before removing guards.
  No cleanup may throw. Constructor tag guards need the same reachability check.
- Reject incomplete ordinary patterns using whole-pattern coverage; keep partial
  catches and their explicit propagation edges.
- Convert expected I/O and public integer-handle validation failures. Missing
  build capabilities, invalid IR, tool timeouts, step limits, and scheduler
  deadlock remain explicit execution/configuration diagnostics.
- Checked capacity arithmetic and managed allocation budgets are required for
  ResourceLimit. Host-wide OOM/process termination remain external failures;
  do not promise that Go/JS can recover them.

## Migration surface

An initial literal-reference scan found 115 files in examples, benchmarks, and
 tests mentioning the named affected imports (excluding operator-only uses).
This is a lower bound, not an estimate of automatically fixable callers. All
cleanups, tasks, callbacks, and host exports need checking after signatures change.
Clang, Go, Zig, and Emscripten are installed. Full baseline results are recorded in
[the implementation log](checked-runtime-errors-log.md).

## Explicit site audit

Locations below are the pre-migration snapshot; use the code excerpt to relocate
sites after edits. Every row starts pending. Domain/host checks must use a checked
error; static checks must prevent the source path before guards can be removed;
resource checks require capacity/budget handling. Invariant guards remain bug
 diagnostics until their verifier obligations are proved. No row is silently
 grandfathered into a no-traps claim.

| Initial site | Check | Disposition | Status |
| --- | --- | --- | --- |
| `src/backends/c/build.ts:120` | `throw new BackendDiagnostic(` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/c/build.ts:140` | `throw new BackendDiagnostic(` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/zig/lower.ts:23` | `throw new BackendDiagnostic('unsupported-zig', message);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/zig/lower.ts:55` | `throw new BackendDiagnostic(` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/zig/lower.ts:223` | `'if (b == 0) @panic("Int division by zero");',` | checked scalar error; add Zig exception ABI (phases 2–3) | checked entry (3); private invariant guards may remain |
| `src/eval-typed.ts:209` | `throw new BackendDiagnostic(` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:255` | `throw new BackendDiagnostic('reference-runtime', message, origin);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:260` | `options[service] ?? error(`The host does not provide \`${service}\``);` | checked domain/host error (phases 3–5) | checked host entry (5); setup failures remain configuration diagnostics |
| `src/eval-typed.ts:263` | `const data = (v: Argument): Data => (isLens(v) ? error('Expected an owned value') : v);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:264` | `const lens = (v: Argument): Lens => (isLens(v) ? v : error('Expected a lens'));` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:270` | `const owned = (v: Data): Data => (full(v) ? v : error('Read from an empty place'));` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:280` | `if (!f.values.has(id)) return error(`Temporary ${id} is unavailable`);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:291` | `return error('Projection into missing tuple storage');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:301` | `return error('Update of missing tuple storage');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:349` | `if (finished) return error('Restoration executed twice');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:357` | `const base = f.places.get(r.place) ?? error(`Unknown or retired place ${r.place}`);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:374` | `if (value !== EMPTY && value !== null) error('Invalid unit lens replacement');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:378` | `error('Tuple lens arity mismatch');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:404` | `return error('Constructor lens tag mismatch');` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/eval-typed.ts:422` | `if (parts.length !== items.length) error('Constructor lens arity mismatch');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:437` | `if (v.used) return error('Closure disposed or invoked twice');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:438` | `if (v.lenses.size) return error('Dropped a closure that holds an owned lens');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:452` | `: error('Tuple pattern shape mismatch');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:454` | `if (!Array.isArray(v)) return error('Record pattern shape mismatch');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:457` | `return i < 0 ? error('Record pattern names a missing field') : i;` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:485` | `return error('Constructor pattern shape mismatch');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:622` | `return error('A lens can only end on the scheduler');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:630` | `const borrowed = f.loans.get(action.loan) ?? error('Missing lexical loan');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:635` | `const owner = f.held.get(action.slot.place) ?? error('No owned lens to end');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:646` | `: error('Non-unit empty input to a call');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:677` | `throw new BackendDiagnostic(` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:703` | `throw new BackendDiagnostic(` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:713` | `channels.get(handle as number) ?? error('not a channel handle');` | channel handle provenance audit | pending |
| `src/eval-typed.ts:717` | `: error('Expected a vector');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:754` | `return error('Calling a non-function');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:763` | `return typeof v === 'bigint' ? v : error('Expected an Int');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:767` | `return typeof v === 'number' ? v : error('Expected a Float');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:771` | `const word = (n: number): WordValue => asWord(data(args[n])) ?? error('Expected a word');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:785` | `const amount = (n: bigint): bigint => (n < 0n ? error('Negative shift count') : n);` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/eval-typed.ts:804` | `: error('Expected a Char');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:815` | `const divisor = (b: bigint): bigint => (b === 0n ? error('Int division by zero') : b);` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/eval-typed.ts:818` | `v >= -(2 ** 63) && v < 2 ** 63 ? BigInt(v) : error(`No Int for the Float ${v}`);` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/eval-typed.ts:894` | `: error(`No Char has the code ${code}`);` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/eval-typed.ts:908` | `throw new BackendDiagnostic('assert', 'The condition is false');` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/eval-typed.ts:913` | `throw new BackendDiagnostic(` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/eval-typed.ts:919` | `throw new BackendDiagnostic('panic', data(args[0]) as string);` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/eval-typed.ts:934` | `: error('writeFile bytes must be integers in [0, 255]');` | checked domain/host error (phases 3–5) | checked host entry (5); setup failures remain configuration diagnostics |
| `src/eval-typed.ts:942` | `return error('random bound must be an integer in [1, 2^32)');` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/eval-typed.ts:967` | `if (length < 0) return error('array length must be a non-negative integer');` | checked domain/host error (phases 3–5) | checked entry (4); validated before mutation |
| `src/eval-typed.ts:984` | `if (at < 0 &#124;&#124; at >= items().length) return error('Vector index out of bounds');` | checked domain/host error (phases 3–5) | checked entry (4); validated before mutation |
| `src/eval-typed.ts:1005` | `return error('Vector index out of bounds');` | checked domain/host error (phases 3–5) | checked entry (4); validated before mutation |
| `src/eval-typed.ts:1016` | `return error('Slice bounds out of range');` | checked domain/host error (phases 3–5) | checked entry (4); validated before mutation |
| `src/eval-typed.ts:1031` | `return error('A slice view was replaced or resized');` | static lens/pattern prevention (phases 4, 6) | source prevented by fixed permissions (4); defensive diagnostic |
| `src/eval-typed.ts:1063` | `: error('charList requires a string');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1069` | `throw new BackendDiagnostic(` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1080` | `if (!callee.reusable && callee.used) return error('Closure invoked twice');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1102` | `if (f.held.size) error('A function kept an owned lens without ending it');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1131` | `throw new BackendDiagnostic(` | structured run outcome | pending |
| `src/eval-typed.ts:1186` | `if (!Array.isArray(source)) return error('Spread of a non-record');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1188` | `if (!names) return error('Spread of a non-record', i.origin);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1210` | `throw new BackendDiagnostic(` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1221` | `error('Unavailable definition', i.origin));` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1243` | `result = holders.get(key) ?? error('No owned lens to move', i.origin);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1257` | `error('Missing closure code');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1283` | `return error('Missing concrete call contract');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1288` | `if (t.tag !== 'flow') error('Call mode mismatch');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1302` | `return error('A spawned task must return ()', i.origin);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1317` | `error('A spawned task must return ()', origin);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1348` | `yield* enter(unwind(f, i.unwind ?? error('Unexpected throw', i.origin)));` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1362` | `if (isRaised(ran)) return error('A cleanup threw', i.origin);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1395` | `if (held === undefined) return error(`No dependency ${i.name}`, i.origin);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1432` | `throw new BackendDiagnostic(` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/eval-typed.ts:1495` | `if (isRaised(ran)) return error('An error nothing caught');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1506` | `return error('A reusable definition must be a closed function');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/eval-typed.ts:1514` | `throw new BackendDiagnostic(` | structured run outcome | pending |
| `src/backends/go/lower.ts:75` | `throw new BackendDiagnostic('unsupported-go', message);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/go/lower.ts:363` | `body: ['panic("constructor lens tag mismatch")'],` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/go/lower.ts:520` | `'panic("unmatched case")',` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/go/lower.ts:631` | `body: ['panic("slice bounds out of range")'],` | checked domain/host error (phases 3–5) | checked entry (4); validated before mutation |
| `src/backends/go/lower.ts:643` | `body: ['panic("a slice view was replaced or resized")'],` | static lens/pattern prevention (phases 4, 6) | source prevented by fixed permissions (4); defensive diagnostic |
| `src/backends/go/lower.ts:661` | `body: ['panic(err)'],` | checked domain/host error (phases 3–5) | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/go/lower.ts:815` | `body: ['panic("array length must be a non-negative integer")'],` | checked domain/host error (phases 3–5) | checked entry (4); validated before mutation |
| `src/backends/go/lower.ts:838` | `body: ['panic("vector index out of bounds")'],` | checked domain/host error (phases 3–5) | checked entry (4); validated before mutation |
| `src/backends/go/lower.ts:923` | `body: ['panic("no Char has this code")'],` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/backends/go/lower.ts:953` | `body: ['panic("no Int for this Float")'],` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/backends/go/lower.ts:1036` | `return [goText`fmt.Fprintln(os.Stderr, "${trapLine(code)}"+${message})`, 'os.Exit(2)'];` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/backends/go/lower.ts:1121` | `{ head: 'if !ok', body: ['panic("not a channel handle")'] },` | channel handle provenance audit | pending |
| `src/backends/go/lower.ts:1133` | `{ head: 'if !ok', body: ['panic("not a channel handle")'] },` | channel handle provenance audit | pending |
| `src/backends/go/lower.ts:1144` | `body: ['panic("listen needs a port from 0 to 65535")'],` | checked domain/host error (phases 3–5) | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/go/lower.ts:1147` | `{ head: 'if err != nil', body: ['panic(err)'] },` | checked domain/host error (phases 3–5) | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/go/lower.ts:1157` | `{ head: 'if !ok', body: ['panic("not a listener handle")'] },` | checked domain/host error (phases 3–5) | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/go/lower.ts:1159` | `{ head: 'if err != nil', body: ['panic(err)'] },` | checked domain/host error (phases 3–5) | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/go/lower.ts:1217` | `{ head: 'if err != nil', body: ['panic(err)'] },` | checked domain/host error (phases 3–5) | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/go/lower.ts:1235` | `body: ['panic("writeFile bytes must be integers in [0, 255]")'],` | checked domain/host error (phases 3–5) | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/go/lower.ts:1242` | `body: ['panic(err)'],` | checked domain/host error (phases 3–5) | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/go/lower.ts:1258` | `body: ['panic("random bound must be an integer in [1, 2^32)")'],` | checked domain/host error (phases 3–5) | checked entry (3); private invariant guards may remain |
| `src/backends/go/lower.ts:2195` | `cases.push({ body: ['panic("unmatched case")'] });` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/go/lower.ts:2223` | `if (wildcard < 0) chain.push({ body: ['panic("unmatched case")'] });` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/go/lower.ts:3145` | `body: ['panic("constructor lens tag mismatch")'],` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/go/lower.ts:3617` | `body.push('panic("unreachable")');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/go/lower.ts:3937` | `{ body: ['panic("unmatched case")'] },` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/go/lower.ts:4142` | `body.push('panic("unreachable")');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/c/strings.ts:15` | `throw new BackendDiagnostic(` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/c/strings.ts:109` | `{ head: 'if (!grown)', body: ['abort();'] },` | resource capacity/budget (phase 7) | external execution failure (7): out-of-memory report |
| `src/backends/c/strings.ts:332` | `throw new BackendDiagnostic(` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/c/numbers.ts:30` | `{ head: 'if (b == 0)', body: ['fflush(stdout);', 'abort();'] },` | checked scalar error (phase 3) | checked entry (3); private invariant guards may remain |
| `src/backends/c/numbers.ts:67` | `{ head: 'if (b == 0)', body: ['fflush(stdout);', 'abort();'] },` | checked scalar error (phase 3) | checked entry (3); private invariant guards may remain |
| `src/backends/c/numbers.ts:72` | `{ head: 'if (count < 0)', body: ['fflush(stdout);', 'abort();'] },` | checked scalar error (phase 3) | checked entry (3); private invariant guards may remain |
| `src/backends/c/numbers.ts:134` | `body: ['fflush(stdout);', 'abort();'],` | checked scalar error (phase 3) | checked entry (3); private invariant guards may remain |
| `src/backends/c/numbers.ts:160` | `body: ['fflush(stdout);', 'abort();'],` | checked scalar error (phase 3) | checked entry (3); private invariant guards may remain |
| `src/backends/c/lower.ts:64` | `throw new BackendDiagnostic('unsupported-c', message);` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/c/lower.ts:358` | `body: ['abort();'],` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/c/lower.ts:643` | `'abort();',` | error-row conversion fallthrough, not an allocation | invariant guard (7); verifier proof still due (8) |
| `src/backends/c/lower.ts:692` | `body: ['abort();'],` | checked domain/host error (phases 3–5); separate capacity checks | checked entry (4); validated before mutation |
| `src/backends/c/lower.ts:714` | `body: ['abort();'],` | static lens/pattern prevention (phases 4, 6) | source prevented by fixed permissions (4); defensive diagnostic |
| `src/backends/c/lower.ts:728` | `body: ['abort();'],` | checked domain/host error (phases 3–5); separate capacity checks | checked entry (4); validated before mutation |
| `src/backends/c/lower.ts:746` | `{ head: 'if (!path &#124;&#124; path->length >= sizeof name)', body: ['abort();'] },` | checked domain/host error (phases 3–5); separate capacity checks | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/c/lower.ts:750` | `{ head: 'if (!file)', body: ['abort();'] },` | checked domain/host error (phases 3–5); separate capacity checks | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/c/lower.ts:754` | `body: ['abort();'],` | checked domain/host error (phases 3–5); separate capacity checks | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/c/lower.ts:803` | `body: ['abort();'],` | checked domain/host error (phases 3–5); separate capacity checks | checked entry (4); validated before mutation |
| `src/backends/c/lower.ts:829` | `body: ['abort();'],` | checked domain/host error (phases 3–5); separate capacity checks | checked entry (4); validated before mutation |
| `src/backends/c/lower.ts:1100` | `body.push({ head: 'if (value.capacity == SIZE_MAX)', body: ['abort();'] });` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/c/lower.ts:1145` | `{ head: 'if (!points)', body: ['abort();'] },` | resource capacity/budget (phase 7) | external execution failure (7): out-of-memory report |
| `src/backends/c/lower.ts:1240` | `'abort();',` | checked domain/host error (phases 3–5); separate capacity checks | pending |
| `src/backends/c/lower.ts:1257` | `'abort();',` | checked domain/host error (phases 3–5); separate capacity checks | pending |
| `src/backends/c/lower.ts:1278` | `'abort();',` | checked domain/host error (phases 3–5); separate capacity checks | pending |
| `src/backends/c/lower.ts:1338` | `body: ['abort();'],` | checked domain/host error (phases 3–5); separate capacity checks | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/c/lower.ts:1343` | `{ head: 'if (!file)', body: ['abort();'] },` | checked domain/host error (phases 3–5); separate capacity checks | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/c/lower.ts:1354` | `{ head: 'if (!read)', body: ['abort();'] },` | resource capacity/budget (phase 7) | deleted (7): unreachable raw host helper; the checked wrapper allocates through the reporter |
| `src/backends/c/lower.ts:1363` | `head: 'if (ferror(file) &#124;&#124; fclose(file) != 0)',` | invariant/configuration diagnostic; verify source unreachability | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/c/lower.ts:1364` | `body: ['abort();'],` | checked domain/host error (phases 3–5); separate capacity checks | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/c/lower.ts:1393` | `body: ['abort();'],` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/c/lower.ts:1399` | `{ head: 'if (!packed)', body: ['abort();'] },` | resource capacity/budget (phase 7) | deleted (7): unreachable raw host helper; the checked wrapper allocates through the reporter |
| `src/backends/c/lower.ts:1406` | `body: ['abort();'],` | checked domain/host error (phases 3–5); separate capacity checks | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/c/lower.ts:1412` | `{ head: 'if (!file)', body: ['abort();'] },` | checked domain/host error (phases 3–5); separate capacity checks | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/c/lower.ts:1416` | `body: ['abort();'],` | checked domain/host error (phases 3–5); separate capacity checks | checked host entry (5); setup failures remain configuration diagnostics |
| `src/backends/c/lower.ts:1436` | `body: ['abort();'],` | checked domain/host error (phases 3–5); separate capacity checks | pending |
| `src/backends/c/lower.ts:2327` | `arms: [{ condition: `!${ctx}`, body: ['abort();'] }],` | resource capacity/budget (phase 7) | deleted (7): redundant, the allocator never returns NULL |
| `src/backends/c/lower.ts:2580` | `arms: [{ condition: cc`!${name}`, body: ['abort();'] }],` | resource capacity/budget (phase 7) | deleted (7): redundant, the allocator never returns NULL |
| `src/backends/c/lower.ts:2804` | `cases.push({ body: ['abort();'] });` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/c/lower.ts:2816` | `...(wildcard < 0 ? [{ body: ['abort();'] }] : []),` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/c/lower.ts:3284` | `body: ['abort();'],` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/c/lower.ts:3333` | `body.push('abort();');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/c/lower.ts:3673` | `{ body: ['abort();'] },` | static lens/pattern prevention (phases 4, 6) | source prevented (6); defensive invariant guard |
| `src/backends/c/lower.ts:4148` | `body.push('abort();');` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/c/lower.ts:4194` | `{ head: 'if (!context)', body: ['abort();'] },` | resource capacity/budget (phase 7) | external execution failure (7): out-of-memory report |
| `src/backends/c/lower.ts:4214` | `{ head: 'if (!context &#124;&#124; live_contexts == 0)', body: ['abort();'] },` | invariant/configuration diagnostic; verify source unreachability | pending |
| `src/backends/c/lower.ts:4508` | `main.push({ head: cText`if (${use('live_contexts')} != 0)`, body: ['abort();'] }, 'return 0;');` | invariant/configuration diagnostic; verify source unreachability | pending |

## Implicit paths

- Go integer/word division and remainder, negative shift counts, swaps, native
  indexing, and allocation: preflight before host operations (phases 3–4, 7).
- JS BigInt arithmetic, Array allocation, deep copy, string/list construction,
  boxing and closures: domain validation plus capacity/budget handling (3–4, 7).
- Reference host callbacks and suspended input/key requests: typed host replies
  and adapter error normalization (2, 5).
- C/Go stdout and stdin failures and network recv/send/close currently suppressed
  failures: explicit I/O contracts (5); EOF/timeouts/idempotent close stay normal.
- C capacity growth and byte-count arithmetic, string builder realloc and native
  handle allocation (7): implicit allocations. Arithmetic that would wrap
  `size_t` (the allocation header, vector doubling, string length and builder
  growth, the `charList` scratch buffer) reports out-of-memory before allocating.
  Copies repeat the size of a live allocation, so cannot overflow. Result
  printing does not allocate. No `ResourceLimit` site beyond `array` is needed:
  it is the only operation where a program can request an unrepresentable size
  directly.
- Backend fallback unmatched paths, including borrowed and ordinary matches:
  coverage proof independently checked in IR (6).
- C leak/release counters, unexpected throws in cleanup, repeated closure use,
  missing places/temporaries/loans, wrong runtime shapes: verifier obligations;
  retain implementation diagnostics until proven unreachable.

## Regression ownership

Native ABI and unwinding: runtime import, throws, concrete IR, and execution
suites. Scalars: numeric/word/equality suites. Vectors and views: shared vector
samples and slice/ownership suites. Host errors: file/network/host adapter suites.
Patterns: exhaustiveness tests including product correlations and partial catches.
Resource failures: deterministic injected budgets at every allocation family.
Legacy traps and stderr parsing: test-runner/compiler integration suites.

## Phase 6 pattern and restoration evidence

Whole-pattern matrices now reject incomplete ordinary matches, plain/lens bindings,
parameters, and temporary-lens cleanup patterns before execution. Catch payload
coverage is collective; partially handled constructors remain in residual error
rows. Typed IR independently verifies these obligations before and after union
and record erasure. Generated rest conversions use constructor exclusions derived
from earlier arms, carried only through owned whole-value moves/bindings. Every
write clears storage facts, and joins conservatively forget them. Serialized IR
needs no trusted coverage flag.

Constructor/scattered lens tag guards remain defensive invariants: multi-case
constructor lenses cannot be replaced as a whole, including through calls and
bindings. The IR verifier now independently rejects a forged replaceable nominal
constructor lens, as it already did for structural unions. A single-case lens
has only one possible tag. `case-focus` verifies equal read/write pattern shape,
constructor signatures and field types, while fixed slice permissions prevent
owning disposal of a view (`capacity == SIZE_MAX`). Pattern shape guards follow
from verified input types, constructor arities, and valid field projections.

Regression evidence: `test/pattern-coverage.test.ts`, `test/constructor-lens-ir.test.ts`,
`test/borrowed-patterns.test.ts`, `test/aslens-patterns.test.ts`, and
`test/lens-branches.test.ts`. These cover source rejection, forged cases/focuses,
parameters, bindings, post-erasure remainder evidence, mutable-write invalidation,
recursive constructors, wrapper records, and successful C/Go execution. Guards
are retained for malformed runtime data and compiler bugs. Resource accounting
and the legacy caller/diagnostic migration remain phase 7–8 work.
