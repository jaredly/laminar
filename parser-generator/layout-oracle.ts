// Test support for the stage 2+ differential tests: the logical grouping an archived projection
// (the oracle, 5589c38, loaded from git by archived-baseline.ts) produced, and the same grouping
// derived only from the direct cursor operations. Test-only: no production path builds either.
import type { Node } from './lexer.ts';
import type { CompiledLayout } from './layout.ts';
import {
    LayoutSession,
    atomAt,
    isRange,
    sequenceRange,
    type LayoutInput,
} from './layout-cursor.ts';

export type Shape = string | { list: string; items: Shape[] } | { wrapper: string; child?: Shape };

/** The logical grouping an oracle projection produced, as a neutral shape. */
export function oracleShape(node: any): Shape | undefined {
    if (!node) return undefined;
    if (node.type === 'id' || node.type === 'op') return node.text;
    if (node.type === 'wrapper') return { wrapper: node.kind, child: oracleShape(node.child) };
    return {
        list: node.kind,
        items: node.children.map((child: any) => oracleShape(child) as Shape),
    };
}

/** The same logical grouping, derived only from the direct cursor operations. */
export function directShape(
    session: LayoutSession,
    layout: CompiledLayout,
    input: LayoutInput,
): Shape | undefined {
    if (isRange(input)) {
        if (input.start === input.end) return undefined;
        if (input.end - input.start === 1 && input.boundary === undefined)
            return directShape(session, layout, atomAt(input.owner, input.start));
        const kind = session.outerKind(input, layout)!;
        return {
            list: kind,
            items: session
                .children(input, layout)
                .map((child) => directShape(session, layout, child) as Shape),
        };
    }
    switch (input.type) {
        case 'id':
        case 'op':
            return input.text;
        case 'empty':
            return undefined;
        case 'sequence':
            return directShape(session, layout, sequenceRange(input));
        case 'wrapper':
            return {
                wrapper: input.kind,
                child: input.child ? directShape(session, layout, input.child) : undefined,
            };
        case 'list': {
            if (input.kind === '"')
                return {
                    list: '"',
                    items: input.children.map(
                        (child) => directShape(session, layout, child) as Shape,
                    ),
                };
            const items = input.children.flatMap((child) => {
                const shape = directShape(session, layout, child);
                return shape === undefined ? [] : [shape];
            });
            return items.length > 1 ? { list: input.kind, items } : items[0];
        }
    }
}

type Compact = string | Compact[];
/** The shape as `compact` prints a grouped node: wrapper contents fold into the opener. */
export function shapeCompact(shape: Shape | undefined): Compact {
    if (shape === undefined) return [];
    if (typeof shape === 'string') return shape;
    if ('list' in shape) return [shape.list, ...shape.items.map(shapeCompact)];
    const child = shape.child;
    if (child !== undefined && typeof child !== 'string' && 'list' in child && child.list !== '')
        return [shape.wrapper + child.list, ...child.items.map(shapeCompact)];
    return child === undefined ? [shape.wrapper] : [shape.wrapper, shapeCompact(child)];
}
