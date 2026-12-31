import { parseSource } from '../src/frontend.ts';
import { checkSource, CompileError, runTests } from './backend/checked-source.ts';
import { isHostService } from '../src/host-services.ts';
import { expect, it } from 'bun:test';

import { Checker } from '../src/frontend/check.ts';
import { builtinTypes } from '../src/frontend/builtins.ts';
import { builtinMemberBindings, builtinSourceBindings } from '../src/frontend/builtin-modules.ts';
import { prepareFile } from '../src/frontend/dependencies.ts';
import { analyzeProgram, checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { lowerTypedProgram } from '../src/typed-ir/lower-typed.ts';

import type { File, Linear } from '../src/frontend/ast.ts';

function file(source: string): File {
    const report = parseSource(source);
    expect(report.diagnostics).toEqual([]);
    return report.items.flatMap((item) => (item.kind === 'valid' ? [item.value] : []));
}

{
    it(`qualifies natives and independently instantiates first-class generic members`, () => {
        const source = `try {
            let make = Vector.array
            let mut numbers = make(2, 7)
            let makeWords = Vector.array
            let mut words = makeWords(3, "hello")
            let measure = Vector.size
            let measureWords = Vector.size
            (measure(~numbers), measureWords(~words), Float.fromInt(4), Bool.not(false))
        } catch { _ -> (0, 0, 0.0, false) }`;
        const program = checkSource(source);
        expect(executeTypedProgram(program)).toEqual([2, 3, 4, true]);
        const imports = program.imports.map((entry) => entry.definition);
        expect(new Set(imports).size).toBe(imports.length);
        expect(imports).toContain('native/size');
        expect(imports).toContain('native/array');
        expect(imports.some((id) => /^native\/[A-Z]/.test(id))).toBe(false);
        expect(program.units).toHaveLength(1);
    });

    it(`resolves qualified lens callees, lens results and first-class slice values`, () => {
        const source = `fn part(mut ~v) ~Vector.slice(1, 3, ~v)
        try { let mut v = [:1, 2, 3:]
          { let cut = Vector.slice
            let s = ~cut(0, 1, ~part(~v))
            s[0] = 8
            Vector.swapElements(0, 0, ~s)
            () }
          dup(~v[1]) } catch { _ -> 0 }`;
        expect(executeTypedProgram(checkSource(source))).toBe(8);
    });

    it(`keeps member scopes, lexical bindings, tests and rejects on the common path`, () => {
        const source = `type Local = Int
        impl Local {
            fn size() { 4 }
            fn read() { try { let mut v = Vector.array(size(), 2)
                Vector.size(~v) } catch { _ -> 0 } }
        }
        test "builtin members" { assertEqual(Local.read(), 4) }
        test "local names" { let size = fn (n) { n + 1 }
            assertEqual(size(2), 3) }
        rejects "type-mismatch" { Float.fromInt("wrong") }
        rejects "unknown-member" { Vector.szie }
        rejects "valid builtin use still checks" { Bool.not(false) }
        `;
        const reports = runTests(source);
        expect(reports.slice(0, 4).every((report) => !report.failure)).toBe(true);
        // A valid builtin use must not accidentally satisfy a rejects block.
        expect(reports[4]!.failure?.code).toBe('accepted');
    });

    it(`links transitive and diamond clients without changing builtin type identities`, () => {
        const files = {
            '/app/Base.lm': `type Base = []
            impl Base {
                fn count(v: Vector(Int)) { 1 }
                fn make(n) { Vector.array(n, 7) }
                fn letters(s: String) { String.charList(s) }
                fn optional(n: Int) { Some(n) }
            }
            test "base" { assertEqual(Bool.not(false), true) }
            rejects "type-mismatch" { Float.fromInt("bad") }`,
            '/app/Left.lm': `import Base
            type Left = []
            impl Left { fn make() { Base.make(3) } }`,
            '/app/Right.lm': `import Base
            type Right = []
            impl Right {
                fn read(mut ~v) { Vector.size(~v) }
                fn letters(s) { Base.letters(s) }
                fn optional(n) { Base.optional(n) }
            }`,
        };
        const source = `import Left
        import Right
        fn letters(xs: List(Char)) { xs }
        fn optional(x: Option(Int)) { x }
        try { let mut v = Left.make()
          let _ = letters(Right.letters("abc"))
          let _ = optional(Right.optional(2))
          Right.read(~v) } catch { _ -> 0 }`;
        const host = new MemoryModuleHost(files);
        const root = { id: '/app/main.lm', path: '/app/main.lm', text: source };
        const checked = analyzeProgram(root, { host });
        expect(checked.graph.order).toHaveLength(4);
        expect(executeTypedProgram(checkProgram(root, { host }))).toBe(3);
        for (const iface of checked.interfaces.values()) {
            expect(
                [...iface.checked.values.keys()].some((name) => name.startsWith('Vector.')),
            ).toBe(false);
            expect(
                [...iface.checked.types.keys()].some((name) =>
                    ['Vector', 'List', 'Option'].includes(name),
                ),
            ).toBe(false);
        }
        const reports = runTests(source, { host, source: root, dependencies: true });
        expect(reports).toHaveLength(2);
        expect(reports.every((report) => !report.failure)).toBe(true);
    });
}

it('uses builtin members without a loader and never loads a synthetic builtin file', () => {
    expect(executeTypedProgram(checkSource('Bool.not(false)'))).toBe(true);
    let loads = 0;
    const program = checkSource('Float.fromInt(2)', {
        host: {
            load() {
                loads++;
                throw Error('unexpected loader invocation');
            },
        },
    });
    expect(executeTypedProgram(program)).toBe(2);
    expect(loads).toBe(0);
});

it('installs source aliases separately from native contracts and local dependency groups', () => {
    const source = 'fn count(mut ~v) { Vector.size(~v) }';
    const prepared = prepareFile(file(source));
    expect(prepared.functionGroups.flat().map((node) => node.name)).toEqual(['count']);
    expect([...prepared.names.members]).toEqual([]);
    const bindings = builtinSourceBindings();
    expect(bindings.get('Vector.size')!.definition).toBe('native/size');
    expect(builtinTypes().has('Vector.size')).toBe(false);
    expect(builtinTypes().has('size')).toBe(true);
    const checker = new Checker();
    expect(checker.checkedInterface.values.size).toBe(0);
    expect(checker.checkedInterface.types.size).toBe(0);
    expect(new Set(checker.imports.map((entry) => entry.definition)).size).toBe(
        checker.imports.length,
    );
    expect(executeTypedProgram(checkSource('Bool.not(false)'))).toBe(true);
    // The lowered call imports the existing native spelling, not the qualified name.
    const lowered = JSON.stringify(checkSource('Bool.not(false)').units.at(-1)!.entry);
    expect(lowered).toContain('"native/not"');
    expect(lowered).not.toContain('Bool.not');
});

it('preserves explicit custom environments without inventing targets from qualified names', () => {
    const scheme = builtinTypes().get('not')!;
    const checker = new Checker(new Map([['Custom.not', scheme]]));
    expect([...checker.definitions.keys()]).toEqual(['Custom.not']);
    expect(checker.imports.map((entry) => entry.definition)).toContain('native/Custom.not');
    expect(checker.imports.some((entry) => entry.definition === 'native/not')).toBe(false);
    expect(new Checker(new Map()).definitions.size).toBe(0);
    // Only `Checker` takes a custom environment, so this case checks its one expression with it
    // directly. Production checking has no environment argument to test.
    const custom = new Checker(
        new Map([...builtinTypes()].filter(([name]) => !isHostService(name))),
    );
    const checked = custom.check(file('not false')[0] as Linear);
    expect(
        executeTypedProgram(
            lowerTypedProgram(
                [checked.elaboration],
                custom.imports,
                undefined,
                custom.platformSelection?.authority,
            ),
        ),
    ).toBe(true);
});

for (const [source, code] of [
    ['Vector.szie', 'unknown-member'],
    ['List.size', 'unknown-member'],
    ['Option.size', 'unknown-member'],
    ['impl Vector { fn extra() { 1 } }', 'impl-without-type'],
    ['impl List { fn extra() { 1 } }', 'impl-without-type'],
    ['impl Set { fn extra() { 1 } }', 'impl-without-type'],
    ['alias A = Vector(Int)\nimpl A { fn extra() { 1 } }', 'impl-alias'],
    ['type Vector = Int', 'duplicate-type'],
    ['type List = Int', 'duplicate-type'],
    ['type Map = Int', 'duplicate-type'],
] as const) {
    it(`refuses builtin scope violation: ${source}`, () => {
        for (const moduleAware of [false, true]) {
            try {
                checkSource(source, moduleAware ? { host: new MemoryModuleHost({}) } : {});
                throw Error('accepted');
            } catch (error) {
                expect(error).toBeInstanceOf(CompileError);
                expect((error as CompileError).code).toBe(code);
                expect((error as CompileError).render()).not.toContain('native/');
                if (source === 'Vector.szie')
                    expect((error as CompileError).render()).toContain('Vector.size');
            }
        }
    });
}

it('reserves builtin and prelude type names against import aliases', () => {
    for (const name of ['Vector', 'List', 'Option', 'Map', 'Set']) {
        expect(() =>
            checkSource(`import Local as ${name}`, {
                host: new MemoryModuleHost({ '/app/Local.lm': 'type Local = Int' }),
                source: { id: '/app/main.lm', path: '/app/main.lm' },
            }),
        ).toThrow('conflicts with another file binding');
    }
});

{
    it(`every agreed member reference lowers to its original native target`, () => {
        for (const [name, { definition }] of builtinMemberBindings()) {
            const program = checkSource(name);
            expect(program.units).toHaveLength(1);
            const unit = program.units[0]!;
            expect(unit.functions).toHaveLength(0);
            expect(unit.bindings.find((binding) => binding.name === name)?.definition).toBe(
                definition,
            );
            expect(JSON.stringify(unit.entry)).toContain(`"definition":"${definition}"`);
        }
        expect(executeTypedProgram(checkSource('{ let negate = Bool.not\n negate(false) }'))).toBe(
            true,
        );
    });
}
