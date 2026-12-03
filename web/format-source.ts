import {
    compact,
    defaultConfig,
    dsl,
    readFile,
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
        ({ node } = readFile(source, {
            ...defaultConfig,
            onComment: (text, loc, multi) => comments.push({ text, loc, multi }),
        }));
    } catch (error) {
        // Comment-only files have no tree to format.
        if (error instanceof LexError && error.message === 'there is nothing here to compile')
            return source.trimEnd() + '\n';
        throw error;
    }
    let at = 0;
    const before = (end: number): string => {
        let text = '';
        while (at < comments.length && comments[at].loc < end) {
            const comment = comments[at++];
            // A newline after a block comment can separate source statements.
            // Keep that boundary instead of joining the next token to its last line.
            const newline =
                !comment.multi ||
                source.slice(comment.loc + comment.text.length, end).includes('\n');
            text += comment.text.trimEnd() + (newline ? '\n' : ' ');
        }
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
    if (JSON.stringify(compact(node)) !== JSON.stringify(compact(readFile(formatted).node))) {
        throw new Error('Could not format this source without changing its structure.');
    }
    return formatted;
}
