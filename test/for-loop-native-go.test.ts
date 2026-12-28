import { expect, it } from 'bun:test';
import { goTarget } from '@/src/backend/target.ts';
import { expectRun, executionEnabled } from './backend/backends.ts';
import { checkedEntry } from './backend/checked-entry.ts';
import { compileSource } from './backend/checked-source.ts';
import { cancelledForLoop, forLoopSamples } from './backend/for-loop-samples.ts';
import { cTestTarget } from './backend/test-target.ts';

const million = {
    name: 'a million passes update a nominal record, a writable lens, and copy records from a vector',
    source: `type Rock = {x: Int, y: Int}
fn shift(mut ~rock: mut ~Rock, mut ~sum: mut ~Int, ~rocks: ~Vector(Rock)) {
    for i in 0..Vector.size(~rocks) {
        let mut copy = dup(~rocks[i])
        rock.x := dup(~rock.x) + dup(~copy.x)
        sum := dup(~sum) + dup(~copy.y)
    }
}
{
    let rocks = Vector.array(1000000, Rock.{x: 2, y: 3})
    let mut rock = Rock.{x: 1, y: 0}
    let mut sum = 0
    shift(~rock, ~sum, ~rocks)
    (dup(~rock.x), sum)
}`,
    expected: [2000001, 3000000],
};

const withTailCall = {
    name: 'a self call inside a loop returns to the pass before the function tail calls',
    source: `fn walk(n: Int, accum: Int) {
    if n == 0 { dup(~accum) } else {
        let mut next = dup(~accum)
        for i in 0..2 { next := walk(0, dup(~next) + i) }
        walk(n - 1, next)
    }
}
walk(1000000, 0)`,
    expected: 1000000,
};

const exchange = {
    name: 'moving and restoring two outer bindings commits both values together',
    source: `{
    let mut a = "a"
    let mut b = "b"
    for i in 0..3 {
        let mut saved = a
        a := b
        b := saved
    }
    (a, b)
}`,
    expected: ['b', 'a'],
};

const caughtCarry = {
    name: 'a caught throw sees the current pass’s scalar and owned updates',
    source: `{
    let mut text = ""
    let mut count = 0
    let caught = try {
        for i in 0..5 {
            text := "\${dup(~text)}\${i}"
            count := dup(~count) + i
            if i == 2 { throw Stop(i) } else { () }
        }
        0
    } catch { Stop(i) -> i }
    (text, count, caught)
}`,
    expected: ['012', 3, 2],
};

for (const [backend, target, opening] of [
    ['native', cTestTarget('test'), 'for (;;) {'],
    ['go', goTarget('test'), 'for {'],
] as const) {
    const execute = executionEnabled(backend) ? it : it.skip;
    it(`${backend} emits a loop inside the self-tail-call loop`, () => {
        const { code } = compileSource(checkedEntry(withTailCall.source), { target });
        expect(code.split(opening).length - 1).toBeGreaterThanOrEqual(2);
        expect(code).toContain('continue');
        expect(code).toMatch(/walk\((?:NULL, )?(?:int64\()?0/);
    });
    for (const sample of [...forLoopSamples, exchange, caughtCarry, million, withTailCall])
        execute(
            `${backend}: ${sample.name}`,
            () => expectRun(backend, sample.source, sample),
            60000,
        );
}

const go = executionEnabled('go') ? it : it.skip;
go(
    'Go cancellation ends the pass and vector lenses',
    () => expectRun('go', cancelledForLoop.source, cancelledForLoop),
    60000,
);
