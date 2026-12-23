import { expect, test } from 'bun:test';
import { checkSource, compileLinear, compileSource } from '../backend/checked-source.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { createRuntime, EMPTY } from '@/src/backends/ts/runtime.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { expandNativeProgram } from '@/src/optimized-ir/expand.ts';
import { printOptimizedProgram } from '@/src/optimized-ir/print.ts';
import { verifyOptimizedProgram } from '@/src/optimized-ir/verify.ts';
import { graphNodes, walkProgram } from '@/src/optimized-ir/walk.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import type { Instruction, TypedProgram } from '@/src/typed-ir/typed-ir.ts';
import type { OptimizedProgram } from '@/src/optimized-ir/optimized-ir.ts';
import { goTarget } from '@/src/backend/target.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { expectRun, selectedBackends } from '../backend/backends.ts';
import { differential } from './observations.ts';
import { witnesses } from './fixtures.ts';
import { rootDefinition } from '../root-identity.ts';

const instructions = (body: TypedProgram) => {
    const found: Instruction[] = [];
    walkProgram(body, (i) => found.push(i));
    return found;
};
const reads = (body: TypedProgram) => instructions(body).filter((i) => i.op === 'scalar-read');
const firstRead = (body: TypedProgram) => {
    const i = reads(body)[0];
    if (i?.op !== 'scalar-read') throw new Error('Missing scalar read');
    return i;
};

for (const witness of witnesses.filter((w) => w.name.startsWith('plain'))) {
    test(`${witness.name}: scalar reads replace the entire fib lens graph`, () => {
        const original = checkSource(witness.source);
        const optimized = prepareProgram(original);
        expect(reads(optimized.body)).toHaveLength(2);
        expect(instructions(optimized.body).filter((i) => i.op === 'acquire')).toHaveLength(0);
        expect(reads(prepareProgram(original, { optimize: false }).body)).toHaveLength(0);
        const code = lowerTs(original).code;
        expect(code).not.toContain('rt.scalarRead');
        expect(lowerTs(original, { debug: true }).code).toContain('rt.scalarRead<number>');
        expect(code).not.toContain('rt.project');
        expect(code).not.toContain('rt.borrow');
        expect(code).not.toContain('rt.ref');
        expect(code).not.toContain('rt.copy');
        expect(printOptimizedProgram(prepareProgram(optimized.body))).toBe(
            printOptimizedProgram(optimized),
        );
        const compared = differential(original, (p) => prepareProgram(p).body);
        expect(compared.after).toEqual(compared.before);
    });
}

const cases = [
    [
        'snapshots around mutation and calls',
        '// laminar: dual\nfn inc(~x) {x := x + 1}\n{let mut x = 3\nlet before = dup(~x)\ninc(~x)\nlet middle = dup(~x)\nx := 9\n(before,middle,x)}',
    ],
    ['capture snapshot', '// laminar: dual\n{let mut x = 3\nlet f = fn () x\nx := 9\n(f(),x)}'],
    [
        'branch joins',
        'fn choose(mut b) {let mut x = 3\nif b then !x else {x := 8\n!x}}\n(choose(true),choose(false))',
    ],
    [
        'projected named record',
        '{let mut x = {a:3,b:4}\nlet mut before = !x.a\nx.a := 9\n(before,x)}',
    ],
    ['direct lexical alias', '{let mut x = 4\n{let y = ~x\n!y}}'],
    [
        'loan release on checked throw',
        '{let mut x = 4\ntry {{let y = ~x\nlet mut n = !y\n1 / (n - 4)}} catch {DivisionByZero -> !x}}',
    ],
    ['owned and shared scalar copies', '// laminar: dual\n{let x = 3\n(dup(x),x,x)}'],
    [
        'scoped restoration remains owned',
        '{let mut seen = 0\nlet mut copied = dup(~{lens v <- 1\nseen := v})\n(copied,seen)}',
    ],
    ['computed alias retains owning restoration', '{let f = ~{lens v <- 4\nv}\n!f}'],
    [
        'incoming reborrow preserves restoration',
        'fn read(~x) {dup(~x) + 1}\nread(~{lens v <- 4\ntry {print("end")} catch {IoError(_) -> ()}\nv})',
    ],
    [
        'reads in deferred cleanup',
        '{let mut seen = 0\n{let f = ~{lens v <- 1\nseen := !v\nv}\nf := 8}\nseen}',
    ],
    [
        'returned lens defers completion',
        'fn first(~x) ~{let (a,b) = ~x\na}\n{let mut x = (1,2)\nfirst(~x) := 9\n(!x,x)}',
    ],
] as const;
for (const [name, source] of cases) {
    test(`scalar reads preserve ${name}`, () => {
        const original = checkSource(source);
        const compared = differential(original, (p) => prepareProgram(p).body);
        expect(compared.after).toEqual(compared.before);
        const expanded = expandNativeProgram(compared.transformed);
        verifyTypedProgram(expanded);
        expect(reads(expanded)).toHaveLength(0);
        expect(differential(original, () => expanded).after).toEqual(compared.before);
        for (const ints of ['default', 'exact'] as const)
            for (const debug of [false, true]) {
                const run = (optimize: boolean) => {
                    const effects: string[] = [];
                    const value = compileTsJavaScript(original, {
                        ints,
                        debug,
                        optimization: { optimize },
                    }).program.main({ stdout: (s: string) => effects.push(s) });
                    return { value, effects };
                };
                expect(run(true)).toEqual(run(false));
            }
    });
}

test('only unused direct loans are retired, including unwind releases and metadata', () => {
    const source = cases.find(([name]) => name === 'loan release on checked throw')![1];
    const original = checkSource(source);
    expect(original.units.some((u) => u.loans.length)).toBe(true);
    const optimized = prepareProgram(original);
    expect(optimized.body.units.every((u) => !u.loans.length)).toBe(true);
    expect(instructions(optimized.body).some((i) => i.op === 'borrow')).toBe(false);
    const scoped = prepareProgram(
        checkSource(cases.find(([name]) => name === 'scoped restoration remains owned')![1]),
    );
    expect(instructions(scoped.body).some((i) => i.op === 'aslens')).toBe(true);
    expect(
        instructions(scoped.body).some(
            (i) => i.op === 'native' && i.instance.definition === 'native/dup',
        ),
    ).toBe(true);
});

test('non-scalar, opaque and unconstrained generic copies retain their original semantics', () => {
    for (const source of [
        '{let mut x = (1,2)\n(!x,x)}',
        '{let mut x = [:1,2:]\n(!x,x)}',
        'type opaque Box := Int\n{let mut x = Box.(4)\n(!x,x)}',
        'fn copy(~x) {dup(~x)}\n{let mut x = 4\ncopy(~x)}',
    ]) {
        const original = checkSource(source);
        expect(reads(prepareProgram(original).body)).toHaveLength(0);
        expect(instructions(prepareProgram(original).body).some((i) => i.op === 'copy-read')).toBe(
            true,
        );
        const compared = differential(original, (p) => prepareProgram(p).body);
        expect(compared.after).toEqual(compared.before);
    }
});

test('fullness diagnostics remain in scalar reads and projected snapshots', () => {
    const debug = createRuntime({ debug: true });
    expect(() => debug.scalarRead(EMPTY)).toThrow('empty-place');
    expect(() => debug.scalarRead({ a: EMPTY }, ['a'])).toThrow('empty-place');
    expect(() => debug.scalarRead({}, ['a'])).toThrow('Projection into missing storage');
    expect(debug.scalarRead({ a: 4 }, ['a'])).toBe(4);
    expect(createRuntime().scalarRead(EMPTY)).toBe(EMPTY);
});

test('facts describe reads and ordered scoped obligations, rejecting stale nested identities', () => {
    const optimized = prepareProgram(checkSource(witnesses[0]!.source));
    const fact = optimized.facts.instructions.find((f) => f.instruction.op === 'scalar-read')!;
    expect(fact.effects).toEqual(['mutable-read', 'debug-fullness']);
    expect(fact.completion).toBe('empty');
    expect(fact.escape).toBe('none');
    const scoped = prepareProgram(
        checkSource(cases.find(([name]) => name === 'scoped restoration remains owned')![1]),
    );
    const owner = scoped.facts.instructions.find((f) => f.instruction.op === 'aslens')!;
    expect(Array.isArray(owner.completion)).toBe(true);
    expect(
        scoped.facts.instructions
            .filter((f) => f.instruction.op === 'call')
            .every((f) => f.effects === 'unknown'),
    ).toBe(true);
    const stale = {
        ...scoped,
        facts: {
            ...scoped.facts,
            instructions: scoped.facts.instructions.map((f) =>
                f === owner ? { ...f, completion: structuredClone(f.completion) } : f,
            ),
        },
    } as OptimizedProgram;
    graphNodes(stale).reverse().forEach(Object.freeze);
    expect(() => verifyOptimizedProgram(stale)).toThrow('instruction facts');
});

test('the verifier rejects illegal reads, moved slots and forged copy contracts', () => {
    const original = prepareProgram(checkSource('{let mut x = 4\n!x}')).body;
    for (const damage of [
        (p: TypedProgram) => {
            firstRead(p).out.type = { tag: 'plain', value: { tag: 'tuple', items: [] } };
        },
        (p: TypedProgram) => {
            firstRead(p).slot.place = 'foreign';
        },
        (p: TypedProgram) => {
            firstRead(p).slot.permit = 'foreign';
        },
        (p: TypedProgram) => {
            firstRead(p).copy.definition = 'native/+';
        },
        (p: TypedProgram) => {
            const read = firstRead(p);
            let block: import('@/src/typed-ir/typed-ir.ts').IRBlock | undefined;
            walkProgram(p, (i, b) => {
                if (i === read) block = b;
            });
            block!.instructions.splice(block!.instructions.indexOf(read), 0, {
                op: 'move',
                origin: read.origin,
                out: { id: 'emptied', type: read.out.type },
                slot: read.slot,
            });
        },
    ]) {
        const broken = structuredClone(original);
        damage(broken);
        expect(() => verifyTypedProgram(broken)).toThrow();
    }
});

test('verified expansion feeds linear while canonical reads feed concrete and selected backends', async () => {
    const source = witnesses[0]!.source;
    expect(compileLinear(source)).toBeDefined();
    for (const target of [goTarget('test'), cTestTarget('test')]) {
        const result = compileSource(source, { target });
        expect(reads(result.optimized.body)).toHaveLength(2);
        expect(result.code.length).toBeGreaterThan(0);
    }
    for (const backend of selectedBackends()) {
        await expectRun(backend, source, { expected: [25, 15] });
        for (const [name, expected] of [
            ['snapshots around mutation and calls', [3, 4, 9]],
            ['scoped restoration remains owned', [1, 1]],
            ['computed alias retains owning restoration', 4],
        ] as const) {
            await expectRun(backend, cases.find(([n]) => n === name)![1], { expected });
        }
    }
}, 180_000);

test('a scalar reborrow cannot finish incoming restoration when arithmetic traps', () => {
    const source =
        'fn read(~x) {dup(~x) + 1}\nread(~{lens v <- 9007199254740991\ntry {print("end")} catch {IoError(_) -> ()}\nv})';
    const original = checkSource(source);
    expect(reads(prepareProgram(original).body).length).toBeGreaterThan(0);
    for (const optimize of [false, true])
        for (const debug of [false, true]) {
            let output = '';
            const compiled = compileTsJavaScript(original, { debug, optimization: { optimize } });
            expect(() =>
                compiled.program.main({
                    stdout: (s: string) => {
                        output += s;
                    },
                }),
            ).toThrow('Int exceeds the safe range');
            expect(output).toBe('');
        }
});

test('aggregate completion is ordered; incoming and joined restoration stay unknown', () => {
    const optimized = prepareProgram(checkSource('dup(~({lens a <- 1\na},{lens b <- 2\nb}))'));
    const scoped = optimized.facts.instructions.filter((f) => f.instruction.op === 'aslens');
    const aggregate = optimized.facts.instructions.find((f) => f.instruction.op === 'lens-tuple')!;
    expect(aggregate.provenance).toEqual({
        kind: 'aggregate',
        children: scoped.map((f) => f.provenance),
    });
    expect(aggregate.completion).toEqual(
        scoped.flatMap((f) => (Array.isArray(f.completion) ? f.completion : [])),
    );
    if (!Array.isArray(aggregate.completion)) throw new Error('Missing ordered obligations');
    expect(aggregate.completion[0].body).toBe(
        (scoped[0]!.instruction as Instruction & { op: 'aslens' }).cleanup,
    );
    expect(aggregate.completion[1].body).toBe(
        (scoped[1]!.instruction as Instruction & { op: 'aslens' }).cleanup,
    );
    const incoming = prepareProgram(
        checkSource('fn read(~x) {dup(~x) + 1}\n{let mut x = 4\nread(~x)}'),
        { optimize: false },
    );
    expect(
        incoming.facts.instructions.some(
            (f) =>
                f.provenance !== 'unknown' &&
                f.provenance.kind === 'reborrow' &&
                f.completion === 'empty',
        ),
    ).toBe(true);
    expect(
        incoming.facts.instructions
            .filter((f) => f.instruction.op === 'call')
            .every((f) => f.completion === 'unknown' && f.escape === 'unknown'),
    ).toBe(true);
    const joined = prepareProgram(
        checkSource(
            'fn choose(mut b, ~(x,y)) ~{match b {true -> x; false -> y}}\n{let mut p = (1,2)\nchoose(true,~p) := 3\np}',
        ),
    );
    expect(
        joined.facts.instructions
            .filter((f) => f.instruction.op === 'case')
            .every((f) => f.completion === 'unknown'),
    ).toBe(true);
});

test('an acquired reference is read at the copy call, after intervening mutation', () => {
    const original = structuredClone(
        checkSource('fn inc(~x) {x := x + 1}\n{let mut x = 3\n(inc(~x),!x)}'),
    );
    let changed = false;
    walkProgram(original, (i, block) => {
        if (changed || i.op !== 'call') return;
        const globals = new Map(
            block.instructions.flatMap((n) =>
                n.op === 'global' ? [[n.out.id, n.instance.definition] as const] : [],
            ),
        );
        if (globals.get(i.callee) !== rootDefinition('inc')) return;
        const at = block.instructions.indexOf(i);
        const copy = block.instructions
            .slice(at + 1)
            .find((n) => n.op === 'call' && globals.get(n.callee) === 'native/dup');
        if (copy?.op !== 'call') throw new Error('Missing later copy');
        const acquire = block.instructions.find(
            (n) => n.op === 'acquire' && n.out.id === copy.args[0],
        );
        if (!acquire) throw new Error('Missing later reference');
        block.instructions.splice(block.instructions.indexOf(acquire), 1);
        block.instructions.splice(at, 0, acquire);
        changed = true;
    });
    expect(changed).toBe(true);
    verifyTypedProgram(original);
    const compared = differential(original, (p) => prepareProgram(p).body);
    expect(compared.after).toEqual(compared.before);
    for (const optimize of [false, true]) {
        expect(
            compileTsJavaScript(original, {
                debug: true,
                optimization: { optimize },
            }).program.main(),
        ).toEqual([null, 4]);
    }
});

test('nested read-only loans retire together while writing loans retain protection', () => {
    const nested = checkSource('{let mut n = 4\n{let x = ~n\n{let y = ~x\n!y}}}');
    expect(nested.units.some((u) => u.loans.length === 2)).toBe(true);
    const optimized = prepareProgram(nested);
    expect(optimized.body.units.every((u) => !u.loans.length)).toBe(true);
    expect(instructions(optimized.body).some((i) => i.op === 'acquire' || i.op === 'borrow')).toBe(
        false,
    );
    expect(differential(nested, () => optimized.body).after).toEqual(
        differential(nested, () => optimized.body).before,
    );
    const writing = prepareProgram(checkSource('{let mut n = 4\n{let x = ~n\nx := 5\n!x}}'));
    expect(writing.body.units.some((u) => u.loans.length)).toBe(true);
    expect(instructions(writing.body).some((i) => i.op === 'borrow')).toBe(true);
});
