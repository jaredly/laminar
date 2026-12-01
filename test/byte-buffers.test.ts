import {checkedEntry, caughtEntry, successfulValue} from './backend/checked-entry.ts';
import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget } from '../src/backend/target.ts';
import { checkSource, compileSource } from '../src/compiler.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { nodeHost } from '../src/node-host.ts';
import { expectRun, executionEnabled } from './backend/backends.ts';

const execution = (name: 'native' | 'go') =>
    executionEnabled(name) ? it : it.skip;
const directory = mkdtempSync(join(tmpdir(), 'laminar-bytes-'));
const path = (name: string) => join(directory, name);
const run = (source: string) => successfulValue(executeTypedProgram(checkSource(checkedEntry(source)), nodeHost()));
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
const roundTrip = dual(`fn fill(i, ~b) {
    if i == size(~b) then () else {
        b[i] := toU8(i)
        fill(i + 1, ~b)
    }
}
{
    let mut b = array(256, toU8(0))
    fill(0, ~b)
    writeBytes("${path('all')}", ~b)
    let mut back = readBytes("${path('all')}")
    writeBytes("${path('empty')}", ~slice(256, 256, ~back))
    let mut none = readBytes("${path('empty')}")
    (dup(~b) == dup(~back), size(~none), back)
}`);
const roundTripOutput = [true, 0, everyByte];

// Views at both ends and of nothing, views of views, writes through a view, and copies.
const views = dual(`fn increment(i, ~s) {
    if i == size(~s) then () else {
        let x = dup(~s[i])
        s[i] := x + toU8(1)
        increment(i + 1, ~s)
    }
}
fn middle(~b) { ~slice(1, 4, ~b) }
{
    let mut b = [:toU8(0), toU8(1), toU8(255), toU8(128), toU8(7):]
    increment(0, ~slice(1, 4, ~b))
    let written = dup(~b)
    let sizes = (size(~slice(0, 0, ~b)), size(~slice(5, 5, ~b)), size(~slice(0, 5, ~b)))
    let copy = dup(~slice(1, 3, ~b))
    let inner = {
        let outer = ~slice(1, 5, ~b)
        let narrow = ~slice(1, 3, ~outer)
        narrow[0] := toU8(99)
        size(~narrow)
    }
    let returned = {
        let view = ~middle(~b)
        view[2] := toU8(42)
        size(~view)
    }
    let mut nothing = array(0, toU8(0))
    let ofNothing = size(~slice(0, 0, ~nothing))
    (written, sizes, copy, inner, returned, ofNothing, b)
}`);
const viewsOutput = [
    [0, 2, 0, 129, 7],
    [0, 0, 5],
    [2, 0],
    2,
    3,
    0,
    [0, 2, 99, 42, 7],
];

// Views that outlive the call that made them: returned, passed on, and built in a loop.
const outliving = dual(`fn middle(~b) { ~slice(1, 4, ~b) }
fn twice(~b) { ~slice(1, 3, ~middle(~b)) }
fn mark(i, ~b) {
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
    let mut b = array(5, 0)
    mark(0, ~b)
    b
}`);
const outlivingOutput = [0, 0, 0, 100, 0];

// Elements that own data of their own.
const aggregates = dual(`{
    let mut rows = array(3, array(2, 0))
    let copy = {
        let tail = ~slice(1, 3, ~rows)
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
const endian = dual(`// Infer fixed/storage permissions and checked errors so these also accept slices.
fn load32LE(at, ~b) {
    let b0 = toU32(dup(~b[at]))
    let b1 = bitShiftLeft(toU32(dup(~b[at + 1])), 8)
    let b2 = bitShiftLeft(toU32(dup(~b[at + 2])), 16)
    let b3 = bitShiftLeft(toU32(dup(~b[at + 3])), 24)
    bitOr(bitOr(b0, b1), bitOr(b2, b3))
}
fn store32BE(at, value, ~b) {
    b[at] := toU8(bitShiftRight(value, 24))
    b[at + 1] := toU8(bitShiftRight(value, 16))
    b[at + 2] := toU8(bitShiftRight(value, 8))
    b[at + 3] := toU8(value)
    ()
}
{
    let mut b = array(8, toU8(0))
    store32BE(4, toU32(0x80ff0001), ~b)
    (load32LE(0, ~b), load32LE(4, ~b), load32LE(0, ~slice(4, 8, ~b)), b)
}`);
const endianOutput = [0, 0x0100ff80, 0x0100ff80, [0, 0, 0, 0, 128, 255, 0, 1]];

const programs = [
    ['a binary round trip', roundTrip, roundTripOutput],
    ['views', views, viewsOutput],
    ['views that outlive their call', outliving, outlivingOutput],
    ['views of owned elements', aggregates, aggregatesOutput],
    ['endian helpers', endian, endianOutput],
] as const;

const bounds = (start: number, end: number) =>
    dual(`fn at(from, to) {
    let mut b = array(8, toU8(1))
    size(~slice(from, to, ~b))
}
{at(${start}, ${end})}`);
const replaced = (length: number, start: number, end: number) =>
    dual(`fn reset(~s) { s := array(${length}, toU8(0)) }
{
    let mut b = array(8, toU8(1))
    reset(~slice(${start}, ${end}, ~b))
    b
}`);
const traps = [
    bounds(3, 2),
    bounds(-1, 2),
    bounds(0, 9),
    bounds(9, 9),
    `{readBytes("${path('missing')}")}`,
];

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
    for (const name of ['native', 'go'] as const)
        execution(name)(
            `writes only the viewed bytes on ${name}`,
            () =>
                expectRun(
                    name,
                    dual(`{
    let mut b = [:toU8(9), toU8(0), toU8(255), toU8(9):]
    writeBytes("${path(name)}", ~slice(1, 3, ~b))
}`),
                    { expected: null, file: { path: path(name), bytes: [0, 255] } },
                ),
            120000,
        );
    it('reads bytes without decoding them', () => {
        writeFileSync(path('raw'), Uint8Array.from([0xff, 0xfe, 0, 0xc3]));
        expect(run(`{readBytes("${path('raw')}")}`)).toEqual([255, 254, 0, 195]);
        run(roundTrip);
        expect([...readFileSync(path('all'))]).toEqual(everyByte);
    });
    it('catches checked bounds and I/O failures in the reference evaluator', () => {
        for (const [i, source] of traps.entries()) expect(run(caughtEntry(source, i < 4 ? 'InvalidSlice(_)' : 'IoError(_)'))).toBe(true);
    });
    it('rejects view replacement before execution', () => {
        for (const source of [replaced(3, 1, 4), replaced(2, 1, 4), replaced(2, 1, 1)]) expect(['not-replaceable', 'replaceable-mismatch']).toContain(code(source));
    });
    for (const name of ['native', 'go'] as const)
        execution(name)(
            `catches checked bounds and I/O failures on ${name}`,
            async () => {
                for (const [i, source] of traps.entries()) await expectRun(name, caughtEntry(source, i < 4 ? 'InvalidSlice(_)' : 'IoError(_)'), {expected: true});
            },
            240000,
        );
});

describe('byte buffer layout', () => {
    it('packs one byte per element in C and Go', () => {
        const source = '{array(4, toU8(1))}';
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
        code(dual(`{\n    let mut b = array(8, toU8(1))\n${body}\n}`));
    it('keeps the owner borrowed while a view of it lives', () => {
        // Growing or replacing the owner would invalidate the view.
        expect(
            over('    let a = ~slice(1, 4, ~b)\n    b := array(20, toU8(0))\n    size(~a)'),
        ).toBe('use-while-borrowed');
        // Two views of one owner cannot be live together, even ones that do not overlap.
        expect(
            over(
                '    let a = ~slice(1, 4, ~b)\n    let c = ~slice(5, 6, ~b)\n    size(~a) + size(~c)',
            ),
        ).toBe('use-while-borrowed');
        expect(
            code(
                dual(`fn f(~s, ~b) { b := array(20, toU8(0)) }
{
    let mut b = array(8, toU8(1))
    f(~slice(1, 4, ~b), ~b)
}`),
            ),
        ).toBe('alias-conflict');
    });
    it('does not let a view move or be captured', () => {
        const caller = (callee: string) =>
            dual(`${callee}
{
    let mut b = array(4, toU8(1))
    f(~slice(1, 3, ~b))
}`);
        expect(code(caller('fn f(~s) { let moved = s\n    moved }'))).toBe('unrestored-lens');
        expect(code(caller('fn f(~s) { let g = fn () { size(~s) }\n    g() }'))).toBe(
            'borrowed-capture',
        );
    });
    it('does not borrow a plain value', () => {
        expect(code(dual('fn f(v) { size(~slice(0, 1, ~v)) }\n1'))).toBe('plain-lens');
    });
});
