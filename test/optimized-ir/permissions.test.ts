import { expect, test } from 'bun:test';
import { checkSource } from '../backend/checked-source.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { printOptimizedProgram } from '@/src/optimized-ir/print.ts';
import { verifyOptimizedProgram } from '@/src/optimized-ir/verify.ts';
import { graphNodes, walkProgram } from '@/src/optimized-ir/walk.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import type { Instruction, TypedProgram } from '@/src/typed-ir/typed-ir.ts';
import { differential } from './observations.ts';
import { expectRun, selectedBackends } from '../backend/backends.ts';
import { witnesses } from './fixtures.ts';
import { rootDefinition } from '../root-identity.ts';

const instructions = (body: TypedProgram) => {
    const found: Instruction[] = [];
    walkProgram(body, (i) => found.push(i));
    return found;
};
const prepared = (source: string) => prepareProgram(checkSource(source));

test('literal boolean cases simplify without evaluating operations or losing chosen cleanup', () => {
    for (const source of [
        'if true then 2 else 3',
        'if false then 2 else {try {print("chosen")} catch {IoError(_) -> ()}\n4}',
        'if true then {let mut x = 4\nx} else 3',
    ]) {
        const original = checkSource(source);
        const optimized = prepareProgram(original);
        expect(instructions(original).some((i) => i.op === 'case')).toBe(true);
        expect(
            instructions(optimized.body).filter(
                (i) => i.op === 'case' && i.cases.every((c) => c.pattern.kind === 'literal'),
            ),
        ).toHaveLength(0);
        expect(differential(original, () => optimized.body).after).toEqual(
            differential(original, () => original).before,
        );
        expect(
            instructions(prepareProgram(original, { optimize: false }).body).some(
                (i) => i.op === 'case',
            ),
        ).toBe(true);
    }
});

test('identity widening aliases and dead scalar constants disappear, keeping source metadata', () => {
    const original = structuredClone(checkSource('{123\nBool.not}'));
    const entry = original.units[0]!.entry;
    const enclosing = entry.instructions.find((i) => i.op === 'scope');
    if (!enclosing || enclosing.op !== 'scope') throw new Error('Expected a scope');
    const block = enclosing.body;
    const global = block.instructions.find((i) => i.op === 'global')!;
    if (!('out' in global)) throw new Error('Expected a function value');
    block.instructions.push({
        op: 'widen',
        origin: global.origin,
        out: { id: 'alias', type: global.out.type },
        value: global.out.id,
    });
    block.result = 'alias';
    verifyTypedProgram(original);
    const optimized = prepareProgram(original);
    expect(
        instructions(optimized.body).filter(
            (i) => i.op === 'constant' || i.op === 'widen' || i.op === 'bind',
        ),
    ).toHaveLength(0);
    expect(optimized.body.units[0]!.origins).toEqual(original.units[0]!.origins);
    expect(instructions(original).some((i) => i.op === 'widen')).toBe(true);
});

test('unused traps, checked throws, scalar diagnostic reads and cleanup remain executable', () => {
    for (const source of [
        '{1 + 2\n4}',
        'try {1 / 0\n4} catch {DivisionByZero -> 8}',
        '{let mut x = 3\n!x\nx}',
        '{let f = ~{lens v <- 4\ntry {print("restore")} catch {IoError(_) -> ()}\nv}\n!f}',
    ]) {
        const original = checkSource(source);
        const compared = differential(original, (p) => prepareProgram(p).body);
        expect(compared.after).toEqual(compared.before);
        for (const ints of ['default', 'exact'] as const)
            for (const debug of [false, true]) {
                const run = (optimize: boolean) => {
                    const effects: string[] = [];
                    const result = compileTsJavaScript(original, {
                        ints,
                        debug,
                        optimization: { optimize },
                    }).program.main({ stdout: (s: string) => effects.push(s) });
                    return { result, effects };
                };
                expect(run(true)).toEqual(run(false));
            }
    }
});

test('terminal move permissions are path sensitive, release only, and retain semantic invalidation', () => {
    const source = 'fn choose(mut b,mut x) {if b then x else x}\nchoose(true,4)';
    const optimized = prepared(source);
    const storage = optimized.facts.storage.find((s) => s.releaseTerminalMoves.length === 3)!;
    expect(storage).toBeDefined();
    expect(
        storage.releaseTerminalMoves.every((i) => instructions(optimized.body).includes(i)),
    ).toBe(true);
    expect(storage.debugCells.length).toBeGreaterThan(0);
    const release = lowerTs(checkSource(source)).code;
    expect(release).not.toContain('=EMPTY');
    expect(lowerTs(checkSource(source), { debug: true }).code).toContain('=EMPTY');
    expect(compileTsJavaScript(checkSource(source)).program.main()).toBe(4);
    // The fib read/read/move chain has more than one observation, but no later
    // normal or checked observation of the consumed local.
    const fib = prepared(witnesses[0]!.source);
    expect(
        fib.facts.storage.some((s) =>
            s.releaseTerminalMoves.some((i) => i.slot.place.includes(`${rootDefinition('fib')}/`)),
        ),
    ).toBe(true);
});

test('aliases, projections, incoming restoration and captures block terminal permissions', () => {
    for (const source of [
        '{let mut x = {a:3,b:4}\n(x.a,x.b)}',
        '{let mut x = 4\n{let f = ~x\nf := 5}\nx}',
        'fn inc(mut ~x) {x := x + 1}\n{let mut x = 3\ninc(~x)\nx}',
        '{let mut x = 3\nlet f = fn () x\nx := 9\n(f(),x)}',
    ]) {
        const optimized = prepared(source);
        const addressed = new Set(
            instructions(optimized.body).flatMap((i) => (i.op === 'acquire' ? [i.slot.place] : [])),
        );
        for (const storage of optimized.facts.storage) {
            const fn = optimized.body.units
                .flatMap((u) => u.functions)
                .find((f) => f.body === storage.root);
            for (const move of storage.releaseTerminalMoves) {
                expect(move.slot.path).toHaveLength(0);
                if (addressed.has(move.slot.place))
                    expect(
                        storage.releaseTypedPlaces.some((p) => p.place === move.slot.place),
                    ).toBe(true);
                expect(storage.debugCells).toContain(move.slot.place);
                expect(fn?.captures.some((c) => c.place === move.slot.place) ?? false).toBe(false);
                expect(fn?.parameters.some((p) => p.lensPlace === move.slot.place) ?? false).toBe(
                    false,
                );
            }
        }
        const compared = differential(checkSource(source), () => optimized.body);
        expect(compared.after).toEqual(compared.before);
    }
});

test('call preparation and normal/checked completion keep reverse argument and source aggregate order', () => {
    const source = 'fn both(mut ~a,mut ~b) {(!a,!b)}\nboth(~{lens v <- 1\nv},~{lens v <- 2\nv})';
    const optimized = prepared(source);
    const scopes = optimized.facts.instructions.filter((f) => f.instruction.op === 'aslens');
    const call = optimized.facts.instructions.find(
        (f) => f.call && Array.isArray(f.call.normal) && f.call.normal.length === 2,
    )!.call!;
    expect(call.normal).toEqual(
        [...scopes].reverse().flatMap((f) => (Array.isArray(f.completion) ? f.completion : [])),
    );
    expect(call.checkedThrow.arguments).toEqual(call.normal);
    expect(call.trap).toBe('bypass-cleanup');
    expect(call.debug).toContain('restoration');
    const scalar = prepared('1 + 2').facts.instructions.find((f) => f.call)!.call!;
    expect(scalar.materialization).toEqual(['scalar-identity', 'scalar-identity']);
    expect(scalar.normal).toBe('empty');
});

test('returned and incoming lenses stay conservative and checked unwind lists stay identity bound', () => {
    const returned = prepared(
        'fn first(mut ~x) ~{let (a,b) = ~x\na}\n{let mut x = (1,2)\nfirst(~x) := 9\nx}',
    );
    expect(
        returned.facts.instructions.some(
            (f) => f.call?.returnedLens === 'deferred' && f.call.normal === 'unknown',
        ),
    ).toBe(true);
    const checked = prepared(
        '{let mut x = 4\ntry {{let y = ~x\ny := 5\n1 / 0}} catch {DivisionByZero -> x}}',
    );
    expect(checked.facts.instructions.some((f) => f.call?.checkedThrow.unwind.length)).toBe(true);
    const incoming = prepared('fn read(mut ~x) {dup(~x)}\nread(~{lens v <- 4\nv})');
    const fn = incoming.body.units
        .flatMap((u) => u.functions)
        .find((f) => f.parameters.some((p) => p.lensPlace))!;
    expect(
        incoming.facts.storage.find((s) => s.root === fn.body)!.releaseTerminalMoves,
    ).toHaveLength(0);
    const stale = {
        ...checked,
        facts: {
            ...checked.facts,
            storage: checked.facts.storage.map((s) => ({ ...s, releaseCells: ['foreign'] })),
        },
    };
    graphNodes(stale).reverse().forEach(Object.freeze);
    expect(() => verifyOptimizedProgram(stale)).toThrow('storage permissions');
});

test('generic simplification executes through every selected backend', async () => {
    for (const backend of selectedBackends())
        for (const [source, expected] of [
            ['if true then 2 else 3', 2],
            ['{123\n4}', 4],
            ['fn choose(mut b,mut x) {if b then x else x}\nchoose(false,4)', 4],
            ['try {1 / 0} catch {DivisionByZero -> 8}', 8],
        ] as const)
            await expectRun(backend, source, { expected });
}, 180_000);

test('forged scalar materialization and completion permissions are rejected', () => {
    const optimized = prepared('1 + 2');
    const forged = {
        ...optimized,
        facts: {
            ...optimized.facts,
            instructions: optimized.facts.instructions.map((fact) =>
                fact.call
                    ? {
                          ...fact,
                          call: { ...fact.call, normal: 'unknown' as const },
                      }
                    : fact,
            ),
        },
    };
    graphNodes(forged).reverse().forEach(Object.freeze);
    expect(() => verifyOptimizedProgram(forged)).toThrow('instruction facts');
});

test('lens-valued and divergent cases retain their proof structure', () => {
    for (const source of [
        '{let mut x = 1\nlet mut y = 2\nlet f = ~{match true {true -> x; false -> y}}\n!f}',
        'try {if true then throw Boom(2) else 1} catch {Boom(n) -> n}',
    ]) {
        const original = checkSource(source);
        const optimized = prepareProgram(original);
        expect(
            instructions(optimized.body).some(
                (i) =>
                    i.op === 'case' &&
                    i.cases.some((c) => c.pattern.kind === 'literal' && c.pattern.value === true),
            ),
        ).toBe(true);
        const compared = differential(original, () => optimized.body);
        expect(compared.after).toEqual(compared.before);
    }
    const higherOrder = prepared('fn invoke(mut f,mut x) {f(x)}\ninvoke(Bool.not,true)');
    expect(
        higherOrder.facts.instructions.some((f) => f.call?.materialization.includes('unknown')),
    ).toBe(true);
});

test('dead-value and branch cleanup preserve integer-realization diagnostics', () => {
    for (const source of ['{9007199254740992\n4}', 'if true then 4 else 9007199254740992']) {
        const original = checkSource(source);
        for (const optimize of [false, true]) {
            expect(() => lowerTs(original, { optimization: { optimize } })).toThrow('safe range');
            expect(
                compileTsJavaScript(original, {
                    ints: 'exact',
                    optimization: { optimize },
                }).program.main(),
            ).toBe(4n);
        }
    }
});

test('alias cleanup exposes canonical natives in the same pass and stays stable', () => {
    const original = structuredClone(checkSource('Bool.not(true)'));
    const block = original.units[0]!.entry;
    const call = block.instructions.find((i) => i.op === 'call');
    const global = block.instructions.find((i) => i.op === 'global');
    if (call?.op !== 'call' || global?.op !== 'global') throw new Error('Expected native call');
    block.instructions.splice(block.instructions.indexOf(call), 0, {
        op: 'widen',
        origin: global.origin,
        value: global.out.id,
        out: { id: 'native-alias', type: global.out.type },
    });
    call.callee = 'native-alias';
    verifyTypedProgram(original);
    const optimized = prepareProgram(original);
    expect(instructions(optimized.body).map((i) => i.op)).toEqual(['constant', 'native']);
    expect(printOptimizedProgram(prepareProgram(optimized.body))).toBe(
        printOptimizedProgram(optimized),
    );
    const compared = differential(original, () => optimized.body);
    expect(compared.after).toEqual(compared.before);
});
