/** Seeded random source text for the scanner differential test. */
export type Rng = () => number;

export const mulberry32 = (seed: number): Rng => {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};

const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)];
const chance = (rng: Rng, p: number) => rng() < p;

const gapPieces = [
    ' ',
    ' ',
    '  ',
    '\t',
    '\n',
    '\r\n',
    '\r',
    ',',
    ';',
    ':',
    ' , ',
    ',\n',
    '\n:',
    ': ',
    ' // c\n',
    '// c, d: e;\n',
    '\n  /// d\n',
    ' /// e, f\n',
    '//// g\n',
    '/* c */',
    '/* a, b\nc */',
    '/**/',
    ':,',
    ',,',
    '; ,',
];
const ids = ['a', 'b', 'x', 'Foo', 'Box', '_t', "x'", 'a1', 'let', 'match', 'T', 'r'];
const numbers = ['0', '12', '0x1f', '1a', '7'];
const ops = [
    '+',
    '-',
    '*',
    '/',
    '==',
    '<=',
    '>=',
    '->',
    '=>',
    '=',
    ':=',
    '::',
    '~',
    '.',
    '...',
    '..',
    '&&',
    '||',
    '!',
    '<',
    '>',
    '>>',
    '<-',
    '<~',
    '~=',
    '/=',
    '%',
    '|',
    '?',
    '@',
    '#',
    '$',
    '^',
    '&',
    '+:',
    '<>',
    '<=>',
    '.>',
    '<~>',
    '=<',
];
const chars = ["'a'", "'\\n'", "'\\''", "' '", "';'", "'{'", "'\"'", "':'"];
const stringPieces = [
    '',
    'a b',
    ' ',
    ', ; :',
    '// not a comment',
    '/* x */',
    '<>',
    '\\n',
    '\\"',
    '\\\\',
    '\\$',
    '\\u{41}',
    '$',
    '$x',
    '}',
    '\n',
];

export const gap = (rng: Rng): string => {
    if (chance(rng, 0.3)) return '';
    if (chance(rng, 0.3)) return ' ';
    let out = '';
    for (let n = 1 + Math.floor(rng() * 3); n--;) out += pick(rng, gapPieces);
    return out;
};

/** A gap that cannot make `{:`, `(:` or `[:` after an opener, or `:)` before a closer. */
const afterOpener = (gapText: string, inner = 'x') =>
    (gapText + inner).startsWith(':') ? ' ' + gapText : gapText;
const beforeCloser = (gapText: string) => (gapText.endsWith(':') ? gapText + ' ' : gapText);

const atom = (rng: Rng, depth: number): string => {
    const r = rng();
    if (r < 0.28) {
        const id = pick(rng, ids);
        // An identifier directly followed by an angle wrapper.
        if (depth < 3 && chance(rng, 0.25)) {
            const prefix = chance(rng, 0.2) ? '~' : '';
            const inner = chance(rng, 0.15) ? '' : chain(rng, depth + 1);
            const lead = prefix ? '' : afterOpener(gap(rng), inner);
            return `${id}<${prefix}${lead}${inner}${beforeCloser(gap(rng))}>`;
        }
        return id;
    }
    if (r < 0.36) return pick(rng, numbers);
    if (r < 0.58) return pick(rng, ops);
    if (r < 0.64) return pick(rng, chars);
    if (r < 0.76) {
        let text = '"';
        for (let n = Math.floor(rng() * 4); n--;) {
            if (depth < 3 && chance(rng, 0.35)) {
                const inner = chain(rng, depth + 1);
                text += '${' + afterOpener(gap(rng), inner) + inner + beforeCloser(gap(rng)) + '}';
            } else text += pick(rng, stringPieces);
        }
        return text + '"';
    }
    if (depth >= 3) return pick(rng, ids);
    const [open, close] = pick(rng, [
        ['(', ')'],
        ['[', ']'],
        ['{', '}'],
    ] as const);
    const inner = chance(rng, 0.15) ? '' : chain(rng, depth + 1);
    return open + afterOpener(gap(rng), inner) + inner + beforeCloser(gap(rng)) + close;
};

/** Atoms joined by random gaps. */
export const chain = (rng: Rng, depth = 0): string => {
    let out = atom(rng, depth);
    for (let n = Math.floor(rng() * (depth ? 4 : 7)); n--;) out += gap(rng) + atom(rng, depth);
    return out;
};

/** One complete source text: a chain with trivia around it. */
export const source = (rng: Rng): string => {
    const inner = chain(rng);
    return afterOpener(gap(rng), inner) + inner + gap(rng);
};
