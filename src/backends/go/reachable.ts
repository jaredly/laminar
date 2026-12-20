import { Declaration, References, reachableNames } from '@/src/backend/reachable.ts';
import type { GoFile } from './syntax.ts';

/** The graph node of an imported package. It cannot collide with a package-level name. */
export const importNode = (path: string): string => `import ${path}`;

const declarationName = (d: string | Declaration): string | undefined =>
    d instanceof Declaration ? d.name : /^(?:type|const|var|func)\s+([A-Za-z_]\w*)/.exec(d)?.[1];

/**
 * Prune a Go file to what `main`, `init`, `extraRoots` and the roots in `refs` reach.
 * Edges are the declarations' explicit dependencies, each function's `uses` and the
 * mentions lowering recorded in `refs`; no printed text is read. An import survives when
 * a kept declaration or function mentions it (see `importNode`).
 */
export function reachableGo(
    file: GoFile,
    refs: References = new References(),
    extraRoots: readonly string[] = [],
): GoFile {
    const declarations = file.declarations ?? [];
    const functions = file.functions ?? [];
    const base = new Map<string, string[]>();
    const declare = (name: string, dependencies: readonly string[]) =>
        base.set(name, [...(base.get(name) ?? []), ...dependencies]);
    for (const d of declarations) {
        const name = declarationName(d);
        if (!name) throw Error('Unnamed generated Go declaration');
        declare(name, d instanceof Declaration ? d.dependencies : []);
    }
    for (const f of functions) declare(declarationName(f.signature)!, f.uses ?? []);
    const roots = ['main', 'init', ...extraRoots, ...refs.roots];
    // Initializers are roots even when their result is unused.
    for (const d of declarations)
        if (d instanceof Declaration ? d.root : /^var\b[\s\S]*=/.test(d))
            roots.push(declarationName(d)!);
    const graph = refs.graph(base);
    // A dependency nothing declares (an import) is still a node.
    for (const targets of [...graph.values()])
        for (const target of targets) if (!graph.has(target)) graph.set(target, new Set());
    const live = reachableNames(graph, roots);
    return {
        ...file,
        declarations: declarations.filter((d) => live.has(declarationName(d)!)),
        functions: functions.filter((f) => live.has(declarationName(f.signature)!)),
        imports: file.imports?.filter((path) => live.has(importNode(path))),
    };
}
