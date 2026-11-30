/** `case-focus`, the typed-IR form of a borrowed match (docs/plans/focus-spec.md). */
import { describe, expect, it } from 'bun:test';
import { typedProgram } from './backend/typed-program.ts';
import { borrowedPatternSamples } from './backend/borrowed-pattern-samples.ts';
import { borrowedNominalSamples } from './backend/nominal-pattern-samples.ts';
import { samples } from './backend/execution-samples.ts';
import { throwsSamples } from './backend/throws-samples.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { referenceRun } from './backend/reference-run.ts';
import { nestedBlocks, type IRBlock, type Instruction } from '../src/typed-ir/typed-ir.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { concreteBlocks } from '../src/concrete-ir/concrete-ir.ts';
import { verifyConcreteProgram } from '../src/concrete-ir/verify-concrete.ts';
import { printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';
import { wasm32Emscripten } from '../src/backend/target.ts';
import { emitC } from '../src/backends/c/emit.ts';
import { emitGo } from '../src/backends/go/emit.ts';

const focused = (source: string) => typedProgram(source, { focus: true });

/** Every instruction of a program, outermost first. */
const instructions = (program: ReturnType<typeof focused>): Instruction[] => {
    const walk = (b: IRBlock): Instruction[] =>
        b.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(walk)]);
    return program.units.flatMap((u) => [u.entry, ...u.functions.map((f) => f.body)].flatMap(walk));
};

const bump =
    'fn bump(~xs) {\n match ~xs {\n [] -> ()\n [h, ...t] -> {\n h := h + 1\n bump(~t)\n }\n }\n}\n';

describe('lowering', () => {
    it('focuses the owner instead of moving it out and rebuilding it', () => {
        const ops = instructions(focused(`${bump}{let x = [1, 2]\n bump(~x)\n x}`)).map(
            (i) => i.op,
        );
        expect(ops).toContain('case-focus');
        expect(ops).not.toContain('aslens');
        // Nothing constructs a list but the literal.
        expect(ops.filter((op) => op === 'case')).toEqual([]);
    });

    it('leaves a user `lens` temporary alone', () => {
        const ops = instructions(
            focused('fn record(x) ()\n{let f = ~{lens v <- 1\n record(v)}\n f := 3}'),
        ).map((i) => i.op);
        expect(ops).toContain('aslens');
    });
});

describe('reference semantics', () => {
    for (const { name, source, expected } of borrowedPatternSamples)
        it(name, () => {
            expect(executeTypedProgram(focused(source))).toEqual(expected as never);
        });
    for (const [name, source, expected] of borrowedNominalSamples)
        it(name as string, () => {
            expect(executeTypedProgram(focused(source as string))).toEqual(expected as never);
        });

    const borrowed = samples.filter((s) =>
        /match ~|let [[(A-Z].*= ~|fn \w+\([^)]*~[[(]/.test(s.source),
    );
    for (const sample of borrowed)
        it(`agrees with the expansion: ${sample.name}`, () => {
            expect(referenceRun(focused(sample.source), sample.stdin)).toEqual(
                referenceRun(typedProgram(sample.source), sample.stdin),
            );
        });

    for (const { name, source } of throwsSamples)
        it(`agrees with the expansion: ${name}`, () => {
            expect(referenceRun(focused(source))).toEqual(referenceRun(typedProgram(source)));
        });

    it('writes the owner back when an arm throws', () => {
        const source = `// laminar: dual
fn fail(~xs) {
    match ~xs {
        [] -> ()
        [h, ...t] -> {
            h := h + 10
            if dup(~h) > 11 then throw Big(dup(~h)) else fail(~t)
        }
    }
}
{
    let mut x = [1, 2, 3]
    let caught = try {
        fail(~x)
        0
    } catch {
        Big(n) -> n
    }
    (caught, x)
}
`;
        expect(executeTypedProgram(focused(source))).toEqual([12, [11, 12, 3]]);
    });
});

describe('verification', () => {
    const program = () => structuredClone(focused(`${bump}{let x = [1, 2]\n bump(~x)\n x}`)) as any;
    const focus = (p: any): any => instructions(p).find((i) => i.op === 'case-focus');
    const unit = (p: any): any =>
        p.units.find((u: any) => u.functions.some((f: any) => f.id.includes('bump')));

    it('accepts what lowering produces', () => {
        verifyTypedProgram(program());
    });
    it('rejects an arm that never ends its focus', () => {
        const p = program();
        focus(p).cases[1].body.cleanup = [];
        expect(() => verifyTypedProgram(p)).toThrow();
    });
    it('rejects a view that is not restored', () => {
        const p = program();
        const body = focus(p).cases[1].body;
        // Take a field out of the view and drop it, after the body is done with it.
        const move = body.instructions.find((i: any) => i.op === 'move');
        const { value } = move.out.type;
        const nested = body.instructions.at(-1).body;
        nested.instructions.push(
            { ...structuredClone(move), out: { ...move.out, id: 'stolen' } },
            {
                op: 'bind',
                origin: move.origin,
                value: 'stolen',
                pattern: { kind: 'drop', type: value },
            },
        );
        expect(() => verifyTypedProgram(p)).toThrow(/Use after move|Unrestored borrowed focus/);
    });
    it('rejects use of the owner while it is focused', () => {
        const p = program();
        const owner = instructions(p).find(
            (i: any) => i.op === 'acquire' && i.out.id === focus(p).value,
        ) as any;
        const arm = focus(p).cases[0];
        arm.body.instructions.unshift({
            ...structuredClone(owner),
            out: { ...owner.out, id: 'again' },
        });
        expect(() => verifyTypedProgram(p)).toThrow('Use while exclusively borrowed');
    });
    it('rejects a written pattern of another shape', () => {
        const p = program();
        const arm = focus(p).cases[1];
        arm.written = { kind: 'drop', type: arm.written.type };
        expect(() => verifyTypedProgram(p)).toThrow('changes the shape');
    });
    it('rejects a focus whose loan does not protect the owner', () => {
        const p = program();
        const loan = unit(p).loans.find((l: any) => l.id === focus(p).cases[1].loan);
        loan.owners = [{ place: loan.owners[0].place, path: [] }];
        expect(() => verifyTypedProgram(p)).toThrow('Focus owner protection mismatch');
    });
    it('rejects a lens returned from a focus on local storage', () => {
        const source =
            'type Row(a) := [Row(a, a)]\nfn pick(~xs) ~{match ~xs {Row.Row(h, t) -> h}}\n{let x = Row.Row(1, 2)\n pick(~x) := 5\n x}';
        expect(executeTypedProgram(focused(source))).toEqual({
            kind: 'variant',
            name: 'Row',
            items: [5, 2],
        });
    });
});

describe('concrete form', () => {
    const concrete = (source: string) => {
        const p = focused(source);
        return compileConcreteProgram(p, wasm32Emscripten('test'), [
            { unit: p.units.at(-1)!.id, arguments: [] },
        ]);
    };
    const program = () =>
        JSON.parse(JSON.stringify(concrete(`${bump}{let x = [1]\n bump(~x)\n x}`)));
    const focus = (p: any): any => {
        const walk = (b: any): any[] =>
            b.instructions.flatMap((i: any) => [i, ...concreteBlocks(i).flatMap(walk)]);
        return p.code.flatMap((c: any) => walk(c.body)).find((i: any) => i.op === 'case-focus');
    };

    it('verifies, prints and emits every borrowed sample', () => {
        for (const source of [
            ...borrowedPatternSamples.map((s) => s.source),
            ...borrowedNominalSamples.map((s) => s[1] as string),
        ]) {
            const lowered = concrete(source);
            verifyConcreteProgram(JSON.parse(JSON.stringify(lowered)));
            printConcreteProgram(lowered);
            emitC(lowered);
            emitGo(lowered);
        }
    });
    it('verifier rejects a changed focus contract', () => {
        const p = program();
        focus(p).cases[1].place += '-other';
        expect(() => verifyConcreteProgram(p)).toThrow('Focus contract changed');
    });
    it('verifier rejects an unknown form', () => {
        const p = program();
        focus(p).cases[1].form = 'borrowed';
        expect(() => verifyConcreteProgram(p)).toThrow('Invalid focus form');
    });
});

describe('generated code', () => {
    const compile = (source: string) => {
        const p = focused(source);
        return compileConcreteProgram(p, wasm32Emscripten('test'), [
            { unit: p.units.at(-1)!.id, arguments: [] },
        ]);
    };
    /** The body of the function whose definition starts with `signature`. */
    const fn = (code: string, signature: string): string => {
        const start = code.indexOf(signature);
        expect(start).toBeGreaterThan(-1);
        return code.slice(code.indexOf('{\n', start), code.indexOf('\n}\n', start));
    };

    it('updates a list where it is, in C and Go', () => {
        const concrete = compile(`${bump}{let x = [1, 2]\n bump(~x)\n x}`);
        expect(printConcreteProgram(concrete)).toMatch(/in-place/);
        const c = fn(emitC(concrete), 'Unit bump(void *environment, Lens_List_Int xs) {');
        const go = fn(emitGo(concrete), 'func bump(');
        // No payload copy, no backing for the tail, no rebuild and no write to the owner.
        for (const body of [c, go]) {
            expect(body).not.toContain('Backing');
            expect(body).not.toContain('allocate_context');
            expect(body).not.toContain('new(');
            expect(body).not.toContain('List_Int_nil}');
            expect(body).not.toMatch(/\*xs\.read = /);
        }
        expect(c).toMatch(/\(\*v\d+\)\.item0 = int_add\(h, 1\);/);
        expect(c).toMatch(/\.read=&\(\*v\d+\)\.item1/);
        expect(go).toMatch(/\(\*v\d+\)\.item0 = h \+ int64\(1\)/);
        expect(go).toMatch(/read: &\(\*v\d+\)\.item1/);
        // The write happens where the source writes it, before the recursive call.
        expect(c.indexOf('.item0 = int_add(h, 1)')).toBeLessThan(c.indexOf('bump(NULL'));
        expect(go.indexOf('.item0 = h + int64(1)')).toBeLessThan(go.indexOf('continue'));
    });

    it('returns a lens into a list with no restoration to run', () => {
        const concrete = compile(
            'fn find(needle, ~lst) ~{\n match ~lst {\n [one, ...rest] -> {\n match (dup(~one) == dup(~needle)) {\n true -> Some(one)\n false -> find(needle, ~rest)\n }\n }\n [] -> None\n }\n}\n{let x = [1, 2, 3]\n match ~find(2, ~x) {Some(n) -> {n := 5\n ()}\n None -> ()}\n x}',
        );
        const c = fn(
            emitC(concrete),
            'find(void *environment, int64_t needle, Lens_List_Int lst) {',
        );
        const go = fn(emitGo(concrete), 'func find(');
        for (const body of [c, go]) {
            expect(body).not.toContain('restore');
            expect(body).not.toContain('Backing');
        }
        expect(c).toMatch(/\.v0=&\(\*v\d+\)\.item0/);
        expect(go).toMatch(/v0: &\(\*v\d+\)\.item0/);
    });

    it('rebuilds only when a field changes type', () => {
        const concrete = compile(
            '{let pair = (1, 2)\n match ~pair {(h, rest) -> {h := true}}\n pair}',
        );
        expect(printConcreteProgram(concrete)).toMatch(/rebuild/);
    });

    it('verifier rejects an in-place focus that changes a layout', () => {
        const concrete = JSON.parse(
            JSON.stringify(
                compile('{let pair = (1, 2)\n match ~pair {(h, rest) -> {h := true}}\n pair}'),
            ),
        );
        const walk = (b: any): any[] =>
            b.instructions.flatMap((i: any) => [i, ...concreteBlocks(i).flatMap(walk)]);
        concrete.code
            .flatMap((c: any) => walk(c.body))
            .find((i: any) => i.op === 'case-focus').cases[0].form = 'in-place';
        expect(() => verifyConcreteProgram(concrete)).toThrow('Invalid focus form');
    });
});
