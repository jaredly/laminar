import { factsOf } from '@/src/optimized-ir/facts.ts';
import { expect, test } from 'bun:test';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { buildTsPackage } from '@/src/backends/ts/build.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from '@/src/optimized-ir/verify.ts';
import {
    printStatements,
    simplifyValues,
    type Expression,
    type Statement,
} from '@/src/backends/ts/syntax.ts';
import { witnesses, programMetrics } from './fixtures.ts';
import { differential } from './observations.ts';
import { gate } from '../ts/phase6-gate.ts';

for (const witness of witnesses)
    test(`${witness.name}: Stage 5 release representation contract`, () => {
        for (const ints of ['default', 'exact'] as const) {
            const original = checkSource(witness.source);
            const lowered = lowerTs(original, { ints });
            const code = lowered.code;
            expect(differential(original, () => lowered.optimized.body).after).toEqual(
                differential(original, () => original).before,
            );
            if (witness.name.startsWith('plain')) {
                expect(programMetrics(code)).toMatchObject({
                    locals: 1,
                    iifes: 0,
                    casts: 0,
                    arrows: 0,
                });
                for (const token of [
                    'rt.scalarRead',
                    'rt.ref',
                    'rt.slot',
                    'rt.part',
                    'rt.lent',
                    'unknown',
                    'const tmp',
                ])
                    expect(code).not.toContain(token);
                expect(code).toContain('if (');
                expect(code).toContain(
                    ints === 'default'
                        ? 'checkedInt(checkedInt('
                        : 'BigInt.asIntN(64, BigInt.asIntN(64,',
                );
            } else if (witness.name.startsWith('lens')) {
                expect([...code.matchAll(/rt\.ref/g)]).toHaveLength(1);
                for (const token of [
                    'rt.slot',
                    'rt.part',
                    'rt.lent',
                    'rt.swap',
                    'unknown',
                    'catch(',
                    '.finish',
                    '.peek',
                ])
                    expect(code).not.toContain(token);
                expect(code).toContain(' | Empty');
                // The number is copied out through the lens, not moved.
                expect(code).toContain('rt.read(');
                expect(code).toContain('.replace(');
                expect(programMetrics(code)).toMatchObject({ casts: 0, iifes: 0 });
            } else expect(programMetrics(code)).toMatchObject({ casts: 0, iifes: 0, arrows: 0 });
            for (const optimize of [false, true])
                for (const debug of [false, true])
                    for (const suspending of [false, true]) {
                        const executable = compileTsJavaScript(original, {
                            ints,
                            debug,
                            suspending,
                            optimization: { optimize },
                        }).program;
                        const result =
                            ints === 'exact'
                                ? witness.result instanceof Array
                                    ? witness.result.map((v) =>
                                          typeof v === 'number' ? BigInt(v) : v,
                                      )
                                    : BigInt(witness.result as number)
                                : witness.result;
                        expect(executable.main({})).toEqual(result);
                        const iterator = executable.startProgram({});
                        expect(iterator.next()).toEqual({ done: true, value: result });
                    }
        }
    });

test('typed storage permissions reject type changes, projections, retained aliases and generic roots', () => {
    for (const source of [
        '{let mut x = 4\nx := true\nx}',
        '{let mut x = {a:1,b:2}\nx.a := 9\nx}',
        '{let mut x = 4\n{let f = ~x\nf := 5}\nx}',
        'fn replace(mut ~x,mut y) {x := y}\n{let mut x = 4\nreplace(~x,true)\nx}',
        'fn duplicate(mut x) {(dup(~x),x)}\nduplicate(4)',
    ]) {
        const optimized = prepareProgram(checkSource(source));
        expect(factsOf(optimized).storage.flatMap((s) => s.releaseTypedPlaces)).toHaveLength(0);
        verifyOptimizedProgram(optimized);
    }
    const lowered = lowerTs(checkSource(witnesses[1]!.source), { debug: true }).code;
    expect(lowered).toContain('unknown');
    // The local's lens is a plain pointer: debug checks it after the call, and nothing finishes it.
    expect(lowered).toContain('rt.read(');
    expect(lowered).not.toContain('.finish()');
    expect(lowered).toContain('rt.restored');
});

test('completion permissions remain bound to the body', () => {
    const optimized = prepareProgram(checkSource(witnesses[1]!.source));
    const call = factsOf(optimized).instructions.find((f) => f.instruction.op === 'call')!.call!;
    expect(call.normal).toBe('empty');
    expect(call.checkedThrow.arguments).toBe('empty');
});

test('shared target fusion preserves snapshots, once-evaluation and generator barriers', () => {
    const ref = (id: string): Expression => ({ kind: 'reference', id, spelling: id });
    const call = (name: string, args: Expression[] = []): Expression => ({
        kind: 'call',
        callee: { kind: 'verbatim-literal', source: name },
        args,
    });
    const local = (id: string, value: Expression): Statement => ({
        kind: 'local',
        id,
        spelling: id,
        value,
    });
    const body: Statement[] = [
        local('value', call('move')),
        local(
            'sum',
            call('checkedInt', [
                {
                    kind: 'binary',
                    operator: '+',
                    left: ref('value'),
                    right: { kind: 'literal', value: 1 },
                },
            ]),
        ),
        { kind: 'return', value: ref('sum') },
    ];
    expect(printStatements(simplifyValues(body))).toBe('return checkedInt(move() + 1);\n');
    const barrier: Statement[] = [
        local('value', call('read')),
        {
            kind: 'expression',
            value: { kind: 'assign', target: ref('root'), value: call('write') },
        },
        { kind: 'return', value: ref('value') },
    ];
    expect(simplifyValues(barrier)).toEqual(barrier);
    const ordered: Statement[] = [
        local('value', call('first')),
        { kind: 'return', value: call('last', [call('second'), ref('value')]) },
    ];
    expect(simplifyValues(ordered)).toEqual(ordered);
    const delegated: Statement[] = [
        local('value', { kind: 'delegate', value: call('work') }),
        { kind: 'return', value: ref('value') },
    ];
    expect(printStatements(simplifyValues(delegated))).toBe('return yield* work();\n');
    const caught: Statement[] = [
        local('value', call('first')),
        {
            kind: 'try',
            body: [{ kind: 'return', value: ref('value') }],
            caught: 'error',
            handler: [{ kind: 'throw', value: ref('error') }],
        },
    ];
    expect(simplifyValues(caught)).toEqual(caught);
});

test('Stage 5 strict TypeScript runs on Bun and Node with real cleanup and old-value semantics', () => {
    gate(
        [
            ...witnesses,
            { name: 'old swap result', source: '{let mut x = 2\nlet mut old = x := 3\n(old,x)}' },
            {
                name: 'RHS consumes root',
                source: '{let mut x = 2\nlet mut old = x := x + 1\n(old,x)}',
            },
            { name: 'type change', source: '{let mut x = 2\nx := true\nx}' },
            {
                name: 'read snapshot',
                source: 'fn inc(mut ~x) {x = x + 1}\n{let mut x = 2\nlet mut before = !x\ninc(~x)\n(before,x)}',
            },
            {
                name: 'checked cleanup',
                source: 'fn fail() {1 / 0}\ntry {let mut x = 4\nfail()\nx} catch {DivisionByZero -> 9}',
            },
            {
                name: 'incoming restoration',
                source: 'fn inc(mut ~x) {x = x + 1}\ninc(~{lens y <- 2\ntry {print("restore")} catch {IoError(_) -> ()}\ny})',
            },
            {
                name: 'owned incoming lens',
                source: 'fn temp() ~{lens v <- 2\ntry {print("owned restore")} catch {IoError(_) -> ()}}\nfn bump(own ~x) {x = x + 1}\nbump(~temp())',
            },
            {
                name: 'returned lens',
                source: 'fn first(mut ~x) ~{let (a,b) = ~x\na}\n{let mut x = (1,2)\nfirst(~x) := 9\nx}',
            },
        ],
        'representation_stage5',
        [false, true],
    );
}, 180_000);

test('moving an incoming lens empties it before a trap and preserves restoration ownership', () => {
    const source =
        'fn inc(mut ~x) {x = x + 1}\n{let mut seen = 0\ninc(~{lens v <- 9007199254740991\nseen := 1\nv})\nseen}';
    for (const optimize of [false, true])
        for (const debug of [false, true])
            for (const suspending of [false, true]) {
                let output = '';
                const compiled = compileTsJavaScript(
                    checkSource(
                        source.replace(
                            'seen := 1',
                            'try {print("restore")} catch {IoError(_) -> ()}',
                        ),
                    ),
                    { debug, suspending, optimization: { optimize } },
                );
                expect(() =>
                    compiled.program.main({
                        stdout: (text: string) => {
                            output += text;
                        },
                    }),
                ).toThrow('Int exceeds the safe range');
                expect(output).toBe('');
            }
    const code = lowerTs(checkSource('fn neg(mut x) {-x}\n(neg(-1),neg(-0.0))')).code;
    expect(code).not.toContain('--1');
    expect(
        compileTsJavaScript(checkSource('fn neg(mut x) {-x}\n(neg(-1),neg(-0.0))')).program.main(
            {},
        ),
    ).toEqual([1, 0]);
});

test('incoming lens ABI stays empty after overflow without finishing its owner', () => {
    for (const debug of [false, true]) {
        const build = buildTsPackage({
            packageName: 'move-trap-owner',
            moduleSource:
                compileTs(
                    checkSource(
                        'fn inc(mut ~x) {let mut (n, label) = x\nx = (n + 1, label)}\n{let mut x = (0, "a")\ninc(~x)\nx}',
                    ),
                    { debug },
                ).code + '\nexport {inc};',
            consumerSource: `import { inc, EMPTY, LaminarTrap } from 'move-trap-owner';
import type { Lens, Empty } from 'move-trap-owner';
type Pair = [number, string];
let value: Pair | Empty = [Number.MAX_SAFE_INTEGER, 'a'];
let finishes = 0;
const incoming: Lens<Pair, Pair> = {
    peek: () => value,
    replace(next) { const old = value; value = next; return old; },
    finish() { finishes++; },
};
let trapped = false;
try { inc(incoming); } catch (error) { trapped = error instanceof LaminarTrap; }
console.log(JSON.stringify([trapped, incoming.peek() === EMPTY, finishes]));`,
        });
        try {
            for (const run of build.consumerRuns)
                expect(JSON.parse(run.stdout)).toEqual([true, true, 0]);
        } finally {
            build.cleanup();
        }
    }
}, 120_000);

test('Stage 5 metric artifact measures the actual lowered program body', async () => {
    const artifact = await Bun.file(new URL('./stage5-metrics.json', import.meta.url)).json();
    expect(artifact.stage).toBe(5);
    expect(artifact.metrics).toHaveLength(witnesses.length);
    for (const witness of witnesses) {
        const metric = artifact.metrics.find((m: { name: string }) => m.name === witness.name);
        expect(metric.raw).toEqual(programMetrics(lowerTs(checkSource(witness.source)).code));
        expect(metric.result).toEqual(witness.result);
    }
});
