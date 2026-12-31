import { expect, test } from 'bun:test';
import { checkSource, checkSourceWithItems } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { requirements } from '../src/frontend/constraints.ts';
import { hashStructural, type StructuralHashValue } from '../src/structural-hash.ts';

const identity = 'accept :: (mut a) => mut a where Hashable(a)\nfn accept(mut x) { x }\n';

test('accepts structural and transparent nominal key types', () => {
    const program = checkSource(`type Tree(a) = [Leaf(a), Node(Tree(a), Tree(a))]
type Wrapped(a) = {value: a}
${identity}
{
    let byte = U8.fromInteger(255)
    let word = U32.fromInteger(12)
    let wide = U64.fromInteger(42)
    accept((1, byte, word, wide, true, 'é', "hello", (), {a: 1}, Case(1), [1, 2],
            Option.Some(1), Result.Ok(1), Tree.Node(Tree.Leaf(1), Tree.Leaf(2)),
            Wrapped.({value: 1})))
}
`);
    verifyTypedProgram(program);
});

test('rejects unsupported keys even inside structural or nominal data', () => {
    for (const source of [
        'accept(0.25)',
        'accept((1, 0.25))',
        'accept([Option.Some(0.25)])',
        'accept(Result.Ok(0.25))',
        'accept(Case({field: 0.25}))',
        'accept(fn (x) x)',
        'type Wrapped = Float\naccept(Wrapped.(0.25))',
        'type opaque Hidden = Int\naccept(Hidden.(1))',
        'type opaque Hidden = Int\nimpl Hidden { derive eq }\naccept(Hidden.(1))',
        'type linear Token = Int\naccept(Token.(1))',
    ])
        expect(() => checkSource(identity + source)).toThrow(
            expect.objectContaining({ code: 'not-hashable' }),
        );
    const key = { tag: 'con' as const, name: 'Int', args: [] };
    for (const name of ['Vector', 'Chan', 'Map', 'Set'])
        expect(
            requirements(
                'Hashable',
                { tag: 'con', name, args: name === 'Map' ? [key, key] : [key] },
                new Map(),
                () => false,
            ),
        ).toBeUndefined();
});

test('Hashable supplies equality, copy and drop evidence through checked IR', () => {
    const source = `same :: (mut t) => mut Bool where Hashable(t)
fn same(mut x) {
    let unused = dup(~x)
    let mut copy = dup(~x)
    x == copy
}
fn forward(mut x) { same(x) }
forward("value")
`;
    const program = checkSource(source);
    for (const unit of program.units.slice(0, 2))
        expect(unit.signature.bounds).toEqual([{ parameter: 0, predicate: 'Hashable' }]);
    expect(executeTypedProgram(program, {})).toBe(true);
    const broken = structuredClone(program);
    delete broken.units[0]!.signature.bounds;
    expect(() => verifyTypedProgram(broken)).toThrow(/Comparable|Copyable|Droppable/);
});

test('combines Hashable predicates with method requirements', () => {
    const { program, items } = checkSourceWithItems(`type Box = Int
impl Box { fn value(x) { 1 } }
accept :: (a, mut b) => Int where [Hashable(a), a.value : (a) => Int, Hashable(b)]
fn accept(x, mut y) { x.value() }
accept(Box.(0), "value")
`);
    expect(items.find((item) => item.name === 'accept')?.type).toMatch(
        /where \[a\.value : .*, Hashable\(a\), Hashable\(b\)\]$/,
    );
    expect(executeTypedProgram(program, {})).toBe(1);
});

const vectors: readonly (readonly [StructuralHashValue, bigint])[] = [
    [0n, 0x2bd2f3b4ca8a517bn],
    [-1n, 0xbace073f66231a00n],
    [-(2n ** 63n), 0xc4c9180d380c01d5n],
    [{ kind: 'word', type: 'U8', value: 255n }, 0xafc87c33ac993785n],
    [{ kind: 'word', type: 'U32', value: 0x80000000n }, 0x596bc8d6fae2a6d6n],
    [{ kind: 'word', type: 'U64', value: 0xffffffffffffffffn }, 0xa47047ea0310228fn],
    [false, 0xdc318bb8f350d4e4n],
    [true, 0x24157defe2e2bcc1n],
    [{ kind: 'char', code: 0x1f642 }, 0x586ee0c0552fa549n],
    ['', 0x9a13b8160033e6d3n],
    ['é\0🙂', 0x8099261dd1a5ea56n],
    [null, 0x5159dec8dc3d4a19n],
    [{ kind: 'tuple', items: [] }, 0x5159dec8dc3d4a19n],
    [{ kind: 'tuple', items: [1n, true] }, 0xa8d657852206be98n],
    [{ kind: 'record', items: [1n, true] }, 0xa8d657852206be98n],
    [{ kind: 'list', items: ['a', 'bc'] }, 0x13658b79daf642bbn],
    [{ kind: 'list', items: ['ab', 'c'] }, 0x2220716627b18e20n],
    [{ kind: 'variant', name: 'Option.None', items: [] }, 0x24596d0d1f72def9n],
    [
        { kind: 'variant', name: 'Choice.A', items: [{ kind: 'list', items: [1n] }] },
        0x9c872448019c8ba7n,
    ],
];

test('matches canonical structural hash vectors', () => {
    for (const [value, hash] of vectors) expect(hashStructural(value)).toBe(hash);
});
