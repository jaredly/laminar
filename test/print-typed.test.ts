import { expect, it } from 'bun:test';
import { checkSource } from './backend/checked-source.ts';
import { printTypedProgram } from '../src/typed-ir/print-typed.ts';
import { backendCorpus } from './backend/corpus.ts';
import { elaborateSource } from './backend/typed-program.ts';
import { Checker } from '../src/frontend/check.ts';
import { lowerTypedProgram } from '../src/typed-ir/lower-typed.ts';

it('prints generic functions, lens parameters and cleanup as readable typed IR', () => {
    const program = checkSource('fn bump(mut ~x) {x := dup(~x) + 1}\n{let mut x = 1\nbump(~x)\nx}');
    const before = JSON.stringify(program);
    expect(printTypedProgram(program)).toMatchSnapshot();
    expect(JSON.stringify(program)).toBe(before);
});

for (const sample of backendCorpus) {
    it(`prints typed IR for ${sample.name}`, () => {
        const checker = new Checker();
        const program = lowerTypedProgram(
            elaborateSource(sample.source, checker),
            checker.imports,
            undefined,
            checker.platformSelection?.authority,
        );
        const printed = printTypedProgram(program);
        expect(printed).toStartWith('typed-ir 1');
        expect(printed).not.toContain('[object Object]');
        expect(printed).not.toContain('undefined');
    });
}
