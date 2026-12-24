// Graph algorithms over the wire type graph (platform unions 04, stage 2). A wire graph is a DAG
// except for declared recursive nominals, whose back-edges close cycles. Everything here is
// independent of how node ids are spelled.
import type { WireShape, WireTypeId, WireTypeNode } from './types.ts';

/** The node ids a shape refers to directly, in a fixed order (fields, payloads, element, signature). */
export function wireChildren(shape: WireShape): readonly WireTypeId[] {
    switch (shape.tag) {
        case 'record':
            return shape.fields.map((field) => field.type);
        case 'union':
            return shape.cases.flatMap((entry) => entry.payload);
        case 'list':
        case 'vector':
            return [shape.element];
        case 'tuple':
            return shape.items;
        case 'fn':
            return [...shape.parameters.map((parameter) => parameter.type), shape.result.type];
        default:
            return [];
    }
}

export type SccResult = {
    /** Strongly connected components, every component after all it depends on. */
    components: WireTypeId[][];
    /** Members of a component of two or more nodes, or of a node that refers to itself. */
    cyclic: Set<WireTypeId>;
};

/**
 * Tarjan's algorithm over the nodes reachable from `roots` (visited in the given order, children
 * in shape order). Children that are not in `nodes` are ignored (a failed resolution can leave
 * one dangling). A component's members are listed in ascending `compare` order; for an acyclic
 * graph whose roots are in dependency order the result is that same order, one node each.
 */
export function stronglyConnected(
    nodes: ReadonlyMap<WireTypeId, WireTypeNode>,
    roots: readonly WireTypeId[],
    compare: (a: string, b: string) => number,
): SccResult {
    const index = new Map<WireTypeId, number>();
    const low = new Map<WireTypeId, number>();
    const onStack = new Set<WireTypeId>();
    const stack: WireTypeId[] = [];
    const components: WireTypeId[][] = [];
    const cyclic = new Set<WireTypeId>();
    let counter = 0;

    const visit = (id: WireTypeId): void => {
        const node = nodes.get(id)!;
        index.set(id, counter);
        low.set(id, counter);
        counter++;
        stack.push(id);
        onStack.add(id);
        let selfLoop = false;
        for (const child of wireChildren(node.shape)) {
            if (!nodes.has(child)) continue;
            if (child === id) selfLoop = true;
            if (!index.has(child)) {
                visit(child);
                low.set(id, Math.min(low.get(id)!, low.get(child)!));
            } else if (onStack.has(child)) {
                low.set(id, Math.min(low.get(id)!, index.get(child)!));
            }
        }
        if (low.get(id) !== index.get(id)) return;
        const members: WireTypeId[] = [];
        for (;;) {
            const member = stack.pop()!;
            onStack.delete(member);
            members.push(member);
            if (member === id) break;
        }
        if (members.length > 1 || selfLoop) {
            members.sort(compare);
            for (const member of members) cyclic.add(member);
        }
        components.push(members);
    };

    for (const root of roots) if (nodes.has(root) && !index.has(root)) visit(root);
    return { components, cyclic };
}

/**
 * Nodes with no finite value: a nominal cycle where every case of every union passes back through
 * the cycle (`type T := {next: T}`, `type U := [Only(U)]`). The least fixed point of "a value
 * exists": scalars, resources, opaque values, functions (one exists whatever its call returns) and
 * lists or vectors (the empty one) always have one, a record needs a value for every field, a tuple
 * for every item, a union for one of its cases.
 */
export function uninhabitedNodes(nodes: ReadonlyMap<WireTypeId, WireTypeNode>): Set<WireTypeId> {
    const inhabited = new Set<WireTypeId>();
    const has = (id: WireTypeId) => inhabited.has(id) || !nodes.has(id);
    for (let changed = true; changed;) {
        changed = false;
        for (const node of nodes.values()) {
            if (inhabited.has(node.id)) continue;
            const shape = node.shape;
            const ok =
                shape.tag === 'record'
                    ? shape.fields.every((field) => has(field.type))
                    : shape.tag === 'tuple'
                      ? shape.items.every(has)
                      : shape.tag === 'union'
                        ? shape.cases.some((entry) => entry.payload.every(has))
                        : true;
            if (ok) {
                inhabited.add(node.id);
                changed = true;
            }
        }
    }
    return new Set([...nodes.keys()].filter((id) => !inhabited.has(id)));
}
