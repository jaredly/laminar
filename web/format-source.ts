import { grammar } from '../src/frontend/laminar-parser.ts';
import {
    compact,
    defaultConfig,
    dsl,
    readSourceLayout,
    LexError,
    stringify,
    type Node,
} from '../parser-generator/lexer.ts';

type Comment = { text: string; loc: number; multi: boolean };

/** Format the strict lexer tree, retaining comments and literal spellings. */
export function formatSource(source: string): string {
    if (!source.trim()) return source;
    const comments: Comment[] = [];
    let node: Node;
    try {
        const contents = readSourceLayout(source, {
            ...defaultConfig,
            onComment: (text, loc, multi) => comments.push({ text, loc, multi }),
        });
        const projected = grammar.projectSource('File', contents.root).node;
        if (!projected) return source.trimEnd() + '\n';
        node = projected;
    } catch (error) {
        // Comment-only files have no tree to format.
        if (error instanceof LexError && error.message === 'there is nothing here to compile')
            return source.trimEnd() + '\n';
        throw error;
    }
    let at = 0;
    /** Source end of the last replayed comment's content, without its terminator. */
    let emitted = -1;
    /** Whether that comment was a `///` documentation line, as the doc index counts it. */
    let emittedDoc = false;
    /** True when a blank line separates `from` from `to` in the source. */
    const blank = (from: number, to: number): boolean =>
        (source.slice(Math.max(0, from), Math.max(from, to)).match(/\n/g) ?? []).length > 1;
    /** A `///` line that begins its line, so only indentation may precede the slashes. */
    const docLine = (loc: number, text: string): boolean => {
        if (!text.startsWith('///') || text.startsWith('////')) return false;
        const lineStart = source.lastIndexOf('\n', Math.max(0, loc - 1)) + 1;
        return /^\s*$/.test(source.slice(lineStart, loc));
    };
    const before = (end: number): string => {
        let text = '';
        const start = at;
        while (at < comments.length && comments[at].loc < end) {
            const comment = comments[at];
            // A blank line after a doc comment keeps the block describing nothing
            // after formatting, as it described nothing before.
            if (at > start && emittedDoc && blank(emitted, comment.loc)) text += '\n';
            at++;
            // A newline after a block comment can separate source statements.
            // Keep that boundary instead of joining the next token to its last line.
            const newline =
                !comment.multi ||
                source.slice(comment.loc + comment.text.length, end).includes('\n');
            text += comment.text.trimEnd() + (newline ? '\n' : ' ');
            // Content end without the terminator, so one following newline is not a blank.
            emitted = comment.loc + comment.text.replace(/\r?\n$/, '').length;
            emittedDoc = docLine(comment.loc, comment.text);
        }
        if (at > start && emittedDoc && blank(emitted, end)) text += '\n';
        return text;
    };
    const decorate = (original: Node): Node => {
        const prefix = before(original.loc);
        let formatted = original;
        if (original.type === 'list' && original.kind === '"') {
            // Keep escapes and interpolation intact; stringify's JSON string escaping is
            // intended for generated IR, rather than all Laminar source escapes.
            formatted = dsl.i(source.slice(original.loc, original.end));
            while (at < comments.length && comments[at].loc < original.end!) at++;
        } else if (original.type === 'list') {
            formatted = { ...original, children: original.children.map(decorate) };
        } else if (original.type === 'wrapper') {
            const child = original.child ? decorate(original.child) : undefined;
            const suffix = before(original.end!);
            formatted = {
                ...original,
                child: suffix ? dsl.l('', [...(child ? [child, ' '] : []), suffix]) : child,
            };
        }
        return prefix ? dsl.l('', [prefix, formatted]) : formatted;
    };
    const tree = decorate(node);
    const trailing = before(Infinity);
    const formatted = (stringify(tree) + (trailing ? '\n' + trailing : '')).trimEnd() + '\n';
    // Refuse an edit if whitespace or a comment would change the lexical structure.
    if (
        JSON.stringify(compact(node)) !==
        JSON.stringify(
            compact(grammar.projectSource('File', readSourceLayout(formatted).root).node!),
        )
    ) {
        throw new Error('Could not format this source without changing its structure.');
    }
    return formatted;
}
