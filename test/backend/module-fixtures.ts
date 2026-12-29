import { MemoryModuleHost } from '@/src/modules.ts';
export const stackModule = `type Stack(a) = List(a)
impl Stack {
 fn empty() { Stack.([]) }
 fn push(mut stack, mut item) { let mut Stack.(items) = stack
 Stack.([item, ...items]) }
 fn of(mut items) { fill(empty(), items) }
}
fn fill(mut stack, mut items) { match items { [] -> stack
 mut [item, ...rest] -> fill(Stack.push(stack, item), rest) } }
test "same" { assertEqual(fill(Stack.empty(), []), Stack.empty()) }
rejects "type-mismatch" { 1 + true }`;
export const moduleOptions = (files: Record<string, string> = {}) => ({
    source: { id: '/app/main.lm', path: '/app/main.lm' },
    host: new MemoryModuleHost({ '/app/Stack.lm': stackModule, ...files }),
});
export const moduleSamples: {
    name: string;
    files: Record<string, string>;
    source: string;
    expected: unknown;
    /** Equivalent qualification, checked for identical direct targets and execution. */
    qualifiedSource?: string;
    linearError?: 'dependencies' | 'the native `assertEqual`' | 'read-only lenses';
    compiledExpected?: unknown;
}[] = [
    {
        name: 'generic recursion, nested records/unions and equal basenames',
        files: {
            '/app/left/Cell.lm': `type Cell = []
impl Cell { type Box = { value: Int }
type Choice = [Yes(Box), No]
fn make(n) { Choice.Yes(Box.{value: n}) }
fn get(choice) { match choice { Choice.Yes(Box.{value}) -> value
 Choice.No -> 0 } } }`,
            '/app/right/Cell.lm': 'type Cell = Int\nimpl Cell { fn get(Cell.(n)) { n } }',
        },
        source: `import Stack as S
import left/Cell as A
import right/Cell as B
{ let S.(xs) = S.push(S.of([1, 2]), 3)
 (xs, A.get(A.make(4)), B.get(B.(5))) }`,
        expected: [[3, 2, 1], 4, 5],
    },
    {
        name: 'structural needs and throws across modules',
        linearError: 'dependencies',
        files: {
            '/app/Config.lm': 'type Config = []\nimpl Config { fn read() { #setting + 1 } }',
            '/app/Failure.lm': 'type Failure = []\nimpl Failure { fn fail(n) { throw Oops(n) } }',
        },
        source: `import Config
import Failure
{ inject setting = 6
 try { Failure.fail(Config.read()) } catch { Oops(n) -> n } }`,
        expected: 7,
    },
    {
        name: 'transparent linear resource through a transitive interface',
        files: {
            '/app/Ticket.lm': 'type linear Ticket = Int',
            '/app/Facade.lm': `import Ticket
 type Facade = []
 impl Facade {
 fn make() { Ticket.(5) }
 take :: (mut Ticket) => mut Int
 fn take(mut t) { let mut Ticket.(n) = t
 n }
 }`,
        },
        source: 'import Facade\nFacade.take(Facade.make())',
        expected: 5,
    },
];

// Both policies use the same public bindings and native contracts.
{
    moduleSamples.push({
        name: `qualified builtin members across a diamond import`,
        files: {
            '/app/Builtins.lm': `type Builtins = []
impl Builtins {
 fn make(n, item) { Vector.array(n, dup(item)) }
 fn count(mut ~v) { Vector.size(~v) }
 fn letters(s) { String.charList(s) }
}`,
            '/app/Left.lm': `import Builtins
 type Left = []
 impl Left { fn make(n, item) { Builtins.make(n, item) } }`,
            '/app/Right.lm': `import Builtins
 type Right = []
 impl Right { fn count(mut ~v) { Builtins.count(~v) }
 fn letters(s) { Builtins.letters(s) } }`,
        },
        source: `import Left
import Right
try {
 let make = Left.make
 let mut v = make(3, 7)
 let makeWords = Vector.array
 let mut words = makeWords(2, "word")
 let measure = Vector.size
 let n = { let cut = Vector.slice
   let s = ~cut(1, 3, ~v)
   s[0] := 9
   Vector.swapElements(0, 1, ~s)
   measure(~s) }
 try { Vector.swapElements(0, 9, ~v) } catch { IndexOutOfBounds(_) -> () }
 (v, n, Right.count(~words), Right.letters("a😀"),
  Char.code(Char.fromCode(128512)), Float.fromInt(2),
  Float.round(2.5), Float.floor(2.5), Float.ceil(2.5), Float.trunc(2.5),
  Int.fromInteger(U8.fromInteger(257)), Int.fromInteger(U32.fromInteger(2)),
  Int.fromInteger(U64.fromInteger(3)), Bool.not(false))
} catch { _ -> ([::], 0, 0, [], 0, 0.0, 0, 0, 0, 0, 0, 0, 0, false) }`,
        expected: [[7, 7, 9], 2, 2, ['a', '😀'], 128512, 2, 3, 2, 3, 2, 1, 2, 3, true],
    });
}
moduleSamples.push({
    name: 'dual: qualified vector views preserve linear elements after failure',
    files: { '/app/Ticket.lm': 'type linear Ticket = Int' },
    source: `import Ticket
{ let mut v = [:Ticket.(1), Ticket.(2):]
 try { let s = ~Vector.slice(0, 2, ~v)
   Vector.swapElements(0, 1, ~s)
   Vector.swapElements(0, 8, ~s)
 } catch { _ -> () }
 v }`,
    expected: [2, 1].map((n) => ({
        kind: 'variant',
        name: 'Ticket',
        items: [n],
    })),
});

/** Deliberately ordinary text: automatic output must never contain this backing. */
export const opaqueSentinel = 'opaque-fixture-backing-7341';
export const tokenModule = `type opaque Token(a) = a
impl Token { derive eq
 fn make(mut value) { Token.(value) }
 fn reveal(mut Token.(value)) { value }
 fn sameFile(mut value) { Token.(value) }
 fn secret() { Token.("${opaqueSentinel}") }
 fn touch(mut ~Token.(value)) { () }
}`;
export const resourceModule = `type linear opaque Resource = { payload: Int }
impl Resource {
 fn scoped(mut ~closed) { ~{lens resource <- make()
 closed := close(resource)} }
 make :: () => mut Resource
 fn make() { Resource.{payload: 5} }
 peek :: (mut ~Resource) => Int
 fn peek(mut ~Resource.{payload}) { !payload }
 close :: (mut Resource) => mut Int
 fn close(mut Resource.{payload}) { payload }
 transfer :: (mut Resource) => mut Resource
 fn transfer(mut resource) { resource }
}`;
moduleSamples.push(
    {
        name: 'opaque optimized wrappers, generic imported helpers and nested results',
        files: {
            '/app/Token.lm': tokenModule,
            '/app/Helper.lm':
                'type Helper = []\nimpl Helper { fn nest(x) { { values: [x], extra: 7 } } }',
        },
        source: `import Token as T exposing [make]
import Helper
(Helper.nest(make("${opaqueSentinel}")), T.sameFile("${opaqueSentinel}"))`,
        expected: [[7, ['<Token>']], '<Token>'],
    },
    {
        name: 'opaque equal case names retain distinct nominal identities',
        files: {
            '/app/Token.lm': `type opaque Token = [Same(String)]
impl Token { fn make() { Token.Same("${opaqueSentinel}") } }`,
            '/app/Visible.lm': `type Visible = [Same(Int)]
impl Visible { fn make() { Visible.Same(3) } }`,
        },
        source: 'import Token\nimport Visible\n(Token.make(), Visible.make())',
        expected: ['<Token>', { kind: 'variant', name: 'Same', items: [3] }],
    },
    {
        name: 'opaque caught assertion strings and errors redact before becoming strings',
        linearError: 'the native `assertEqual`',
        files: {
            '/app/Token.lm': tokenModule,
            '/app/Helper.lm': `type Helper = []
impl Helper { fn compare(a, b) { try { assertEqual(a, b)
 "ok" } catch { AssertionFailed(message) -> message } } }`,
        },
        source: `import Token
import Helper
(Helper.compare(Token.make("${opaqueSentinel}"), Token.make("different")),
try { throw Wrapped(Token.make("${opaqueSentinel}")) } catch { Wrapped(t) -> [t] })`,
        expected: ['assertEqual failed\n  actual:   <Token>\n  expected: <Token>', ['<Token>']],
        compiledExpected: ['assertEqual failed', ['<Token>']],
    },
    {
        name: 'linear opaque resource whole borrowing, transfer and close',
        files: { '/app/Resource.lm': resourceModule },
        source: `import Resource as R
{ let mut resource = R.make()
 let n = R.peek(~resource)
 let mut transferred = R.transfer(resource)
 let mut closed = R.close(transferred)
 n + closed }`,
        expected: 10,
    },
);
moduleSamples.push(
    {
        name: 'opaque containers, borrowed restoration and same-name disambiguation',
        files: { '/app/left/Token.lm': tokenModule, '/app/right/Token.lm': tokenModule },
        source: `import left/Token as A
import right/Token as B
{ let mut t = dup(A.make("${opaqueSentinel}"))
 A.touch(~t)
 ([:!t,!t:], B.make("${opaqueSentinel}"), [t]) }`,
        expected: [['<Token#1>', '<Token#1>'], '<Token#2>', ['<Token#1>']],
    },
    {
        name: 'linear opaque captured resource consumed before checked throw',
        files: { '/app/Resource.lm': resourceModule },
        source: `import Resource as R
{ let mut r = R.make()
 let mut close = fn () { R.close(r) }
 try { let mut n = close()
 throw Closed(n) } catch { Closed(n) -> n } }`,
        expected: 5,
    },
);
moduleSamples.push(
    {
        name: 'opaque direct entry result',
        files: { '/app/Token.lm': tokenModule },
        source: 'import Token\nToken.secret()',
        expected: '<Token>',
    },
    {
        name: 'opaque zero-payload single-case entry',
        files: {
            '/app/Token.lm':
                'type opaque Token = [Ready]\nimpl Token { fn make() { Token.Ready } }',
        },
        source: 'import Token\nToken.make()',
        expected: '<Token>',
    },
);

moduleSamples.push(
    {
        name: 'linear opaque resource closes on checked-error unwind',
        files: { '/app/Resource.lm': resourceModule },
        source: `import Resource as R
{ let mut closed = 0
 try { let resource = ~R.scoped(~closed)
 let n = R.peek(~resource)
 throw Failed(n) } catch { Failed(_) -> () }
 closed }`,
        expected: 5,
    },
    {
        name: 'opaque node inside transparent nominal output',
        files: { '/app/Token.lm': tokenModule },
        source: 'import Token as T\ntype Holder = List(T(String))\nHolder.([T.secret()])',
        expected: { kind: 'variant', name: 'Holder', items: [['<Token>']] },
    },
);

// Receiver spelling must reach the same direct definitions and backend contracts as qualification.
{
    const prefix = `import Box as B
fn counted(mut ~count, n) { count := !count + 1
 B.make(n) }
`;
    moduleSamples.push(
        {
            name: `method chains, opaque generics, native receivers and single evaluation`,
            files: {
                '/app/Box.lm': `type opaque Box(a) = a
impl Box {
 fn make(value) { Box.(value) }
 fn map(Box.(value), f) { Box.(f(value)) }
 fn get(Box.(value)) { value }
}`,
            },
            source: `${prefix}{ let mut count = 0
 let n = counted(~count, 3).map(fn (n) { n * 2 }).get()
 let text = B.make("word").get()
 let rounded = try { let x = 2.6
 x.round() } catch { IntConversion(_) -> 0 }
 (n, text, count, "abc".charList(), rounded) }`,
            qualifiedSource: `${prefix}{ let mut count = 0
 let n = B.get(B.map(counted(~count, 3), fn (n) { n * 2 }))
 let text = B.get(B.make("word"))
 let rounded = try { let x = 2.6
 Float.round(x) } catch { IntConversion(_) -> 0 }
 (n, text, count, String.charList("abc"), rounded) }`,
            expected: [6, 'word', 1, ['a', 'b', 'c'], 3],
        },
        {
            name: `recursive same-name receiver methods`,
            files: {},
            source: `type Tree = [Leaf, Node(Forest)]
type Forest = [Empty, Cons(Tree, Forest)]
impl Tree {
 fn size(t) { match t { Tree.Leaf -> 1; Tree.Node(f) -> f.size() } }
}
impl Forest {
 fn size(f) { match f { Forest.Empty -> 0; Forest.Cons(t, rest) -> t.size() + rest.size() } }
}
Tree.Node(Forest.Cons(Tree.Leaf, Forest.Cons(Tree.Node(Forest.Cons(Tree.Leaf, Forest.Empty)), Forest.Empty))).size()`,
            expected: 2,
        },
        {
            name: `methods preserve needs, checked-error restoration and lens results`,
            linearError: 'dependencies',
            files: {},
            source: `type Flag = Bool
impl Flag {
 fn pick(Flag.(f), mut ~a, mut ~b) ~{ match f { true -> a; false -> b } }
}
type Counter = Int
impl Counter {
 fn read(Counter.(n)) { #setting + n }
 fn fail(Counter.(n), mut ~x) { x := !x + n
 throw Oops }
}
{ let mut x = 1
 let mut y = 2
 let flag = Flag.(true)
 flag.pick(~x, ~y) := 9
 try { Counter.(3).fail(~y) } catch { Oops -> () }
 inject setting = 4
 (x, y, Counter.(1).read()) }`,
            expected: [9, 5, 5],
        },
    );
}
moduleSamples.push({
    name: 'dual: methods transfer linear opaque ownership before a checked throw',
    files: { '/app/Resource.lm': resourceModule },
    source: `import Resource as R
{ let mut r = R.make()
 let n = R.peek(~r)
 try { let mut closed = r.transfer().close()
 throw Closed(closed) } catch { Closed(closed) -> n + closed } }`,
    expected: 10,
});

// Evidence must link members in a third module and disappear before each backend.
moduleSamples.push({
    name: 'where evidence, forwarding, function values and determined results',
    files: {
        '/app/Access.lm': `type Access = []
impl Access {
 get :: (c) => item where [c.get : (c) => item]
 fn get(c) c.get()
 forward :: (c) => item where [c.get : (c) => item]
 fn forward(c) get(c)
}`,
        '/app/Box.lm': `type opaque Box(a) = a
impl Box { fn make(x) Box.(x)
 fn get(Box.(x)) x }`,
    },
    source: `import Access as A
import Box as B
{ let get = A.forward
 (get(B.make(7)) + 2, A.get(B.make(true)), A.get(B.make("linked"))) }`,
    expected: [9, true, 'linked'],
});
moduleSamples.push({
    name: 'where shared dependency and checked throws restore lenses',
    linearError: 'dependencies',
    files: {
        '/app/Visit.lm': `type Visit = []
impl Visit {
 run :: (a, mut ~Int) ={e}> Int where [a.visit : (a, mut ~Int) ={e}> Int]
 fn run(x, mut ~n) x.visit(~n)
}`,
        '/app/Counter.lm': `type Counter = Int
impl Counter { fn visit(Counter.(n), mut ~x) {
 x := !x + dup(n)
 if #fail { throw Failed(n) } else { !x }
} }`,
    },
    source: `import Visit
import Counter
{ let mut x = 1
 inject fail = true
 let result = try Visit.run(Counter.(4), ~x) catch { Failed(n) -> n }
 (x, result) }`,
    expected: [5, 4],
});
moduleSamples.push({
    name: 'where owned receiver transfers a linear opaque resource',
    files: {
        '/app/Finish.lm': `type Finish = []
impl Finish {
 run :: (mut a) => mut Int where [a.close : (mut a) => mut Int]
 fn run(mut x) x.close()
 forward :: (mut a) => mut Int where [a.close : (mut a) => mut Int]
 fn forward(mut x) run(x)
}`,
        '/app/Resource.lm': resourceModule,
    },
    source: `import Finish
import Resource
{ let mut resource = Resource.make()
 let mut result = Finish.forward(resource)
 result }`,
    expected: 5,
});
moduleSamples.push({
    name: 'where walker picks what each loop carries across modules',
    files: {
        '/app/Loops.lm': `type Loops = []
impl Loops {
 both :: (c) => (Int, String) where [c.walkShared : (c, mut ~env, ~view, (Int, mut ~env, ~view) => mut ()) => mut ()]
 fn both(c) { let mut sum = 0
  let by = 10
  c.walkShared(~sum, ~by, fn (x, mut ~sum, ~by) { sum = dup(~sum) + x * dup(~by) })
  let mut text = ""
  let nothing = ()
  c.walkShared(~text, ~nothing, fn (x, mut ~text, ~nothing) { text = "\${dup(~text)}\${x};" })
  (sum, text) }
}`,
        '/app/Middle.lm': `import Loops
type Middle = []
impl Middle {
 pass :: (d) => (Int, String) where [d.walkShared : (d, mut ~e, ~v, (Int, mut ~e, ~v) => mut ()) => mut ()]
 fn pass(c) Loops.both(c)
}`,
        '/app/Pair.lm': `type opaque Pair = (Int, Int)
impl Pair {
 fn make(a, b) Pair.((a, b))
 fn walkShared(Pair.((a, b)), mut ~env, ~view, visit) { visit(a, ~env, ~view)
  visit(b, ~env, ~view) }
}`,
    },
    source: `import Middle
import Pair
Middle.pass(Pair.make(1, 2))`,
    expected: [30, '1;2;'],
    linearError: 'read-only lenses',
});
moduleSamples.push({
    name: 'where lens receiver borrows a linear opaque resource',
    files: {
        '/app/Finish.lm': `type Finish = []
impl Finish {
 look :: (mut ~a) => Int where [a.peek : (mut ~a) => Int]
 fn look(mut ~x) x.peek()
 run :: (mut a) => mut Int where [a.peek : (mut ~a) => Int, a.close : (mut a) => mut Int]
 fn run(mut x) { let n = x.peek() + look(~x)
  n + x.close() }
}`,
        '/app/Resource.lm': resourceModule,
    },
    source: `import Finish
import Resource
{ let mut resource = Resource.make()
 let n = Finish.look(~resource)
 let mut result = Finish.run(resource)
 n + result }`,
    expected: 20,
});
moduleSamples.push({
    name: 'where owned argument transfers a linear opaque resource',
    files: {
        '/app/Apply.lm': `import Resource
type Apply = []
impl Apply {
 run :: (a, mut Resource) => mut Int where [a.take : (a, mut Resource) => mut Int]
 fn run(x, mut r) x.take(r)
}`,
        '/app/Worker.lm': `import Resource
type Worker = Int
impl Worker { fn take(Worker.(n), mut r) { let mut value = Resource.close(r)
 value + n } }`,
        '/app/Resource.lm': resourceModule,
    },
    source: `import Apply
import Worker
import Resource
{ let mut resource = Resource.make()
 let mut result = Apply.run(Worker.(2), resource)
 result }`,
    expected: 7,
});
