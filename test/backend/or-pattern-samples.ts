/**
 * Programs with arms of several patterns, and what each gives. `«P | Q» -> body;;` marks such an
 * arm, so that a test can also write it out as an arm for each pattern, which must do the same.
 */

/** The source with each marked arm written once, as `P | Q -> body`. */
export const asOneArm = (source: string): string =>
    source.replace(/«|»/g, '').replaceAll(';;', ';');
/** The source with each marked arm written as an arm for each of its patterns. */
export const writtenOut = (source: string): string =>
    source.replace(
        /«(mut )?(.*?)» -> ([^]*?);;/g,
        (_, mut = '', pats, body) =>
            (pats as string)
                .split(' | ')
                .map((pat) => `${mut}${pat} -> ${body}`)
                .join('; ') + ';',
    );

export type OrPatternSample = {
    name: string;
    /**
     * The program with its marks, for `asOneArm` or `writtenOut`. It is not named `source` because it
     * does not parse: test/ts/phase6-corpus.test.ts runs every sample here that has one as it is.
     */
    marked: string;
    expected: unknown;
    /** What it prints. */
    output?: string;
    /** The marked arm holds a match with an unmarked one. */
    nested?: true;
    /** How many closures are dropped, not counting those that can run only once and have. */
    disposed?: number;
};

const variant = (name: string, ...items: unknown[]) => ({ kind: 'variant', name, items });
const TOKEN = `type linear Token = Int
fn finish(mut token) { match token { mut Token.(n) -> n } }
`;
const ONCE = `type V = [A(once () ={![]}> Int, once () ={![]}> Int), B(once () ={![]}> Int)]
fn make(mut n: Int) { fn () n }
`;
const THROWS = `fn g(n) {
    if n == 0 { throw A(1) } else if n == 1 { throw B(2) } else if n == 2 { throw C("x") } else { n }
}
`;
const PAIR = 'type T<a, b> = [A(a, b), B(b, Bool, a), C]\n';

export const orPatternSamples: OrPatternSample[] = [
    // Matching a value.
    {
        name: 'each pattern reaches the one body with its own payload',
        marked: `fn f(v: [A(Int, String), B(String, Int), C]) { match v { «A(n, s) | B(s, n)» -> (n + 1, s);; C -> (0, "c") } }
(f(A(1, "a")), f(B("b", 2)), f(C))`,
        expected: [
            [2, 'a'],
            [3, 'b'],
            [0, 'c'],
        ],
    },
    {
        name: 'patterns are tried in order, across arms too',
        marked: `fn f(v: [A(Int, Int), B(Int)]) { match v { A(1, _) -> -1; «A(2, x) | A(x, 2) | B(x)» -> x;; A(x, y) -> x * 100 + y } }
(f(A(1, 2)), f(A(2, 7)), f(A(7, 2)), f(A(2, 2)), f(B(5)), f(A(3, 4)))`,
        expected: [-1, 7, 7, 2, 5, 304],
    },
    {
        name: 'a pattern that fails on its last part leaves the value for the next',
        marked: `fn f(v: (String, Option<Int>, Int)) { match v { «(s, Some(n), 1) | (s, Some(_), n)» -> (s, n);; (s, None, n) -> (s, 0 - n) } }
(f(("a", Some(5), 1)), f(("b", Some(5), 2)), f(("c", None, 1)))`,
        expected: [
            ['a', 5],
            ['b', 2],
            ['c', -1],
        ],
    },
    {
        name: 'the body runs once',
        marked: `fn f(v: [A(Int), B(Int), C(Int)], mut ~count: mut ~Int) { match v { «A(x) | B(x) | C(x)» -> { count = !count + 1
 x };; } }
{ let mut n = 0
 let a = f(A(1), ~n)
 let b = f(B(2), ~n)
 let c = f(C(3), ~n)
 (a, b, c, n) }`,
        expected: [1, 2, 3, 3],
    },
    {
        name: 'nested, literal, list and record patterns',
        marked: `fn f(v) { match v { «[Some({a: x}), ..._] | [None, Some({a: x})]» -> x;; [] -> -1; _ -> -2 } }
fn lit(s) { match s { «"a" | "b" | ""» -> 1;; _ -> 0 } }
(f([Some({a: 4}), None]), f([None, Some({a: 5})]), f([None]), f([]), lit("b"), lit("c"))`,
        expected: [4, 5, -2, -1, 1, 0],
    },
    {
        name: 'the other fields of a record',
        marked: `fn f(v: [A({x: Int, y: Int, z: Int}), B(Int, {y: Int, z: Int})]) { match v { «A({x, ...r}) | B(x, r)» -> (x, r.y, r.z);; } }
(f(A({x: 1, y: 2, z: 3})), f(B(4, {y: 5, z: 6})))`,
        expected: [
            [1, 2, 3],
            [4, 5, 6],
        ],
    },
    {
        name: 'a linear part is consumed once, whichever pattern had it',
        marked:
            TOKEN +
            `fn f(mut v: [A(Token, Int), B(Int, Token)]) { match v { «mut A(x, _) | B(_, x)» -> finish(x);; } }
(f(A(Token.(3), 0)), f(B(0, Token.(4))))`,
        expected: [3, 4],
    },
    {
        name: 'a part one pattern drops and another binds is disposed of once',
        marked:
            ONCE +
            `fn f(mut v: V) { match v { «mut A(_, g) | B(g)» -> g();; } }
(f(V.A(make(1), make(2))), f(V.B(make(3))))`,
        expected: [2, 3],
        disposed: 1,
    },
    {
        name: 'a part bound and not used is disposed of once',
        marked:
            ONCE +
            `fn f(mut v: V) { match v { «mut A(g, _) | B(g)» -> 1;; } }
(f(V.A(make(1), make(2))), f(V.B(make(3))))`,
        expected: [1, 1],
        disposed: 3,
    },
    {
        name: 'a throw from the body disposes of what the pattern bound, once',
        marked:
            ONCE +
            `fn f(mut v: V, stop: Bool) { match v { «mut A(_, g) | B(g)» -> { if stop { throw Stop } else { () }
 g() };; } }
fn h(mut v: V, stop) { try { f(v, stop) } catch { Stop -> -1 } }
(h(V.A(make(1), make(2)), true), h(V.B(make(3)), true), h(V.B(make(4)), false))`,
        expected: [-1, -1, 4],
        disposed: 3,
    },
    {
        name: 'a closure passed over in a borrowed match is not disposed of',
        marked:
            ONCE +
            `type W = [L(once () ={![]}> Int, Int), R(Int, once () ={![]}> Int)]
fn set(mut ~v: mut ~W) { match ~v { «L(_, n) | R(n, _)» -> { n = !n + 1 };; } }
fn end(mut v: W) { match v { «mut L(g, n) | R(n, g)» -> g() * 10 + n;; } }
{ let mut a = W.L(make(1), 2)
 let mut b = W.R(3, make(4))
 set(~a)
 set(~b)
 (end(a), end(b)) }`,
        expected: [13, 44],
        disposed: 0,
    },
    {
        name: 'a recursive type, matched at two depths',
        marked: `type Tree = [Leaf(Int), Node(Tree, Tree)]
fn f(t: Tree) { match t { «Node(Leaf(a), _) | Node(_, Leaf(a)) | Leaf(a)» -> a;; Node(l, _) -> f(l) } }
{ let deep = Tree.Node(Tree.Leaf(1), Tree.Leaf(2))
 (f(deep), f(Tree.Node(deep, Tree.Leaf(3))), f(Tree.Node(deep, deep))) }`,
        expected: [1, 3, 1],
    },
    {
        name: 'a `...rest` arm takes what the patterns leave',
        marked: `fn f(v: [A(Int), B(Int), C(Int)]) { match v { «A(x) | B(x)» -> x;; ...r -> match r { C(n) -> n * 10 } } }
(f(A(1)), f(B(2)), f(C(3)))`,
        expected: [1, 2, 30],
    },
    {
        name: 'an arm that throws, beside one that does not',
        marked: `fn f(v: [A(Int), B(Int), C]) { match v { «A(x) | B(x)» -> if x > 1 { throw Big(x) } else { x };; C -> 0 } }
fn h(v) { try { f(v) } catch { Big(n) -> n * 100 } }
(h(A(1)), h(B(1)), h(A(2)), h(B(3)), h(C))`,
        expected: [1, 1, 200, 300, 0],
    },
    // Catching.
    {
        name: 'a catch takes either case and throws the rest on',
        marked:
            THROWS +
            `fn f(n) { try { g(n) } catch { «A(x) | B(x)» -> x * 10;; } }
fn h(n) { try { f(n) } catch { C(s) -> if s == "x" { -1 } else { -2 } } }
(h(0), h(1), h(2), h(3))`,
        expected: [10, 20, -1, 3],
    },
    {
        name: 'a catch throws on the part of a payload that no pattern takes',
        marked: `fn g(n) { if n == 0 { throw B(0) } else { throw A(n) } }
fn f(n) { try { g(n) } catch { «A(1) | B(_)» -> 0;; } }
fn h(n) { try { f(n) } catch { A(m) -> m * 10 } }
(h(0), h(1), h(2))`,
        expected: [0, 0, 20],
    },
    {
        name: 'a catch with `...rest` after part of a payload',
        marked:
            THROWS +
            `fn f(n) { try { g(n) } catch { «A(2) | B(_)» -> -1;; ...r -> match r { C(_) -> -2; A(x) -> x } } }
(f(0), f(1), f(2), f(3))`,
        expected: [1, -1, -2, 3],
    },
    {
        name: 'a catch whose body throws leaves by the outer catch, once',
        marked:
            THROWS +
            `fn f(n, mut ~count: mut ~Int) { try { g(n) } catch { «A(x) | B(x)» -> { count = !count + 1
 throw D(x) };; C(_) -> 0 } }
fn h(n, mut ~count: mut ~Int) { try { f(n, ~count) } catch { D(x) -> x + 100 } }
{ let mut n = 0
 let a = h(0, ~n)
 let b = h(1, ~n)
 let c = h(2, ~n)
 (a, b, c, n) }`,
        expected: [101, 102, 0, 2],
    },
    // Matching a lens.
    {
        name: 'each pattern writes back through its own constructor, in its own order',
        marked:
            PAIR +
            `fn set(mut ~v: mut ~T<Int, String>) { match ~v { «A(n, s) | B(s, _, n)» -> { n = !n + 10
 s = "x" };; C -> () } }
{ let mut a = T.A(1, "a")
 let mut b = T.B("b", true, 2)
 let mut c = T.C
 set(~a)
 set(~b)
 set(~c)
 (a, b, c) }`,
        expected: [variant('A', 11, 'x'), variant('B', 'x', true, 12), variant('C')],
    },
    {
        name: 'what a pattern passes over stays, whichever it is',
        marked: `type T = [A(Int, String), B(String, (Int, Int), Int), C({x: Int, y: String, z: Int})]
fn set(mut ~v: mut ~T) { match ~v { «A(n, _) | B(_, (_, n), _) | C({x: _, y: _, z: n})» -> { n = 9 };; } }
{ let mut a = T.A(1, "a")
 let mut b = T.B("b", (2, 3), 4)
 let mut c = T.C({x: 5, y: "c", z: 6})
 set(~a)
 set(~b)
 set(~c)
 (a, b, c) }`,
        expected: [variant('A', 9, 'a'), variant('B', 'b', [2, 9], 4), variant('C', [5, 'c', 9])],
    },
    {
        name: 'patterns that bind nothing leave it all',
        marked: `type T = [A(Int, String), B(String), C]
fn seen(mut ~v: mut ~T) { match ~v { «A(1, _) | B(_)» -> 1;; A(_, _) -> 2; C -> 3 } }
{ let mut a = T.A(1, "a")
 let mut b = T.B("b")
 let mut c = T.A(2, "c")
 let r = (seen(~a), seen(~b), seen(~c))
 (r, a, b, c) }`,
        expected: [[1, 1, 2], variant('A', 1, 'a'), variant('B', 'b'), variant('A', 2, 'c')],
    },
    {
        name: 'a literal that failed changes nothing, and one that matched stays',
        marked: `type T = [A(Int, Int), B(Int)]
fn set(mut ~v: mut ~T) { match ~v { «A(1, n) | A(n, 1) | B(n)» -> { n = !n * 2 };; A(_, _) -> () } }
{ let mut a = T.A(1, 5)
 let mut b = T.A(5, 1)
 let mut c = T.A(1, 1)
 let mut d = T.A(5, 5)
 let mut e = T.B(7)
 set(~a)
 set(~b)
 set(~c)
 set(~d)
 set(~e)
 (a, b, c, d, e) }`,
        expected: [
            variant('A', 1, 10),
            variant('A', 10, 1),
            variant('A', 1, 2),
            variant('A', 5, 5),
            variant('B', 14),
        ],
    },
    {
        name: 'a linear part passed over is still there to consume',
        marked:
            TOKEN +
            `type linear T = [A(Token, Int), B(Int, Token)]
fn set(mut ~v: mut ~T) { match ~v { «A(_, x) | B(x, _)» -> { x = 3 };; } }
fn end(mut v: T) { match v { «mut A(t, n) | B(n, t)» -> finish(t) * 10 + n;; } }
{ let mut a = T.A(Token.(4), 0)
 let mut b = T.B(0, Token.(5))
 set(~a)
 set(~b)
 (end(a), end(b)) }`,
        expected: [43, 53],
    },
    {
        name: 'a part whose type changes, beside one passed over',
        marked: `type T<a, b> = [A(a, b), B(b, a)]
{ let mut v = T.A(1, true)
 let mut w = T.B(false, 2)
 match ~v { «A(x, _) | B(_, x)» -> { let _ = x := "s"
 () };; }
 match ~w { «A(x, _) | B(_, x)» -> { let _ = x := "t"
 () };; }
 (v, w) }`,
        expected: [variant('A', 's', true), variant('B', false, 't')],
    },
    {
        name: 'a throw from the body puts back what matched first',
        marked:
            PAIR +
            `fn set(mut ~v: mut ~T<Int, String>) { match ~v { «A(n, s) | B(s, _, n)» -> { n = !n + 10
 s = "x"
 if !n > 11 { throw Big(!n) } else { () }
 n = 0 };; C -> () } }
fn h(mut ~v: mut ~T<Int, String>) { try { set(~v)
 0 } catch { Big(n) -> n } }
{ let mut a = T.A(1, "a")
 let mut b = T.B("b", true, 2)
 let mut c = T.A(5, "c")
 let r = (h(~a), h(~b), h(~c))
 (r, a, b, c) }`,
        expected: [
            [0, 12, 15],
            variant('A', 0, 'x'),
            variant('B', 'x', true, 12),
            variant('A', 15, 'x'),
        ],
    },
    {
        name: 'a borrowed match nested in another',
        marked: `type T = [A(Option<Int>, String), B(String, Option<Int>)]
fn set(mut ~v: mut ~T) { match ~v { «A(o, _) | B(_, o)» -> match ~o { Some(n) -> { n = !n + 1 }; None -> () };; } }
{ let mut a = T.A(Some(1), "a")
 let mut b = T.B("b", None)
 set(~a)
 set(~b)
 (a, b) }`,
        expected: [variant('A', variant('Some', 2), 'a'), variant('B', 'b', variant('None'))],
    },
    {
        name: 'only reading what a lens lends',
        marked: `type T = [A(Int, String), B(String, Int)]
fn get(~v: ~T) { match ~v { «A(n, _) | B(_, n)» -> !n + 1;; } }
{ let a = T.A(1, "a")
 let b = T.B("b", 2)
 (get(~a), get(~b), a, b) }`,
        expected: [2, 3, variant('A', 1, 'a'), variant('B', 'b', 2)],
    },
    {
        name: 'a match that gives a lens',
        marked: `type T = [A(Int, Int), B(Int), C(Int)]
fn at(mut ~v: mut ~T) ~{ match ~v { «A(_, x) | B(x)» -> x;; C(y) -> y } }
{ let mut a = T.A(1, 2)
 let mut b = T.B(3)
 let mut c = T.C(4)
 let old = (at(~a) := 5, at(~b) := 6, at(~c) := 7)
 (old, a, b, c) }`,
        expected: [[2, 3, 4], variant('A', 1, 5), variant('B', 6), variant('C', 7)],
    },
    {
        name: 'a value match that gives a lens',
        marked: `fn pick(b: [A, B, C], mut ~x: mut ~Int, mut ~y: mut ~Int) ~{ match b { «A | B» -> x;; C -> y } }
{ let mut x = 0
 let mut y = 0
 pick(A, ~x, ~y) = 1
 let old = pick(B, ~x, ~y) := 2
 pick(C, ~x, ~y) = 3
 (old, x, y) }`,
        expected: [1, 2, 3],
    },
    {
        name: 'a recursive part replaced, through a wrapper in one pattern only',
        marked: `type L = [Nil, Cons(Int, L), Wrap(Box)]
type Box = [Box(L)]
fn cut(mut ~v: mut ~L) { match ~v { «Cons(_, r) | Wrap(Box(r))» -> { r = Nil };; Nil -> () } }
{ let mut a = L.Cons(1, L.Cons(2, L.Nil))
 let mut b = L.Wrap(Box.Box(L.Cons(3, L.Nil)))
 cut(~a)
 cut(~b)
 (a, b) }`,
        expected: [
            variant('Cons', 1, variant('Nil')),
            variant('Wrap', variant('Box', variant('Nil'))),
        ],
    },
    {
        name: 'the elements of lists of two lengths',
        marked: `fn bump(mut ~v: mut ~List<Int>) { match ~v { «[x] | [_, x, ..._]» -> { x = !x + 1 };; [] -> () } }
{ let mut a = [1]
 let mut b = [1, 2, 3]
 let mut c = []
 bump(~a)
 bump(~b)
 bump(~c)
 (a, b, c) }`,
        expected: [[2], [1, 3, 3], []],
    },
    {
        name: 'a method of a `where` clause, called from the one body',
        marked: `type Name = String
impl Name { fn show(Name.(text)) { text } }
type Id = Int
impl Id { fn show(Id.(n)) { if n == 1 { "one" } else { "many" } } }
render :: ([A(a), B(a, Int)]) => String where [a.show : (a) => String]
fn render(v) { match v { «A(x) | B(x, _)» -> x.show();; } }
(render(A(Name.("Ada"))), render(B(Id.(1), 2)))`,
        expected: ['Ada', 'one'],
    },
    // What a target that shares the body, or repeats it for each pattern, could get wrong.
    {
        name: 'what the body does is done once, in order, whichever pattern matched',
        marked: `fn say(s) { try { print(s) } catch { IoError(_) -> () } }
fn f(v: [A(String, Int), B(Int, String)]) { match v { «A(s, n) | B(n, s)» -> { say(s)
 say("\${n}")
 n };; } }
(f(A("a", 1)), f(B(2, "b")))`,
        expected: [1, 2],
        output: 'a\n1\nb\n2\n',
    },
    {
        name: 'a call in tail position from the one body',
        marked: `fn go(v: [A(Int, Int), B(Int, Int), Done(Int)]) { match v { «A(n, sum) | B(sum, n)» -> if n == 0 { go(Done(sum)) } else if n > 7 { go(B(sum + 1, n - 1)) } else { go(A(n - 1, sum + 2)) };; Done(x) -> x } }
go(A(5000, 0))`,
        expected: 5007,
    },
    {
        name: 'boxed parts taken apart and built again, some shared',
        marked: `type Tree = [Leaf(Int, String), Bud(String, Int), Node(Tree, Tree), Edge(Tree, Int, Tree)]
fn up(t: Tree) { match t { «Leaf(n, s) | Bud(s, n)» -> Tree.Leaf(n + 1, s);; «Node(a, b) | Edge(b, _, a)» -> Tree.Node(up(a), up(b));; } }
fn sum(t: Tree) { match t { «Leaf(n, _) | Bud(_, n)» -> n;; «Node(a, b) | Edge(a, _, b)» -> sum(a) * 2 + sum(b);; } }
{ let t = Tree.Edge(Tree.Bud("b", 1), 9, Tree.Node(Tree.Leaf(2, "l"), Tree.Bud("c", 5)))
 let u = up(t)
 (sum(t), sum(u), sum(up(u))) }`,
        expected: [11, 26, 33],
    },
    {
        name: 'a pattern that takes everything, after one that does not',
        marked: `fn f(v: (Int, Int)) { match v { «(1, n) | (n, _)» -> n;; } }
fn g(v: (Int, Int)) { match v { «(1, n) | (n, _)» -> 0;; } }
fn pair(a, b) { (a, b) }
(f((1, 5)), f((3, 6)), g(pair(1, 2)))`,
        expected: [5, 3, 0],
    },
    {
        name: 'numbers, booleans and strings with one body',
        marked: `fn f(n: Int) { match n { «1 | 3» -> "odd";; «0 | 2» -> "even";; _ -> "big" } }
fn either(x: Bool, y: Bool) { match (x, y) { «(true, _) | (_, true)» -> true;; _ -> false } }
fn all(x: Bool) { match x { «true | false» -> 1;; } }
fn word(s: String, o: Option<Int>) { match (s, o) { «("x", Some(n)) | (_, Some(n))» -> n;; «("y", None) | ("z", _)» -> -1;; _ -> -2 } }
((f(3), f(2), f(9)), (either(true, false), either(false, true), either(false, false)), all(false), (word("x", Some(1)), word("q", Some(2)), word("z", None), word("w", None)))`,
        expected: [['odd', 'even', 'big'], [true, true, false], 1, [1, 2, -1, -2]],
    },
    {
        name: 'functions made in the body of a borrowed match',
        marked: `type T = [A(Int, String), B(String, Int)]
fn set(mut ~v: mut ~T, k: Int) { match ~v { «A(n, s) | B(s, n)» -> { let add = fn (x) { x + k }
 let twice = fn (x) { let inner = fn (y) { y * 2 + k }
 inner(add(x)) }
 n = twice(!n)
 s = "\${!s}!" };; } }
{ let mut a = T.A(1, "a")
 let mut b = T.B("b", 2)
 set(~a, 3)
 set(~b, 4)
 (a, b) }`,
        expected: [variant('A', 11, 'a!'), variant('B', 'b!', 16)],
        disposed: 10,
    },
    {
        name: 'a borrowed match with several patterns in the body of another',
        nested: true,
        marked: `type P = [X(Int), Y(Int, Int)]
type T = [A(P, P), B(Int, P)]
fn set(mut ~v: mut ~T) { match ~v { «A(p, _) | B(_, p)» -> { let k = 10
 match ~p { X(n) | Y(_, n) -> { n = !n + k } } };; } }
{ let mut a = T.A(P.X(1), P.Y(2, 3))
 let mut b = T.B(1, P.Y(4, 5))
 set(~a)
 set(~b)
 (a, b) }`,
        expected: [
            variant('A', variant('X', 11), variant('Y', 2, 3)),
            variant('B', 1, variant('Y', 4, 15)),
        ],
    },
    {
        name: 'a match of a value with several patterns in the body of a borrowed one',
        nested: true,
        marked: `type T = [A(Int, String), B(String, Int)]
fn set(mut ~v: mut ~T, by: [Add({n: Int, s: String}), Put(Int, {s: String}), Keep]) { match ~v { «A(n, s) | B(s, n)» -> { match by { Add({n: k, ...r}) | Put(k, r) -> { n = !n + k
 s = "\${r.s}" }; Keep -> () } };; } }
{ let mut a = T.A(1, "a")
 let mut b = T.B("b", 2)
 let mut c = T.B("c", 3)
 set(~a, Add({n: 10, s: "x"}))
 set(~b, Put(20, {s: "y"}))
 set(~c, Keep)
 (a, b, c) }`,
        expected: [variant('A', 11, 'x'), variant('B', 'y', 22), variant('B', 'c', 3)],
    },
    {
        name: 'a list of lenses, each through one of four patterns',
        marked: `type T = [A(Int, Int), B(Int), C(Int, Int)]
fn at(mut ~v: mut ~T) ~{ match ~v { «A(_, x) | B(x) | C(x, 3) | C(3, x)» -> x;; C(y, _) -> y } }
fn each(mut ~l: mut ~List<T>) { match ~l { [x, ...r] -> { let old = at(~x) := 100
 at(~x) = old + 200
 each(~r) }; [] -> () } }
{ let mut l = [T.A(1, 2), T.B(3), T.C(4, 3), T.C(3, 5), T.C(6, 7)]
 each(~l)
 l }`,
        expected: [
            variant('A', 1, 202),
            variant('B', 203),
            variant('C', 204, 3),
            variant('C', 3, 205),
            variant('C', 206, 7),
        ],
    },
    {
        name: 'the other fields of a record, and a part bound by the same name',
        marked: `fn f(v: [A({x: Int, y: String, z: Int}, Int), B(Int, {y: String, z: Int}), C]) { match v { «A({x: 1, ...r}, n) | A({x: n, ...r}, _) | B(n, r)» -> { let k = fn () { (r.y, r.z, n) }
 k() };; C -> ("c", 0, 0) } }
(f(A({x: 1, y: "p", z: 2}, 9)), f(A({x: 5, y: "q", z: 3}, 9)), f(B(4, {y: "r", z: 6})), f(C))`,
        expected: [
            ['p', 2, 9],
            ['q', 3, 5],
            ['r', 6, 4],
            ['c', 0, 0],
        ],
        disposed: 3,
    },
    // Scalars are copied as they are read (docs/done/scalar-copy-plan.md).
    {
        name: 'a scalar read from a borrowed part is a copy, whichever pattern matched',
        marked: `type T = [A(Int, Int), B(Bool, Int), C]
fn set(mut ~v: mut ~T) { match ~v { «A(n, _) | B(_, n)» -> { let before = n
 n = n + 10
 (before, n, before) };; C -> (0, 0, 0) } }
{ let mut a = T.A(1, 2)
 let mut b = T.B(true, 3)
 let x = set(~a)
 let y = set(~b)
 (x, y, a, b) }`,
        expected: [[1, 11, 1], [3, 13, 3], variant('A', 11, 2), variant('B', true, 13)],
    },
    {
        name: 'a scalar bound by either pattern of a value arm is read more than once',
        marked: `fn f(v: [A(Int, Int), B(Int), C]) { match v { «A(n, _) | B(n)» -> { let k = fn () { n + n }
 (n, n, k(), n) };; C -> (0, 0, 0, 0) } }
(f(A(2, 9)), f(B(3)), f(C))`,
        expected: [
            [2, 2, 4, 2],
            [3, 3, 6, 3],
            [0, 0, 0, 0],
        ],
        disposed: 2,
    },
];
