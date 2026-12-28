// Phase 8 of docs/plans/c-go-abi3-plan.md: Go entries under ABI 3, whose arguments and results are
// the program's own values. The program is the one of the C host.
//
//   1. a host       in another package, plain and optimized
//   2. a build      through the CLI, of a platform that keeps its state in the host
//   3. refusals     hot reload
//   4. fingerprint  the one that the bindings have
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { HotSlots, HotVersion } from '@/src/backend/hot.ts';
import { backendAvailable } from '../backend/backends.ts';
import { APP, EXPORTS, SHAPES } from './c-reference-entries-host.ts';
import { GO_HOST } from './go-reference-entries-host.ts';
import {
    BINDINGS,
    boundaryOf,
    build,
    emit,
    emitted,
    removeStages,
    run,
    stage,
    type Program,
} from './go-reference.ts';

setDefaultTimeout(300_000);
afterAll(removeStages);

const go = backendAvailable('go');
const CORPUS: Program = {
    app: APP.replace('main :: () => Int\nfn main() { 0 }\n', ''),
    // On Go that name is taken by the type of an instance.
    exports: EXPORTS.filter((name) => name !== 'instance'),
    module: ['Shapes', SHAPES],
};
const quiet = (root: string, scenario: string) => {
    const out = run(root, join(root, 'host'), [scenario]);
    expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, '']);
};

for (const optimize of [false, true])
    describe.skipIf(!go)(`a Go host of entries (optimized=${optimize})`, () => {
        let root: string;
        beforeAll(() => {
            root = build(emitted(CORPUS, { optimization: { optimize } }), GO_HOST);
        });
        for (const scenario of ['unchanged', 'calls', 'scalar', 'lifecycle'])
            it(scenario, () => quiet(root, scenario));
    });

it.skipIf(!go)('keeps to the policy of a single entry', () => {
    quiet(build(emitted({ ...CORPUS, adapter: { entryPolicy: 'single' } }), GO_HOST), 'once');
});

// The host keeps the state, `step` updates it there, and `draw` and `done` look at it through a
// read-only lens inside the program.
it.skipIf(!go)('builds and runs with the CLI, plain and optimized', () => {
    const laminar = join(import.meta.dir, '../../cli/laminar.ts');
    const root = stage({
        'main.lm': `app { pf: platform "./pf" }

type State = {ticks: Int, trail: List(Int)}

fn init(): State { State.{ticks: 0, trail: []} }

fn step(mut ~state: mut ~State, by: Int) {
    state.ticks := state.ticks + by
    state.trail := [dup(~state.ticks), ...state.trail]
    ()
}

fn join(~xs: ~List(Int)): String {
    match ~xs {
        [] -> ""
        [x, ...rest] -> "\${dup(~x)} \${join(~rest)}"
    }
}
fn draw(~state: ~State): String { join(~state.trail) }
fn done(~state: ~State): Bool { dup(~state.ticks) >= 6 }
`,
        'pf/platform.lm': `platform "local:frames"
requires {
    type State
    init :: () ={![]}> State
    step :: (mut ~State, Int) ={![]}> ()
    draw :: (~State) ={![]}> String
    done :: (~State) ={![]}> Bool
}
exposes [Frame]
`,
        'pf/platform.json': JSON.stringify({
            schemaVersion: 2,
            id: 'local:frames',
            modules: ['Frame'],
            entries: ['platformStart', 'platformStep'],
            linkImports: ['Frame'],
            adapters: { 'go-native': { abiVersion: 3, entryPolicy: 'repeatable' } },
        }),
        'pf/entry.lm': `platformStart :: () ={![]}> mut State
fn platformStart() { dup(init()) }
platformStep :: (mut ~State, Int) ={![]}> Frame
fn platformStep(mut ~state, by) {
    step(~state, by)
    Frame.{done: done(~state), text: draw(~state)}
}

()
`,
        'pf/Frame.lm': 'type Frame = {done: Bool, text: String}\n',
        'pf/host/go/go.mod': 'module host\n\ngo 1.24\n',
        'pf/host/go/go.sum': '',
        'pf/host/go/main.go': `package main

import (
	"fmt"

	lm "host/laminar_generated/bindings"
)

type host struct{}

func main() {
	instance, failure := lm.New(host{})
	if failure != nil {
		panic(failure.Message)
	}
	// The host does not name the type of the application.
	state := instance.PlatformStart().Value
	for by := int64(1); ; by++ {
		frame := instance.PlatformStep(&state, by).Value
		fmt.Print(*lm.Frame_at_text(&frame), "| ")
		if *lm.Frame_at_done(&frame) {
			break
		}
	}
}
`,
    });
    for (const flags of [[], ['--optimize']]) {
        const args = [laminar, 'run', 'main.lm', '--target', 'go', ...flags];
        const out = run(root, process.execPath, args);
        expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, '1 | 3 1 | 6 3 1 | ']);
    }
    const concrete = run(root, process.execPath, [
        ...[laminar, 'emit', 'main.lm', '--concrete', '--target', 'go'],
    ]);
    expect([concrete.stderr, concrete.status]).toEqual(['', 0]);
});

it('refuses hot reload', () => {
    const program = { app: 'f :: (Int) => Int\nfn f(n) { n }', exports: ['f'] };
    let thrown: unknown;
    try {
        emit(program, { hot: new HotVersion(new HotSlots(), false) });
    } catch (error) {
        thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'unsupported-boundary-abi' });
    expect((thrown as Error).message).toStartWith('Hot reload cannot');
});

it('gives the build the fingerprint that the bindings have', () => {
    const made = emit(CORPUS);
    const text = made.files.find((file) => file.path === BINDINGS)!.text;
    expect(text).toContain(`const LmAbiFingerprint = "${made.abiFingerprint}"`);
    expect(made.recipe.abiFingerprint).toBe(made.abiFingerprint);
    expect(made.abiFingerprint).not.toBe(boundaryOf(CORPUS).abiFingerprint);
});
