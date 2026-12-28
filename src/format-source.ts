import {
    defaultConfig,
    dsl,
    readSourceLayout,
    LexError,
    stringify,
    type Node,
} from '../parser-generator/lexer.ts';
import { reportNoGrouping } from '../parser-generator/layout-counters.ts';
import { structuralEqual } from './structural-equal.ts';

type Comment = { text: string; loc: number; multi: boolean };

type Structure = string | Structure[];
/** A fixed list with one entry is that entry, however deeply it is nested in such lists. */
const entry = (node: Node): Node => {
    if (node.type !== 'list' || node.kind === '"') return node;
    const entries = node.children.filter((child) => child.type !== 'empty');
    return entries.length === 1 ? entry(entries[0]) : node;
};
/**
 * What the lexer made of the source, apart from where and how redundantly it is written: the
 * atoms of each sequence with the class of each gap between them, wrapper kinds, strings and
 * fixed lists. A fixed list with one entry is its entry and an empty one is nothing, so that
 * `[a,,b,]` and `[a,b]`, or `{,x}` and `{x}`, are the same, as they are to every grammar rule.
 * A line that is a lone entry of `,` or `;` is the line itself.
 */
const structure = (node: Node): Structure => {
    switch (node.type) {
        case 'id':
        case 'op':
            return node.text;
        case 'empty':
            return ['empty'];
        case 'sequence': {
            const parts: Structure[] = ['seq'];
            const add = (written: Node, gap?: string) => {
                const atom = entry(written);
                if (atom.type === 'sequence') {
                    add(atom.head, gap);
                    for (const next of atom.tail) add(next.atom, next.gap.kind);
                    return;
                }
                if (gap !== undefined) parts.push(gap);
                parts.push(structure(atom));
            };
            add(node.head);
            for (const next of node.tail) add(next.atom, next.gap.kind);
            return parts;
        }
        case 'wrapper':
            return [node.kind, node.child ? structure(node.child) : ['empty']];
        case 'list': {
            if (node.kind === '"') return [node.kind, ...node.children.map(structure)];
            const written = entry(node);
            if (written !== node) return structure(written);
            const entries = node.children.filter((child) => child.type !== 'empty');
            return entries.length ? [node.kind, ...entries.map(structure)] : ['empty'];
        }
    }
};

/**
 * Format the strict lexer's source nodes, retaining comments and literal spellings. The walk
 * is over the sequences the reader made, whose gaps already say how their atoms are separated
 * (a space, a line break, a colon, nothing), and over wrappers and fixed lists. Nothing is
 * grouped by a layout: that is the matcher's business, and the formatter has no grammar.
 * Redundant `,`/`;` the reader normalized away do not come back.
 */
export function formatSource(source: string): string {
    // The formatter reads the reader's sequences and groups nothing: say so for the benchmark.
    reportNoGrouping();
    if (!source.trim()) return source;
    const comments: Comment[] = [];
    let node: Node;
    try {
        const contents = readSourceLayout(source, {
            ...defaultConfig,
            onComment: (text, loc, multi) => comments.push({ text, loc, multi }),
        });
        if (contents.root.type === 'empty') return source.trimEnd() + '\n';
        node = contents.root;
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
    /** Text that is printed as it stands, whatever it holds. */
    const verbatim = (text: string) => dsl.i(text);
    const decorate = (original: Node): Node => {
        switch (original.type) {
            case 'sequence': {
                // Comments before an atom are printed right before it; gaps keep their class.
                const head = decorate(original.head);
                return {
                    ...original,
                    head,
                    tail: original.tail.map(({ gap, atom }) => ({ gap, atom: decorate(atom) })),
                };
            }
            case 'list': {
                const prefix = before(original.loc);
                if (original.kind === '"') {
                    // Keep escapes and interpolation intact; stringify's JSON string escaping is
                    // intended for generated IR, rather than all Laminar source escapes.
                    const formatted = verbatim(source.slice(original.loc, original.end));
                    while (at < comments.length && comments[at].loc < original.end!) at++;
                    return prefix ? verbatim(prefix + stringify(formatted)) : formatted;
                }
                const formatted = { ...original, children: original.children.map(decorate) };
                return prefix ? verbatim(prefix + stringify(formatted)) : formatted;
            }
            case 'wrapper': {
                const prefix = before(original.loc);
                const child =
                    original.child && original.child.type !== 'empty'
                        ? decorate(original.child)
                        : undefined;
                const suffix = before(original.end!);
                const formatted: Node = {
                    ...original,
                    child: suffix
                        ? verbatim((child ? stringify(child) + ' ' : '') + suffix)
                        : child,
                };
                return prefix ? verbatim(prefix + stringify(formatted)) : formatted;
            }
            case 'empty':
                return original;
            default: {
                const prefix = before(original.loc);
                return prefix ? verbatim(prefix + stringify(original)) : original;
            }
        }
    };
    const tree = decorate(node);
    const trailing = before(Infinity);
    const formatted = (stringify(tree) + (trailing ? '\n' + trailing : '')).trimEnd() + '\n';
    // Refuse an edit if whitespace or a comment would change the lexical structure.
    if (!structuralEqual(structure(node), structure(readSourceLayout(formatted).root))) {
        throw new Error('Could not format this source without changing its structure.');
    }
    return formatted;
}
