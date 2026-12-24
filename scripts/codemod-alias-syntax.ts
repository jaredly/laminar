// One-off codemod (Plan: braced-if-and-type-syntax, Phase 1): rewrite legacy structural
// aliases (`type X = T`, `type X(a) = T`) as `alias X = T`, leaving nominals (`type X := T`),
// `type linear`/`type opaque` seeds, effects, and every non-alias occurrence untouched.
//
// Run from the repository root:
//   bun scripts/codemod-alias-syntax.ts --write
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { SyntaxKind } from 'typescript/ast';
import { createScanner } from 'typescript/ast/scanner';
import { parseSource } from '../src/parse.ts';
import { scanSource } from '../parser-generator/lexer.ts';

type Edit = { start: number; end: number; text: string };

/** Keyword spans of plain structural alias declarations in Laminar source. */
export function laminarAliasEdits(source: string): Edit[] {
    const edits: Edit[] = [];
    const tokens = scanSource(source);
    for (const token of tokens) {
        if (token.kind !== 'identifier') continue;
        if (source.slice(token.start, token.end) !== 'type') continue;
        const suffix = source.slice(token.start);
        // Parsing the suffix normally sees this declaration as a top-level item, including when
        // the declaration is nested in an `impl`, `rejects`, or `test` block.
        const report = parseSource(suffix, { maxItems: 1 });
        const first = report.items.find((item) => item.span.start === 0);
        if (!first || first.kind !== 'valid') continue;
        const value = first.value;
        if (value.type !== 'type-alias') continue;
        if (value.linear || value.opaque || value.effectDeclaration) continue;
        // A `derive` clause spells `type Name` without a declaration body; its first item either
        // fails to parse or is not this alias shape.
        edits.push({ start: token.start, end: token.end, text: 'alias' });
    }
    return edits;
}

/**
 * Decode a JavaScript string literal body and map each decoded UTF-16 offset to its raw offset.
 * Returns null if it sees an escape that the map does not cover.
 */
export function decodeWithMap(raw: string): { text: string; map: number[] } | null {
    let text = '';
    const map: number[] = [];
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
            map.push(i);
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
            for (let k = 0; k < decoded.length; k++) map.push(start);
            text += decoded;
            i += 2;
            continue;
        }
        if (next === 'x') {
            const hex = raw.slice(i + 2, i + 4);
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
            text += String.fromCharCode(parseInt(hex, 16));
            map.push(start);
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
                for (let k = 0; k < decoded.length; k++) map.push(start);
                text += decoded;
                i = close + 1;
                continue;
            }
            const hex = raw.slice(i + 2, i + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
            text += String.fromCharCode(parseInt(hex, 16));
            map.push(start);
            i += 6;
            continue;
        }
        // JavaScript keeps the escaped character for an unknown escape.
        text += next;
        map.push(start);
        i += 2;
    }
    return { text, map };
}

type Literal = { start: number; end: number; bodyStart: number; bodyEnd: number };

const expressionEnd = new Set<number>([
    SyntaxKind.Identifier,
    SyntaxKind.NumericLiteral,
    SyntaxKind.BigIntLiteral,
    SyntaxKind.StringLiteral,
    SyntaxKind.NoSubstitutionTemplateLiteral,
    SyntaxKind.TemplateTail,
    SyntaxKind.RegularExpressionLiteral,
    SyntaxKind.CloseParenToken,
    SyntaxKind.CloseBracketToken,
    SyntaxKind.CloseBraceToken,
    SyntaxKind.PlusPlusToken,
    SyntaxKind.MinusMinusToken,
    SyntaxKind.TrueKeyword,
    SyntaxKind.FalseKeyword,
    SyntaxKind.NullKeyword,
    SyntaxKind.ThisKeyword,
    SyntaxKind.SuperKeyword,
    SyntaxKind.PrivateIdentifier,
]);

/** String-like literal bodies in a TypeScript source, using TypeScript's own scanner. */
export function scriptLiterals(text: string): Literal[] {
    const scanner = createScanner(true, 0, text);
    const found: Literal[] = [];
    const templates: { depth: number }[] = [];
    let previous = SyntaxKind.Unknown;
    let lastEnd = -1;
    while (true) {
        let token = scanner.scan();
        if (token === SyntaxKind.EndOfFile) break;
        const tokenStart = scanner.getTokenStart();
        // A `/` after an operand is division; elsewhere it starts a regular expression, which the
        // parser normally marks with `reScanSlashToken`. Without this a quote inside one is taken
        // for a string boundary.
        if (
            (token === SyntaxKind.SlashToken || token === SyntaxKind.SlashEqualsToken) &&
            !expressionEnd.has(previous)
        ) {
            token = scanner.reScanSlashToken();
        }
        if (token === SyntaxKind.OpenBraceToken && templates.length)
            templates[templates.length - 1]!.depth++;
        else if (token === SyntaxKind.CloseBraceToken && templates.length) {
            const top = templates[templates.length - 1]!;
            if (top.depth === 0) {
                token = scanner.reScanTemplateToken(false);
                if (token === SyntaxKind.TemplateTail) templates.pop();
            } else top.depth--;
        } else if (token === SyntaxKind.TemplateHead) templates.push({ depth: 0 });
        const start = scanner.getTokenStart();
        const end = scanner.getTokenEnd();
        if (end > lastEnd) lastEnd = end;
        else if (tokenStart > lastEnd) {
            // Make progress on any zero-width token the standalone scanner reports.
            scanner.resetTokenState(tokenStart + 1);
        }
        if (token === SyntaxKind.StringLiteral)
            found.push({ start, end, bodyStart: start + 1, bodyEnd: end - 1 });
        else if (token === SyntaxKind.NoSubstitutionTemplateLiteral)
            found.push({ start, end, bodyStart: start + 1, bodyEnd: end - 1 });
        else if (token === SyntaxKind.TemplateHead)
            found.push({ start, end, bodyStart: start + 1, bodyEnd: end - 2 });
        else if (token === SyntaxKind.TemplateMiddle)
            found.push({ start, end, bodyStart: start + 1, bodyEnd: end - 2 });
        else if (token === SyntaxKind.TemplateTail)
            found.push({ start, end, bodyStart: start + 1, bodyEnd: end - 1 });
        previous = token;
    }
    return found;
}

function scriptEdits(text: string): Edit[] {
    const edits: Edit[] = [];
    for (const literal of scriptLiterals(text)) {
        // String tokens in the Laminar lexer and TypeScript literal quotes are both single char.
        const raw = text.slice(literal.bodyStart, literal.bodyEnd);
        if (!/\btype\b/.test(raw)) continue;
        const decoded = decodeWithMap(raw);
        if (!decoded) continue;
        if (!/\btype\b/.test(decoded.text)) continue;
        const inner = laminarAliasEdits(decoded.text);
        if (!inner.length) continue;
        for (const edit of inner) {
            const rawStart = decoded.map[edit.start];
            const rawLast = decoded.map[edit.end - 1];
            if (rawStart === undefined || rawLast === undefined) continue;
            if (rawLast - rawStart !== edit.end - edit.start - 1) continue;
            edits.push({
                start: literal.bodyStart + rawStart,
                end: literal.bodyStart + rawLast + 1,
                text: edit.text,
            });
        }
    }
    return edits;
}

function apply(text: string, edits: Edit[]): string {
    let result = text;
    for (const edit of [...edits].sort((a, b) => b.start - a.start))
        result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    return result;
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
    let changedEdits = 0;
    for (const file of files) {
        if (file === 'scripts/codemod-alias-syntax.ts') continue;
        let edits: Edit[] = [];
        if (file.endsWith('.lm')) {
            const text = readFileSync(file, 'utf8');
            edits = laminarAliasEdits(text);
            if (edits.length) {
                changedFiles++;
                changedEdits += edits.length;
                console.log(`${file}: ${edits.length}`);
                if (write) writeFileSync(file, apply(text, edits));
            }
        } else if (file.endsWith('.ts') || file.endsWith('.tsx')) {
            const text = readFileSync(file, 'utf8');
            if (!/\btype\b/.test(text)) continue;
            edits = scriptEdits(text);
            if (edits.length) {
                changedFiles++;
                changedEdits += edits.length;
                console.log(`${file}: ${edits.length}`);
                if (write) writeFileSync(file, apply(text, edits));
            }
        }
    }
    console.log(
        `${write ? 'changed' : 'would change'} ${changedEdits} declarations in ${changedFiles} files`,
    );
}
