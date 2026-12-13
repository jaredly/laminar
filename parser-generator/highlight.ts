// Action-free, bounded recognition. Its caches and acceptance policy belong only to coloring.
import { listLevels, type ListKind, type Node, type SourceContents } from './lexer.ts';
import {
    canonicalKind,
    compileLayout,
    defaultLayout,
    layoutLevel,
    ProjectionSession,
    sourceFragment,
    type Projection,
    type SourceFragment,
} from './layout.ts';
import type { Pat } from './grammar-lexer.ts';
import type { HighlightRole, SyntaxDescription } from './highlight-metadata.ts';

export type Capture = { start: number; end: number; role: HighlightRole };
type Value = { node: Node; bindings: Record<string, Value[]> };
type Match = {
    complete: boolean;
    anchored: boolean;
    captures: Capture[];
    value: Value;
    coverage: number;
    evidence: number;
};

/** Return supported captures from a selected interpretation, never from abandoned alternatives.
 * Like Grammar.parse(Node), undeclared grammars keep legacy grouping until migration;
 * layout metadata opts ordinary nodes into the adapter. Source entry always projects.
 */
export function captureSyntax(syntax: SyntaxDescription, nodes: Node[], budget = 50_000) {
    return capture(syntax, nodes, budget);
}
/** Color original contents without erasing adjacency or regrouping rule boundaries. */
export function captureSourceSyntax(
    syntax: SyntaxDescription,
    contents: SourceContents,
    budget = 50_000,
    entryRule = 'TopItem',
    itemRule?: string,
) {
    return capture(syntax, [], budget, [sourceFragment(contents)], entryRule, itemRule);
}
function capture(
    syntax: SyntaxDescription,
    nodes: Node[],
    budget: number,
    fragments?: SourceFragment[],
    entryRule = 'TopItem',
    itemRule?: string,
) {
    let remaining = Math.max(0, budget),
        exhausted = false;
    const layouts = Object.fromEntries(
        Object.entries(syntax.layouts ?? {}).map(([name, levels]) => [name, compileLayout(levels)]),
    );
    const base = syntax.defaultLayout === undefined ? defaultLayout : layouts[syntax.defaultLayout];
    let layout = base;
    const layoutForRule = (name: string) =>
        syntax.ruleLayouts?.[name] === undefined ? base : layouts[syntax.ruleLayouts[name]];
    const stopped = {};
    const projections = new ProjectionSession((depth) => {
        if (!tick(depth)) throw stopped;
    });
    const cache = new WeakMap<Node, Map<string, Match>>();
    const active = new WeakMap<Node, Set<string>>();
    const views = new WeakMap<Node, Map<string, Node>>();
    const view = (node: Node, key: string, make: () => Node) => {
        let known = views.get(node);
        if (!known) views.set(node, (known = new Map()));
        if (!known.has(key)) known.set(key, make());
        return known.get(key)!;
    };
    const blank = (node: Node, complete = false): Match => ({
        complete,
        anchored: false,
        captures: [],
        value: { node, bindings: {} },
        coverage: 0,
        evidence: 0,
    });
    const tick = (depth: number) => {
        if (--remaining < 0 || depth > 192) {
            exhausted = true;
            return false;
        }
        return true;
    };
    const merge = (into: Match, child: Match, bindings = true) => {
        into.complete &&= child.complete;
        into.anchored ||= child.anchored;
        into.captures.push(...child.captures);
        into.coverage += child.coverage;
        into.evidence += child.evidence;
        if (bindings) Object.assign(into.value.bindings, child.value.bindings);
    };
    const selected = (value: Value, path: string[]): Node[] => {
        if (!path.length) return [value.node];
        return (value.bindings[path[0]] ?? []).flatMap((v) => selected(v, path.slice(1)));
    };
    const containsLiteral = (pat: Pat, literal: string): boolean => {
        if (pat.type === 'literal') return pat.text.text === literal;
        if (pat.type === 'list' || pat.type === 'many-items')
            return pat.items.some((p) => containsLiteral(p, literal));
        return pat.type === 'wrapper' && !!pat.child && containsLiteral(pat.child, literal);
    };
    const better = (a: Match, b: Match) =>
        Number(a.anchored) - Number(b.anchored) ||
        Number(a.complete) - Number(b.complete) ||
        a.evidence - b.evidence ||
        a.coverage - b.coverage;

    const keyword = (result: Match, node: Node, rx: RegExp) => {
        if (
            result.complete &&
            node.type === 'id' &&
            syntax.keywords.includes(node.text) &&
            rx.source.split('|').some((part) => part.replace(/^\^|\$$/g, '') === node.text)
        ) {
            result.captures.push({ start: node.loc, end: node.end ?? node.loc, role: 'keyword' });
            result.evidence++;
        }
    };
    const rule = (
        name: string,
        node: Node,
        depth: number,
        frame?: Projection,
        selectedOption?: number,
    ): Match => {
        const previous = layout;
        if (frame && !['id', 'chars', 'op', 'any', '*'].includes(name)) {
            layout = layoutForRule(name);
            frame = projections.project(frame.fragment, layout);
            if (!frame.node) {
                layout = previous;
                return blank(node);
            }
            node = frame.node;
        }
        try {
            return matchRule(name, node, depth, frame, selectedOption);
        } finally {
            layout = previous;
        }
    };
    const matchRule = (
        name: string,
        node: Node,
        depth: number,
        frame?: Projection,
        selectedOption?: number,
    ): Match => {
        if (!tick(depth)) return blank(node);
        const cacheKey = selectedOption === undefined ? name : `${name}#${selectedOption}`;
        const cached = cache.get(node)?.get(cacheKey);
        if (cached) return cached;
        if (active.get(node)?.has(cacheKey)) return blank(node);
        if (['id', 'chars', 'op', 'any', '*'].includes(name)) {
            const good =
                name === 'any' ||
                name === '*' ||
                (name === 'chars' && node.type === 'id') ||
                (name === 'id' && node.type === 'id' && !syntax.reserved.includes(node.text)) ||
                (name === 'op' && node.type === 'op');
            const result = blank(node, good);
            if (good) result.coverage = Math.max(0, (node.end ?? node.loc) - node.loc);
            return result;
        }
        let running = active.get(node);
        if (!running) active.set(node, (running = new Set()));
        running.add(cacheKey);
        let best = blank(node);
        for (const pat of selectedOption === undefined
            ? (syntax.rules[name] ?? [])
            : [syntax.rules[name][selectedOption]]) {
            if (remaining < 0) break;
            const result = pattern(pat, node, depth + 1, frame);
            result.value = { ...result.value, node };
            // Named paths are evaluated only against this alternative's actual bindings.
            for (const spec of syntax.captures) {
                if (spec.rule !== name || (spec.when && !containsLiteral(pat, spec.when))) continue;
                // A distinctive declaration prefix beats broad expression shapes whose
                // semantic actions would reject adjacent values (e.g. `fn greet(na`).
                if (
                    spec.when &&
                    result.captures.some((c) => c.role === 'keyword' && c.start === node.loc)
                )
                    result.anchored = true;
                for (const [path, role] of Object.entries(spec.bindings)) {
                    for (const captured of selected(result.value, path.split('.')))
                        if (captured.end !== undefined && captured.end > captured.loc)
                            result.captures.push({ start: captured.loc, end: captured.end, role });
                }
            }
            const preference = better(result, best);
            if (preference > 0) best = result;
            else if (preference === 0 && !result.complete) {
                best = {
                    ...best,
                    captures: best.captures.filter(
                        (c) =>
                            !result.captures.some(
                                (other) =>
                                    other.start === c.start &&
                                    other.end === c.end &&
                                    other.role !== c.role,
                            ),
                    ),
                };
            }
            if (result.complete) break; // Strict pattern order, without executing actions.
        }
        running.delete(cacheKey);
        let known = cache.get(node);
        if (!known) cache.set(node, (known = new Map()));
        known.set(cacheKey, best);
        return best;
    };
    const sequence = (
        pats: Pat[],
        node: Node & { type: 'list' },
        depth: number,
        frame?: Projection,
        selectedOption?: number,
    ): Match => {
        const result = blank(node, true);
        let i = 0;
        for (let n = 0; n < pats.length; n++) {
            const pat = pats[n];
            if (pat.type === 'rest' && !pat.multi) {
                if (i >= node.children.length) {
                    result.complete = false;
                    break;
                }
                const tail = view(node, 'tail ' + i, () => ({
                    ...node,
                    loc: node.children[i].loc,
                    children: node.children.slice(i),
                }));
                const child = rule(
                    pat.rule.text,
                    tail,
                    depth + 1,
                    frame ? projections.project(projections.slice(frame, i), layout) : undefined,
                );
                merge(result, child, false);
                result.value.bindings[pat.name.text] = [child.value];
                i = node.children.length;
                break;
            }
            if (pat.type === 'many' || pat.type === 'many-items' || pat.type === 'rest') {
                const values: Value[] = [];
                while (i < node.children.length && remaining >= 0) {
                    if (pat.type === 'many') {
                        const child = rule(
                            pat.rule.text,
                            node.children[i],
                            depth + 1,
                            frame?.children[i],
                        );
                        // Leave a failed child for a following pattern (e.g. a list's tail).
                        if (!child.complete && n < pats.length - 1) break;
                        merge(result, child, false);
                        values.push(child.value);
                        i++;
                    } else if (pat.type === 'many-items') {
                        const slice = view(node, `group ${i} ${pat.items.length}`, () => ({
                            ...node,
                            loc: node.children[i].loc,
                            children: node.children.slice(i, i + pat.items.length),
                        }));
                        const child = sequence(
                            pat.items,
                            slice as Node & { type: 'list' },
                            depth + 1,
                            frame
                                ? {
                                      ...frame,
                                      node: slice,
                                      children: frame.children.slice(i, i + pat.items.length),
                                  }
                                : undefined,
                        );
                        merge(result, child, false);
                        values.push(child.value);
                        i += Math.min(pat.items.length, node.children.length - i);
                        if (!pat.items.length) break;
                    } else {
                        if (frame) {
                            let chosen: Match | undefined,
                                consumed = 0;
                            const options = syntax.rules[pat.rule.text] ?? [];
                            for (
                                let option = 0;
                                option < options.length && remaining >= 0;
                                option++
                            ) {
                                if (options[option].type !== 'list') continue;
                                for (
                                    let end = i + 1;
                                    end <= node.children.length && remaining >= 0;
                                    end++
                                ) {
                                    const projected = projections.project(
                                        end === i + 1
                                            ? projections.listSlice(
                                                  frame,
                                                  i,
                                                  end,
                                                  (
                                                      options[option] as Extract<
                                                          Pat,
                                                          { type: 'list' }
                                                      >
                                                  ).kind.text as ListKind,
                                              )
                                            : projections.slice(frame, i, end),
                                        layoutForRule(pat.rule.text),
                                    );
                                    const child = rule(
                                        pat.rule.text,
                                        projected.node!,
                                        depth + 1,
                                        projected,
                                        option,
                                    );
                                    if (!chosen || better(child, chosen) > 0) {
                                        chosen = child;
                                        consumed = end - i;
                                    }
                                    if (child.complete) break;
                                }
                                if (chosen?.complete) break;
                            }
                            if (!chosen || !consumed) {
                                result.complete = false;
                                break;
                            }
                            merge(result, chosen, false);
                            values.push(chosen.value);
                            i += consumed;
                            continue;
                        }
                        // Repeated flattened suffix rules: try finite prefixes in grammar order.
                        let chosen: Match | undefined,
                            consumed = 0;
                        for (const option of syntax.rules[pat.rule.text] ?? []) {
                            if (option.type !== 'list' || !option.items.length) continue;
                            const count = option.items.length;
                            const slice = view(
                                node,
                                `suffix ${i} ${count} ${option.kind.text}`,
                                () => ({
                                    ...node,
                                    loc: node.children[i].loc,
                                    children: node.children.slice(i, i + count),
                                    kind: option.kind.text as ListKind,
                                }),
                            );
                            const child = pattern(option, slice, depth + 1);
                            if (!chosen || better(child, chosen) > 0) {
                                chosen = child;
                                consumed = Math.min(count, node.children.length - i);
                            }
                            if (child.complete) break;
                        }
                        if (!chosen || !consumed) {
                            result.complete = false;
                            break;
                        }
                        merge(result, chosen, false);
                        values.push(chosen.value);
                        i += consumed;
                    }
                }
                result.value.bindings[pat.name.text] = values;
                if (remaining < 0) result.complete = false;
                continue;
            }
            if (i >= node.children.length) {
                result.complete = false;
                break;
            }
            const child = pattern(pat, node.children[i], depth + 1, frame?.children[i]);
            merge(result, child);
            i++;
            // Anchored prefixes only: do not skip an unmatched token to invent a later binding.
            if (!child.complete) break;
        }
        if (i !== node.children.length) result.complete = false;
        return result;
    };
    const pattern = (pat: Pat, node: Node, depth: number, frame?: Projection): Match => {
        if (!tick(depth)) return blank(node);
        if (pat.type === 'rule') {
            const inner =
                pat.rule.type === 'regex'
                    ? atom(node, node.type === 'id' && !!node.text.match(pat.rule.rx))
                    : rule(pat.rule.text, node, depth + 1, frame);
            if (pat.rule.type === 'regex') keyword(inner, node, pat.rule.rx);
            return {
                ...inner,
                captures: [...inner.captures],
                value: {
                    node,
                    bindings:
                        inner.complete || inner.coverage > 0 || inner.evidence > 0
                            ? { [pat.name.text]: [inner.value] }
                            : {},
                },
            };
        }
        if (pat.type === 'literal' || pat.type === 'regexp') {
            const good =
                (node.type === 'id' || node.type === 'op') &&
                (pat.type === 'literal'
                    ? node.text === pat.text.text
                    : !!node.text.match(pat.regexp));
            const result = atom(node, good);
            if (pat.type === 'regexp') keyword(result, node, pat.regexp);
            if (good && pat.type === 'literal') {
                result.evidence++;
                if (syntax.keywords.includes(pat.text.text))
                    result.captures.push({
                        start: node.loc,
                        end: node.end ?? node.loc,
                        role: 'keyword',
                    });
            }
            return result;
        }
        if (pat.type === 'wrapper') {
            if (node.type !== 'wrapper' || node.kind !== pat.kind.text) return blank(node);
            let result: Match;
            if (!pat.child) result = blank(node, !node.child);
            else if (!node.child) {
                const empty = view(
                    node,
                    'empty ' + (pat.child.type === 'list' ? pat.child.kind.text : ''),
                    () => ({
                        type: 'list',
                        kind:
                            pat.child!.type === 'list'
                                ? frame
                                    ? canonicalKind(layout, pat.child!.kind.text as ListKind)
                                    : (pat.child!.kind.text as ListKind)
                                : '',
                        children: [],
                        loc: node.loc,
                        end: node.end,
                    }),
                );
                result = pattern(
                    pat.child,
                    empty,
                    depth + 1,
                    frame ? { ...frame.children[0], node: empty, children: [] } : undefined,
                );
            } else {
                let child = node.child;
                if (
                    pat.child.type === 'list' &&
                    pat.child.items.length === 1 &&
                    ['many', 'rest', 'many-items'].includes(pat.child.items[0].type)
                ) {
                    const level = frame
                        ? layoutLevel(layout, pat.child.kind.text as ListKind)
                        : listLevels.indexOf(pat.child.kind.text as ListKind);
                    const childLevel =
                        child.type === 'list'
                            ? frame
                                ? layoutLevel(layout, child.kind)
                                : listLevels.indexOf(child.kind)
                            : Infinity;
                    if (
                        (frame ? Number.isFinite(level) : level >= 0) &&
                        (frame ? childLevel > level : childLevel < 0 || childLevel > level)
                    ) {
                        const only = child,
                            kind = frame
                                ? canonicalKind(layout, pat.child.kind.text as ListKind)
                                : (pat.child.kind.text as ListKind);
                        child = view(node, 'alone ' + kind, () => ({
                            type: 'list',
                            kind,
                            children: [only],
                            loc: only.loc,
                            end: only.end,
                        }));
                    }
                }
                const nested = frame?.children[0];
                result = pattern(
                    pat.child,
                    child,
                    depth + 1,
                    nested && child !== node.child
                        ? { ...nested, node: child, children: [nested] }
                        : nested,
                );
            }
            return { ...result, evidence: result.evidence + 1, captures: [...result.captures] };
        }
        if (pat.type === 'list') {
            if (
                node.type !== 'list' ||
                (frame
                    ? canonicalKind(layout, node.kind) !==
                      canonicalKind(layout, pat.kind.text as ListKind)
                    : node.kind !== pat.kind.text)
            )
                return blank(node);
            return sequence(pat.items, node, depth + 1, frame);
        }
        return blank(node);
    };
    const atom = (node: Node, good: boolean): Match => ({
        ...blank(node, good),
        coverage: good ? (node.end ?? node.loc) - node.loc : 0,
    });
    const captures: Capture[] = [];
    try {
        if (fragments) {
            for (const fragment of fragments) {
                const frame = projections.project(fragment, layoutForRule(entryRule));
                if (frame.node) {
                    const entries =
                        itemRule && frame.node.type === 'list' && frame.node.kind === '\n'
                            ? frame.children
                            : [frame];
                    for (const entry of entries)
                        captures.push(
                            ...rule(itemRule ?? entryRule, entry.node!, 0, entry).captures,
                        );
                }
            }
        } else
            for (const node of nodes) {
                const frame = Object.keys(layouts).length
                    ? projections.project(projections.fragment(node), layoutForRule('TopItem'))
                    : undefined;
                captures.push(...rule('TopItem', node, 0, frame).captures);
            }
    } catch (error) {
        if (error !== stopped) throw error;
    }
    return { captures, complete: !exhausted };
}
