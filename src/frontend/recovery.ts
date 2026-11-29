// What one top-level item that failed means for the items after it, so that each mistake is
// reported once.
import type { Node } from '../../parser-generator/lexer.ts';
import { isTypeDecl, type Decl, type Linear, type TopItem } from './ast.ts';
import { captureUses } from './captures.ts';

/** The names that could not be defined, whose uses say nothing more about the source. */
export class Failed {
    /** Definitions. */
    readonly values = new Set<string>();
    /** Types and their constructors. */
    readonly types = new Set<string>();

    /** Whether `item`, with its signature, uses anything that could not be defined. */
    usedBy(item: TopItem, declaration?: Decl): boolean {
        if (this.types.size && (this.mentions(item) || this.mentions(declaration))) return true;
        if (!this.values.size || isTypeDecl(item)) return false;
        if (item.type === 'decl' || item.type === 'rejects') return false;
        const body: Linear = item.type === 'test' ? item.body : item;
        const { values, lenses } = captureUses(body, new Set());
        // A definition may call itself.
        const own = body.type === 'fn' ? body.name : undefined;
        return (
            (typeof own === 'string' && this.values.has(own)) ||
            [...values, ...lenses].some((name) => name !== own && this.values.has(name))
        );
    }

    /** Whether any type or constructor that failed is written anywhere in `tree`. */
    private mentions(tree: unknown): boolean {
        if (!tree || typeof tree !== 'object') return false;
        const node = tree as { type?: unknown; name?: unknown; text?: unknown };
        const qualifier = (node as { of?: { text?: string } }).of?.text;
        if (node.type === 'constructor' && qualifier && this.types.has(qualifier)) return true;
        const written =
            node.type === 'constructor'
                ? node.name
                : node.type === 'constr'
                  ? (node.name as { text?: string }).text
                  : node.type === 'id'
                    ? node.text
                    : undefined;
        if (typeof written === 'string' && this.types.has(written)) return true;
        return Object.values(tree).some((child) => this.mentions(child));
    }

    /** Note that nothing `item` would have defined is there. */
    add(item: TopItem): void {
        if (item.type === 'fn' && item.name) this.values.add(item.name);
        if (item.type === 'decl') this.values.add(item.name.text);
        if (isTypeDecl(item)) this.types.add(item.name.text);
        if (item.type === 'union')
            for (const constructor of item.items) this.types.add(constructor.name.text);
    }

    /** The same for an item that did not parse, going by how it starts. */
    addUnparsed(item: Node): void {
        const words = wordsOf(item);
        const [first, second] = words;
        if (first === 'fn' && second) this.values.add(second);
        // A binding written where only an item can be.
        if (['let', 'const', 'var'].includes(first ?? '') && second)
            this.values.add(second === 'mut' ? words[2]! : second);
        if (first === 'type' && second) {
            this.types.add(second === 'linear' ? words[2]! : second);
            for (const word of words.slice(2)) if (/^[A-Z]/.test(word)) this.types.add(word);
        }
        // A signature that does not parse takes its function with it.
        if (
            first &&
            item.type === 'list' &&
            item.children.some((c) => c.type === 'op' && c.text === '::')
        )
            this.values.add(first);
    }
}

/** The words of a part of the source, in order, as far as the lexer could tell. */
const wordsOf = (node: Node): string[] =>
    node.type === 'id'
        ? /^\w+$/.test(node.text)
            ? [node.text]
            : []
        : node.type === 'list'
          ? node.children.flatMap(wordsOf)
          : node.type === 'wrapper' && node.child
            ? wordsOf(node.child)
            : [];

/**
 * A definition that says nothing but its signature, which its callers can be checked against
 * when its own body cannot be. `panic` has whatever type is asked of it.
 */
export function signatureOnly(item: Linear & { type: 'fn' }): Linear {
    const { loc } = item;
    return {
        ...item,
        body: {
            type: 'apply',
            fn: { type: 'id', text: 'panic', loc },
            args: [{ type: 'string', head: '', interp: [], loc }],
            loc,
        },
    };
}
