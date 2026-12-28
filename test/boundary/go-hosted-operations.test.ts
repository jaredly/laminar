// Phase 8 of docs/plans/c-go-abi3-plan.md: hosted operations of a Go host under ABI 3, which work on
// the program's own values. The program and its scenarios are those of the C host.
//
//   1. a host       plain and optimized, compared with the reference evaluator
//   2. the bindings what an operation is declared as
//   3. names        what an application cannot change
//   4. resources    created, borrowed and released through their handles
//   5. a build      through the CLI
//   6. refusals     what waits, and what holds functions
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { backendAvailable } from '../backend/backends.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { APP, DEFINITIONS, EXPORTS, PROBE, SCENARIOS } from './c-hosted-operations-host.ts';
import { GO_HOST } from './go-hosted-operations-host.ts';
import {
    BINDINGS,
    build,
    emitted,
    PROGRAM,
    removeStages,
    run,
    stage,
    validate,
    type Program,
} from './go-reference.ts';

setDefaultTimeout(300_000);
afterAll(removeStages);

const go = backendAvailable('go');
const CORPUS: Program = {
    app: APP.replace('fn main() { 0 }\n', ''),
    exports: EXPORTS,
    module: ['Probe', PROBE],
};

/** What each scenario prints, by the reference evaluator. The C test has the texts themselves. */
const reference: Record<string, string> = {};
beforeAll(() => {
    for (const [name, block] of Object.entries(SCENARIOS))
        reference[name] = String(executeTypedProgram(typedProgram(DEFINITIONS + block)));
});

for (const optimize of [false, true])
    describe.skipIf(!go)(`a Go host of operations (optimized=${optimize})`, () => {
        let root: string;
        beforeAll(() => {
            root = build(emitted(CORPUS, { optimization: { optimize } }), GO_HOST);
        });
        const printed: Record<string, () => string> = {
            ...Object.fromEntries(
                Object.keys(SCENARIOS).map((name) => [name, () => reference[name]!]),
            ),
            keeps: () => '1999 3999 h - (.1999.) 2'.repeat(2),
            flat: () => '',
            raises: () => '10 1',
            nests: () => '21',
            'fails 0': () => 'panic: no luck',
            'fails 1': () => 'host-fault: a code of the host',
            'fails 2': () => 'host-fault: host operation failed',
            // This operation has no declared error, and the last status is not one of an operation.
            'fails 3': () => 'invalid-value: invalid host outcome status',
            'fails 4': () => 'invalid-value: invalid host outcome status',
            'fails 5': () => 'panic: host or runtime panic',
        };
        for (const [scenario, expected] of Object.entries(printed))
            it(scenario, () => {
                const out = run(root, join(root, 'host'), scenario.split(' '));
                expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, expected()]);
            });
    });

it('declares what an operation is given and lent, also if it is never called', () => {
    const module = `type Probe = {}
impl Probe {
    type S = {n: Int, xs: List(Int)}
    hosted all :: (S, mut S, mut ~S, mut ~(Int, String), mut Int) ={[Bad(S)]}> mut S
    hosted none :: () => ()
}
`;
    const files = emitted({ app: 'fn f() { 0 }', exports: ['f'], module: ['Probe', module] });
    expect(files[BINDINGS]).toContain(`
type LmProbeAllOutcome = Outcome[Probe_S, Union_Bad_Probe_S]
type LmProbeNoneOutcome = Outcome[Unit, struct{}]

// What the host does for the program.
type Host interface {
	// It is given a1. It may write through a2 and a3. Its result must be alone.
	ProbeAll(a0 Probe_S, a1 Probe_S, a2 *Probe_S, a3 *Tuple_Int_String, a4 int64) LmProbeAllOutcome
	ProbeNone() LmProbeNoneOutcome
}
`);
    expect(files[PROGRAM]).not.toContain('ProbeAll');
});

it('keeps the names of a platform, whatever types an application has', () => {
    const module = `type Probe = {n: Int}
impl Probe {
    hosted show :: (Probe, Option(Probe)) => ()
}
`;
    const names = (app: string): string[] => {
        const text = emitted({ app, exports: ['f'], module: ['Probe', module] })[BINDINGS]!;
        return [...text.matchAll(/^type (\w*Probe\w*) struct/gm)].map((m) => m[1]!);
    };
    const alone = names('f :: () => Int\nfn f() { 0 }');
    expect(alone).toEqual(['Probe', 'Option_Probe']);
    const crowded = names(
        'type Probe = {a: String}\nf :: (Probe, List(Probe)) => Int\nfn f(x, y) { 0 }',
    );
    for (const name of alone) expect(crowded).toContain(name);
    // The one of the application, which has the same name.
    expect(crowded.filter((name) => /^Probe_[0-9a-f]{8}$/.test(name))).toHaveLength(1);
});

const CANVAS = `type resource Canvas
impl Canvas {
    hosted create :: (String) => mut Canvas
    hosted open :: (Int) ={[Closed(Int)]}> mut Canvas
    hosted draw :: (mut ~Canvas, String) ={[Closed(Int)]}> Int
    hosted release :: (mut Canvas) => ()
}
`;
it.skipIf(!go)('creates, lends and releases a resource by its handle', () => {
    const app = `import pf.Canvas
session :: (Int) => String
fn session(n) {
    let mut canvas = Canvas.create("made")
    let first = try { Canvas.draw(~canvas, "one") } catch { Closed(why) -> why }
    let second = try { Canvas.draw(~canvas, "") } catch { Closed(why) -> why }
    Canvas.release(canvas)
    let third = try {
        let mut other = Canvas.open(n)
        let drawn = try { Canvas.draw(~other, "three") } catch { Closed(_) -> 0 }
        Canvas.release(other)
        drawn
    } catch { Closed(why) -> why }
    "\${first} \${second} \${third}"
}
look :: (mut ~Canvas, Int) => Int
fn look(mut ~canvas, n) {
    if n == 0 { 0 } else { try { Canvas.draw(~canvas, "look") } catch { Closed(why) -> why } }
}`;
    const host = `package main

import (
	"fmt"

	lm "host/laminar_generated/bindings"
)

type host struct{ made uint64 }

func (h *host) CanvasCreate(a0 string) lm.LmCanvasCreateOutcome {
	fmt.Print("create ")
	h.made++
	return lm.LmCanvasCreateOutcome{Value: h.made}
}
func (h *host) CanvasOpen(a0 int64) lm.LmCanvasOpenOutcome {
	if a0 < 0 {
		return lm.LmCanvasOpenOutcome{Status: lm.StatusDeclaredError, Error: lm.Union_Closed_Int_make_Closed(a0)}
	}
	fmt.Print("open ")
	h.made++
	return lm.LmCanvasOpenOutcome{Value: h.made}
}
func (h *host) CanvasDraw(a0 uint64, a1 string) lm.LmCanvasDrawOutcome {
	if a1 == "" {
		return lm.LmCanvasDrawOutcome{Status: lm.StatusDeclaredError, Error: lm.Union_Closed_Int_make_Closed(-int64(a0))}
	}
	fmt.Print(a1, ":", a0, " ")
	return lm.LmCanvasDrawOutcome{Value: int64(a0 * 10)}
}
func (h *host) CanvasRelease(a0 uint64) lm.LmCanvasReleaseOutcome {
	fmt.Print("release:", a0, " ")
	return lm.LmCanvasReleaseOutcome{}
}

func main() {
	instance, _ := lm.New(&host{made: 40})
	for _, n := range []int64{-5, 5} {
		fmt.Print("= ", instance.Session(n).Value, ", ")
	}
	fmt.Print("= ", instance.Look(7, 1).Value, instance.Look(7, 0).Value)
}
`;
    const files = emitted({ app, exports: ['session', 'look'], module: ['Canvas', CANVAS] });
    expect(files[BINDINGS]).toContain(
        'func (i *Instance) Look(a0 uint64, a1 int64) (out LmLookOutcome) {',
    );
    const root = build(files, host);
    const out = run(root, join(root, 'host'), []);
    expect([out.stderr, out.status]).toEqual(['', 0]);
    expect(out.stdout).toBe(
        'create one:41 release:41 = 410 -41 -5, ' +
            'create one:42 release:42 open three:43 release:43 = 420 -42 430, look:7 = 70 0',
    );
});

it.skipIf(!go)('builds and runs with the CLI, plain and optimized', () => {
    const laminar = join(import.meta.dir, '../../cli/laminar.ts');
    const root = stage({
        'main.lm': `app { pf: platform "./pf" }
import pf.Log
fn main() {
    Log.line("one")
    Log.line("two")
    Log.count()
}
`,
        'pf/platform.lm': `platform "local:log"
requires { main :: () ={!Log.Log}> Int }
exposes [Log]
`,
        'pf/platform.json': JSON.stringify({
            schemaVersion: 2,
            id: 'local:log',
            modules: ['Log'],
            entries: ['start'],
            adapters: { 'go-native': { abiVersion: 3 } },
        }),
        'pf/entry.lm': `start :: () ={!Log.Log}> Int\nfn start() { main() }\n()\n`,
        'pf/Log.lm': `type Log = {}
impl Log {
    effect Log
    hosted line :: (String) ={!Log}> ()
    hosted count :: () ={!Log}> Int
}
`,
        'pf/host/go/go.mod': 'module host\n\ngo 1.24\n',
        'pf/host/go/go.sum': '',
        'pf/host/go/main.go': `package main

import (
	"fmt"

	lm "host/laminar_generated/bindings"
)

type host struct{ lines int64 }

func (h *host) LogLine(a0 string) lm.LmLogLineOutcome {
	h.lines++
	fmt.Print(a0, "|")
	return lm.LmLogLineOutcome{}
}
func (h *host) LogCount() lm.LmLogCountOutcome { return lm.LmLogCountOutcome{Value: h.lines} }

func main() {
	instance, failure := lm.New(&host{})
	if failure != nil {
		panic(failure.Message)
	}
	fmt.Print(instance.Start().Value)
}
`,
    });
    for (const flags of [[], ['--optimize']]) {
        const args = [laminar, 'run', 'main.lm', '--target', 'go', ...flags];
        const out = run(root, process.execPath, args);
        expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, 'one|two|2']);
    }
});

describe('what a Go host of ABI 3 cannot do', () => {
    const module = (operation: string): [string, string] => [
        'Probe',
        `type Probe = {}\nimpl Probe {\n    hosted ${operation}\n}\n`,
    ];
    const codes = (app: string, probe: [string, string], adapter = {}) => {
        const result = validate({
            app: `import pf.Probe\n${app}`,
            exports: ['f'],
            module: probe,
            adapter,
        });
        return result.ok ? [] : result.diagnostics.map((d) => d.code);
    };

    it('is to wait or run tasks, which would share its values between goroutines', () => {
        const wait = module('wait :: (Int) ={!Async}> Int');
        const waits = 'f :: (Int) ={!Async}> Int\nfn f(n) { Probe.wait(n) }';
        expect(codes(waits, wait)).toEqual(['boundary/no-scheduler']);
        const task =
            'f :: (Int) ={!Async}> Int\nfn f(n) {\n    let t = ~async Probe.wait(n)\n    Task.await(~t)\n}';
        expect(codes(task, wait)).toEqual(['boundary/no-scheduler']);
        // The adapter cannot ask for a scheduler either, whatever the program does.
        for (const app of [waits, task, 'fn f() { 0 }'])
            expect(codes(app, wait, { scheduler: true })).toContain('boundary/reference-scheduler');
        expect(codes(waits, wait, { scheduler: true, abiVersion: 2 })).toEqual([]);
        // One that is only declared is never called, so the host just has it.
        expect(codes('fn f() { 0 }', wait)).toEqual([]);
    });

    it('is to take functions, called or not', () => {
        const probe = module('each :: ((Int) ={![]}> Int) => ()');
        expect(() => emitted({ app: 'fn f() { 0 }', exports: ['f'], module: probe })).toThrow(
            'A type that holds functions cannot be published yet on go-native',
        );
    });

    it('is to give out a lens or keep one', () => {
        expect(codes('fn f() { 0 }', module('at :: (mut ~(Int, Int)) => mut ~Int'))).toContain(
            'boundary/lens',
        );
        expect(codes('fn f() { 0 }', module('look :: (~String) => ()'))).toContain('boundary/lens');
    });
});
