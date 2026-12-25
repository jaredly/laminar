import { expect, test } from 'bun:test';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { checkSource } from '../backend/checked-source.ts';
import { gate, type Sample } from './phase6-gate.ts';

// TypeScript cannot narrow an open union to a case by its tag, so patterns nested in the case's
// payload need its type spelled out. Every sample is type-checked by strict `tsc`, then compared
// with the reference evaluator, in release and debug builds and both integer modes.
const types = `type F = [Busy, Other(String)]
type G = [Leaf(F), Both(F, Int)]
`;
const samples: Sample[] = [
    {
        name: 'nested case without a payload',
        source: `describe :: ([Db(F), ...a]) => String
fn describe(e) { match e {
    Db(Busy) -> "busy"
    _ -> "else"
} }
(describe(Db(Busy)), describe(Db(F.Other("x"))), describe(Zed))`,
    },
    {
        name: 'nested case with a payload',
        source: `describe :: ([Db(F), ...a]) => String
fn describe(e) { match e {
    Db(Other(s)) -> s
    _ -> "else"
} }
(describe(Db(Busy)), describe(Db(F.Other("x"))), describe(Zed))`,
    },
    {
        name: 'two levels, tuples and several payloads',
        source: `describe :: ([Db(G), Io((Int, F)), ...a]) => String
fn describe(e) { match e {
    Db(Leaf(Busy)) -> "leaf busy"
    Db(Both(Other(s), 2)) -> s
    Db(Leaf(Other(s))) -> s
    Io((1, Other(s))) -> s
    _ -> "else"
} }
(
    describe(Db(Leaf(Busy))),
    describe(Db(Both(F.Other("both"), 2))),
    describe(Db(Both(F.Other("both"), 3))),
    describe(Db(Leaf(F.Other("leaf")))),
    describe(Io((1, F.Other("io")))),
    describe(Io((1, Busy))),
    describe(Zed),
)`,
    },
    {
        name: 'nested in a record payload',
        source: `describe :: ([Db({f: F, n: Int}), ...a]) => String
fn describe(e) { match e {
    Db({f: Other(s), n: 1}) -> s
    _ -> "else"
} }
(describe(Db({f: F.Other("x"), n: 1})), describe(Db({f: Busy, n: 1})), describe(Zed))`,
    },
    {
        name: 'open unions inside open unions',
        source: `describe :: ([Db([Busy, Other([In(String), ...c]), ...b]), ...a]) => String
fn describe(e) { match e {
    Db(Busy) -> "busy"
    Db(Other(In(s))) -> s
    _ -> "else"
} }
(
    describe(Db(Busy)),
    describe(Db(Other(In("x")))),
    describe(Db(Other(Out))),
    describe(Db(Unknown)),
    describe(Zed),
)`,
    },
    {
        name: 'open union inside a nominal type',
        source: `type N(r) = [Mk(r)]
describe :: (N([Db(F), ...a])) => String
fn describe(e) { match e {
    Mk(Db(Other(s))) -> s
    _ -> "else"
} }
(describe(Mk(Db(F.Other("x")))), describe(Mk(Db(Busy))), describe(Mk(Zed)))`,
    },
    {
        name: 'generic payload',
        source: `pick :: ([Db([None, Some(b)]), ...a], b) => b
fn pick(e, fallback) { match e {
    Db(Some(value)) -> value
    _ -> fallback
} }
(pick(Db(None), 1), pick(Db(Some(3)), 1), pick(Zed, 4))`,
    },
    {
        name: 'wildcard that returns the whole value',
        source: `settle :: ([Db(F), ...a]) => [Db(F), ...a]
fn settle(e) { match e {
    Db(Other(_)) -> Db(Busy)
    rest -> rest
} }
(settle(Db(F.Other("x"))), settle(Db(Busy)), settle(Zed))`,
    },
    {
        name: 'borrowed match',
        source: `bump :: (mut ~[Db([In(F, Int), ...b]), ...a]) => ()
fn bump(mut ~e) { match ~e {
    Db(In(Other(s), n)) -> {
        s := "changed"
        n := n + 1
    }
    _ -> ()
} }
{
    let mut a = Db(In(F.Other("x"), 1))
    let mut b = Db(In(F.Busy, 1))
    let mut c = Zed
    bump(~a)
    bump(~b)
    bump(~c)
    (a, b, c)
}`,
    },
];

test('nested patterns beside a wildcard over an open union type-check and run', () => {
    gate(
        samples.map((s) => ({ ...s, source: types + s.source })),
        'open_union_patterns',
        [false, true],
    );
}, 180_000);

test('a closed union is narrowed by its tag, without assertions', () => {
    const code = lowerTs(
        checkSource(`${types}describe :: ([Db(F), Zed]) => String
fn describe(e) { match e {
    Db(Other(s)) -> s
    _ -> "else"
} }
describe(Db(Busy))`),
    ).code;
    expect(code).toContain('matched.items[0].tag === "Other"');
    expect(code).not.toContain('matched as');
});
