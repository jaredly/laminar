import * as runtime from '../../src/backends/ts/runtime.ts';
import * as numeric from '../../src/backends/ts/numeric.ts';
import { expect, test } from 'bun:test';
import { checkSource, compileLinear, compileSource } from '../backend/checked-source.ts';
import { prepareProgram } from '../../src/optimized-ir/optimize.ts';
import { useIndex } from '../../src/optimized-ir/native.ts';
import { verifyOptimizedProgram } from '../../src/optimized-ir/verify.ts';
import { graphNodes, walkProgram } from '../../src/optimized-ir/walk.ts';
import { expandNativeProgram } from '../../src/optimized-ir/expand.ts';
import { verifyTypedProgram } from '../../src/typed-ir/verify-ir.ts';
import { compileTsJavaScript } from '../../src/backends/ts/javascript.ts';
import { lowerTs } from '../../src/backends/ts/lower.ts';
import { buildAndRun } from '../../src/backends/c/build.ts';
import { buildAndRunGo } from '../../src/backends/go/build.ts';
import { detectTarget } from '../../src/backend/host.ts';
import { goTarget } from '../../src/backend/target.ts';
import { executionEnabled } from '../backend/backends.ts';
import { differential } from './observations.ts';
import { exampleSource } from './aggregate-fixtures.ts';
import type { Instruction, TypedProgram } from '../../src/typed-ir/typed-ir.ts';

const instructions = (p: TypedProgram) => {
    const result: Instruction[] = [];
    walkProgram(p, (i) => result.push(i));
    return result;
};

test('generic copy reads retain language copying and have verified linear expansion', () => {
    const source = 'fn copy(~x) {dup(~x)}\n{let x = (1,2)\n(copy(~x),x)}';
    const p = checkSource(source),
        optimized = prepareProgram(p);
    const copies = instructions(optimized.body).filter((i) => i.op === 'copy-read');
    expect(copies.length).toBeGreaterThan(0);
    expect(instructions(optimized.body).some((i) => i.op === 'scalar-read')).toBe(false);
    expect(lowerTs(p).code).toContain('rt.copy(rt.read(');
    const expanded = expandNativeProgram(optimized.body);
    verifyTypedProgram(expanded);
    expect(instructions(expanded).some((i) => i.op === 'copy-read')).toBe(false);
    expect(compileLinear(source)).toBeDefined();
    expect(differential(p, () => optimized.body).after).toEqual(
        differential(p, () => expanded).before,
    );
});

test('digits retires native cleanup-only references and preserves both checked arithmetic operations', () => {
    const p = checkSource(exampleSource('errors'));
    const digits = p.units.find((u) => u.id.endsWith('/digits'))!.functions[0]!;
    const uses = useIndex(digits.body);
    const add = instructions(p).find(
        (i) => i.op === 'global' && i.instance.definition === 'native/+',
    )!;
    expect('out' in add && uses.computational.get(add.out.id)).toBe(1);
    expect('out' in add && uses.cleanup.get(add.out.id)).toBeGreaterThan(0);
    const optimized = prepareProgram(p);
    const fn = optimized.body.units.find((u) => u.id.endsWith('/digits'))!.functions[0]!;
    expect(fn.body.instructions.some((i) => i.op === 'copy-read')).toBe(true);
    const all = instructions({
        ...optimized.body,
        units: optimized.body.units.filter((u) => u.id.endsWith('/digits')),
    });
    expect(
        all.filter((i) => i.op === 'native' && i.instance.definition === 'native/*'),
    ).toHaveLength(2);
    expect(
        all.filter((i) => i.op === 'native' && i.instance.definition === 'native/+'),
    ).toHaveLength(1);
    expect(all.some((i) => i.op === 'global' && i.instance.definition === 'native/+')).toBe(false);
    verifyTypedProgram(expandNativeProgram(optimized.body));
});

const samples = [
    {
        name: 'generic vector copy isolation',
        source: 'fn copy(~x) {dup(~x)}\n{let x = [:1,2:]\nlet y = copy(~x)\ntry {y[0] := 9} catch {IndexOutOfBounds(_) -> 0}\n(x,y)}',
        expected: [
            [1, 2],
            [9, 2],
        ],
        output: '',
    },
    {
        name: 'generic closure copy isolation',
        source: '// laminar: dual\nfn copy(~x) {dup(~x)}\n{let n = 7\nlet mut f = fn (x) {n + x}\nlet g = copy(~f)\n(g(1),f(2))}',
        expected: [8, 9],
        output: '',
    },
    {
        name: 'direct dup retains scoped completion',
        source: '{let n = 0\nlet x = dup(~{lens v <- (1,2)\nn := 9})\n(x,n)}',
        expected: [[1, 2], 9],
        output: '',
    },
    {
        name: 'direct print and char list',
        source: '{try {print("first")\nprint("second")} catch {IoError(_) -> ()}\nString.charList("ab")}',
        expected: ['a', 'b'],
        output: 'first\nsecond\n',
    },
    {
        name: 'direct element checked failure',
        source: '{let x = [:1:]\ntry {dup(~x[3])} catch {IndexOutOfBounds(_) -> 9}}',
        expected: 9,
        output: '',
    },
] as const;
for (const sample of samples)
    test(`copy/known calls: ${sample.name}`, async () => {
        const p = checkSource(sample.source);
        expect(differential(p, (p) => prepareProgram(p).body).after).toEqual(
            differential(p, (p) => prepareProgram(p).body).before,
        );
        for (const ints of ['default', 'exact'] as const)
            for (const debug of [false, true]) {
                const run = (optimize: boolean) => {
                    let output = '';
                    const value = compileTsJavaScript(p, {
                        ints,
                        debug,
                        optimization: { optimize },
                    }).program.main({
                        stdout: (s: string) => {
                            output += s;
                        },
                    });
                    return { value, output };
                };
                expect(run(true)).toEqual(run(false));
            }
        for (const backend of ['native', 'go'] as const) {
            if (!executionEnabled(backend)) continue;
            const target = backend === 'native' ? detectTarget('native') : goTarget('test');
            for (const optimize of [false, true]) {
                const { code } = compileSource(sample.source, {
                    target,
                    optimization: { optimize },
                });
                const options = { target, expected: [sample.expected], output: sample.output };
                if (backend === 'go') await buildAndRunGo(code, options);
                else
                    for (const build of [{ sanitize: true }, { optimize: true }])
                        await buildAndRun(code, { ...options, compiler: 'clang', ...build });
            }
        }
    }, 180_000);

test('copy reads preserve opaque incoming lens preparation and parent completion', () => {
    const source = 'fn copy(~x) {dup(~x)}\n{let x = (1,2)\ncopy(~x)}';
    for (const debug of [false, true]) {
        const run = (optimize: boolean) => {
            const code = lowerTs(checkSource(source), {
                javascript: true,
                debug,
                optimization: { optimize },
            }).code;
            const modules = { ...runtime, ...numeric };
            const fn = new Function(...Object.keys(modules), `${code}\nreturn copy;`)(
                ...Object.values(modules),
            );
            let value: unknown = [1, 2];
            const events: string[] = [];
            const incoming = {
                peek: () => value,
                replace(next: unknown) {
                    events.push('replace');
                    const old = value;
                    value = next;
                    return old;
                },
                finish() {
                    events.push('finish');
                },
            };
            const result = fn(incoming);
            incoming.finish();
            return { result, events };
        };
        expect(run(true)).toEqual(run(false));
        expect(run(true).events).toEqual(['replace', 'finish']);
    }
});

test('generic equality copies and both effect-polymorphic callback calls remain explicit', () => {
    const deep = prepareProgram(checkSource(exampleSource('deep-update')));
    const equality = instructions(deep.body).filter(
        (i) => i.op === 'native' && i.instance.definition === 'native/==',
    );
    expect(equality).toHaveLength(2);
    expect(
        instructions(deep.body).filter(
            (i) =>
                i.op === 'copy-read' &&
                i.out.type.tag === 'plain' &&
                i.out.type.value.tag === 'variable',
        ),
    ).toHaveLength(4);
    const errors = prepareProgram(checkSource(exampleSource('errors')));
    const twice = errors.body.units.find((u) => u.id.endsWith('/twice'))!;
    const callbacks = instructions({ ...errors.body, units: [twice] }).filter(
        (i) => i.op === 'call',
    );
    expect(callbacks).toHaveLength(2);
    expect(twice.functions[0]!.type.tag === 'fn' && twice.functions[0]!.type.throws).toBeDefined();
    const copy = deep.facts.instructions.find((f) => f.instruction.op === 'copy-read')!;
    expect(copy.effects).toEqual(['mutable-read', 'debug-fullness', 'language-copy']);
    const broken = structuredClone(deep.body);
    const forged = instructions(broken).find((i) => i.op === 'copy-read')!;
    if (forged.op !== 'copy-read') throw Error('Missing generic copy');
    forged.op = 'scalar-read';
    expect(() => verifyTypedProgram(broken)).toThrow('scalar result');
});

test('the computational/cleanup use index is verified against the exact body', () => {
    const original = prepareProgram(checkSource('try {1 + (1 / 0)} catch {DivisionByZero -> 3}'));
    const forged = structuredClone(original);
    const use = forged.facts.uses.flatMap((u) => u.values)[0]!;
    Object.assign(use, { computational: use.computational + 1 });
    graphNodes(forged).reverse().forEach(Object.freeze);
    expect(() => verifyOptimizedProgram(forged)).toThrow('stale use index');
});
