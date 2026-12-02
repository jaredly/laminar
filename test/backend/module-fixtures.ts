import { MemoryModuleHost } from '../../src/modules.ts';
export const stackModule = `type Stack(a) := List(a)
impl Stack {
 const empty = Stack.([])
 fn push(stack, item) { let Stack.(items) = stack
 Stack.([item, ...items]) }
 fn of(items) { fill(empty, items) }
}
fn fill(stack, items) { match items { [] -> stack
 [item, ...rest] -> fill(Stack.push(stack, item), rest) } }
test "same" { assertEqual(fill(Stack.empty, []), Stack.empty) }
rejects "type-mismatch" { 1 + true }`;
export const moduleOptions = (files: Record<string, string> = {}) => ({
    source: { id: '/app/main.lm', path: '/app/main.lm' },
    host: new MemoryModuleHost({ '/app/Stack.lm': stackModule, ...files }),
});
export const moduleSamples: {
    name: string;
    mode: 'pure' | 'dual';
    files: Record<string, string>;
    source: string;
    expected: unknown;
    linearError?: string;
    compiledExpected?: unknown;
}[] = [
    {
        name: 'generic recursion, constants, nested records/unions and equal basenames',
        mode: 'pure' as const,
        files: {
            '/app/left/Cell.lm': `type Cell := []
impl Cell { type Box := { value: Int }
type Choice := [Yes(Box), No]
fn make(n) { Choice.Yes(Box.{value: n}) }
fn get(choice) { match choice { Choice.Yes(Box.{value}) -> value
 Choice.No -> 0 } } }`,
            '/app/right/Cell.lm': 'type Cell := Int\nimpl Cell { fn get(Cell.(n)) { n } }',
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
        mode: 'pure' as const,
        linearError: 'does not support dependencies yet',
        files: {
            '/app/Config.lm': 'type Config := []\nimpl Config { fn read() { #setting + 1 } }',
            '/app/Failure.lm': 'type Failure := []\nimpl Failure { fn fail(n) { throw Oops(n) } }',
        },
        source: `import Config
import Failure
{ inject setting = 6
 try { Failure.fail(Config.read()) } catch { Oops(n) -> n } }`,
        expected: 7,
    },
    {
        name: 'transparent linear resource through a transitive interface',
        mode: 'dual' as const,
        files: {
            '/app/Ticket.lm': 'type linear Ticket := Int',
            '/app/Facade.lm': `import Ticket
 type Facade := []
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

/** Deliberately ordinary text: automatic output must never contain this backing. */
export const opaqueSentinel = 'opaque-fixture-backing-7341';
export const tokenModule = `type opaque Token(a) := a
impl Token { derive eq
 fn make(value) { Token.(value) }
 fn reveal(Token.(value)) { value }
 fn sameFile(value) { Token.(value) }
 fn secret() { Token.("${opaqueSentinel}") }
 fn touch(~Token.(value)) { () }
}`;
export const resourceModule = `type linear opaque Resource := { payload: Int }
impl Resource {
 fn scoped(~closed) { ~{lens resource <- make()
 closed := close(resource)} }
 make :: () => mut Resource
 fn make() { Resource.{payload: 5} }
 peek :: (~Resource) => Int
 fn peek(~Resource.{payload}) { !payload }
 close :: (mut Resource) => mut Int
 fn close(mut Resource.{payload}) { payload }
 transfer :: (mut Resource) => mut Resource
 fn transfer(mut resource) { resource }
}`;
moduleSamples.push(
    {
        name: 'opaque optimized wrappers, generic imported helpers and nested results',
        mode: 'pure',
        files: {
            '/app/Token.lm': tokenModule,
            '/app/Helper.lm':
                'type Helper := []\nimpl Helper { fn nest(x) { { values: [x], extra: 7 } } }',
        },
        source: `import Token as T exposing [make]
import Helper
(Helper.nest(make("${opaqueSentinel}")), T.sameFile("${opaqueSentinel}"))`,
        expected: [[7, ['<Token>']], '<Token>'],
    },
    {
        name: 'opaque equal case names retain distinct nominal identities',
        mode: 'pure',
        files: {
            '/app/Token.lm': `type opaque Token := [Same(String)]
impl Token { fn make() { Token.Same("${opaqueSentinel}") } }`,
            '/app/Visible.lm': `type Visible := [Same(Int)]
impl Visible { fn make() { Visible.Same(3) } }`,
        },
        source: 'import Token\nimport Visible\n(Token.make(), Visible.make())',
        expected: ['<Token>', { kind: 'variant', name: 'Same', items: [3] }],
    },
    {
        name: 'opaque caught assertion strings and errors redact before becoming strings',
        mode: 'pure',
        linearError: 'native `assertEqual`',
        files: {
            '/app/Token.lm': tokenModule,
            '/app/Helper.lm': `type Helper := []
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
        mode: 'dual',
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
        mode: 'pure',
        files: { '/app/left/Token.lm': tokenModule, '/app/right/Token.lm': tokenModule },
        source: `import left/Token as A
import right/Token as B
{ let t = A.make("${opaqueSentinel}")
 A.touch(~t)
 ([:!t,!t:], B.make("${opaqueSentinel}"), [t]) }`,
        expected: [['<Token#1>', '<Token#1>'], '<Token#2>', ['<Token#1>']],
    },
    {
        name: 'linear opaque captured resource consumed before checked throw',
        mode: 'dual',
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
        mode: 'pure',
        files: { '/app/Token.lm': tokenModule },
        source: 'import Token\nToken.secret()',
        expected: '<Token>',
    },
    {
        name: 'opaque zero-payload single-case entry',
        mode: 'pure',
        files: {
            '/app/Token.lm':
                'type opaque Token := [Ready]\nimpl Token { fn make() { Token.Ready } }',
        },
        source: 'import Token\nToken.make()',
        expected: '<Token>',
    },
);

moduleSamples.push(
    {
        name: 'linear opaque resource closes on checked-error unwind',
        mode: 'dual',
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
        mode: 'pure',
        files: { '/app/Token.lm': tokenModule },
        source: 'import Token as T\ntype Holder := List(T(String))\nHolder.([T.secret()])',
        expected: { kind: 'variant', name: 'Holder', items: [['<Token>']] },
    },
);
