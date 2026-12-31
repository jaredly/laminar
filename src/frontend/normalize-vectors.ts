import type { Id, Lens, Linear, Term } from './ast.ts';

/**
 * Runtime imports that implement vector syntax. Their names are not source
 * identifiers, so user definitions cannot shadow them.
 */
export const vectorImports = { index: '[]', empty: '[::]', push: '[:push:]' } as const;

/**
 * The view of an element that a field is taken of, named by the place it is of, as in
 * `$element v[...]`. It is not a name that source can write.
 */
export const ELEMENT = '$element ';

/** How a message names the place `n`, before its indexes are expanded. */
const written = (n: Lens): string =>
    n.type === 'id'
        ? n.text
        : n.type === 'field'
          ? `${written(n.target)}.${n.name}`
          : n.type === 'index'
            ? `${written(n.target)}[...]`
            : n.type === 'apply' && n.fn.type === 'id'
              ? `${n.fn.text}(...)`
              : 'this lens';

/**
 * Core expansion of vector syntax into runtime import calls:
 * `v[i]` (a lens) becomes `[](i, ~v)`, and `[:a, b:]` becomes
 * `[:push:]([:push:]([::](), a), b)`, evaluating the items left to right.
 * A bare `v[i]` value is left for inference to reject.
 *
 * A field of an element is a view of the element and then of its field, so the lens `v[i].x.y`
 * becomes `{ let $e = ~v[i]\n $e.x.y }`. Both end with the expression they are in. Where that is
 * an assignment, or a call that opens the lens before anything else, all of it goes inside the
 * view instead, as in `{ let $e = ~v[i]\n dup(~$e.x.y) }`: then no lens leaves the view, which
 * costs a backend more.
 */
export function normalizeVectors(source: Linear): Linear {
    const visit = (n: any): any => {
        if (!n || typeof n !== 'object') return n;
        if (Array.isArray(n)) return n.map(visit);
        const c: any = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, visit(v)]));
        const name = (text: string, loc: number): Linear => ({ type: 'id', text, loc });
        if (c.type === 'index' && isLens(n)) {
            return {
                type: 'apply',
                fn: name(vectorImports.index, c.loc),
                args: [c.index, { type: 'lens', lens: c.target }],
                loc: c.loc,
            } satisfies Lens;
        }
        if (c.type === 'field' && isLens(n)) {
            // The rest of a path is taken inside the view its first field made.
            if (n.target.type === 'field' && c.target.type === 'let')
                return { ...c.target, body: { ...c, target: c.target.body } } satisfies Lens;
            if (n.target.type === 'index') {
                const text = ELEMENT + written(n.target);
                const element = (): Id => ({ type: 'id', text, loc: n.target.loc });
                return {
                    type: 'let',
                    pat: element(),
                    value: { type: 'lens', lens: c.target },
                    body: { ...c, target: element() },
                    loc: c.loc,
                } satisfies Lens;
            }
        }
        if (c.type === 'assign' && viewsElement(c.lens))
            return { ...c.lens, body: { ...c, lens: c.lens.body } } satisfies Linear;
        if (c.type === 'apply' && !isLens(n) && !c.method && c.fn.type === 'id') {
            const [first, ...rest] = c.args as Term[];
            if (first?.type === 'lens' && viewsElement(first.lens)) {
                const args = [{ ...first, lens: first.lens.body }, ...rest];
                return { ...first.lens, body: { ...c, args } } satisfies Linear;
            }
        }
        if (c.type === 'vector')
            return (c.items as Linear[]).reduce(
                (vector: Linear, item): Linear => ({
                    type: 'apply',
                    fn: name(vectorImports.push, item.loc),
                    args: [vector, item],
                    loc: c.loc,
                }),
                { type: 'apply', fn: name(vectorImports.empty, c.loc), args: [], loc: c.loc },
            );
        return c;
    };
    // Lenses and values share node shapes; only the parser's Lens rule
    // produces a Lens target, which is recorded before children are rewritten.
    const lenses = new WeakSet<object>();
    const isLens = (n: object) => lenses.has(n);
    // A dot call's receiver is a place when it is lent to a lens receiver. Its index steps are
    // lens syntax even though the field path around them is not.
    const markReceiverIndices = (n: unknown): void => {
        if (!n || typeof n !== 'object') return;
        const node = n as {
            type?: string;
            target?: unknown;
            fn?: { type?: string; text?: string };
            args?: { type?: string; lens?: unknown }[];
        };
        if (node.type === 'index') lenses.add(node);
        if (node.type === 'field' || node.type === 'index') markReceiverIndices(node.target);
        else if (
            node.type === 'apply' &&
            node.fn?.type === 'id' &&
            node.fn.text === 'dup' &&
            node.args?.[0]?.type === 'lens'
        )
            markReceiverIndices(node.args[0].lens);
    };
    const mark = (n: unknown, lens: boolean): void => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) return n.forEach((v) => mark(v, lens));
        const node = n as { type?: string } & Record<string, unknown>;
        if (
            node.type === 'apply' &&
            node.method &&
            (node.fn as { type?: string } | undefined)?.type === 'field'
        ) {
            markReceiverIndices((node.fn as { target: unknown }).target);
            const lensPlace = (node.method as { lensPlace?: unknown }).lensPlace;
            if (lensPlace) markReceiverIndices(lensPlace);
        }
        if (lens) lenses.add(node);
        for (const [key, value] of Object.entries(node)) mark(value, childIsLens(node, key, lens));
    };
    mark(source, false);
    return visit(source);
}

/** Whether `n` is the view of an element that a field of one became. */
const viewsElement = (n: Lens): n is Lens & { type: 'let' } =>
    n.type === 'let' && n.pat.type === 'id' && n.pat.text.startsWith(ELEMENT);

/** Whether a child position holds a Lens rather than a Linear/Term. */
function childIsLens(node: { type?: string }, key: string, lens: boolean): boolean {
    switch (node.type) {
        case 'lens': // Term wrapper
            return key === 'lens';
        case 'assign':
            return key === 'lens';
        case 'index':
            return key === 'target' ? lens : false;
        case 'tuple':
        case 'let':
        case 'case':
            // Items, bodies and case bodies keep the parent's mode; values are Terms.
            return key === 'items' || key === 'body' || key === 'cases' ? lens : false;
        case 'aslens':
            return false;
        case 'apply':
            return false;
        case 'fn':
            return false;
        default:
            return lens;
    }
}
