import { checkedEntry, caughtEntry, successfulValue } from './backend/checked-entry.ts';
import { describe, expect, it } from 'bun:test';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget } from '../src/backend/target.ts';
import { checkSource, compileSource } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { nodeHost } from '../src/node-host.ts';
import { expectRun, executionEnabled } from './backend/backends.ts';
import { runTestHost } from './platforms/test-host.ts';

const execution = (name: 'native' | 'go') => (executionEnabled(name) ? it : it.skip);
const run = (source: string) =>
    successfulValue(executeTypedProgram(checkSource(checkedEntry(source)), nodeHost()));
const code = (source: string) => {
    try {
        checkSource(source);
    } catch (e) {
        return (e as { code: string }).code;
    }
    return 'ok';
};
const dual = (source: string) => `// laminar: dual\n${source}`;

// Every byte value, so zero, the high bytes and bytes that are no UTF-8 are all there.
const everyByte = Array.from({ length: 256 }, (_, i) => i);
// The file round trip runs on the in-repo test platform, whose host keeps files in memory.
const roundTrip = `fn fill(i, mut ~b) {
    if i == Vector.size(~b) then () else {
        b[i] := U8.fromInteger(i)
        fill(i + 1, ~b)
    }
}
{
    let mut b = Vector.array(256, U8.fromInteger(0))
    fill(0, ~b)
    File.writeBytes("all", dup(~b))
    let mut back = dup(File.readBytes("all"))
    File.writeBytes("empty", dup(~Vector.slice(256, 256, ~back)))
    let mut none = dup(File.readBytes("empty"))
    (dup(~b) == dup(~back), Vector.size(~none), back)
}`;
const roundTripOutput = [true, 0, everyByte];

// Views at both ends and of nothing, views of views, writes through a view, and copies.
const views = dual(`fn increment(i, mut ~s) {
    if i == Vector.size(~s) then () else {
        let x = dup(~s[i])
        s[i] := x + U8.fromInteger(1)
        increment(i + 1, ~s)
    }
}
fn middle(mut ~b) { ~Vector.slice(1, 4, ~b) }
{
    let mut b = [:U8.fromInteger(0), U8.fromInteger(1), U8.fromInteger(255), U8.fromInteger(128), U8.fromInteger(7):]
    increment(0, ~Vector.slice(1, 4, ~b))
    let written = dup(~b)
    let sizes = (Vector.size(~Vector.slice(0, 0, ~b)), Vector.size(~Vector.slice(5, 5, ~b)), Vector.size(~Vector.slice(0, 5, ~b)))
    let copy = dup(~Vector.slice(1, 3, ~b))
    let inner = {
        let outer = ~Vector.slice(1, 5, ~b)
        let narrow = ~Vector.slice(1, 3, ~outer)
        narrow[0] := U8.fromInteger(99)
        Vector.size(~narrow)
    }
    let returned = {
        let view = ~middle(~b)
        view[2] := U8.fromInteger(42)
        Vector.size(~view)
    }
    let mut nothing = Vector.array(0, U8.fromInteger(0))
    let ofNothing = Vector.size(~Vector.slice(0, 0, ~nothing))
    (written, sizes, copy, inner, returned, ofNothing, b)
}`);
const viewsOutput = [[0, 2, 0, 129, 7], [0, 0, 5], [2, 0], 2, 3, 0, [0, 2, 99, 42, 7]];

// Views that outlive the call that made them: returned, passed on, and built in a loop.
const outliving = dual(`fn middle(mut ~b) { ~Vector.slice(1, 4, ~b) }
fn twice(mut ~b) { ~Vector.slice(1, 3, ~middle(~b)) }
fn mark(i, mut ~b) {
    if i == 100 then () else {
        // A scope of its own ends the view before the owner is passed on.
        {
            let view = ~twice(~b)
            let x = dup(~view[1])
            view[1] := x + 1
        }
        mark(i + 1, ~b)
    }
}
{
    let mut b = Vector.array(5, 0)
    mark(0, ~b)
    b
}`);
const outlivingOutput = [0, 0, 0, 100, 0];

// Elements that own data of their own.
const aggregates = dual(`{
    let mut rows = Vector.array(3, Vector.array(2, 0))
    let copy = {
        let tail = ~Vector.slice(1, 3, ~rows)
        tail[0][1] := 5
        let copy = dup(~tail)
        tail[1][0] := 6
        copy
    }
    (copy, rows)
}`);
const aggregatesOutput = [
    [
        [0, 5],
        [0, 0],
    ],
    [
        [0, 0],
        [0, 5],
        [6, 0],
    ],
];

// Endian loads and stores need nothing built in.
const endian =
    dual(`// Infer fixed/storage permissions and checked errors so these also accept slices.
fn load32LE(at, mut ~b) {
    let b0 = U32.fromInteger(dup(~b[at]))
    let b1 = bitShiftLeft(U32.fromInteger(dup(~b[at + 1])), 8)
    let b2 = bitShiftLeft(U32.fromInteger(dup(~b[at + 2])), 16)
    let b3 = bitShiftLeft(U32.fromInteger(dup(~b[at + 3])), 24)
    bitOr(bitOr(b0, b1), bitOr(b2, b3))
}
fn store32BE(at, value, mut ~b) {
    b[at] := U8.fromInteger(bitShiftRight(value, 24))
    b[at + 1] := U8.fromInteger(bitShiftRight(value, 16))
    b[at + 2] := U8.fromInteger(bitShiftRight(value, 8))
    b[at + 3] := U8.fromInteger(value)
    ()
}
{
    let mut b = Vector.array(8, U8.fromInteger(0))
    store32BE(4, U32.fromInteger(0x80ff0001), ~b)
    (load32LE(0, ~b), load32LE(4, ~b), load32LE(0, ~Vector.slice(4, 8, ~b)), b)
}`);
const endianOutput = [0, 0x0100ff80, 0x0100ff80, [0, 0, 0, 0, 128, 255, 0, 1]];

const programs = [
    ['views', views, viewsOutput],
    ['views that outlive their call', outliving, outlivingOutput],
    ['views of owned elements', aggregates, aggregatesOutput],
    ['endian helpers', endian, endianOutput],
] as const;

const bounds = (start: number, end: number) =>
    dual(`fn at(from, to) {
    let mut b = Vector.array(8, U8.fromInteger(1))
    Vector.size(~Vector.slice(from, to, ~b))
}
{at(${start}, ${end})}`);
const replaced = (length: number, start: number, end: number) =>
    dual(`fn reset(mut ~s) { s := Vector.array(${length}, U8.fromInteger(0)) }
{
    let mut b = Vector.array(8, U8.fromInteger(1))
    reset(~Vector.slice(${start}, ${end}, ~b))
    b
}`);
const traps = [bounds(3, 2), bounds(-1, 2), bounds(0, 9), bounds(9, 9)];

describe('byte buffer execution', () => {
    for (const [label, source, expected] of programs) {
        it(`runs ${label} in the reference evaluator`, () => {
            expect(run(source)).toEqual(expected as never);
        });
        for (const name of ['native', 'go'] as const)
            execution(name)(
                `runs ${label} on ${name}`,
                () => expectRun(name, source, { expected }),
                120000,
            );
    }
    it('round-trips every byte through the test platform file host', () => {
        const { result, files } = runTestHost(roundTrip, { mode: 'dual' });
        expect(successfulValue(result)).toEqual(roundTripOutput as never);
        expect([...files.all!]).toEqual(everyByte);
        expect([...files.empty!]).toEqual([]);
    });
    it('writes only the viewed bytes through the test platform file host', () => {
        const { files } = runTestHost(
            `{
    let mut b = [:U8.fromInteger(9), U8.fromInteger(0), U8.fromInteger(255), U8.fromInteger(9):]
    File.writeBytes("viewed", dup(~Vector.slice(1, 3, ~b)))
}`,
            { mode: 'dual' },
        );
        expect([...files.viewed!]).toEqual([0, 255]);
    });
    it('reads bytes without decoding them through the test platform file host', () => {
        const { result } = runTestHost(`{File.readBytes("raw")}`, {
            files: { raw: Uint8Array.from([0xff, 0xfe, 0, 0xc3]) },
        });
        expect(successfulValue(result)).toEqual([255, 254, 0, 195] as never);
    });
    it('catches checked bounds in the reference evaluator', () => {
        for (const source of traps) expect(run(caughtEntry(source, 'InvalidSlice(_)'))).toBe(true);
    });
    it('catches a missing file through the test platform file host', () => {
        const { result } = runTestHost(
            `try { let _ = File.readBytes("missing")\n false } catch { IoError(_) -> true }`,
        );
        expect(successfulValue(result)).toBe(true);
    });
    it('rejects view replacement before execution', () => {
        for (const source of [replaced(3, 1, 4), replaced(2, 1, 4), replaced(2, 1, 1)])
            expect(['not-replaceable', 'replaceable-mismatch']).toContain(code(source));
    });
    for (const name of ['native', 'go'] as const)
        execution(name)(
            `catches checked bounds on ${name}`,
            async () => {
                for (const source of traps)
                    await expectRun(name, caughtEntry(source, 'InvalidSlice(_)'), {
                        expected: true,
                    });
            },
            240000,
        );
});

describe('byte buffer layout', () => {
    it('packs one byte per element in C and Go', () => {
        const source = '{Vector.array(4, U8.fromInteger(1))}';
        const entry = checkedEntry(source);
        expect(compileSource(entry, { target: detectTarget('native') }).code).toContain(
            'uint8_t *elements;',
        );
        expect(compileSource(entry, { target: goTarget('test') }).code).toMatch(
            /type Vector_U8 \[\]uint8/,
        );
    });
});

describe('view borrowing', () => {
    const over = (body: string) =>
        code(dual(`{\n    let mut b = Vector.array(8, U8.fromInteger(1))\n${body}\n}`));
    it('keeps the owner borrowed while a view of it lives', () => {
        // Growing or replacing the owner would invalidate the view.
        expect(
            over(
                '    let a = ~Vector.slice(1, 4, ~b)\n    b := Vector.array(20, U8.fromInteger(0))\n    Vector.size(~a)',
            ),
        ).toBe('use-while-borrowed');
        // Two views of one owner cannot be live together, even ones that do not overlap.
        expect(
            over(
                '    let a = ~Vector.slice(1, 4, ~b)\n    let c = ~Vector.slice(5, 6, ~b)\n    Vector.size(~a) + Vector.size(~c)',
            ),
        ).toBe('use-while-borrowed');
        expect(
            code(
                dual(`fn f(mut ~s, mut ~b) { b := Vector.array(20, U8.fromInteger(0)) }
{
    let mut b = Vector.array(8, U8.fromInteger(1))
    f(~Vector.slice(1, 4, ~b), ~b)
}`),
            ),
        ).toBe('alias-conflict');
    });
    it('does not let a view move or be captured', () => {
        const caller = (callee: string) =>
            dual(`${callee}
{
    let mut b = Vector.array(4, U8.fromInteger(1))
    f(~Vector.slice(1, 3, ~b))
}`);
        expect(code(caller('fn f(mut ~s) { let moved = s\n    moved }'))).toBe('unrestored-lens');
        expect(code(caller('fn f(mut ~s) { let g = fn () { Vector.size(~s) }\n    g() }'))).toBe(
            'borrowed-capture',
        );
    });
    it('does not borrow a plain value', () => {
        expect(code(dual('fn f(v) { Vector.size(~Vector.slice(0, 1, ~v)) }\n1'))).toBe(
            'plain-lens',
        );
    });
});
