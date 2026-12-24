// `UnitNames` records the first expansion of a file, which is what `rejects` blocks and reports use.
import { describe, expect, it } from 'bun:test';
import { isElaboration, type Elaboration } from '../src/frontend/elaborated.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';
import { expandImpls } from '../src/frontend/impls.ts';
import { TypeDiagnostic } from '../src/frontend/types.ts';
import { UnitNames } from '../src/module-check/names.ts';
import { analyzeProgram } from './module-check.ts';
import { unitItems } from './unit-items.ts';

const sourceId = '/app/main.lm';
const own = (...path: string[]) => declarationIdentity(sourceId, path);
const dep = declarationIdentity('/app/Dep.lm', ['Dep']);
const unitNames = (defer = false) =>
    new UnitNames({ sourceId, values: new Map(), types: new Map([['Dep', dep]]) }, defer);
const expand = (text: string) => expandImpls(unitItems(text).items);

describe('UnitNames', () => {
    it('records the first expansion, and rewrites a later one without recording it', () => {
        const names = unitNames();
        const file = 'type T := Dep\nimpl T { fn get() { 1 } }\nfn f() { 1 }\n';
        const first = expand(file);
        const rewritten = names.transform(first);
        const written = names.written!;
        expect(written.names).toBe(first.names);
        expect(written.items).toBe(rewritten.items);
        const { scope } = names.rejection();
        const seen = structuredClone(scope);

        const later = names.transform(expand(`${file}fn signatureOf() { f() }\n`));
        expect([...later.names.values.keys()]).toEqual([own('f'), own('signatureOf')]);

        expect(names.written).toBe(written);
        expect(names.rejection().scope).toEqual(seen);
        expect([...seen.types]).toEqual([
            ['Dep', dep],
            ['T', own('T')],
        ]);
        expect([...seen.values]).toEqual([
            ['f', own('f')],
            ['T.get', own('T', 'get')],
        ]);
        expect([...seen.methods!]).toEqual([['T.get', own('T', 'get')]]);
    });

    it('has nothing to give before the file is expanded', () => {
        const names = unitNames();
        expect(names.written).toBeUndefined();
        expect(() => names.rejection()).toThrow('only once its file is expanded');
    });

    it('records the names of a file whose collision with a built-in is thrown', () => {
        const names = unitNames();
        let error: unknown;
        try {
            names.transform(expand('fn fst(x) { x }\nfn f() { 1 }\ntype Int := Bool\n'));
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(TypeDiagnostic);
        // Types come first, whatever the order of the source.
        expect((error as TypeDiagnostic).code).toBe('duplicate-type');
        expect([...names.written!.names.values.keys()]).toEqual(['fst', 'f']);
    });

    it('refuses a built-in name in a file, and keeps it plain in a rejects block', () => {
        const names = unitNames(true);
        const text = 'fn fst(x) { x }\nfn f() { 1 }\n';
        const file = names.transform(expand(text));
        expect(file.errors.map((e) => [e.error.code, e.lost.values])).toEqual([
            ['duplicate-definition', [own('fst'), 'fst']],
        ]);
        expect([...file.names.values.keys()]).toEqual([own('fst'), own('f')]);
        const block = names.rejection().transform(expand(text));
        expect(block.errors).toEqual([]);
        expect([...block.names.values.keys()]).toEqual(['fst', own('f')]);
    });
});

describe('display names of definitions that tests share', () => {
    // One function, then `count` tests that each call it. Each test's elaborations start with the
    // function, so it is named once for the file, and every test holds that one copy.
    const program = (count: number) => {
        const tests = Array.from(
            { length: count },
            (_, i) => `test "t${i}" {\n    let y = h(${i})\n    ()\n}\n`,
        ).join('');
        return analyzeProgram({
            id: '/app/main.lm',
            path: '/app/main.lm',
            text: `fn h(x) { x + 1 }\n${tests}`,
        });
    };
    /** The definitions each test runs with, in order: the function, then the test's own. */
    const testsOf = (count: number): Elaboration[][] => {
        const checked = program(count);
        expect(checked.diagnostics).toEqual([]);
        return checked.analyses.get(checked.graph.root)!.tests.map((test) => {
            if (!('elaborations' in test)) throw Error('Unexpected rejects block');
            return test.elaborations.map((definition) => {
                if (!isElaboration(definition)) throw Error('Unexpected recovery');
                return definition;
            });
        });
    };

    it('names a shared definition once, for every test that uses it', () => {
        const elaborations = testsOf(4);
        const first = elaborations[0]![0]!;
        expect(elaborations.every((list) => list[0] === first)).toBe(true);
        expect(first.bindings.some((b) => b.displayName === 'h')).toBe(true);
    });

    it('gives a shared definition the same names as a program with one test', () => {
        const shownBy = (elaboration: Elaboration) =>
            elaboration.bindings.map((b) => [b.name, b.displayName]);
        const alone = testsOf(1)[0]![0]!;
        for (const list of testsOf(4)) expect(shownBy(list[0]!)).toEqual(shownBy(alone));
    });
});
