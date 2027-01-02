/**
 * Each example with one token deleted, or swapped with the next. Wherever the result does not
 * parse, the report should be near the change, in words meant for the author of the source.
 */
import { expect, it } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { LexError, readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { syntaxDiagnostic } from '../src/frontend/syntax-errors.ts';
import { locate, type Diagnostic } from '../src/diagnostics.ts';

const examples = join(import.meta.dir, '../examples/language');

/** The tokens of a source file, leaving comments out. */
function tokens(source: string) {
    const each =
        /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])'|\w+|[-+/~=*!@:#$%^&<>?.|]+|\S/g;
    return [...source.matchAll(each)]
        .filter((m) => !m[1])
        .map((m) => ({ start: m.index, end: m.index + m[0].length, text: m[0] }));
}

function mutations(source: string, every: number) {
    const all = tokens(source),
        out: { source: string; at: number; what: string }[] = [];
    for (let i = 0; i < all.length - 1; i += every) {
        const a = all[i]!,
            b = all[i + 1]!;
        out.push({
            source: source.slice(0, a.start) + source.slice(a.end),
            at: a.start,
            what: `delete ${a.text}`,
        });
        out.push({
            source:
                source.slice(0, a.start) +
                b.text +
                source.slice(a.end, b.start) +
                a.text +
                source.slice(b.end),
            at: a.start,
            what: `swap ${a.text} and ${b.text}`,
        });
    }
    return out;
}

/** What the lexer or the grammar says about `source`, if it does not parse. */
function parseError(
    source: string,
): Pick<Diagnostic, 'message' | 'primary' | 'related'> | undefined {
    let nodes;
    try {
        nodes = readLines(source).nodes;
    } catch (error) {
        // Anything but a `LexError` is a fault in the lexer.
        if (!(error instanceof LexError)) throw error;
        const at = (loc: number, end: number, label = '') => ({ span: { start: loc, end }, label });
        return {
            message: error.message,
            primary: at(error.loc, error.end),
            related: error.related.map((r) => at(r.loc, r.end, r.label)),
        };
    }
    for (const node of nodes)
        if (grammar.parse('TopItem', node).type === 'failure') return syntaxDiagnostic(node);
    return undefined;
}

it('points near a single changed token, in plain words', () => {
    let rejected = 0,
        near = 0;
    const far: string[] = [],
        unclear: string[] = [];
    for (const file of readdirSync(examples)
        .filter((f) => f.endsWith('.lm'))
        .sort()) {
        const original = readFileSync(join(examples, file), 'utf8');
        if (parseError(original)) continue;
        for (const mutation of mutations(original, 3)) {
            const found = parseError(mutation.source);
            if (!found) continue;
            rejected++;
            // A delimiter error has a second place, which may be the one near the change.
            const lines = [found.primary!, ...found.related].map(
                    (p) => locate(mutation.source, p.span.start).line,
                ),
                changed = locate(mutation.source, mutation.at).line,
                where = `${file}:${changed} ${mutation.what} -> ${lines[0]} ${found.message}`;
            if (lines.some((line) => Math.abs(line - changed) <= 1)) near++;
            else far.push(where);
            if (
                /regex|regexp|\/\^|\b(Linear|FileItem|TopItem|TypeConstr|FnArg|IfPart|LinearCase)\b/.test(
                    found.message,
                )
            )
                unclear.push(where);
        }
    }
    if (process.env.SHOW_MUTATIONS) console.log(far.join('\n'));
    console.log(`${near} of ${rejected} rejected mutations are reported within a line`);
    expect(unclear).toEqual([]);
    expect(rejected).toBeGreaterThan(200);
    expect(near / rejected).toBeGreaterThanOrEqual(0.9);
}, 60_000);
