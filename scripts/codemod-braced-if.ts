// One-off codemod (Plan: braced-if-and-type-syntax, Phase 3): rewrite old `if c then a else b`
// conditionals as braced `if c { a } else { b }` while the old form still parses. It reads
// Laminar tokens, asks `parseSource` for each `if` expression's AST span and branch shapes, and
// keeps comments, strings, formatting, and semantics intact:
//   - already-braced branches are reused instead of doubled;
//   - `else if` chains stay chains (same-line `} else if`);
//   - an empty-record branch `{}` is wrapped as `({})` so the braced form's block value stays a
//     record rather than becoming unit;
//   - an expression-position conditional is parenthesized when its surrounding token requires it.
// It rewrites `.lm` files and Laminar programs embedded in TS/TSX string and template literals,
// including template quasis split by `${...}` interpolations.
//
// Run from the repository root:
//   bun scripts/codemod-braced-if.ts --write
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseSource } from '../src/parse.ts';
import { scanSource } from '../parser-generator/lexer.ts';
import { scriptLiterals } from './codemod-alias-syntax.ts';

export type Edit = { start: number; end: number; text: string };
type Piece = string | { start: number; end: number };
type Range = [number, number];

// A conditional in TS tests that deliberately spells the old `then` keyword stays for Phase 4.
const dedicatedOldSyntaxFiles = new Set([
    'test/highlight.test.ts',
    'test/source-consumers.test.ts',
]);
const skippedFiles = new Set(['scripts/codemod-braced-if.ts']);

const openers = new Set(['(', '[', '{', '[:', '(:', '{:', '${']);
const closers = new Set([')', ']', '}', ':]', ':)', ':}']);

export type Token = { start: number; end: number; text: string; kind: string };
export function significantTokens(source: string): Token[] {
    // String contents and escapes are not code: their chunks must not look like punctuation or
    // cut an expression, and interpolation code (`${...}`) keeps its own punctuation tokens.
    const nonCode = new Set(['whitespace', 'comment', 'string', 'escape', 'unknown']);
    return scanSource(source)
        .filter((t) => !nonCode.has(t.kind))
        .map((t) => ({
            start: t.start,
            end: t.end,
            text: source.slice(t.start, t.end),
            kind: t.kind,
        }));
}

type OldIf = {
    end: number;
    yesEmptyRecord: boolean;
    noEmptyRecord: boolean;
};

/** The old-form `if` starting at `ifStart`, found through the AST `case` the grammar builds. */
function oldIfAt(source: string, ifStart: number, tokens: Token[]): OldIf | null {
    if (!/\bthen\b/.test(source.slice(ifStart))) return null;
    // Cut at the first token at top level that cannot belong to this expression, so parsing a
    // suffix works even inside a parenthesized argument or a fragment of a larger program.
    let depth = 0;
    let cut = source.length;
    for (const t of tokens) {
        if (t.start < ifStart) continue;
        if (openers.has(t.text)) {
            depth++;
            continue;
        }
        if (closers.has(t.text)) {
            if (depth === 0) {
                cut = t.start;
                break;
            }
            depth--;
            continue;
        }
        if (
            depth === 0 &&
            (t.text === ',' ||
                t.text === ';' ||
                (t.kind === 'identifier' && (t.text === 'catch' || t.text === 'where')))
        ) {
            cut = t.start;
            break;
        }
    }
    const suffix = source.slice(ifStart, cut);
    const report = parseSource(suffix, { maxItems: 1 });
    const first = report.items.find((item) => item.span.start === 0);
    if (!first || first.kind !== 'valid') return null;
    const node = first.value as {
        type?: string;
        loc?: number;
        end?: number;
        value?: { loc?: number };
        cases?: { pat?: { type?: string; loc?: number }; body?: unknown }[];
    };
    if (node.type !== 'case' || node.loc !== 0 || node.end === undefined) return null;
    if (!Array.isArray(node.cases) || node.cases.length !== 2) return null;
    if (node.cases[0]?.pat?.type !== 'bool' || node.cases[0].pat.loc !== 0) return null;
    if (node.cases[1]?.pat?.type !== 'bool' || node.cases[1].pat.loc !== 0) return null;
    if (!(node.value?.loc !== undefined && node.value.loc > 0)) return null;
    const end = ifStart + node.end;
    let d = 0;
    let hasThen = false;
    for (const t of tokens) {
        if (t.start < ifStart) continue;
        if (t.start >= end) break;
        if (openers.has(t.text)) d++;
        else if (closers.has(t.text)) d--;
        else if (d === 0 && t.kind === 'identifier' && t.text === 'then') hasThen = true;
    }
    if (!hasThen) return null;
    const emptyRecord = (body: unknown): boolean => {
        const value = body as { type?: string; fields?: unknown[] };
        return value.type === 'record' && Array.isArray(value.fields) && value.fields.length === 0;
    };
    return {
        end,
        yesEmptyRecord: emptyRecord(node.cases[0].body),
        noEmptyRecord: emptyRecord(node.cases[1].body),
    };
}

export type IfItem = {
    start: number;
    end: number;
    ifEnd: number;
    thenTok: Token;
    elseTok: Token;
    yesEmptyRecord: boolean;
    noEmptyRecord: boolean;
    children: IfItem[];
    parent?: IfItem;
};

export function collectIfs(source: string, tokens = significantTokens(source)): IfItem[] {
    const items: IfItem[] = [];
    for (const t of tokens) {
        if (t.kind !== 'identifier' || t.text !== 'if') continue;
        const found = oldIfAt(source, t.start, tokens);
        if (!found) continue;
        let depth = 0;
        let thenTok: Token | undefined;
        let elseTok: Token | undefined;
        for (const u of tokens) {
            if (u.start < t.start) continue;
            if (u.start >= found.end) break;
            if (openers.has(u.text)) {
                depth++;
                continue;
            }
            if (closers.has(u.text)) {
                depth--;
                continue;
            }
            if (depth === 0 && u.kind === 'identifier') {
                if (!thenTok && u.text === 'then') thenTok = u;
                else if (thenTok && u.text === 'else') {
                    elseTok = u;
                    break;
                }
            }
        }
        if (!thenTok || !elseTok) continue;
        items.push({
            start: t.start,
            end: found.end,
            ifEnd: t.end,
            thenTok,
            elseTok,
            yesEmptyRecord: found.yesEmptyRecord,
            noEmptyRecord: found.noEmptyRecord,
            children: [],
        });
    }
    // Nest each conditional inside its smallest strict container.
    items.sort((a, b) => a.start - b.start || b.end - a.end);
    for (const it of items) {
        let best: IfItem | undefined;
        for (const c of items) {
            if (c === it) continue;
            if (c.start <= it.start && it.end <= c.end && (c.start < it.start || it.end < c.end)) {
                if (!best || c.end - c.start < best.end - best.start) best = c;
            }
        }
        if (best) {
            it.parent = best;
            best.children.push(it);
        }
    }
    return items;
}

function trimBounds(source: string, start: number, end: number): [number, number] {
    let s = start;
    let e = end;
    while (s < e && /\s/.test(source[s]!)) s++;
    while (e > s && /\s/.test(source[e - 1]!)) e--;
    return [s, e];
}

function isBracedBlock(source: string, start: number, end: number): boolean {
    const tokens = significantTokens(source.slice(start, end));
    if (tokens[0]?.text !== '{') return false;
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i]!;
        if (openers.has(t.text)) depth++;
        else if (closers.has(t.text)) {
            depth--;
            if (depth === 0) return i === tokens.length - 1;
        }
    }
    return false;
}

function isIfStart(source: string, start: number, end: number): boolean {
    const tokens = significantTokens(source.slice(start, end));
    return tokens[0]?.kind === 'identifier' && tokens[0].text === 'if';
}

function slicePieces(
    start: number,
    end: number,
    children: IfItem[],
    render: (it: IfItem) => Piece[],
): Piece[] {
    const out: Piece[] = [];
    let at = start;
    for (const c of children) {
        if (c.start < start || c.end > end) continue;
        if (c.start > at) out.push({ start: at, end: c.start });
        out.push(...render(c));
        at = c.end;
    }
    if (at < end) out.push({ start: at, end });
    return out;
}

const operandBefore = new Set([
    '+',
    '-',
    '*',
    '/',
    '%',
    '^',
    '==',
    '!=',
    '<',
    '>',
    '<=',
    '>=',
    '&&',
    '||',
    'not',
    'if',
]);
const suffixAfter = new Set(['.', '(', '[']);

/** Whether a converted braced `if` needs parentheses in its surrounding expression position. */
function needsParens(tokens: Token[], start: number, end: number): boolean {
    let previous: Token | undefined;
    let next: Token | undefined;
    for (const t of tokens) {
        if (t.end <= start) previous = t;
        else if (t.start >= end) {
            next = t;
            break;
        }
    }
    if (previous && operandBefore.has(previous.text)) return true;
    // Postfix suffixes attach only when written adjacent, not at the start of the next layout line.
    if (next && next.start === end && suffixAfter.has(next.text)) return true;
    return false;
}

export function laminarBracedIfEdits(source: string): {
    edits: { start: number; end: number; pieces: Piece[] }[];
    count: number;
} {
    const tokens = significantTokens(source);
    const items = collectIfs(source, tokens);
    if (!items.length) return { edits: [], count: 0 };
    const renderItem = (it: IfItem): Piece[] => {
        const inRange = (start: number, end: number) =>
            it.children.filter((c) => c.start >= start && c.end <= end);
        const condBounds = trimBounds(source, it.ifEnd, it.thenTok.start);
        const cond = slicePieces(
            condBounds[0],
            condBounds[1],
            inRange(condBounds[0], condBounds[1]),
            renderItem,
        );
        const branch = (start: number, end: number, emptyRecord: boolean): Piece[] => {
            const bounds = trimBounds(source, start, end);
            const pieces = slicePieces(
                bounds[0],
                bounds[1],
                inRange(bounds[0], bounds[1]),
                renderItem,
            );
            if (emptyRecord) return ['{ (', ...pieces, ') }'];
            if (isBracedBlock(source, bounds[0], bounds[1])) return pieces;
            return ['{ ', ...pieces, ' }'];
        };
        const out: Piece[] = [
            'if ',
            ...cond,
            ' ',
            ...branch(it.thenTok.end, it.elseTok.start, it.yesEmptyRecord),
        ];
        const elseBounds = trimBounds(source, it.elseTok.end, it.end);
        if (isIfStart(source, elseBounds[0], elseBounds[1])) {
            // An `else if` chain continues without a wrapping block.
            out.push(
                ' else ',
                ...slicePieces(
                    elseBounds[0],
                    elseBounds[1],
                    inRange(elseBounds[0], elseBounds[1]),
                    renderItem,
                ),
            );
        } else {
            out.push(' else ', ...branch(it.elseTok.end, it.end, it.noEmptyRecord));
        }
        if (needsParens(tokens, it.start, it.end)) return ['(', ...out, ')'];
        return out;
    };
    const tops = items.filter((it) => !it.parent);
    return {
        edits: tops.map((it) => ({ start: it.start, end: it.end, pieces: renderItem(it) })),
        count: items.length,
    };
}

export function piecesToText(pieces: Piece[], source: string): string {
    let out = '';
    for (const p of pieces) out += typeof p === 'string' ? p : source.slice(p.start, p.end);
    return out;
}

export function applyEdits(source: string, edits: Edit[]): string {
    let out = source;
    for (const e of [...edits].sort((a, b) => b.start - a.start))
        out = out.slice(0, e.start) + e.text + out.slice(e.end);
    return out;
}

/** A JavaScript string literal body decoded to text, with each decoded char's raw range. */
export function decodeWithRanges(
    raw: string,
    base: number,
): { text: string; ranges: Range[] } | null {
    let text = '';
    const ranges: Range[] = [];
    const single: Record<string, string> = {
        n: '\n',
        r: '\r',
        t: '\t',
        b: '\b',
        f: '\f',
        v: '\v',
        '0': '\0',
        "'": "'",
        '"': '"',
        '\\': '\\',
        '`': '`',
        $: '$',
    };
    for (let i = 0; i < raw.length;) {
        const ch = raw[i]!;
        if (ch !== '\\') {
            text += ch;
            ranges.push([base + i, base + i + 1]);
            i++;
            continue;
        }
        const next = raw[i + 1];
        if (next === undefined) return null;
        const start = i;
        if (next === '\n') {
            i += 2;
            continue;
        }
        if (next === '\r') {
            i += raw[i + 2] === '\n' ? 3 : 2;
            continue;
        }
        if (next in single) {
            const decoded = single[next]!;
            const end = base + i + 2;
            for (let k = 0; k < decoded.length; k++) ranges.push([base + start, end]);
            text += decoded;
            i += 2;
            continue;
        }
        if (next === 'x') {
            const hex = raw.slice(i + 2, i + 4);
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
            text += String.fromCharCode(parseInt(hex, 16));
            ranges.push([base + start, base + i + 4]);
            i += 4;
            continue;
        }
        if (next === 'u') {
            if (raw[i + 2] === '{') {
                const close = raw.indexOf('}', i + 3);
                if (close < 0) return null;
                const hex = raw.slice(i + 3, close);
                if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
                const decoded = String.fromCodePoint(parseInt(hex, 16));
                for (let k = 0; k < decoded.length; k++)
                    ranges.push([base + start, base + close + 1]);
                text += decoded;
                i = close + 1;
                continue;
            }
            const hex = raw.slice(i + 2, i + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
            text += String.fromCharCode(parseInt(hex, 16));
            ranges.push([base + start, base + i + 6]);
            i += 6;
            continue;
        }
        // JavaScript keeps the escaped character for an unknown escape.
        text += next;
        ranges.push([base + start, base + i + 2]);
        i += 2;
    }
    return { text, ranges };
}

function piecesToRaw(pieces: Piece[], ranges: Range[], rawSource: string): string | null {
    let out = '';
    for (const p of pieces) {
        if (typeof p === 'string') {
            out += p;
            continue;
        }
        if (p.start === p.end) continue;
        const a = ranges[p.start];
        const b = ranges[p.end - 1];
        if (!a || !b) return null;
        out += rawSource.slice(a[0], b[1]);
    }
    return out;
}

type Literal = { start: number; end: number; bodyStart: number; bodyEnd: number };
type TemplateGroup = { quasis: Literal[] };

function plainLiteralEdits(
    text: string,
    literal: Literal,
): { edits: Edit[]; count: number; decoded: string } | null {
    const raw = text.slice(literal.bodyStart, literal.bodyEnd);
    if (!/\bthen\b/.test(raw)) return null;
    const decoded = decodeWithRanges(raw, literal.bodyStart);
    if (!decoded || !/\bif\b/.test(decoded.text) || !/\bthen\b/.test(decoded.text)) return null;
    const { edits, count } = laminarBracedIfEdits(decoded.text);
    if (!count) return null;
    const out: Edit[] = [];
    for (const e of edits) {
        const start = decoded.ranges[e.start];
        const end = decoded.ranges[e.end - 1];
        if (!start || !end) return null;
        const replacement = piecesToRaw(e.pieces, decoded.ranges, text);
        if (replacement === null) return null;
        out.push({ start: start[0], end: end[1], text: replacement });
    }
    return { edits: out, count, decoded: decoded.text };
}

function templateGroupEdits(
    text: string,
    group: TemplateGroup,
): { edits: Edit[]; count: number; synthetic: string } | null {
    let synthetic = '';
    const ranges: Range[] = [];
    for (let q = 0; q < group.quasis.length; q++) {
        const quasi = group.quasis[q]!;
        const decoded = decodeWithRanges(
            text.slice(quasi.bodyStart, quasi.bodyEnd),
            quasi.bodyStart,
        );
        if (!decoded) return null;
        synthetic += decoded.text;
        ranges.push(...decoded.ranges);
        if (q < group.quasis.length - 1) {
            const next = group.quasis[q + 1]!;
            // `${` through the `}` of this JavaScript interpolation; kept opaque in the Laminar text.
            const interpolation: Range = [quasi.bodyEnd, next.bodyStart];
            const id = `__LAM_${q}__`;
            for (let k = 0; k < id.length; k++) ranges.push(interpolation);
            synthetic += id;
        }
    }
    if (!/\bif\b/.test(synthetic) || !/\bthen\b/.test(synthetic)) return null;
    const { edits, count } = laminarBracedIfEdits(synthetic);
    if (!count) return null;
    const out: Edit[] = [];
    for (const e of edits) {
        const start = ranges[e.start];
        const end = ranges[e.end - 1];
        if (!start || !end) return null;
        const replacement = piecesToRaw(e.pieces, ranges, text);
        if (replacement === null) return null;
        out.push({ start: start[0], end: end[1], text: replacement });
    }
    return { edits: out, count, synthetic };
}

/** Edits to migrate all Laminar programs held in strings/templates of a TS/TSX source. */
export function scriptEdits(text: string): { edits: Edit[]; count: number } {
    const stack: TemplateGroup[] = [];
    const groups: (
        | { kind: 'plain'; literal: Literal }
        | { kind: 'group'; group: TemplateGroup }
    )[] = [];
    for (const literal of scriptLiterals(text)) {
        const first = text[literal.start];
        const ends = text.slice(literal.end - 2, literal.end);
        if (first === '`' && ends === '${') {
            stack.push({ quasis: [literal] });
        } else if (first === '}' && ends === '${') {
            const group = stack.at(-1);
            if (group) group.quasis.push(literal);
            else groups.push({ kind: 'plain', literal });
        } else if (first === '}' && text[literal.end - 1] === '`') {
            const group = stack.pop();
            if (group) {
                group.quasis.push(literal);
                groups.push({ kind: 'group', group });
            }
        } else {
            groups.push({ kind: 'plain', literal });
        }
    }
    const edits: Edit[] = [];
    let count = 0;
    for (const group of groups) {
        const found =
            group.kind === 'plain'
                ? plainLiteralEdits(text, group.literal)
                : templateGroupEdits(text, group.group);
        if (!found) continue;
        edits.push(...found.edits);
        count += found.count;
    }
    return { edits, count };
}

if (import.meta.main) {
    const write = process.argv.includes('--write');
    const files = execFileSync('git', ['ls-files', '-z'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    })
        .split('\0')
        .filter(Boolean);
    let changedFiles = 0;
    let changedIfs = 0;
    for (const file of files) {
        if (skippedFiles.has(file) || file.startsWith('docs/')) continue;
        if (dedicatedOldSyntaxFiles.has(file)) continue;
        const path = file;
        if (!existsSync(path)) continue;
        let edits: Edit[] = [];
        let count = 0;
        if (file.endsWith('.lm')) {
            const text = readFileSync(path, 'utf8');
            if (!/\bthen\b/.test(text)) continue;
            const found = laminarBracedIfEdits(text);
            edits = found.edits.map((e) => ({ ...e, text: piecesToText(e.pieces, text) }));
            count = found.count;
        } else if (file.endsWith('.ts') || file.endsWith('.tsx')) {
            const text = readFileSync(path, 'utf8');
            if (!/\bthen\b/.test(text)) continue;
            ({ edits, count } = scriptEdits(text));
        } else continue;
        if (!count || !edits.length) continue;
        changedFiles++;
        changedIfs += count;
        console.log(`${file}: ${count}`);
        if (write) writeFileSync(path, applyEdits(readFileSync(path, 'utf8'), edits));
    }
    console.log(
        `${write ? 'changed' : 'would change'} ${changedIfs} conditionals in ${changedFiles} files`,
    );
}
