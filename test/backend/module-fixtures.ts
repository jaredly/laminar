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
    compiledError?: string;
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

// Both policies use the same public bindings and native contracts.
for (const mode of ['pure', 'dual'] as const) {
    const mutable = mode === 'dual' ? 'mut ' : '';
    moduleSamples.push({
        name: `${mode}: qualified builtin members across a diamond import`,
        mode,
        files: {
            '/app/Builtins.lm': `type Builtins := []
impl Builtins {
 fn make(n, item) { Vector.array(n, ${mode === 'dual' ? 'dup(item)' : 'dup(~item)'}) }
 fn count(~v) { Vector.size(~v) }
 fn letters(s) { String.charList(s) }
}`,
            '/app/Left.lm': `import Builtins
 type Left := []
 impl Left { fn make(n, item) { Builtins.make(n, item) } }`,
            '/app/Right.lm': `import Builtins
 type Right := []
 impl Right { fn count(~v) { Builtins.count(~v) }
 fn letters(s) { Builtins.letters(s) } }`,
        },
        source: `import Left
import Right
try {
 let make = Left.make
 let ${mutable}v = make(3, 7)
 let makeWords = Vector.array
 let ${mutable}words = makeWords(2, "word")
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
    mode: 'dual',
    // Returning an imported nominal union currently reaches an unmangled backend identifier.
    compiledError: '@%2Fapp%2FTicket%2Elm@Ticket',
    files: { '/app/Ticket.lm': 'type linear Ticket := Int' },
    source: `import Ticket
{ let mut v = [:Ticket.(1), Ticket.(2):]
 try { let s = ~Vector.slice(0, 2, ~v)
   Vector.swapElements(0, 1, ~s)
   Vector.swapElements(0, 8, ~s)
 } catch { _ -> () }
 v }`,
    expected: [2, 1].map((n) => ({
        kind: 'variant',
        name: '@%2Fapp%2FTicket%2Elm@Ticket',
        items: [n],
    })),
});
