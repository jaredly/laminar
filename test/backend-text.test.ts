import { describe, expect, test } from 'bun:test';
import { printableAscii, spellBytes, utf8 } from '../src/backend/text.ts';
import { cBytes } from '../src/backends/c/strings.ts';
import { goBytes } from '../src/backends/go/strings.ts';

// The same vectors run through the shared functions and through each target's spelling.
const textVectors: [string, string, string][] = [
    // [source text, C literal body, Go literal body]
    ['', '', ''],
    ['abc', 'abc', 'abc'],
    ['a"\\?\n\u0000', 'a\\042\\134\\077\\012\\000', 'a\\x22\\x5c?\\x0a\\x00'],
    ['é', '\\303\\251', '\\xc3\\xa9'],
    ['\u007f ~', '\\177 ~', '\\x7f ~'],
];

describe('shared text spelling', () => {
    test.each(textVectors)('spellBytes of %j', (text, cBody, goBody) => {
        const bytes = utf8(text);
        // The plain set both targets share, then each target's escape.
        const plainC = (b: number) => printableAscii(b) && b !== 0x22 && b !== 0x5c && b !== 0x3f;
        const plainGo = (b: number) => printableAscii(b) && b !== 0x22 && b !== 0x5c;
        expect(spellBytes(bytes, plainC, (b) => '\\' + b.toString(8).padStart(3, '0'))).toBe(cBody);
        expect(spellBytes(bytes, plainGo, (b) => '\\x' + b.toString(16).padStart(2, '0'))).toBe(
            goBody,
        );
    });

    test.each(textVectors)('targets spell %j through the shared bytes', (text, cBody, goBody) => {
        expect(cBytes(text)).toEqual({ literal: `"${cBody}"`, length: utf8(text).length });
        expect(goBytes(text)).toBe(`"${goBody}"`);
    });

    test('lone surrogates have no UTF-8 form', () => {
        expect(() => utf8('\ud800')).toThrow('unpaired surrogate');
    });
});
