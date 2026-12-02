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
