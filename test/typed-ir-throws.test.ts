/**
 * Programs with a `try` that the checker accepted and typed IR verification then rejected.
 * `checkSource` verifies the typed IR, and the linear backend must give what the reference
 * evaluator gives, with the same output.
 */
import { describe, expect, it } from 'bun:test';
import { runJs } from '../src/backends/js/emit.ts';
import { checkSource, compileLinear } from './backend/checked-source.ts';
import { normalize } from './backend/backends.ts';
import { referenceRun } from './backend/reference-run.ts';

const header = `type Pair = [Pair(Int, Int)]
fn say(mut text) {try {print(text)} catch {_ -> ()}}
fn check(mut n) { if n > 5 { throw Big(1) } else { () } }
`;

function runs(body: string, output: string): void {
    const source = header + body;
    const reference = referenceRun(checkSource(source));
    expect(reference.output).toBe(output);
    let linear = '';
    const result = runJs(compileLinear(source), { stdout: (text) => (linear += text) });
    expect(linear).toBe(output);
    expect(normalize(result)).toEqual(normalize(reference.result));
}

// The verifier replays a temporary lens's cleanup for each way the lens can end.
describe('a temporary lens whose cleanup has a `try`', () => {
    const run = (first: number, second: number) => `fn run() {
    {
        let l = ~{lens x <- 1
            try {print("end \${x}")} catch {_ -> ()}}
        check(${first})
        l := 2
    }
    check(${second})
}
try { run() } catch { _ -> say("caught") }`;

    it('ends normally before a call that may throw', () => runs(run(1, 2), 'end 2\n'));
    it('ends on the way out of a throw', () => runs(run(10, 2), 'end 1\ncaught\n'));
    it('has ended when a later call throws', () => runs(run(1, 10), 'end 2\ncaught\n'));
    it('is made and used in a `try`', () =>
        runs(
            `try {
    {
        let l = ~{lens x <- 1
            try {print("end \${x}")} catch {_ -> ()}}
        check(1)
        l := 2
    }
    check(10)
} catch { _ -> say("caught") }`,
            'end 2\ncaught\n',
        ));
});

// The checker has the owner of a borrowed match empty until its lens is put back. The IR
// never empties it, so nothing may drop it on the way to a `catch`.
describe('a `try` while a borrowed match has its owner', () => {
    const matched = (arm: string) => `{
    let mut p = Pair(1, 2)
    match ~p {
        Pair(a, b) -> {
            ${arm}
        }
    }
    match p {
        mut Pair(a, b) -> say("\${a} \${b}")
    }
}`;

    it('catches nothing', () => runs(matched('try { check(1) } catch { Big(_) -> () }'), '1 2\n'));
    it('catches a throw between writes through the view', () =>
        runs(
            matched(`try {
                a := 4
                check(10)
                b := 9
            } catch { Big(_) -> b := 8 }`),
            '4 8\n',
        ));
    it('throws on from its `catch`, out of the match', () =>
        runs(
            `try ${matched(`try { check(10) } catch { Big(_) -> {
                a := 4
                check(10)
            } }`)} catch { _ -> say("caught") }`,
            'caught\n',
        ));
    it('comes after the match has given its lens away', () =>
        runs(
            `{
    let mut p = Pair(1, 2)
    let mut w = 3
    {
        let k = ~{match ~p {
            Pair(a, b) -> w
        }}
        try { check(10) } catch { _ -> say("caught") }
        k := 4
    }
    match p {
        mut Pair(a, b) -> say("\${a} \${b} \${w}")
    }
}`,
            'caught\n1 2 4\n',
        ));
});

// What was empty before a `try` is still dropped on the way to its `catch` if the body can
// fill it, since one throw may then find it full and another empty.
describe('a `try` that refills a place that was already empty', () => {
    it('drops it where a throw finds it full', () =>
        runs(
            `fn eat(mut v) { () }
fn run(mut a, mut b) {
    let mut v = [:1:]
    eat(v)
    try {
        check(a)
        v := [:2:]
        check(b)
        eat(v)
        check(7)
    } catch { Big(_) -> say("caught") }
    v := [:3:]
    eat(v)
    say("done")
}
try {
    run(1, 1)
    run(10, 1)
    run(1, 10)
} catch { _ -> say("out") }`,
            'caught\ndone\n'.repeat(3),
        ));
});
