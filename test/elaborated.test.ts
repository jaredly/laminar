import { expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { FlatItem, Linear } from '../src/frontend/ast.ts';
import { Checker } from '../src/frontend/check.ts';
import type { Elaboration, SemanticType } from '../src/frontend/elaborated.ts';
import { backendCorpus } from './backend/corpus.ts';
import { elaborateSource } from './backend/typed-program.ts';
import { BackendDiagnostic, targetConfig, targetKey } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { lowerTypedProgram } from '../src/typed-ir/lower-typed.ts';
import { verifyElaboration } from '../src/frontend/verify-elaboration.ts';

function parse(source: string): FlatItem[] {
    return readLines(source).nodes.map((node) => {
        const result = grammar.parse<FlatItem>('FileItem', node);
        if (result.type === 'failure') throw new Error(`Invalid test source: ${source}`);
        return result.value;
    });
}
function elaborate(source: string, unit = 'test'): { checker: Checker; results: Elaboration[] } {
    const checker = new Checker(undefined, unit);
    return { checker, results: elaborateSource(source, checker) };
}
const named = (e: Elaboration, name: string) =>
    e.bindings.filter((b) => b.name === name && b.kind !== 'global');
const number: SemanticType = { tag: 'con', name: 'Int', args: [] };
const unit: SemanticType = { tag: 'tuple', items: [] };

it('indexes a frozen checked source and preserves its IDs across serialization', () => {
    const ast = parse('{let mut x = 1\n x}')[0] as Linear;
    const checker = new Checker();
    const checked = checker.check(ast);
    expect(Object.isFrozen(checked.ast)).toBe(true);
    expect(checked.types.get(checked.ast)).toBeDefined();
    expect((checked.ast as Linear & { nodeId: string }).nodeId).toBe(checked.elaboration.root);
    const copy = JSON.parse(JSON.stringify(checked.elaboration)) as Elaboration;
    expect(copy.nodes.map((n) => n.id)).toEqual(checked.elaboration.nodes.map((n) => n.id));
    expect(checked.elaboration.source).not.toBe(ast);
    expect(() => checked.elaboration.nodes.push({ id: 'bad', kind: 'id' })).toThrow();
    expect(() => checked.elaboration.signature.quantified.push('bad')).toThrow();
});

it('keeps shadowed declarations distinct, even when their locations are identical', () => {
    const source = '{let mut x = 1\n {let mut x = true\n x}\n x}';
    const ast = parse(source)[0] as Linear;
    const eraseLocations = (n: unknown): void => {
        if (!n || typeof n !== 'object') return;
        if ('loc' in n) (n as { loc: number }).loc = 0;
        Object.values(n).forEach(eraseLocations);
    };
    eraseLocations(ast);
    const e = new Checker().check(ast).elaboration;
    const declarations = named(e, 'x');
    expect(declarations).toHaveLength(2);
    expect(new Set(declarations.map((b) => b.id)).size).toBe(2);
    expect(new Set(declarations.map((b) => b.place)).size).toBe(2);
    expect(e.uses.filter((u) => declarations.some((b) => b.id === u.binding))).toHaveLength(2);
});

it('retains concrete instantiation arguments keyed to the defining scheme', () => {
    const [definition, call] = elaborate('fn id(mut x) x\n(id(1), id(true))').results;
    expect(definition.signature.quantified).toEqual([`${definition.id}/q0`]);
    const uses = call.instantiations.filter((i) => i.definition === definition.id);
    expect(uses).toHaveLength(2);
    expect(uses.map((i) => i.arguments[0].parameter)).toEqual([
        definition.signature.quantified[0],
        definition.signature.quantified[0],
    ]);
    expect(uses.map((i) => i.arguments[0].type)).toEqual([
        number,
        { tag: 'con', name: 'Bool', args: [] },
    ]);
});

it('records identity type arguments for monomorphic self-recursion inside a generic body', () => {
    const e = elaborate('fn loop(mut x) loop(x)').results[0];
    const call = e.instantiations.find((i) => i.definition === e.id)!;
    expect(call.arguments.map((a) => a.parameter)).toEqual(e.signature.quantified);
    expect(call.arguments.map((a) => a.type)).toEqual(
        e.signature.quantified.map((id) => ({ tag: 'variable', id, rigid: false })),
    );
});

it('aligns annotated contracts with body types without leaking skolem variables', () => {
    for (const signature of ['(mut a) ={![]}> mut a', '(mut Int) ={![]}> mut Int']) {
        const e = elaborate(`id :: ${signature}\nfn id(mut x) x`).results[0];
        expect(e.signature.bodyType).toEqual(e.signature.type);
        // The signature reaches the body first, so a type it states is no variable there.
        expect(e.signature.bodyVariables).toHaveLength(signature.includes('Int') ? 0 : 1);
        expect(e.signature.unresolved).toEqual([]);
        expect(JSON.stringify(e)).not.toContain('"rigid":true');
        const parameter = named(e, 'x')[0];
        expect(parameter.initialType).toEqual(
            signature.includes('Int')
                ? number
                : { tag: 'variable', id: `${e.id}/q0`, rigid: false },
        );
    }
});

it('records immutable move/write states and distinguishes empty storage from unit', () => {
    const e = elaborate('{let mut x = ()\n x\n x = 2\n x}').results[0];
    const x = named(e, 'x')[0];
    const events = e.transitions.filter((t) => t.before.place === x.place);
    // The number that was written is copied by the last read, which changes nothing.
    expect(events.map((t) => t.kind)).toEqual(['move', 'write']);
    expect(events[0].before).toMatchObject({ type: unit, empty: [] });
    expect(events[0].after).toMatchObject({ type: unit, empty: [[]] });
    expect(events[1].before.empty).toEqual([[]]);
    expect(events[1].after).toMatchObject({ type: number, empty: [] });
    expect(Object.isFrozen(events[0].before.empty)).toBe(true);
    // The initial declaration type was not overwritten by later storage mutations.
    expect(x.initialType).toEqual(unit);
});

it('retains alias paths, exclusive borrow scopes, and capture moves', () => {
    const e = elaborate(`{let mut x = (1, 2)
        {let (a, b) = ~x
            let mut f = fn (()) a
            a = true
            f(())
        }
        x}`).results[0];
    const a = named(e, 'a')[0],
        b = named(e, 'b')[0],
        x = named(e, 'x')[0];
    expect(a.place).toBe(x.place);
    expect(b.place).toBe(x.place);
    expect(a.path).toEqual([0]);
    expect(b.path).toEqual([1]);
    expect(a.borrow).toBe(e.borrows[0].id);
    expect(b.borrow).toBe(e.borrows[0].id);
    expect(a.initialType).toEqual(number);
    const capture = e.captures.find((c) => c.from === a.id)!;
    expect(capture.type).toEqual(number);
    expect(e.bindings.find((v) => v.id === capture.to)?.kind).toBe('capture');
    expect(e.transitions.find((t) => t.kind === 'borrow-open')?.after.borrows).toHaveLength(1);
    expect(e.transitions.find((t) => t.kind === 'borrow-close')?.after.borrows).toEqual([]);
});

it('retains separate branch states and event spans before joining availability', () => {
    const e = elaborate('{let mut x = [1]\n match true {true -> {x\n ()}; false -> ()}\n ()}')
        .results[0];
    const x = named(e, 'x')[0],
        branch = e.branches[0];
    expect(branch.input.find((s) => s.place === x.place)?.empty).toEqual([]);
    expect(branch.arms.map((a) => a.output.find((s) => s.place === x.place)?.empty)).toEqual([
        [[]],
        [],
    ]);
    expect(branch.output.find((s) => s.place === x.place)?.empty).toEqual([[]]);
    expect(branch.arms[0].transitions[1] - branch.arms[0].transitions[0]).toBe(1);
});

it('namespaces generic variables across definitions and reports internal unresolved variables', () => {
    const [one, two] = elaborate('fn one(mut x) x\nfn two(mut x) x').results;
    expect(one.signature.quantified[0]).not.toBe(two.signature.quantified[0]);
    const e = elaborate('{let mut unused = []\n ()}').results[0];
    expect(e.signature.quantified).toEqual([]);
    expect(e.signature.unresolved.length).toBeGreaterThan(0);
});

it('produces deterministic metadata for the same compilation unit', () => {
    const source = 'fn id(mut x) x\n{let mut x = 1\n id(x)}';
    expect(elaborate(source).results).toEqual(elaborate(source).results);
});

it('validates serialized metadata and rejects broken cross-references and transition regions', () => {
    const e = elaborate('{let mut x = [1]\n x}').results[0];
    const copy = JSON.parse(JSON.stringify(e)) as Elaboration;
    expect(() => verifyElaboration(copy)).not.toThrow();
    copy.uses[0].binding = 'missing';
    expect(() => verifyElaboration(copy)).toThrow(BackendDiagnostic);
    const damaged = structuredClone(e);
    damaged.transitions[0].after.place = 'other/place';
    expect(() => verifyElaboration(damaged)).toThrow(BackendDiagnostic);
});

it('retains persistent alias endpoints and excludes uncaptured outer storage from function entries', () => {
    const e = elaborate(
        '{let mut x = 1\n let mut untouched = true\n let y = ~x\n let mut f = fn (()) y\n y = 2\n f(())}',
    ).results[0];
    const ownerUse = e.uses.find(
        (u) => u.mode === 'lens' && e.bindings.find((b) => b.id === u.binding)?.name === 'x',
    )!;
    expect(e.nodes.find((n) => n.id === ownerUse.node)?.type).toMatchObject({
        tag: 'flow',
        read: number,
        write: number,
    });
    const untouched = named(e, 'untouched')[0];
    expect(e.functions[0].entry.some((s) => s.place === untouched.place)).toBe(false);
    const capture = e.captures[0],
        capturedPlace = e.bindings.find((b) => b.id === capture.to)!.place;
    expect(e.functions[0].entry.some((s) => s.place === capturedPlace)).toBe(true);
    expect(e.functions[0].transitions[0]).toBeGreaterThan(0); // Capture move precedes body execution.
});

for (const sample of backendCorpus)
    it(`acceptance metadata: ${sample.name} (phase ${sample.phase})`, () => {
        const { results } = elaborate(sample.source, `corpus/${sample.name}`);
        expect(results.length).toBeGreaterThan(0);
        for (const e of results) {
            expect(e.nodes.find((n) => n.id === e.root)?.type).toBeDefined();
            const ids = new Set(e.bindings.map((b) => b.id));
            expect(e.uses.every((u) => ids.has(u.binding))).toBe(true);
            expect(e.uses.every((u) => e.nodes.some((n) => n.id === u.node))).toBe(true);
        }
    });

for (const sample of backendCorpus)
    it(`acceptance reference result: ${sample.name}`, () => {
        const { checker, results } = elaborate(sample.source, `corpus/${sample.name}`);
        expect(
            executeTypedProgram(
                lowerTypedProgram(
                    results,
                    checker.imports,
                    undefined,
                    checker.platformSelection?.authority,
                ),
            ) as unknown,
        ).toEqual(sample.expected);
    });

it('keys concrete caches by explicit target data rather than the build host', () => {
    const wasm = cTestTarget('test-version');
    const native = targetConfig({
        ...wasm,
        triple: 'aarch64-apple-darwin',
        pointerBits: 64,
        runtime: 'native',
        toolchain: { compiler: 'clang', version: 'test-version' },
    });
    expect(targetKey(wasm)).not.toBe(targetKey(native));
    expect(targetKey({ ...wasm, features: ['b', 'a', 'b'] })).toBe(
        targetKey({ ...wasm, features: ['a', 'b'] }),
    );
    expect(() => targetConfig({ ...wasm, pointerBits: 16 as 32 })).toThrow(BackendDiagnostic);
    expect(() =>
        targetConfig({ ...native, toolchain: { ...native.toolchain, version: '' } }),
    ).toThrow(BackendDiagnostic);
    expect(Object.isFrozen(wasm.toolchain)).toBe(true);
});

it('retains a wildcard lens parameter place even when no name is declared', () => {
    const e = elaborate('fn ignore(mut ~_) ()').results[0];
    expect(e.functions[0].parameters).toEqual([[]]);
    expect(e.functions[0].parameterPlaces[0]).toHaveLength(1);
    expect(e.functions[0].entry[0].place).toBe(e.functions[0].parameterPlaces[0][0]);
});

it('rejects serialized aliases with missing or unrelated owner protection', () => {
    const source = '{let mut pair = (1, 2)\n let (a, b) = ~pair\n a := true\n ()}';
    const original = elaborate(source).results[0];
    expect(() => verifyElaboration(JSON.parse(JSON.stringify(original)))).not.toThrow();
    for (const damage of [
        (e: Elaboration) => {
            named(e, 'a')[0].borrow = undefined;
        },
        (e: Elaboration) => {
            named(e, 'a')[0].place = `${e.id}/p999`;
        },
        (e: Elaboration) => {
            e.borrows[0].path = [1];
        },
        (e: Elaboration) => {
            e.borrows[0].place = `${e.id}/p999`;
        },
    ]) {
        const e = structuredClone(original);
        damage(e);
        expect(() => verifyElaboration(e)).toThrow(BackendDiagnostic);
    }
});
