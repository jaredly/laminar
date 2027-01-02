import { expect, it } from 'bun:test';
import { checkSource, compileSource, CompileError } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { expectRun, selectedBackends } from './backend/backends.ts';
import { goTarget } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';

const samples = [
    [
        'array',
        'try { let _ = Vector.array(-1, "owned")\n 0 } catch { InvalidArrayLength(n) -> n }',
        -1,
    ],
    [
        'index',
        '{let mut v = [:1,2:]\ntry { v[3] := 4\n () } catch { IndexOutOfBounds({index, length}) -> assertEqual((index, length), (3, 2)) }\n v}',
        [1, 2],
    ],
    [
        'swap',
        '{let mut v = [:1,2:]\ntry { Vector.swapElements(~v, 0, 2) } catch { IndexOutOfBounds(_) -> () }\n v}',
        [1, 2],
    ],
    [
        'slice bounds',
        '{let mut v = [:1,2:]\ntry {let s = ~Vector.slice(~v, 0, 3)\n Vector.size(~s)} catch { InvalidSlice({end, length, start}) -> end + length + start }}',
        5,
    ],
    [
        'slice writes',
        '{let mut v = [:1,2,3:]\n{let s = ~Vector.slice(~v, 1, 3)\n s[0] := 4\n Vector.swapElements(~s, 0, 1)\n ()}\n v}',
        [1, 3, 4],
    ],
    [
        'slice unwind',
        '{let mut v = [:1,2,3:]\ntry {let s = ~Vector.slice(~v, 1, 3)\n s[0] := 4\n throw Stop } catch { Stop -> () }\n v}',
        [1, 4, 3],
    ],
    [
        'nested slice',
        '{let mut v = [:1,2,3:]\n{let s = ~Vector.slice(~v, 0, 3)\n let t = ~Vector.slice(~s, 1, 2)\n t[0] := 9\n ()}\n v}',
        [1, 9, 3],
    ],
] as const;
for (const [name, body, expected] of samples) {
    // Errors not central to a sample are propagated by this function, then handled at
    // the harness boundary. A failure is observable as a distinct value.
    // Keep the entry total without swallowing failures as success.
    const total = `fn run() { ${body} }\ntry { Some(run()) } catch { _ -> None }`;
    const result = { kind: 'variant', name: 'Some', items: [expected] };
    it(`checks and executes vector ${name}`, () => {
        expect<unknown>(executeTypedProgram(checkSource(total))).toEqual(result);
        for (const target of [goTarget('test'), cTestTarget('test')])
            expect(compileSource(total, { target }).code.length).toBeGreaterThan(0);
    });
    for (const backend of selectedBackends().filter((b) => b !== 'reference'))
        it(
            `${backend} executes vector ${name}`,
            () => expectRun(backend, total, { expected: result }),
            60000,
        );
}

for (const body of ['s := [:9:]', 'replace(~s)', 'let moved = s\n s := moved'])
    it(`rejects changing fixed view identity: ${body}`, () => {
        const source = `fn replace(mut ~x) { x := [:9:] }\nfn invalid() {let mut v = [:1,2:]\n let s = ~Vector.slice(~v, 0, 1)\n ${body}\n ()}`;
        try {
            checkSource(source);
            throw Error('accepted');
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            expect(['not-replaceable', 'replaceable-mismatch']).toContain(
                (error as CompileError).code,
            );
        }
    });

// The backends' slice and constructor-tag guards are unreachable only because no larger lens
// built around a fixed one, and no function reached indirectly, can replace it as a whole.
const lenses = `fn replace(mut ~x) { x := [:9:] }
fn down(n, mut ~x) { if dup(~n) == 0 { x := [:9:] } else { down(n - 1, ~x) } }
`;
const view = 'let mut v = [:1,2:]\n let s = ~Vector.slice(~v, 0, 1)\n';
for (const [name, body] of [
    ['as a tuple item', 'let mut o = [:7:]\n let t = ~(s, o)\n t := ([:8:], [:6:])'],
    ['inside a constructor', 'let c = ~Some(s)\n c := None'],
    ['through recursion', 'down(2, ~s)'],
    ['through a function in a list', 'match [replace] { [f, ..._] -> f(~s)\n [] -> () }'],
    ['through a lens branch', 'let mut o = [:7:]\n let p = ~{match true {true -> s; false -> o}}\n p := [:8:]'], // prettier-ignore
])
    it(`rejects replacing a fixed view ${name}`, () => {
        expect(() => checkSource(`${lenses}{${view} ${body}\n ()}`)).toThrow(
            /constructor of borrowed fields/,
        );
    });

it('preserves fixed permissions through a higher-order view consumer', () => {
    const source = `fn apply(f, mut ~s) { f(~s) }
{ let mut v = [:1,2:]
 try { let s = ~Vector.slice(~v, 0, 2)
 apply(Vector.size, ~s) } catch { InvalidSlice(_) -> -1 } }`;
    expect(executeTypedProgram(checkSource(source))).toBe(2);
    for (const target of [goTarget('test'), cTestTarget('test')])
        expect(compileSource(source, { target }).code.length).toBeGreaterThan(0);
});
