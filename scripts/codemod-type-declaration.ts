// One-off codemod (Plan: braced-if-and-type-syntax, Phase 2): rewrite nominal type declarations
// from the old `type X := T` spelling to `type X = T`, leaving mutation/swap `:=`, aliases,
// and every other occurrence untouched. It reads Laminar tokens rather than the grammar so it
// still understands the old spelling after the grammar has moved on.
//
// Run from the repository root:
//   bun scripts/codemod-type-declaration.ts --write
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { scanSource } from '../parser-generator/lexer.ts';
import { decodeWithMap, scriptLiterals } from './codemod-alias-syntax.ts';

type Edit = { start: number; end: number; text: string };

const trivia = new Set(['whitespace', 'comment', 'doc-comment']);

/** Token spans of the `:=` in nominal type declarations in Laminar source. */
export function laminarNominalEdits(source: string): Edit[] {
    const tokens = scanSource(source);
    const text = (i: number) => source.slice(tokens[i]!.start, tokens[i]!.end);
    const skip = (i: number) => {
        while (i < tokens.length && trivia.has(tokens[i]!.kind)) i++;
        return i;
    };
    const edits: Edit[] = [];
    for (let at = 0; at < tokens.length; at++) {
        if (tokens[at]!.kind !== 'identifier' || text(at) !== 'type') continue;
        let i = skip(at + 1);
        while (i < tokens.length && (text(i) === 'linear' || text(i) === 'opaque')) i = skip(i + 1);
        if (i >= tokens.length || tokens[i]!.kind !== 'identifier') continue;
        i = skip(i + 1);
        if (i < tokens.length && (text(i) === '(' || text(i) === '<')) {
            const open = text(i),
                close = open === '(' ? ')' : '>';
            let depth = 0;
            while (i < tokens.length) {
                const word = text(i);
                if (word === open) depth++;
                else if (word === close && --depth === 0) {
                    i = skip(i + 1);
                    break;
                }
                i++;
            }
        }
        if (i < tokens.length && text(i) === ':=')
            edits.push({ start: tokens[i]!.start, end: tokens[i]!.end, text: '=' });
    }
    return edits;
}

function scriptEdits(text: string): Edit[] {
    const edits: Edit[] = [];
    for (const literal of scriptLiterals(text)) {
        const raw = text.slice(literal.bodyStart, literal.bodyEnd);
        if (!raw.includes('type')) continue;
        const decoded = decodeWithMap(raw);
        if (!decoded || !/\btype\b/.test(decoded.text)) continue;
        const inner = laminarNominalEdits(decoded.text);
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
        if (file === 'scripts/codemod-type-declaration.ts' || !existsSync(file)) continue;
        let edits: Edit[] = [];
        if (file.endsWith('.lm')) {
            const text = readFileSync(file, 'utf8');
            edits = laminarNominalEdits(text);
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
