/**
 * The strongly connected components of a graph whose nodes are `0` to `size - 1`. A
 * component follows every component it has an edge to. Where that leaves a choice, the one
 * with the earliest node comes first, and the nodes of a component are in order.
 */
export function stronglyConnected(
    size: number,
    edges: (node: number) => readonly number[],
): number[][] {
    // Tarjan's algorithm, with its own stack so that a long chain cannot overflow.
    const order = new Array<number>(size).fill(-1),
        low = new Array<number>(size).fill(0),
        component = new Array<number>(size).fill(-1),
        open: number[] = [],
        components: number[][] = [];
    let next = 0;
    for (let start = 0; start < size; start++) {
        if (order[start] >= 0) continue;
        const stack: { node: number; edges: readonly number[]; at: number }[] = [];
        const enter = (node: number) => {
            order[node] = low[node] = next++;
            open.push(node);
            stack.push({ node, edges: edges(node), at: 0 });
        };
        enter(start);
        while (stack.length) {
            const frame = stack[stack.length - 1]!;
            if (frame.at < frame.edges.length) {
                const to = frame.edges[frame.at++]!;
                if (order[to] < 0) enter(to);
                else if (component[to] < 0)
                    low[frame.node] = Math.min(low[frame.node]!, order[to]!);
                continue;
            }
            stack.pop();
            const parent = stack[stack.length - 1];
            if (parent) low[parent.node] = Math.min(low[parent.node]!, low[frame.node]!);
            if (low[frame.node] !== order[frame.node]) continue;
            const members = open.splice(open.lastIndexOf(frame.node));
            for (const node of members) component[node] = components.length;
            components.push(members.sort((a, b) => a - b));
        }
    }
    // Order the components again: source order wherever the edges allow either.
    const waiting = components.map(() => new Set<number>()),
        dependents = components.map(() => new Set<number>());
    for (let node = 0; node < size; node++)
        for (const to of edges(node)) {
            const [a, b] = [component[node]!, component[to]!];
            if (a === b) continue;
            waiting[a]!.add(b);
            dependents[b]!.add(a);
        }
    const ready = components.flatMap((_, i) => (waiting[i]!.size ? [] : [i]));
    const result: number[][] = [];
    while (ready.length) {
        let best = 0;
        for (let i = 1; i < ready.length; i++)
            if (components[ready[i]!]![0]! < components[ready[best]!]![0]!) best = i;
        const [done] = ready.splice(best, 1);
        result.push(components[done!]!);
        for (const dependent of dependents[done!]!) {
            waiting[dependent]!.delete(done!);
            if (!waiting[dependent]!.size) ready.push(dependent);
        }
    }
    return result;
}
