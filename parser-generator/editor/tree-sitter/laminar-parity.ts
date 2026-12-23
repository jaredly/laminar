// Test and measurement support for the generated Laminar parser: the corpus the strict parser
// accepts, random texts that it accepts, the error nodes of a tree, a comparison of tree-sitter's
// leaves with `scanSource`, and one of an incremental parse with a fresh one.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Node, Parser, Tree } from 'web-tree-sitter';
import { defaultConfig, readSourceLayout, scanSource, type SourceToken } from '../../lexer.ts';
import { grammar as strict } from '../../../src/frontend/laminar-parser.ts';
import laminarEditor from '../../../src/frontend/laminar-editor.ts';
import { parseSource } from '../../../src/parse.ts';
import { buildTokenTable } from '../tokens.ts';
import { render, sample, seeded } from './form-interpreter.ts';
import { laminarCstPath } from './laminar-build.ts';
import { lowerGrammar, type LoweredGrammar } from './lower.ts';
import { syntaxFromCst } from './make.ts';

const root = join(import.meta.dir, '..', '..', '..');

export type CorpusFile = { path: string; text: string; accepted: boolean };

/** Every tracked `.lm` file, and whether the strict parser reads it without diagnostics. */
export function corpus(): CorpusFile[] {
    const names = execFileSync('git', ['ls-files', '*.lm'], { cwd: root, encoding: 'utf8' })
        .trim()
        .split('\n');
    return names.map((path) => {
        const text = readFileSync(join(root, path), 'utf8');
        return { path, text, accepted: parseSource(text).diagnostics.length === 0 };
    });
}

/** The first ERROR or MISSING node of a tree in source order, or null for a clean tree. */
export function firstError(node: Node): Node | null {
    if (node.type === 'ERROR' || node.isMissing) return node;
    if (!node.hasError) return null;
    for (const child of node.children) {
        const found = child && firstError(child);
        if (found) return found;
    }
    return null;
}

/** Every ERROR or MISSING node, outermost first (an ERROR's own errors are not listed again). */
export function errorNodes(node: Node, out: Node[] = []): Node[] {
    if (node.type === 'ERROR' || node.isMissing) out.push(node);
    else if (node.hasError) for (const child of node.children) if (child) errorNodes(child, out);
    return out;
}

/** `path:line:column` and the source line, for a message about an error node. */
export function describeError(path: string, text: string, node: Node): string {
    const { row, column } = node.startPosition;
    return `${path}:${row + 1}:${column} ${node.isMissing ? `MISSING ${node.type}` : 'ERROR'}\n    ${text.split('\n')[row]}`;
}

type Span = { start: number; end: number; kind: string };

/** tree-sitter's leaves, with zero-width nodes dropped. String parts are not merged here. */
export function leaves(tree: Tree): Span[] {
    const out: Span[] = [];
    const walk = (node: Node) => {
        // A string's text is hidden tokens inside `string_content`, so it counts as one leaf.
        if (node.childCount === 0 || node.type === 'string_content') {
            if (node.endIndex > node.startIndex)
                out.push({ start: node.startIndex, end: node.endIndex, kind: node.type });
            return;
        }
        for (const child of node.children) if (child) walk(child);
    };
    walk(tree.rootNode);
    return out;
}

/**
 * The offsets where `scanSource` and tree-sitter disagree about the non-whitespace leaves. The
 * two cut strings differently (tree-sitter has a `"` token and `string_content`, `scanSource` has
 * kinds for them), so runs of adjacent string leaves are merged on both sides first. Only the
 * spans are compared, apart from comments, whose kinds must agree.
 */
export function leafMismatches(text: string, tree: Tree): string[] {
    const merge = (spans: Span[], isString: (span: Span) => boolean) => {
        const out: Span[] = [];
        for (const span of spans) {
            const last = out.at(-1);
            if (last && isString(span) && isString(last) && last.end === span.start)
                last.end = span.end;
            else out.push({ ...span });
        }
        return out;
    };
    const ours = merge(
        leaves(tree),
        (s) => s.kind === 'string_content' || s.kind === '"' || s.kind === 'char',
    );
    const theirs = merge(
        scanSource(text)
            .filter((t: SourceToken) => t.kind !== 'whitespace')
            .map((t) => ({ start: t.start, end: t.end, kind: t.kind })),
        (s) => s.kind === 'string' || s.kind === 'escape',
    );
    const problems: string[] = [];
    const show = (s?: Span) =>
        s
            ? `${s.kind}[${s.start},${s.end}) ${JSON.stringify(text.slice(s.start, s.end).slice(0, 30))}`
            : 'none';
    for (let i = 0, j = 0; i < ours.length || j < theirs.length; i++, j++) {
        const a = ours[i];
        const b = theirs[j];
        const sameSpan = a && b && a.start === b.start && a.end === b.end;
        const isComment = (s: Span) => s.kind === 'comment' || s.kind === 'doc_comment';
        if (sameSpan && isComment(a) === isComment(b)) continue;
        problems.push(`tree-sitter ${show(a)} against scanSource ${show(b)}`);
        break;
    }
    return problems;
}

/** The Laminar grammar as lower.ts gives it, before the emitter simplifies it. */
export function loweredLaminar(): LoweredGrammar {
    const syntax = syntaxFromCst(readFileSync(laminarCstPath, 'utf8'));
    const table = buildTokenTable(defaultConfig, syntax, { docComment: laminarEditor.docComment });
    return lowerGrammar(syntax, table, { entry: laminarEditor.entry });
}

/** The matcher's tree root of a text, or null if it cannot be read. */
const readable = (text: string) => {
    try {
        return readSourceLayout(text).root;
    } catch {
        return null;
    }
};

/**
 * Random whole files that the strict matcher accepts, drawn from the lowered grammar. The draw
 * starts at each rule that can be all of a file, `perRule` times.
 */
export function sampleFiles(perRule: number, seed: number, lowered = loweredLaminar()): string[] {
    const starts = ['File', 'TopItem', 'FileItem', 'Linear', 'BraceBlock'].map(
        (name) => `${name}__all`,
    );
    const texts: string[] = [];
    for (const rule of starts) {
        const random = seeded(seed);
        for (let i = 0; i < perRule; i++) {
            const text = render(sample(lowered, random, { depth: 5, rule }));
            const root = readable(text);
            if (root && strict.parseSource(laminarEditor.entry, root).type === 'success')
                texts.push(text);
        }
    }
    return texts;
}

/** Every node of a tree with its range, which is what two parses of one text must agree on. */
export function shape(tree: Tree): string {
    const out: string[] = [];
    const walk = (node: Node, depth: number) => {
        out.push(
            `${depth}${node.type}${node.isMissing ? '?' : ''}[${node.startIndex},${node.endIndex})`,
        );
        for (const child of node.children) if (child) walk(child, depth + 1);
    };
    walk(tree.rootNode, 0);
    return out.join('\n');
}

/** Parse `text`, replace `[start, start + del)` by `ins`, and parse again from the old tree. */
export function parseIncrementally(
    parser: Parser,
    text: string,
    start: number,
    del: number,
    ins: string,
): { text: string; tree: Tree } {
    const point = (source: string, index: number) => {
        const before = source.slice(0, index);
        const row = before.split('\n').length - 1;
        return { row, column: index - (before.lastIndexOf('\n') + 1) };
    };
    const old = parser.parse(text)!;
    const next = text.slice(0, start) + ins + text.slice(start + del);
    old.edit({
        startIndex: start,
        oldEndIndex: start + del,
        newEndIndex: start + ins.length,
        startPosition: point(text, start),
        oldEndPosition: point(text, start + del),
        newEndPosition: point(next, start + ins.length),
    } as Parameters<Tree['edit']>[0]);
    const tree = parser.parse(next, old)!;
    // Trees are in the parser's own memory, which thousands of edits would fill.
    old.delete();
    return { text: next, tree };
}
