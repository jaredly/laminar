import { TypeDiagnostic } from '../src/frontend/types.ts';
import { aslensSamples } from './backend/aslens-samples.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import { cTestTarget } from './backend/test-target.ts';
import { inferRepresentations } from '../src/representations/infer-representations.ts';
import { verifyRepresentations } from '../src/representations/verify-representations.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { verifyConcreteProgram } from '../src/concrete-ir/verify-concrete.ts';
import { lowerC } from '../src/backends/c/lower.ts';
import { expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { Checker } from '../src/frontend/check.ts';
import type { Linear } from '../src/frontend/ast.ts';
import { verifyElaboration } from '../src/frontend/verify-elaboration.ts';
import { typedProgram } from './backend/typed-program.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

it('rejects the removed @ lens syntax', () => {
    const source = '{let x = 1\n @(x, fn () ()) := 2}';
    expect(grammar.parse('Linear', readLines(source).nodes[0]).type).toBe('failure');
});

it('checks and executes an owned temporary after JSON detachment', () => {
    const source = 'fn temp() ~{lens v <- 1\n v}\n {let f = ~temp()\n f := 8}';
    const artifact = JSON.parse(JSON.stringify(typedProgram(source)));
    expect(executeTypedProgram(artifact)).toBe(1);
});

for (const sample of aslensSamples)
    it(`checked aslens: ${sample.name}`, () => {
        const artifact = JSON.parse(JSON.stringify(typedProgram(sample.source)));
        verifyTypedProgram(artifact);
        expect(executeTypedProgram(artifact)).toEqual(sample.expected);
        const specialized = specializeProgram(artifact, cTestTarget('test'), [
            { unit: artifact.units.at(-1)!.id, arguments: [] },
        ]);
        const detached = JSON.parse(JSON.stringify(specialized.program));
        verifyTypedProgram(detached);
        expect(executeTypedProgram(detached)).toEqual(sample.expected);
        const analysis = JSON.parse(JSON.stringify(inferRepresentations(specialized)));
        verifyRepresentations(JSON.parse(JSON.stringify(specialized)), analysis);
        const concrete = compileConcreteProgram(artifact, cTestTarget('test'), [
            { unit: artifact.units.at(-1)!.id, arguments: [] },
        ]);
        verifyConcreteProgram(JSON.parse(JSON.stringify(concrete)));
        lowerC(concrete);
    });

for (const [source, code, message] of [
    [
        '{let f = ~{lens v <- 1\n (v, v)}\n f := "a"}',
        'use-after-move',
        'Value has already been consumed',
    ],
    [
        '{let f = ~{lens v <- "a"\n ()}\n f}',
        'unrestored-lens',
        'Lens must contain a value at the end of its lifetime',
    ],
    [
        '{let mut x = 1\n {let f = ~{lens v <- 2\n x := v}\n x}\n ()}',
        'use-while-borrowed',
        'Binding is exclusively borrowed until its aliases leave scope',
    ],
    ['{let f = ~{lens v <- 1\n ()}\n f := true\n v}', 'unbound-name', 'Unbound name v'],
    [
        'fn bad(mut ~x) ~{lens v <- x\n v}',
        'unrestored-lens',
        'Lens must contain a value at the end of its lifetime',
    ],
    [
        '{let mut x = 1\n let mut f = fn () ~{lens v <- 2\n x := v}\n ()}',
        'borrowed-capture',
        'Closure cannot borrow outer binding x',
    ],
    [
        '{let mut x = 1\n {let f = ~{lens v <- 2\n fn () {x := v}}\n f := 3}\n x}',
        'borrowed-capture',
        'Closure cannot borrow outer binding x',
    ],
    [
        'fn raw() ~{let mut v = 1\n v}',
        'escaping-lens',
        'Returned lens must refer to a lens parameter',
    ],
    ['fn bad() ~{lens (v, v) <- (1, 2)\n v}', 'duplicate-pattern', 'Duplicate pattern name v'],
] as const)
    it(`aslens rejects ${code}: ${source}`, () => {
        try {
            typedProgram(source);
            throw Error('Expected ownership rejection');
        } catch (error) {
            expect(error).toBeInstanceOf(TypeDiagnostic);
            expect((error as TypeDiagnostic).code).toBe(code);
            expect((error as Error).message).toBe(message);
        }
    });

it('disposes cleanup results and unused pattern contents exactly once', () => {
    for (const body of ['fn () v', 'let unused = fn () v\n ()', 'let _ = fn () v\n ()']) {
        let disposed = 0;
        const source = `{let f = ~{lens v <- 1\n ${body}}\n f := true}`;
        expect(
            executeTypedProgram(JSON.parse(JSON.stringify(typedProgram(source))), {
                onDisposeClosure: () => disposed++,
            }),
        ).toBe(1);
        expect(disposed).toBe(1);
    }
});

function restoration(p: ReturnType<typeof typedProgram>) {
    const visit = (
        b: import('../src/typed-ir/typed-ir.ts').IRBlock,
    ): Extract<import('../src/typed-ir/typed-ir.ts').Instruction, { op: 'aslens' }> | undefined => {
        for (const i of b.instructions) {
            if (i.op === 'aslens') return i;
            if (i.op === 'scope') {
                const found = visit(i.body);
                if (found) return found;
            }
        }
    };
    for (const u of p.units) {
        const found = visit(u.entry);
        if (found) return found;
        for (const f of u.functions) {
            const found = visit(f.body);
            if (found) return found;
        }
    }
    throw Error('Missing temporary restoration');
}

it('independently rejects lost temporary cleanup dependency protection', () => {
    const p = JSON.parse(JSON.stringify(typedProgram(aslensSamples[2].source)));
    restoration(p).holds = [];
    let steps = 0;
    expect(() => executeTypedProgram(p, { onStep: () => steps++ })).toThrow(
        'Temporary cleanup dependency protection mismatch',
    );
    expect(steps).toBe(0);
});

it('independently rejects lost cleanup-local disposal', () => {
    const p = JSON.parse(JSON.stringify(typedProgram(aslensSamples[10].source)));
    restoration(p).cleanup.cleanup = [];
    expect(() => verifyTypedProgram(p)).toThrow('Owned scope value has no disposal');
});

it('independently rejects redirecting the final backing transfer', () => {
    const p = JSON.parse(JSON.stringify(typedProgram(aslensSamples[0].source)));
    const m = restoration(p);
    const move = m.cleanup.instructions.find((i) => i.op === 'move')!;
    if (move.op !== 'move') throw Error('Missing cleanup move');
    move.slot.place = 'retired-place';
    expect(() => verifyTypedProgram(p)).toThrow(
        'Cleanup must move the entire temporary backing first',
    );
});

it('independently rejects changed concrete backing', () => {
    const target = cTestTarget('test');
    const program = typedProgram(aslensSamples[0].source);
    const concrete = structuredClone(
        compileConcreteProgram(program, target, [
            { unit: program.units.at(-1)!.id, arguments: [] },
        ]),
    );
    const temporary = concrete.code
        .flatMap((code) => code.body.instructions)
        .find((instruction) => instruction.op === 'aslens');
    if (!temporary) throw Error('Missing concrete temporary');
    temporary.backing = 'forged-backing';
    expect(() => verifyConcreteProgram(concrete)).toThrow('Temporary lens contract changed');
});

function temporaryElaboration() {
    const parsed = grammar.parse<Linear>(
        'Linear',
        readLines('fn temp() ~{lens v <- 1\n v}').nodes[0],
    );
    if (parsed.type === 'failure') throw Error('Invalid source');
    return JSON.parse(
        JSON.stringify(new Checker().check(parsed.value).elaboration),
    ) as import('../src/frontend/elaborated.ts').Elaboration;
}

it('verifies detached temporary elaboration with final-content bindings', () => {
    const e = temporaryElaboration();
    verifyElaboration(e);
    const m = e.temporaryLenses[0];
    const backing = e.bindings.find((b) => b.id === m.temporary)!;
    expect(backing.initialType).toEqual({ tag: 'con', name: 'Int', args: [] });
    expect(e.bindings.find((b) => b.name === 'v')!.initialType).toEqual({
        tag: 'variable',
        id: `${e.id}/q0`,
        rigid: false,
    });
});

for (const mutation of ['metadata', 'backing', 'protection', 'staging', 'cleanup'] as const)
    it(`rejects corrupted temporary elaboration: ${mutation}`, () => {
        const e = temporaryElaboration();
        if (mutation === 'metadata') e.temporaryLenses = [];
        else if (mutation === 'backing') Reflect.deleteProperty(e.temporaryLenses[0], 'temporary');
        else if (mutation === 'protection') e.temporaryLenses[0].dependencies = [];
        else if (mutation === 'staging') e.temporaryLenses[0].staged = [];
        else e.temporaryLenses[0].cleaned = [];
        expect(() => verifyElaboration(e)).toThrow(
            mutation === 'metadata'
                ? 'Missing temporary lens metadata'
                : mutation === 'staging' || mutation === 'cleanup'
                  ? 'Invalid temporary lens lifetime phases'
                  : 'Missing temporary lens backing retention',
        );
    });

it('rejects direct access to backing during consumer setup', () => {
    const p = JSON.parse(JSON.stringify(typedProgram(aslensSamples[0].source)));
    const m = restoration(p);
    const visit = (b: import('../src/typed-ir/typed-ir.ts').IRBlock): void => {
        const index = b.instructions.indexOf(m);
        if (index >= 0)
            b.instructions.splice(
                index + 1,
                0,
                {
                    op: 'move',
                    origin: m.origin,
                    slot: { place: m.backing, path: [] },
                    out: {
                        id: 'premature-move',
                        type: { tag: 'plain', value: { tag: 'con', name: 'Int', args: [] } },
                    },
                },
                {
                    op: 'bind',
                    origin: m.origin,
                    value: 'premature-move',
                    pattern: { kind: 'drop', type: { tag: 'con', name: 'Int', args: [] } },
                },
            );
        for (const i of b.instructions) if (i.op === 'scope') visit(i.body);
    };
    for (const u of p.units) for (const f of u.functions) visit(f.body);
    expect(() => verifyTypedProgram(p)).toThrow('Temporary backing cannot be accessed directly');
});

it('disposes residual callable contents and the replaced value once', () => {
    for (const pattern of ['v', '_']) {
        let disposals = 0;
        const source = `{let f = ~{lens ${pattern} <- fn () 1\n ()}\n f := fn () 2\n ()}`;
        expect(
            executeTypedProgram(JSON.parse(JSON.stringify(typedProgram(source))), {
                onDisposeClosure: () => disposals++,
            }),
        ).toBe(null);
        expect(disposals).toBe(2);
    }
});
