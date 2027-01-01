import { executionEnabled } from '../backend/backends.ts';
import { expect, it } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';

// NaN, the infinities and negative zero are spelled as calls into `math`, which Go refuses to
// import unused.
const emit = (source: string) =>
    compileSource(checkedEntry(source), { target: goTarget('test') }).code;
const execute = executionEnabled('go') ? it : it.skip;

const cases = [
    ['shown and discarded', '{let mut _ = "${-0.0}"\n 1}', false, ''],
    ['discarded arithmetic', '{let mut _ = -0.0 + 1.0\n 1}', false, ''],
    ['shown', '{print("${-0.0}")\n 1}', true, '0\n'],
    ['sign kept', '{print("${1.0 / -0.0}")\n 1}', true, '-Infinity\n'],
    ['folded arithmetic', '{print("${1.0 / (-0.0 + -0.0)}")\n 1}', true, '-Infinity\n'],
] as const;

for (const [name, source, math, output] of cases) {
    it(`imports math only when used: ${name}`, () => {
        expect(emit(source).includes('"math"')).toBe(math);
    });
    execute(
        `builds a float constant: ${name}`,
        async () => {
            expect(await buildAndRunGo(emit(source), { output })).toEqual([returned(1)]);
        },
        60000,
    );
}
