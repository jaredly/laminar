import { expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { stableHash } from '../src/stable-hash.ts';

it('preserves compiler identities from Node SHA-256, including UTF-8 and block boundaries', () => {
    for (const text of [
        '',
        'abc',
        'λ · 😀',
        ...[55, 56, 63, 64, 65, 1000].map((length) => 'x'.repeat(length)),
    ]) {
        expect(stableHash(text)).toBe(createHash('sha256').update(text).digest('hex'));
    }
});
