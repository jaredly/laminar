import { expect, test } from 'bun:test';
import {
    checkSource,
    compileTs,
    checkProgram,
    MemoryModuleHost,
} from '../backend/checked-source.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { TsNames } from '@/src/backends/ts/names.ts';
import { buildTsPackage } from '@/src/backends/ts/build.ts';
import { gate } from './phase6-gate.ts';

test('names are injective and disambiguate source spellings that resemble suffixes', () => {
    const names = new TsNames([]);
    const spellings = ['x', 'x', 'x_2', 'a-b', 'a_u2d_b', 'class', '_kw_class'].map((hint, k) =>
        names.get(String(k), hint),
    );
    expect(new Set(spellings).size).toBe(spellings.length);
    expect(names.get('0')).toBe('x');
});

test('source names, generic order, module reservations and anonymous closures are deterministic', () => {
    const source =
        'fn rt(mut x) {x}\nfn program(mut x) {rt(x)}\nfn pair(mut x,mut y) {(x,y)}\n(pair(program(1),true),{let mut f = fn (mut x) x\nf(2)})';
    const p = checkSource(source);
    const code = lowerTs(p).code;
    expect(code).toBe(lowerTs(p).code);
    expect(code).toContain('function rt_2<T>(x: T): T');
    expect(code).toContain('function program_2<T>(x: T): T');
    expect(code).toContain('function pair<T,U>(x: T,y: U)');
    expect(code).not.toContain('unit_u2f_');
    expect(code).toContain('rt.closure(');
});

test('module functions use readable names while preserving identity across collisions and relocation', () => {
    const compile = (root: string) => {
        const program = checkProgram(
            {
                id: `${root}/main.lm`,
                path: `${root}/main.lm`,
                text: 'import Left\nimport Right\n(Left.make(1), Right.make(2))',
            },
            {
                host: new MemoryModuleHost({
                    [`${root}/Left.lm`]:
                        'type Left := Int\nfn offset(mut x) {x + 10}\nimpl Left {fn make(mut x) {offset(x)}}',
                    [`${root}/Right.lm`]:
                        'type Right := Int\nfn offset(mut x) {x + 20}\nimpl Right {fn make(mut x) {offset(x)}}',
                }),
            },
        );
        expect(compileTsJavaScript(program).program.main()).toEqual([11, 22]);
        return lowerTs(program).code;
    };
    const code = compile('/first');
    expect(code).toContain('function offset(');
    expect(code).toContain('function offset_2(');
    expect(code).not.toContain('_u40_');
    expect(compile('/relocated')).toBe(code);
});

test('shadowing, duplicate bindings, keywords and runtime/helper collisions preserve identity', () => {
    gate(
        [
            {
                name: 'shadowing and closure',
                source: '{let mut x = 1\nlet mut f = fn (mut x) x\n(f(2),x)}',
            },
            {
                name: 'duplicate nested names',
                source: '{let mut x = 1\nlet mut y = {let mut x = 2\nx}\n(x,y)}',
            },
            {
                name: 'keywords and helper parameters',
                source: 'fn class(mut matched, mut rt, mut pending) {(matched,rt,pending)}\nclass(1,2,3)',
            },
            {
                name: 'module and runtime collisions',
                source: 'fn rt(mut x) {x}\nfn program(mut x) {rt(x)}\nprogram(7)',
            },
            {
                name: 'setter callback cannot shadow a source place',
                source: 'fn first(mut ~(x, y), mut go) ~{match go {true -> x; false -> again(~(x, y), true)}}\nfn again(mut ~pair, mut go) ~{first(~pair, go)}\n{let mut v = (1,2)\n{let l = ~again(~v,false)\nl := 10\n()}\nv}',
            },
            {
                name: 'escaped source names',
                source: 'fn f(mut a_b, mut a_u5f_b) {(a_b,a_u5f_b)}\nf(1,2)',
            },
        ],
        'names_stage4',
        [false, true],
    );
}, 180_000);

test('declarations include only the transitive nominal graph and share public generic names', () => {
    const source = `type Tree(a) := [Leaf(a), Branch(Tree(a))]
type A := [StopA, MoreA(B)]
type B := [StopB, MoreB(A)]
type T(a) := [Wrap(a)]
type Unused := [Ignore]
fn identity(mut x) {x}
fn keepTree(mut x: Tree(Int)) {x}
fn keepA(mut x: A) {x}
fn option(mut x) {Some(x)}
fn keepT(mut x: T(Int)) {x}
`;
    const options = {
        exports: ['identity', 'keepTree', 'keepA', 'option', 'keepT'].map((name) => ({ name })),
    };
    const p = checkSource(source);
    const moduleSource = compileTs(p, options).code;
    expect(moduleSource).toBe(compileTs(p, options).code);
    const build = buildTsPackage({
        packageName: 'names-stage4',
        moduleSource,
        consumerSource: `import {identity,keepTree,keepA,option,type Tree,type A,type B,type Option} from 'names-stage4';
const tree: Tree<number> = {tag:'Branch',items:[{tag:'Leaf',items:[42]}]};
const a: A = {tag:'MoreA',items:[{tag:'MoreB',items:[{tag:'StopA',items:[]}]}]};
const b: B = {tag:'StopB',items:[]};
const o: Option<boolean> = option(true);
console.log(JSON.stringify([identity('ok'),keepTree(tree),keepA(a),b,o]));`,
    });
    try {
        expect(build.declaration).toContain('function identity<T>(x: T): T;');
        for (const n of ['Tree<T>', 'Option<T>', 'T_2<T>', 'A', 'B'])
            expect(build.declaration).toContain(`export type ${n} =`);
        for (const n of ['Unused', 'type List<', 'N_Tree', 'N_Option', 'unit_u2f_'])
            expect(build.declaration).not.toContain(n);
        for (const run of build.consumerRuns) expect(JSON.parse(run.stdout)[0]).toBe('ok');
    } finally {
        build.cleanup();
    }
}, 120_000);

test('nominal types disambiguate runtime names', () => {
    const source = 'type Channel(a) := [Box(a)]\nfn keep(x: Channel(Int)) {x}';
    const build = buildTsPackage({
        packageName: 'nominal-collision',
        moduleSource: compileTs(checkSource(source), { exports: [{ name: 'keep' }] }).code,
        consumerSource: `import {keep,type Channel_2} from 'nominal-collision';
const value: Channel_2<number> = {tag:'Box',items:[7]};
console.log(JSON.stringify(keep(value)));`,
    });
    try {
        expect(build.declaration).toContain('export type Channel_2<T>');
        for (const run of build.consumerRuns)
            expect(JSON.parse(run.stdout)).toEqual({ tag: 'Box', items: [7] });
    } finally {
        build.cleanup();
    }
}, 120_000);
