import { executionEnabled } from '../backend/backends.ts';
import { Declaration, References } from '@/src/backend/reachable.ts';
import { expect, it } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { importNode, reachableGo } from '@/src/backends/go/reachable.ts';
import { goTypes } from '@/src/backends/go/types.ts';
const compile = (source: string) => compileSource(source, { target: goTarget('test') });
const execute = executionEnabled('go') ? it : it.skip;

it('uses primitives directly and prunes unused helpers, layouts and imports', () => {
    const code = compile('true').code;
    expect(code).not.toMatch(/type [LA]\d+/);
    expect(code).not.toContain('type ');
    expect(code).not.toContain('func printNumber');
    expect(code).not.toContain('func printString');
    expect(code).not.toContain('"math"');
    expect(code).not.toContain('"strconv"');
    expect(code).toContain(') bool');
});
it('names nominal types, union tags, tuple and lens layouts', () => {
    const code = compile(
        'type Choice = [A, B]\nfn inspect(mut ~x) {dup(~x)}\n{let mut x = Choice.A\n (inspect(~x), 1)}',
    ).code;
    expect(code).toContain('type Choice struct');
    expect(code).toContain('Choice_A');
    expect(code).toContain('type Lens_Choice struct');
    expect(code).toContain('type Tuple_Choice_Int struct');
    expect(code).not.toMatch(/type [LA]\d+/);
});
it('deduplicates equivalent backing definitions without sharing cells', () => {
    const code = compile(
        'fn pass(mut ~x) ~x\n{let mut x = 1\n let mut y = 2\n pass(~x) := 3\n pass(~y) := 4\n (x, y)}',
    ).code;
    expect(code.match(/type Backing_\w+ struct/g)).toHaveLength(1);
    expect(code.match(/new\(Backing_\w+\)/g)).toHaveLength(2);
});
it('does not retain helpers named only in string literals', () => {
    const code = compile('"printNumber formatNumber math strconv"').code;
    expect(code).toContain('func printString');
    expect(code).not.toContain('func printNumber');
    expect(code).not.toMatch(/func \w*_display_u40_display\(/);
    expect(code).not.toContain('"math"');
});
it('registers string helpers for reachable Float interpolation and prunes unused ones', () => {
    const float = compile('fn text(x: Float): String { "${x}" }\ntext(1.5)').code;
    expect(float).toMatch(/func \w*_display_u40_display\(value float64\) string/);
    expect(float).not.toContain('func quoteDisplay');
    const int = compile('fn text(x: Int): String { "${x}" }\ntext(3)').code;
    expect(int).not.toMatch(/_display_u40_display\(/);
    expect(compile('(1, true)').code).not.toMatch(/_display_u40_display\(/);
});
it('keeps names stable when unrelated types and ABI declarations are added', () => {
    const a = compile('fn id(mut x) x\nid((1, true))').concrete();
    const b = compile('fn id(mut x) x\n(id((1, true)), id("unrelated"))').concrete();
    const an = goTypes(a, []),
        bn = goTypes(b, []);
    for (const l of a.layouts) {
        const other = b.layouts.find((x) => x.key === l.key);
        if (other) expect(an.names.get(l.id)).toBe(bn.names.get(other.id));
    }
    for (const abi of a.abis) {
        const other = b.abis.find((x) => x.key === abi.key);
        if (other) expect(an.abis.get(abi.id)).toBe(bn.abis.get(other.id));
    }
});
/** A reference graph in which each named owner mentions the given symbols. */
const mentions = (graph: Record<string, string[]>): References => {
    const refs = new References();
    for (const [owner, uses] of Object.entries(graph))
        refs.within(owner, () => uses.forEach((name) => refs.use(name)));
    return refs;
};
it('prunes unreachable declaration cycles while retaining reachable cycles', () => {
    const result = reachableGo(
        {
            declarations: [
                new Declaration('Node', 'type Node struct { next *Node; run Callback }', [
                    'Node',
                    'Callback',
                ]),
                new Declaration('Callback', 'type Callback func(Node) Node', ['Node']),
                new Declaration('Dead', 'type Dead struct { next *Dead }', ['Dead']),
            ],
            functions: [
                {
                    signature: 'func main()',
                    body: ['var n Node', '_ = n', '// Dead', 'println(`Dead`)'],
                },
            ],
        },
        mentions({ main: ['Node'] }),
    );
    expect(result.declarations).toHaveLength(2);
    expect(result.declarations?.join('\n')).not.toContain('type Dead');
});
it('follows recorded mentions, not the spelling of names in printed text', () => {
    const result = reachableGo(
        {
            declarations: [
                new Declaration('Node', 'type Node struct { Dead bool; run Callback }', [
                    'Callback',
                ]),
                new Declaration('Callback', 'type Callback func(Node) Node', ['Node']),
                new Declaration('Dead', 'type Dead struct { next *Dead }', ['Dead']),
            ],
            functions: [
                { signature: 'func main()', body: ['var n Node', '_ = n', 'var Dead int'] },
            ],
        },
        mentions({ main: ['Node'] }),
    );
    expect(result.declarations?.map(String)).toEqual([
        'type Node struct { Dead bool; run Callback }',
        'type Callback func(Node) Node',
    ]);
});
it('keeps functions that a kept function mentions or declares it uses', () => {
    const result = reachableGo(
        {
            functions: [
                { signature: 'func leaf() int', body: ['return 1'] },
                { signature: 'func viaUses() int', uses: ['leaf'], body: ['return leaf()'] },
                { signature: 'func viaMention() int', body: ['return viaUses()'] },
                { signature: 'func dead() int', body: ['return leaf()'] },
                { signature: 'func main()', body: ['_ = viaMention()'] },
            ],
        },
        mentions({ main: ['viaMention'], viaMention: ['viaUses'] }),
    );
    expect(result.functions?.map((f) => f.signature)).toEqual([
        'func leaf() int',
        'func viaUses() int',
        'func viaMention() int',
        'func main()',
    ]);
});
it('keeps an import only when a kept declaration or function mentions it', () => {
    const result = reachableGo(
        {
            imports: ['fmt', 'os', 'os/exec', 'sync', 'strings'],
            declarations: [
                new Declaration('lock', 'var lock sync.Mutex', [importNode('sync')]),
                new Declaration('unused', 'var unused strings.Builder', [importNode('strings')]),
            ],
            functions: [
                {
                    signature: 'func run()',
                    uses: [importNode('os/exec')],
                    body: ['exec.Command("ls")'],
                },
                { signature: 'func dead()', body: ['os.Exit(1)'] },
                { signature: 'func main()', body: ['fmt.Println("hi")', 'run()', 'lock.Lock()'] },
            ],
        },
        mentions({
            main: ['run', 'lock', importNode('fmt')],
            dead: [importNode('os')],
        }),
    );
    // `os` appears in the printed text of a dead function only; `strings` in a dead declaration.
    expect(result.imports).toEqual(['fmt', 'os/exec', 'sync']);
    expect(result.functions?.map((f) => f.signature)).toEqual(['func run()', 'func main()']);
});
it('roots explicitly effectful declarations and follows their dependencies', () => {
    const result = reachableGo({
        declarations: [new Declaration('initial', 'var initial = effect()', ['effect'], true)],
        functions: [
            { signature: 'func effect() int', body: ['return 1'] },
            { signature: 'func dead()', body: [] },
            { signature: 'func main()', body: [] },
        ],
    });
    expect(result.functions?.map((f) => f.signature)).toEqual(['func effect() int', 'func main()']);
});

it('roots package initializer effects and all init functions', () => {
    const result = reachableGo(
        {
            declarations: ['var initial = effect()'],
            functions: [
                { signature: 'func effect() int', body: ['return 1'] },
                { signature: 'func first()', body: [] },
                { signature: 'func second()', body: [] },
                { signature: 'func init()', body: ['first()'] },
                { signature: 'func init()', body: ['second()'] },
                { signature: 'func main()', body: [] },
            ],
        },
        // Both `init` functions are one owner here, as for a name used twice.
        mentions({ initial: ['effect'], init: ['first', 'second'] }),
    );
    expect(result.functions).toHaveLength(6);
});

for (const [name, source, expected] of [
    ['scalar primitives', '(1, true, "text")', [1, true, 'text']],
    ['recursive nominal data', '[1, 2, 3]', [1, 2, 3]],
    [
        'nominal tags',
        'type Choice = [A, B]\nfn pick(mut x) {match x {Choice.A -> 1; B -> 2}}\n(pick(A), pick(B))',
        [1, 2],
    ],
    [
        'distinct cells sharing backing type',
        'fn pass(mut ~x) ~x\n{let mut x = 1\n let mut y = 2\n pass(~x) := 3\n pass(~y) := 4\n (x, y)}',
        [3, 4],
    ],
    ['captured callable ABI', 'fn maker(mut n) {fn (mut x) {n + x}}\nmaker(2)(3)', 5],
    [
        'unit nominal name collision',
        'type Unit = [A, B]\n(Unit.A, ())',
        [{ kind: 'variant', name: 'A', items: [] }, null],
    ],
    [
        'tuple nominal name collision',
        'type Tuple_Float_Float = [A, B]\n(Tuple_Float_Float.A, (1, 2))',
        [{ kind: 'variant', name: 'A', items: [] }, [1, 2]],
    ],
    ['runtime helper source names', 'fn print_Choice(mut x) {x + 1}\nprint_Choice(2)', 3],
] as const)
    execute(
        `type presentation Go: ${name}`,
        async () => {
            expect(await buildAndRunGo(compile(source).code)).toEqual([expected]);
        },
        60000,
    );

execute(
    'Go: interpolates a Float in a standalone program',
    async () => {
        const source = 'fn text(x: Float): String { "${x}" }\n{text(1.5)}';
        expect(await buildAndRunGo(compile(source).code)).toEqual(['1.5']);
    },
    60000,
);
