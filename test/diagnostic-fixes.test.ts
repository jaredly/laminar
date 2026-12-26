import { expect, it } from 'bun:test';
import { checkSource } from './backend/checked-source.ts';

function diagnostics(source: string) {
    try {
        checkSource(source);
    } catch (error) {
        if (error && typeof error === 'object' && 'diagnostics' in error)
            return (
                error as {
                    diagnostics: {
                        code: string;
                        message: string;
                        help: string[];
                        fixes?: unknown;
                    }[];
                }
            ).diagnostics;
        throw error;
    }
    throw new Error('Expected a compiler diagnostic');
}

it('offers an exact fix for a uniquely misspelled visible binding', () => {
    const source = 'fn work() {\n    let count = 1\n    cuont\n}\n';
    const [found] = diagnostics(source);
    expect(found?.code).toBe('unbound-name');
    expect(found?.message).toContain('Did you mean count?');
    expect(found?.fixes).toEqual([
        {
            title: 'Change to `count`',
            code: 'unbound-name',
            edits: [
                {
                    span: { start: source.indexOf('cuont'), end: source.indexOf('cuont') + 5 },
                    text: 'count',
                    sourceId: 'source',
                },
            ],
        },
    ]);
});

it('replaces an old builtin spelling with its qualified name', () => {
    const source = 'fn work() { size }\n';
    const [found] = diagnostics(source);
    expect(found?.code).toBe('unbound-name');
    expect(found?.fixes).toEqual([
        {
            title: 'Write `Vector.size`',
            code: 'unbound-name',
            edits: [
                {
                    span: { start: source.indexOf('size'), end: source.indexOf('size') + 4 },
                    text: 'Vector.size',
                    sourceId: 'source',
                },
            ],
        },
    ]);
});

it('does not turn ambiguous suggestions or help text into fixes', () => {
    const ambiguous = diagnostics('fn work() { let bat = 1\n let cot = 2\n cat }\n')[0];
    expect(ambiguous?.code).toBe('unbound-name');
    expect(ambiguous?.fixes).toBeUndefined();

    const explained = diagnostics('fn work() { 1 = 2 }\n')[0];
    expect(explained?.help.length ?? 0).toBeGreaterThan(0);
    expect(explained?.fixes).toBeUndefined();
});
