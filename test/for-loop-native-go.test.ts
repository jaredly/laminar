import { describe, expect, it } from 'bun:test';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget } from '../src/backend/target.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import { expectRun, executionEnabled } from './backend/backends.ts';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import { checkSource, compileSource } from './backend/checked-source.ts';
import {
    builtInLoopSamples,
    cancelledBuiltInLoop,
    chainWalks,
    keyedLongWalks,
    lastCallWalks,
    longLoops,
} from './backend/for-loop-samples.ts';
import { cTestTarget } from './backend/test-target.ts';

// Phase 10 of docs/done/for-loops-plan.md. The loops over user types that are not long are in
// for-loops.test.ts, which runs them on every backend.
for (const backend of ['native', 'go'] as const) {
    const execute = executionEnabled(backend) ? it : it.skip;
    for (const sample of builtInLoopSamples)
        execute(
            `${backend}: ${sample.name}`,
            () => expectRun(backend, sample.source, sample),
            60_000,
        );
}
const go = executionEnabled('go') ? it : it.skip;
go(
    'go: cancels a wait in a loop, ending the lenses of the pass and of the source',
    () => expectRun('go', cancelledBuiltInLoop.source, cancelledBuiltInLoop),
    60_000,
);

describe('a million passes', () => {
    const native = executionEnabled('native') ? it : it.skip;
    for (const { name, source, expected } of [
        ...longLoops(1_000_000),
        ...lastCallWalks(1_000_000),
        ...chainWalks(1_000_000),
        ...keyedLongWalks(1_000_000),
    ]) {
        // Neither optimizer runs, so nothing but what the compiler always does saves the stack.
        native(
            `native, without optimization: ${name}`,
            async () => {
                const target = detectTarget('native');
                const { code } = compileSource(checkedEntry(source), {
                    target,
                    optimization: { optimize: false },
                });
                await buildAndRun(code, {
                    compiler: 'clang',
                    target,
                    expected: [returned(expected)],
                });
            },
            60_000,
        );
        go(`go: ${name}`, () => expectRun('go', source, { expected }), 60_000);
    }
});

/** The body of each function in `code` whose first line holds `name`. */
const bodiesOf = (code: string, name: string): string[] =>
    [...code.matchAll(/^\S[^\n;]*\{\n[\s\S]*?^\}/gm)]
        .map(([text]) => text)
        .filter((text) => text.slice(0, text.indexOf('\n')).includes(name));
const targets = [
    ['C', cTestTarget(), 'for (;;) {'],
    ['Go', goTarget('go version go1.26.0 linux/amd64'), 'for {'],
] as const;

for (const [name, target, opening] of targets)
    describe(`the ${name} of a loop`, () => {
        const emit = (source: string) => compileSource(source, { target }).code;
        const loops = (text: string) => text.split(opening).length - 1;
        it('keeps a self call in a loop a call, and jumps for the one after it', () => {
            const [walk] = bodiesOf(emit(longLoops(1)[1]!.source), 'walk(');
            expect(loops(walk!)).toBe(2);
            expect(walk!.match(/\bcontinue\b/g)).toHaveLength(1);
            expect(walk!.match(/\bwalk\(/g)).toHaveLength(2);
        });
        it('walks a list by its cells, with nothing called or copied for an element', () => {
            const [sum] = bodiesOf(
                emit(`fn sum(~l: ~List(Int)) { let mut n = 0
 for ~x in ~l { n = dup(~n) + dup(~x) }
 n }
{ let mut l = [1, 2]
 sum(~l) }`),
                'sum(',
            );
            expect(loops(sum!)).toBe(1);
            expect(sum).not.toMatch(/share|dup_|release|allocate/);
        });
        const walker = `type Up = {from: Int, to: Int}
impl Up { fn walkShared(u: Up, mut ~env, ~view, visit) { if u.from < u.to { visit(u.from, ~env, ~view)
    walkShared(Up.{from: u.from + 1, to: u.to}, ~env, ~view, visit) } else { () } } }
fn total(k: Int, text: String) { let mut n = 0
  for x in Up.{from: 0, to: 4} { n = dup(~n) + x * k + String.byteCount(text) }
  n }
total(2, "ab")`;
        it('calls the body of a loop over a user type directly, and jumps for the next', () => {
            const code = emit(walker);
            const walks = bodiesOf(code, 'walkShared');
            expect(walks).toHaveLength(1);
            expect(loops(walks[0]!)).toBe(1);
            expect(walks[0]).toMatch(/\bcontinue\b/);
            expect(walks[0]!.match(/walkShared/g)).toHaveLength(1);
            // No closure is made for `visit`, nor any record to hold one.
            expect(code).not.toMatch(/invoke\d|Callable/);
        });
    });

describe('the copy of a walker for a loop', () => {
    /** How many arguments each walker takes that a program ends up with. */
    const taken = (source: string) => {
        const typed = checkSource(source);
        const roots = typed.units
            .filter((unit) => !unit.definition)
            .map((unit) => ({ unit: unit.id, arguments: [] }));
        const { program } = specializeProgram(typed, cTestTarget(), roots);
        return program.units.flatMap(({ definition, signature: { type } }) =>
            definition && type.tag === 'fn' && type.args.length > 2 ? [type.args.length] : [],
        );
    };
    const type = `type Two = {a: Int, b: Int}
impl Two { fn walkShared(t: Two, mut ~env, ~view, visit) { visit(t.a, ~env, ~view)
   visit(t.b, ~env, ~view) } }
`;
    it('takes what the body captured in place of `visit`, and replaces the walker', () => {
        const source = `${type}fn f(k: Int, s: String, t: Two) { let mut n = 0
  for x in t { n = dup(~n) + x * k + String.byteCount(s) }
  for x in t { n = dup(~n) + x }
  n }
f(1, "a", Two.{a: 1, b: 2})`;
        // Each body, then the walker for it. All take the element or the source, `env` and `view`,
        // and those of the first loop also what it uses of `f`. `f` itself takes three.
        expect(taken(source).sort()).toEqual([3, 3, 3, 5, 5]);
    });
    it('is not made where the walker keeps `visit`', () => {
        const source = `type Odd = {v: Int}
impl Odd { fn walkShared(o: Odd, mut ~env, ~view, visit) { let kept = [visit]
   for f in kept { f(o.v, ~env, ~view) } } }
{ let mut n = 0
  for x in Odd.{v: 4} { n = dup(~n) + x }
  n }`;
        expect(taken(source)).toEqual([4]);
    });
});
