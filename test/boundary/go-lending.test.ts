// Phase 8 of docs/plans/c-go-abi3-plan.md: a Go host lends its variable to an entry as `mut ~T`, and
// the program updates it in place. The program and its scenarios are those of the C host.
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { backendAvailable } from '../backend/backends.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { BROKEN, DEFINITIONS, EXPORTS, SCENARIOS } from './c-lending-host.ts';
import { GO_HOST } from './go-lending-host.ts';
import { BINDINGS, build, emitted, removeStages, run } from './go-reference.ts';

setDefaultTimeout(300_000);
afterAll(removeStages);

/** What each scenario prints, by the reference evaluator. The C test has the texts themselves. */
const reference: Record<string, string> = {};
beforeAll(() => {
    for (const [name, block] of Object.entries(SCENARIOS))
        reference[name] = String(executeTypedProgram(typedProgram(DEFINITIONS + block)));
});

for (const optimize of [false, true])
    describe.skipIf(!backendAvailable('go'))(`a Go host that lends (optimized=${optimize})`, () => {
        let root: string;
        beforeAll(() => {
            // One entry has a type error, to trap.
            const program = {
                app: DEFINITIONS + BROKEN,
                exports: EXPORTS,
                typeErrors: 'defer' as const,
            };
            root = build(emitted(program, { optimization: { optimize } }), GO_HOST);
        });
        const printed: Record<string, () => string> = {
            ...Object.fromEntries(
                Object.keys(SCENARIOS).map((name) => [name, () => reference[name]!]),
            ),
            traps: () =>
                'deferred-type-error: the right side of `+` must be `Int`, but it is `String`',
            // A call allocates nothing.
            grows: () => '0',
        };
        for (const [scenario, expected] of Object.entries(printed))
            it(scenario, () => {
                const out = run(root, join(root, 'host'), [scenario]);
                // A trap is on stderr too, as under the other versions of the boundary.
                expect([out.status, out.stdout]).toEqual([0, expected()]);
            });
    });

it('declares a pointer to what an entry borrows', () => {
    const app = `type S = {n: Int, xs: List(Int)}
f :: (mut ~S, mut ~(Int, String), mut ~String, mut S) => ()
fn f(mut ~s, mut ~p, mut ~t, mut o) { () }`;
    expect(emitted({ app, exports: ['f'] })[BINDINGS]).toContain(`
// Takes a3 from the host. Writes through a0 and a1 and a2.
func (i *Instance) F(a0 *S, a1 *Tuple_Int_String, a2 *string, a3 S) (out LmFOutcome) {
	if a0 == nil || a1 == nil || a2 == nil || i == nil || !i.enter() {
`);
});
