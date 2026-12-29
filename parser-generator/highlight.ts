// Action-free, bounded recognition. Its caches, ranking and acceptance policy belong only to
// coloring; the splitting, aliases, singleton coercion and rule layouts it reads are the ones
// the matcher reads (layout-shape.ts, layout-cursor.ts), over bounded ranges of the original
// source. No grouping node or projection frame is built and no action runs.
import type { Node } from './lexer.ts';
import {
    canonicalKind,
    compileLayout,
    defaultLayout,
    layoutLevel,
    type PatternKind,
    type CompiledLayout,
} from './layout.ts';
import { LayoutSession, inputOf, itemsRange, type MatchInput } from './layout-cursor.ts';
import {
    entriesOf,
    entryOf,
    identityOf,
    itemsOf,
    locOf,
    PrefixKinds,
    memoItems,
    shapeOf,
    aloneOf,
    spanOf,
    type ListView,
    type Shape,
    type ShapeContext,
} from './layout-shape.ts';
import type { Pat } from './grammar-lexer.ts';
import { adaptInput } from './legacy-input.ts';
import {
    containsLiteral,
    type HighlightRole,
    type SyntaxDescription,
} from './highlight-metadata.ts';

export type Capture = { start: number; end: number; role: HighlightRole };
type Value = { input: MatchInput; bindings: Record<string, Value[]> };
type Match = {
    complete: boolean;
    anchored: boolean;
    captures: Capture[];
    value: Value;
    coverage: number;
    evidence: number;
};

/** Return supported captures from a selected interpretation, never from abandoned alternatives.
 * Ordinary (grouped) nodes are external input: they are adapted once, at the entry, to the
 * source boundaries they stand for, and read like source under the grammar's layouts.
 */
export function captureSyntax(syntax: SyntaxDescription, nodes: Node[], budget = 50_000) {
    return capture(syntax, nodes, budget);
}
/** Color original contents without erasing adjacency or regrouping rule boundaries. */
export function captureSourceSyntax(
    syntax: SyntaxDescription,
    contents: Node,
    budget = 50_000,
    entryRule = 'TopItem',
    itemRule?: string,
) {
    return capture(syntax, [], budget, [contents], entryRule, itemRule);
}
const builtins = ['id', 'chars', 'op', 'any', '*'];
function capture(
    syntax: SyntaxDescription,
    nodes: Node[],
    budget: number,
    sources?: Node[],
    entryRule = 'TopItem',
    itemRule?: string,
) {
    let remaining = Math.max(0, budget),
        exhausted = false;
    const layouts = Object.fromEntries(
        Object.entries(syntax.layouts ?? {}).map(([name, levels]) => [name, compileLayout(levels)]),
    );
    const base = syntax.defaultLayout === undefined ? defaultLayout : layouts[syntax.defaultLayout];
    const layoutForRule = (name: string) =>
        syntax.ruleLayouts?.[name] === undefined ? base : layouts[syntax.ruleLayouts[name]];
    const stopped = {};
    // Scans and cursor work are charged to the same budget as pattern steps.
    const ctx: ShapeContext = {
        layout: base,
        session: new LayoutSession((units) => {
            remaining -= units;
            if (remaining < 0) {
                exhausted = true;
                throw stopped;
            }
        }),
        views: new WeakMap(),
    };
    // Matches are remembered by owner, range or boundary, layout, rule and selected option.
    const layoutIds = new WeakMap<CompiledLayout, number>();
    let layoutCount = 0;
    const layoutId = (layout: CompiledLayout) => {
        let id = layoutIds.get(layout);
        if (id === undefined) layoutIds.set(layout, (id = layoutCount++));
        return id;
    };
    const cache = new WeakMap<object, Map<string, Match>>();
    const active = new WeakMap<object, Set<string>>();
    const keyOf = (input: MatchInput, cacheKey: string) => {
        const { owner, key } = identityOf(input);
        return { owner, key: `${layoutId(ctx.layout)}/${key}/${cacheKey}` };
    };
    const blank = (input: MatchInput, complete = false): Match => ({
        complete,
        anchored: false,
        captures: [],
        value: { input, bindings: {} },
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
    const selected = (value: Value, path: readonly string[], from = 0): MatchInput[] => {
        if (from === path.length) return [value.input];
        return (value.bindings[path[from]] ?? []).flatMap((v) => selected(v, path, from + 1));
    };
    // The capture specifications of a rule, and the paths of one, are fixed by the grammar.
    const specsByRule = new Map<string, SyntaxDescription['captures']>();
    const specsOf = (name: string) => {
        let known = specsByRule.get(name);
        if (!known)
            specsByRule.set(name, (known = syntax.captures.filter((spec) => spec.rule === name)));
        return known;
    };
    const paths = new WeakMap<object, [string[], HighlightRole][]>();
    const bindingsOf = (spec: SyntaxDescription['captures'][number]) => {
        let known = paths.get(spec);
        if (!known)
            paths.set(
                spec,
                (known = Object.entries(spec.bindings).map(([path, role]) => [
                    path.split('.'),
                    role as HighlightRole,
                ])),
            );
        return known;
    };
    const better = (a: Match, b: Match) =>
        Number(a.anchored) - Number(b.anchored) ||
        Number(a.complete) - Number(b.complete) ||
        a.evidence - b.evidence ||
        a.coverage - b.coverage;

    const keyword = (result: Match, shape: Shape, rx: RegExp) => {
        const node = shape.t === 'leaf' ? shape.node : undefined;
        if (
            result.complete &&
            node?.type === 'id' &&
            syntax.keywords.includes(node.text) &&
            rx.source.split('|').some((part) => part.replace(/^\^|\$$/g, '') === node.text)
        ) {
            result.captures.push({ start: node.loc, end: node.end ?? node.loc, role: 'keyword' });
            result.evidence++;
        }
    };
    const rule = (
        name: string,
        input: MatchInput,
        depth: number,
        selectedOption?: number,
    ): Match => {
        const previous = ctx.layout;
        if (!builtins.includes(name)) {
            ctx.layout = layoutForRule(name);
            if (shapeOf(ctx, input).t === 'none') {
                ctx.layout = previous;
                return blank(input);
            }
        }
        try {
            return matchRule(name, input, depth, selectedOption);
        } finally {
            ctx.layout = previous;
        }
    };
    const matchRule = (
        name: string,
        input: MatchInput,
        depth: number,
        selectedOption?: number,
    ): Match => {
        if (!tick(depth)) return blank(input);
        const { owner, key } = keyOf(
            input,
            selectedOption === undefined ? name : `${name}#${selectedOption}`,
        );
        const cached = cache.get(owner)?.get(key);
        if (cached) return cached;
        if (active.get(owner)?.has(key)) return blank(input);
        if (builtins.includes(name)) {
            const shape = shapeOf(ctx, input);
            const node = shape.t === 'leaf' ? shape.node : undefined;
            const good =
                name === 'any' ||
                name === '*' ||
                (name === 'chars' && node?.type === 'id') ||
                (name === 'id' && node?.type === 'id' && !syntax.reserved.includes(node.text)) ||
                (name === 'op' && node?.type === 'op');
            const result = blank(input, good);
            if (good) {
                const span = spanOf(input);
                result.coverage = Math.max(0, (span.end ?? span.loc) - span.loc);
            }
            return result;
        }
        let running = active.get(owner);
        if (!running) active.set(owner, (running = new Set()));
        running.add(key);
        let best = blank(input);
        for (const pat of selectedOption === undefined
            ? (syntax.rules[name] ?? [])
            : [syntax.rules[name][selectedOption]]) {
            if (remaining < 0) break;
            const result = pattern(pat, input, depth + 1);
            result.value = { ...result.value, input };
            // Named paths are evaluated only against this alternative's actual bindings.
            for (const spec of specsOf(name)) {
                if (spec.when && !containsLiteral(pat, spec.when)) continue;
                // A distinctive declaration prefix beats broad expression shapes whose
                // semantic actions would reject adjacent values (e.g. `fn greet(na`).
                if (
                    spec.when &&
                    result.captures.some((c) => c.role === 'keyword' && c.start === locOf(input))
                )
                    result.anchored = true;
                for (const [path, role] of bindingsOf(spec)) {
                    for (const captured of selected(result.value, path)) {
                        const span = spanOf(captured);
                        if (span.end !== undefined && span.end > span.loc)
                            result.captures.push({ start: span.loc, end: span.end, role });
                    }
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
        running.delete(key);
        let known = cache.get(owner);
        if (!known) cache.set(owner, (known = new Map()));
        known.set(key, best);
        return best;
    };
    /** Entries `lo..hi-1` of a list view, matched against the pattern items in order. */
    const sequence = (
        pats: Pat[],
        view: ListView,
        lo: number,
        hi: number,
        depth: number,
        input: MatchInput,
    ): Match => {
        const result = blank(input, true);
        let i = lo;
        for (let n = 0; n < pats.length; n++) {
            const pat = pats[n];
            if (pat.type === 'rest' && !pat.multi) {
                if (i >= hi) {
                    result.complete = false;
                    break;
                }
                const child = rule(pat.rule.text, entriesOf(view, i, hi), depth + 1);
                merge(result, child, false);
                result.value.bindings[pat.name.text] = [child.value];
                i = hi;
                break;
            }
            if (pat.type === 'many' || pat.type === 'many-items' || pat.type === 'rest') {
                const values: Value[] = [];
                while (i < hi && remaining >= 0) {
                    if (pat.type === 'many') {
                        const child = rule(pat.rule.text, entryOf(view, i), depth + 1);
                        // Leave a failed child for a following pattern (e.g. a list's tail).
                        if (!child.complete && n < pats.length - 1) break;
                        merge(result, child, false);
                        values.push(child.value);
                        i++;
                    } else if (pat.type === 'many-items') {
                        // As the matcher does: a group with patterns after it ends where its
                        // first item does not match.
                        if (
                            n < pats.length - 1 &&
                            pat.items.length &&
                            !pattern(pat.items[0], entryOf(view, i), depth + 1).complete
                        )
                            break;
                        const stop = Math.min(i + pat.items.length, hi);
                        const window = entriesOf(view, i, stop);
                        const child = sequence(pat.items, view, i, stop, depth + 1, window);
                        merge(result, child, false);
                        values.push(child.value);
                        i = stop;
                        if (!pat.items.length) break;
                    } else {
                        // Repeated flattened suffix rules: try finite prefixes in grammar order.
                        let chosen: Match | undefined,
                            consumed = 0;
                        const options = syntax.rules[pat.rule.text] ?? [];
                        for (let option = 0; option < options.length && remaining >= 0; option++) {
                            const optionPat = options[option];
                            if (optionPat.type !== 'list') continue;
                            // A prefix that reads under the callee's layout as another kind than
                            // the option's is a blank match, which never beats a chosen one.
                            let kinds: PrefixKinds | undefined;
                            // Read as the caller read its entries, a prefix of more entries than a
                            // fixed-arity option has items matches the same items as the prefix of
                            // that many (and is incomplete), so it never beats the one chosen.
                            const fixed =
                                layoutForRule(pat.rule.text) === ctx.layout &&
                                !optionPat.items.some(
                                    (item) =>
                                        item.type === 'rest' ||
                                        item.type === 'many' ||
                                        item.type === 'many-items',
                                );
                            for (let end = i + 1; end <= hi && remaining >= 0; end++) {
                                if (fixed && end - i > optionPat.items.length) break;
                                const judged =
                                    end === i + 1
                                        ? 'try'
                                        : (kinds ??= new PrefixKinds(
                                              view,
                                              i,
                                              layoutForRule(pat.rule.text),
                                              optionPat.kind.text as PatternKind,
                                          )).step(end, ctx.session);
                                if (judged === 'stop') break;
                                if (judged === 'skip') continue;
                                const chunk =
                                    end === i + 1
                                        ? aloneOf(view, i, optionPat.kind.text as PatternKind)
                                        : entriesOf(view, i, end);
                                const child = rule(pat.rule.text, chunk, depth + 1, option);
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
                    }
                }
                result.value.bindings[pat.name.text] = values;
                if (remaining < 0) result.complete = false;
                continue;
            }
            if (i >= hi) {
                result.complete = false;
                break;
            }
            const child = pattern(pat, entryOf(view, i), depth + 1);
            merge(result, child);
            i++;
            // Anchored prefixes only: do not skip an unmatched token to invent a later binding.
            if (!child.complete) break;
        }
        if (i !== hi) result.complete = false;
        return result;
    };
    const pattern = (pat: Pat, input: MatchInput, depth: number): Match => {
        if (!tick(depth)) return blank(input);
        const shape = shapeOf(ctx, input);
        const node = shape.t === 'leaf' ? shape.node : undefined;
        if (pat.type === 'rule') {
            const inner =
                pat.rule.type === 'regex'
                    ? atom(input, node?.type === 'id' && !!node.text.match(pat.rule.rx))
                    : rule(pat.rule.text, input, depth + 1);
            if (pat.rule.type === 'regex') keyword(inner, shape, pat.rule.rx);
            return {
                ...inner,
                captures: [...inner.captures],
                value: {
                    input,
                    bindings:
                        inner.complete || inner.coverage > 0 || inner.evidence > 0
                            ? { [pat.name.text]: [inner.value] }
                            : {},
                },
            };
        }
        if (pat.type === 'literal' || pat.type === 'regexp') {
            const good =
                !!node &&
                (pat.type === 'literal'
                    ? node.text === pat.text.text
                    : !!node.text.match(pat.regexp));
            const result = atom(input, good);
            if (pat.type === 'regexp') keyword(result, shape, pat.regexp);
            if (good && pat.type === 'literal') {
                result.evidence++;
                if (syntax.keywords.includes(pat.text.text))
                    result.captures.push({
                        start: node!.loc,
                        end: node!.end ?? node!.loc,
                        role: 'keyword',
                    });
            }
            return result;
        }
        if (pat.type === 'wrapper') {
            if (shape.t !== 'wrapper' || shape.node.kind !== pat.kind.text) return blank(input);
            const wrapped = shape.node;
            const contents =
                wrapped.child && wrapped.child.type !== 'empty'
                    ? inputOf(wrapped.child)
                    : undefined;
            const inside = contents ? shapeOf(ctx, contents) : undefined;
            let result: Match;
            if (!contents || inside!.t === 'none') {
                if (!pat.child) result = blank(input, true);
                else if (pat.child.type === 'list') {
                    const kind = canonicalKind(ctx.layout, pat.child.kind.text as PatternKind);
                    const empty = memoItems(ctx, wrapped, 'empty ' + kind, () =>
                        itemsRange(kind, [], 0, 0, wrapped.loc, wrapped.end),
                    );
                    result = pattern(pat.child, empty, depth + 1);
                } else result = blank(input);
            } else if (!pat.child) result = blank(input);
            else {
                let child: MatchInput = contents;
                if (
                    pat.child.type === 'list' &&
                    pat.child.items.length === 1 &&
                    ['many', 'rest', 'many-items'].includes(pat.child.items[0].type)
                ) {
                    const level = layoutLevel(ctx.layout, pat.child.kind.text as PatternKind);
                    const childLevel =
                        inside!.t === 'list' ? layoutLevel(ctx.layout, inside!.list.kind) : null;
                    // Strings keep their own boundary; anything weaker than the pattern is one entry.
                    if (
                        level !== -1 &&
                        Number.isFinite(level) &&
                        (childLevel == null || childLevel === -1 || childLevel > level)
                    ) {
                        const kind = canonicalKind(ctx.layout, pat.child.kind.text as PatternKind);
                        const span = spanOf(contents);
                        child = memoItems(ctx, wrapped, 'alone ' + kind, () =>
                            itemsRange(kind, [contents as Node], 0, 1, span.loc, span.end),
                        );
                    }
                }
                result = pattern(pat.child, child, depth + 1);
            }
            return { ...result, evidence: result.evidence + 1, captures: [...result.captures] };
        }
        if (pat.type === 'list') {
            if (
                shape.t !== 'list' ||
                shape.list.kind !== canonicalKind(ctx.layout, pat.kind.text as PatternKind)
            )
                return blank(input);
            return sequence(pat.items, shape.list, 0, shape.list.count, depth + 1, input);
        }
        return blank(input);
    };
    const atom = (input: MatchInput, good: boolean): Match => {
        const span = spanOf(input);
        return { ...blank(input, good), coverage: good ? (span.end ?? span.loc) - span.loc : 0 };
    };
    const captures: Capture[] = [];
    try {
        if (sources) {
            for (const contents of sources) {
                // Complete input under the entry layout, then each item under its own rule.
                const entry = { ...ctx, layout: layoutForRule(entryRule) };
                const entries = itemRule
                    ? itemsOf(entry, contents)
                    : shapeOf(entry, inputOf(contents)).t === 'none'
                      ? []
                      : [inputOf(contents)];
                for (const item of entries)
                    captures.push(...rule(itemRule ?? entryRule, item, 0).captures);
            }
        } else
            for (const node of nodes)
                captures.push(...rule('TopItem', adaptInput(node), 0).captures);
    } catch (error) {
        if (error !== stopped) throw error;
    }
    return { captures, complete: !exhausted };
}
