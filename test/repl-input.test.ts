/** Cells typed a line at a time at the CLI prompt. */
import { describe, expect, it } from 'bun:test';
import { readReplCell, replCellBuffer, replInputIncomplete } from '../src/repl-input.ts';

describe('replInputIncomplete', () => {
    it.each([
        'fn triple(x) {',
        'match Some(1) {',
        '[1, 2',
        '(1,',
        '"abc',
        '/* a note',
        '1 +',
        'f :: (Int) => Int',
    ])('goes on after %p', (text) => {
        expect(replInputIncomplete(text)).toBe(true);
    });

    it.each(['1 + 2', 'fn f(x) { x }', 'f :: (Int) => Int\nfn f(x) { x }', 'x }', '1 +* 2'])(
        'submits %p',
        (text) => {
            expect(replInputIncomplete(text)).toBe(false);
        },
    );
});

it('collects lines until the cell is complete', () => {
    const buffer = replCellBuffer();
    expect(buffer.push('fn triple(x) {')).toBeUndefined();
    expect(buffer.pending).toBe(true);
    expect(buffer.push('  x * 3')).toBeUndefined();
    expect(buffer.push('}')).toBe('fn triple(x) {\n  x * 3\n}');
    expect(buffer.pending).toBe(false);
    expect(buffer.push(':help')).toBe(':help');
});

it('submits an unfinished cell at a blank line or the end of input', () => {
    const buffer = replCellBuffer();
    expect(buffer.push('(1,')).toBeUndefined();
    expect(buffer.push('')).toBe('(1,');
    const lines = ['(2,'];
    expect(readReplCell(() => lines.shift())).toBe('(2,');
    expect(readReplCell(() => undefined)).toBeUndefined();
});
