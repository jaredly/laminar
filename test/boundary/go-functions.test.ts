// Phase 9 of docs/plans/c-go-abi3-plan.md: functions that cross to and from a Go host under ABI 3.
// The program and its scenarios are those of the C host.
//
//   1. a host       plain and optimized, compared with the reference evaluator
//   2. the bindings how a function is declared, and one that an opaque type hides
//   3. single       a function outlives the only entry of a `single` instance
//   4. refusals     what no ABI 3 boundary passes
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { backendAvailable } from '../backend/backends.ts';
import { typedProgram } from '../backend/typed-program.ts';
import {
    APP,
    DEFINITIONS,
    EXPORTS,
    HIDING,
    PROBE,
    REFUSED,
    SCENARIOS,
} from './functions-corpus.ts';
import { GO_HOST } from './go-functions-host.ts';
import { BINDINGS, build, emitted, removeStages, run, validate } from './go-reference.ts';

setDefaultTimeout(300_000);
afterAll(removeStages);

const go = backendAvailable('go');

/** What each scenario prints, by the reference evaluator. The C test has the texts themselves. */
const reference: Record<string, string> = {};
beforeAll(() => {
    for (const [name, block] of Object.entries(SCENARIOS))
        reference[name] = String(executeTypedProgram(typedProgram(DEFINITIONS + block)));
});

for (const optimize of [false, true])
    describe.skipIf(!go)(`a Go host of functions (optimized=${optimize})`, () => {
        let root: string;
        beforeAll(() => {
            root = build(
                emitted(
                    { app: APP, exports: EXPORTS, module: ['Probe', PROBE] },
                    { optimization: { optimize } },
                ),
                GO_HOST,
            );
        });
        const printed: Record<string, () => string> = {
            ...Object.fromEntries(
                Object.keys(SCENARIOS).map((name) => [name, () => reference[name]!]),
            ),
            all: () => '',
            'faults 0': () => '6',
            'faults 1': () => 'panic: stopped',
            'faults 2': () => 'panic: stopped',
            'faults 3': () => 'panic: host or runtime panic',
            breaks: () => 'panic: stopped',
            'refuses 0': () => 'host-fault: no more',
            'refuses 1': () => 'invalid-value: invalid host outcome status',
            'refuses 2': () => 'panic: host or runtime panic',
            chains: () => '5',
            crosses: () => '102 102',
            steady: () => '0',
        };
        for (const [scenario, expected] of Object.entries(printed))
            it(scenario, () => {
                const out = run(root, join(root, 'host'), scenario.split(' '));
                expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, expected()]);
            });
    });

it('declares a function without what its code takes, and hides the hidden', () => {
    const text = emitted(HIDING)[BINDINGS]!;
    const from = text.indexOf('// A function');
    expect(text.slice(from, text.indexOf('type LmGiveOutcome', from))).toMatchInlineSnapshot(`
      "// A function: call it and pass it on with what is below, and do not look inside.
      type Fn_Int_to_Int struct {
      	environment any
      	invoke0 func_int64_to_int64_37c1d3b1a8
      }
      // What a call of Fn_Int_to_Int gives, whoever made it.
      type Fn_Int_to_Int_outcome = Outcome[int64, struct{}]

      // A function: call it and pass it on with what is below, and do not look inside.
      type Fn_List_Int_ref_Int_to_List_Int struct {
      	environment any
      	invoke0 func_List_Int_lens_int64_to_List_Int_d486409f18
      }

      type Hidden_Fn_Int_to_Int struct {
      	environment any
      }

      type Unit struct{}

      // Cases: nil, cons(Item0 is head, Item1 is tail).
      type List_Int struct {
      	Tag uint32
      	Nil Unit
      	Cons *Tuple_Int_List_Int
      }
      const List_Int_nil uint32 = 0
      const List_Int_cons uint32 = 1
      func List_Int_make_nil() List_Int { return List_Int{Tag: List_Int_nil} }
      func List_Int_make_cons(head int64, tail List_Int) List_Int { return List_Int{Tag: List_Int_cons, Cons: &Tuple_Int_List_Int{Item0: head, Item1: tail}} }

      type Tuple_Fn_Int_to_Int_Int struct {
      	Item0 Hidden_Fn_Int_to_Int
      	Item1 int64
      }

      // Opaque in Laminar: hold it and pass it on, and do not look inside.
      type Probe_Box struct {
      	Tag uint32
      	Box Tuple_Fn_Int_to_Int_Int
      }
      const Probe_Box_Box uint32 = 0

      type Tuple_Int_List_Int struct {
      	Item0 int64
      	Item1 List_Int
      }

      type Once_mut_List_Int_ref_Int_to_mut_List_Int = Fn_List_Int_ref_Int_to_List_Int
      // What a call of Once_mut_List_Int_ref_Int_to_mut_List_Int gives, whoever made it. It is called at most once, which ends the hold on it. It is given a0. Its result is alone.
      type Once_mut_List_Int_ref_Int_to_mut_List_Int_outcome = Outcome[List_Int, struct{}]

      // What the host does for the program.
      type Host interface {
      }
      "
    `);
});

it.skipIf(!go)('calls a function after the only entry of a `single` instance', () => {
    const host = `package main

import (
	"fmt"

	lm "host/laminar_generated/bindings"
)

type host struct{}

func main() {
	i, _ := lm.New(host{})
	f := i.Adder(2).Value
	fmt.Print(i.Adder(2).Status, lm.Fn_Int_to_Int_call(i, f, 3).Value, lm.Fn_Int_to_Int_call(i, f, 4).Value)
	i.Destroy()
	fmt.Print(lm.Fn_Int_to_Int_call(i, f, 3).Status)
}
`;
    const app = 'adder :: (Int) => (Int) ={![]}> Int\nfn adder(n) { fn (x) { x + n } }';
    const adapter = { entryPolicy: 'single' };
    const root = build(emitted({ app, exports: ['adder'], adapter }), host);
    expect(run(root, join(root, 'host'), []).stdout).toBe('3 5 63');
});

for (const [name, { code, ...program }] of Object.entries(REFUSED))
    it(`refuses ${name}`, () => {
        const result = validate(program);
        expect(result.ok ? [] : result.diagnostics.map((d) => d.code)).toContain(code);
    });
