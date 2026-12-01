import { expect, test } from 'bun:test';
import { buildTs, runtimeSource } from '../../src/backends/ts/build.ts';
import { compileTs, checkSource } from '../../src/compiler.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';
import { checkedEntry } from '../../src/entry-boundary.ts';
import { gate } from './phase6-gate.ts';
import { throwsSamples } from '../backend/throws-samples.ts';
import { diSamples } from '../backend/di-samples.ts';
test('Phase 6 explicit throws and dependency programs, strict batch, both Int modes and runtimes', () => {
    gate(
        [
            ...throwsSamples,
            ...diSamples
                .filter(
                    ([name]) =>
                        ![
                            'function sent over a channel needs the receiver',
                            'spawn passes ambient entries',
                        ].includes(name),
                )
                .map(([name, source]) => ({ name, source })),
        ],
        'p6',
    );
}, 180_000);

test('Phase 6 dependency snapshots, checked cleanup and deep injected tail continuations', () => {
    const injected =
        'f :: (Int) ={depth: Int}> Int\nfn f(n) {if !n > 0 then {inject depth = !n\nf(n - 1)} else #depth}\n{inject depth = 99\n(f(COUNT),#depth)}';
    gate(
        [
            {
                name: 'supplied escaping closure snapshots vector and context',
                source: '// laminar: dual\nfn mk() {inject v = [:7:]\ninject read = fn () {let mut x = dup(#v)\nx[0] := 8\n(x,#v)}\n#read}\n{let f = mk()\nlet g = f\ninject v = [:99:]\n(f(),g(),#v)}',
            },
            {
                name: 'checked failure restores shadowed entry',
                source: 'fn fail() {inject x = 2\nthrow Boom(#x)}\n{inject x = 1\nlet n = try {fail()} catch {Boom(n) -> n}\n(n,#x)}',
            },
            {
                name: 'deep tail injection',
                source: injected.replace('COUNT', '30000'),
                oracleSource: injected.replace('COUNT', '30'),
            },
            // A fixed cleanup count keeps the deep oracle bounded, while every generated
            // frame still owns checked-error/borrowed continuation work.
            {
                name: 'deep tail throw closes outer temporary once',
                source: 'fn noisy() ~{lens x <- 7\ntry {print("close ${x}")} catch {IoError(_) -> ()}}\nfn loop(n,~x) {if !n == 0 then throw Stop else loop(n - 1,~x)}\ntry {loop(30000,~noisy())} catch {Stop -> 9}',
                oracleSource:
                    'fn noisy() ~{lens x <- 7\ntry {print("close ${x}")} catch {IoError(_) -> ()}}\nfn loop(n,~x) {if !n == 0 then throw Stop else loop(n - 1,~x)}\ntry {loop(30,~noisy())} catch {Stop -> 9}',
            },
        ],
        'witness',
        [true, false],
    );
}, 180_000);

test('Phase 6 generated context-finally and supplied affine misuse witnesses', () => {
    const scenarios = [
        {
            name: 'context',
            body: `const rt=createRuntime({debug:true});return rt.inject('x',1,()=>{
    const skipped=rt.closure((n:number)=>()=>n,[7] as const);
    try {rt.inject('x',skipped,()=>{throw new LaminarTrap('witness');});}catch(e){if(!(e instanceof LaminarTrap))throw e;}
    const afterTrap=rt.need<number>('x');
    try {rt.inject('x',2,()=>{throw new LaminarThrow({tag:'Fail',items:[]});});}catch(e){if(!(e instanceof LaminarThrow))throw e;}
    const saved=rt.inject('x',3,()=>rt.supply(()=>{throw new LaminarThrow(rt.need('x'));}));
    try {saved();}catch(e){if(!(e instanceof LaminarThrow)||e.value!==3)throw e;}
    const trapped=rt.inject('x',4,()=>rt.supply(()=>{throw new LaminarTrap('witness');}));
    try {trapped();}catch(e){if(!(e instanceof LaminarTrap))throw e;}
    return [afterTrap,rt.need('x'),rt.disposalCount(),skipped()];});`,
            expected: { result: [1, 1, 0, 7] },
        },
        ...['call-dispose', 'dispose-call', 'dispose-dispose', 'call-call'].map((name) => ({
            name,
            body: `const rt=createRuntime({debug:true});const fn=rt.supply(rt.closure((n:number)=>()=>n,[7] as const));${name
                .split('-')
                .map((op) => (op === 'call' ? 'fn();' : 'rt.dispose(fn);'))
                .join('')}return null;`,
            expected: { trap: 'affine-twice' },
        })),
    ];
    const entries = scenarios.map((s) => ({
        name: s.name,
        source: runtimeSource() + `\nexport function main(){${s.body}}`,
        expected: s.expected,
    }));
    const build = buildTs(entries);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs)
        expect(run.result).toEqual(entries.find((e) => e.name === run.name)!.expected);
    build.cleanup();
}, 60_000);

test('Phase 6 call invocation catch excludes throwing normal cleanup; traps skip cleanup', () => {
    const samples = [];
    for (const ints of ['default', 'exact'] as const)
        for (const debug of [true, false]) {
            // Verified cleanup cannot declare checked errors. Instrument its actual scoped
            // continuation to test the invocation boundary against a host/runtime extension
            // raising during finish: a second finish would trap restoration-twice.
            const p = checkSource(
                checkedEntry(
                    'fn temp() ~{lens x <- 7\n()}\nfn ignore(n,~x) {10 / n}\ntry {ignore(2,~temp())} catch {DivisionByZero -> 9}',
                ),
            );
            samples.push({
                name: 'cleanup_' + ints + '_' + debug,
                source:
                    compileTs(p, { ints, debug }).code +
                    `\nconst originalScoped=rt.scoped;let armed=true;rt.scoped=<R,W>(inner:Lens<R,W>,close:()=>void):Lens<R,W>=>{if(!armed)return originalScoped(inner,close);armed=false;return originalScoped(inner,()=>{close();throw new LaminarThrow({tag:'DivisionByZero',items:[]});});};`,
                expected: {
                    result: {
                        tag: 'CorpusReturned',
                        items: [ints === 'exact' ? { bigint: '9' } : 9],
                    },
                },
                stdout: '',
            });
            const trap = checkSource(
                checkedEntry(
                    'fn temp() ~{lens x <- 7\ntry {print("cleanup")} catch {IoError(_) -> ()}}\nfn stop(~x) {if true then panic("witness") else print("unreachable")}\ntry {stop(~temp())} catch {IoError(_) -> ()}',
                ),
            );
            samples.push({
                name: 'trap_' + ints + '_' + debug,
                source: compileTs(trap, { ints, debug }).code.replace(
                    "scalarError('Panic',a0)",
                    "(()=>{throw new LaminarTrap('witness');})()",
                ),
                expected: { trap: 'witness' },
                stdout: '',
            });
        }
    const build = buildTs(samples);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs) {
        const e = samples.find((e) => e.name === run.name)!;
        expect(run.result).toEqual(e.expected);
        expect(run.stdout).toBe(e.stdout);
    }
    build.cleanup();
}, 60_000);

test('Phase 6 direct-style task and network diagnostics are stable', () => {
    for (const source of [
        'listen(0)',
        '{let c = chanNew()\nchanSend(c,1)}',
        'sleep(1)',
        'spawn(fn () ())',
    ])
        expect(() => compileTs(checkSource(checkedEntry(source)))).toThrow(
            expect.objectContaining({ code: 'unsupported-import' }),
        );
});

test('Phase 6 verified IR injected tail lens result keeps iterative restoration', () => {
    const program = (count: number) => {
        const p = structuredClone(
            checkSource(
                checkedEntry(
                    `fn pick(n,~x) ~{match (!n == 0) {true -> x; false -> pick(n - 1,~x)}}\n{let x = 7\npick(${count},~x) := 9\nx}`,
                ),
            ),
        );
        const u = p.units.find((u) => u.definition === 'unit/definition/pick')!;
        const f = u.functions[0]!,
            body = f.body,
            value = u.id + '/dep',
            result = u.id + '/injected';
        // The source lens-block grammar cannot spell injection. This independently
        // verified generic-IR fixture exercises the backend's flow-result contract.
        f.body = {
            origin: body.origin,
            instructions: [
                {
                    op: 'constant',
                    out: { id: value, type: { tag: 'plain', value: { tag: 'tuple', items: [] } } },
                    value: null,
                    origin: body.origin,
                },
                {
                    op: 'inject',
                    out: { id: result, type: f.type.result },
                    name: 'witness',
                    value,
                    body,
                    origin: body.origin,
                },
            ],
            cleanup: [],
            result,
        };
        return p;
    };
    const expected = executeTypedProgram(program(30));
    const p = program(20000),
        samples = [];
    for (const ints of ['default', 'exact'] as const)
        for (const debug of [true, false])
            samples.push({
                name: 'inject_lens_' + ints + '_' + debug,
                source:
                    compileTs(p, { ints, debug }).code.replace(
                        'export function main(',
                        'function programMain(',
                    ) +
                    '\nexport function main(host:TsHost={}){const value=programMain(host);return [value,rt.context().size] as const;}',
            });
    const build = buildTs(samples);
    expect(build.tscInvocations).toBe(1);
    for (const run of build.runs)
        expect(run.result).toEqual({
            result: [
                {
                    tag: 'CorpusReturned',
                    items: [run.name.includes('exact') ? { bigint: '9' } : 9],
                },
                0,
            ],
        });
    expect(expected).toEqual({ kind: 'variant', name: 'CorpusReturned', items: [9] });
    build.cleanup();
}, 60_000);
