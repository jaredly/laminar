// What one top-level item that failed means for the items after it, so that each mistake is
// reported once.
import type { Diagnostic } from '../diagnostics.ts';
import type { Node } from '@/parser-generator/lexer.ts';
import { isTypeDecl, type Decl, type FlatTopItem, type Linear } from './ast.ts';
import { captureUses } from './captures.ts';

/**
 * Why a name is poisoned: the diagnostic it all started with. A `rejects` block, which only
 * has to keep quiet about what depends on a poisoned name, records none.
 */
export type Poison = { readonly cause?: Diagnostic };

/**
 * The names that could not be defined. Nothing is published for them, so no interface is
 * invented, and whatever uses one is not checked: its uses say nothing more about the source.
 */
export class Failed {
    /** Definitions. */
    readonly values = new Map<string, Poison>();
    /** Types and their constructors. */
    readonly types = new Map<string, Poison>();

    /** The type `item`, with its signature, mentions that could not be defined. */
    typeUsedBy(item: FlatTopItem, declaration?: Decl): Poison | undefined {
        return this.types.size ? (this.mentions(item) ?? this.mentions(declaration)) : undefined;
    }

    /** What `item`, with its signature, uses that could not be defined, if anything. */
    usedBy(item: FlatTopItem, declaration?: Decl): Poison | undefined {
        if (this.types.size) {
            const found = this.mentions(item) ?? this.mentions(declaration);
            if (found) return found;
        }
        if (!this.values.size || isTypeDecl(item)) return undefined;
        if (item.type === 'decl' || item.type === 'rejects') return undefined;
        const body: Linear = item.type === 'test' ? item.body : item;
        const { values, lenses } = captureUses(body, new Set());
        // A definition may call itself.
        const own = body.type === 'fn' ? body.name : undefined;
        if (typeof own === 'string' && this.values.has(own)) return this.values.get(own);
        const used = [...values, ...lenses].find((name) => name !== own && this.values.has(name));
        return used === undefined ? undefined : this.values.get(used);
    }

    /** The first type or constructor written anywhere in `tree` that failed. */
    private mentions(tree: unknown): Poison | undefined {
        if (!tree || typeof tree !== 'object') return undefined;
        const node = tree as { type?: unknown; name?: unknown; text?: unknown };
        const qualifier = (node as { of?: { text?: string } }).of?.text;
        // The whole of `T.N` fails too where it was refused as a constant's name.
        if (node.type === 'constructor' && qualifier) {
            const found = this.types.get(qualifier) ?? this.types.get(`${qualifier}.${node.name}`);
            if (found) return found;
        }
        const written =
            node.type === 'constructor'
                ? node.name
                : node.type === 'constr'
                  ? (node.name as { text?: string }).text
                  : node.type === 'id'
                    ? node.text
                    : undefined;
        if (typeof written === 'string' && this.types.has(written)) return this.types.get(written);
        for (const child of Object.values(tree)) {
            const found = this.mentions(child);
            if (found) return found;
        }
        return undefined;
    }

    /** Note names that are not defined, with no item to say what they would have been. */
    lose({ values, types }: { values: string[]; types: string[] }, cause?: Diagnostic): void {
        values.forEach((name) => poison(this.values, name, cause));
        types.forEach((name) => poison(this.types, name, cause));
    }

    /** Note that nothing `item` would have defined is there. */
    add(item: FlatTopItem, cause?: Diagnostic): void {
        if (item.type === 'fn' && item.name) poison(this.values, item.name, cause);
        if (item.type === 'decl') poison(this.values, item.name.text, cause);
        if (isTypeDecl(item)) poison(this.types, item.name.text, cause);
    }

    /** The same for an item that did not parse, going by how it starts. */
    addUnparsed(item: Node, declarationsOnly = false): void {
        const words = wordsOf(item);
        const [first, second] = words;
        if (first === 'fn' && second) poison(this.values, second);
        // A binding written where only an item can be.
        if (['let', 'const', 'var'].includes(first ?? '') && second)
            poison(this.values, second === 'mut' ? words[2]! : second);
        if (first === 'type' && second) {
            if (declarationsOnly) {
                const name = words.slice(1).find((word) => /^[A-Z]/.test(word));
                if (name) poison(this.types, name);
            } else {
                poison(this.types, second === 'linear' ? words[2]! : second);
                for (const word of words.slice(2))
                    if (/^[A-Z]/.test(word)) poison(this.types, word);
            }
        }
        if (declarationsOnly && first === 'alias' && second) poison(this.types, second);
        // A signature that does not parse takes its function with it.
        if (first && atomsOf(item).some((c) => c.type === 'op' && c.text === '::'))
            poison(this.values, first);
    }
}

/** The first cause is the originating one. */
function poison(names: Map<string, Poison>, name: string, cause?: Diagnostic): void {
    if (!names.has(name)) names.set(name, { cause });
}

/** The atoms a part of the source is written as: those of a sequence, or the part itself. */
const atomsOf = (node: Node): Node[] =>
    node.type === 'sequence'
        ? [node.head, ...node.tail.map(({ atom }) => atom)]
        : node.type === 'empty'
          ? []
          : [node];

/** The words of a part of the source, in order, as far as the lexer could tell. */
const wordsOf = (node: Node): string[] =>
    node.type === 'id'
        ? /^\w+$/.test(node.text)
            ? [node.text]
            : []
        : node.type === 'sequence'
          ? atomsOf(node).flatMap(wordsOf)
          : node.type === 'list'
            ? node.children.flatMap(wordsOf)
            : node.type === 'wrapper' && node.child
              ? wordsOf(node.child)
              : [];
