import type { SemanticFlow, SemanticType } from '../frontend/elaborated.ts';
import { structuralEqual } from '../structural-equal.ts';
import { onePattern } from '../typed-ir/expand-arms.ts';
import {
    focusPatternView,
    nestedBlocks,
    typeKey,
    type FocusArm,
    type FocusPatternView,
    type FocusPathStep,
    type Cleanup,
    type Instruction,
    type IRBlock,
    type SlotRef,
    pathNames,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';

export type FocusShape = {
    read: FocusPatternView;
    write: FocusPatternView;
    /** Semantic permission only. Backends must also prove physical eligibility. */
    identityShaped: boolean;
};
/** Recomputed after substitution as well as at the generic optimized boundary. */
export function focusShape(arm: Pick<FocusArm, 'pattern' | 'written'>): FocusShape {
    const read = focusPatternView(onePattern(arm.pattern)),
        write = focusPatternView(onePattern(arm.written));
    const paths = (v: FocusPatternView) => ({
        fields: v.fields.map((f) => [f.source, f.view, typeKey(f.type)]),
        preserved: v.preserved,
    });
    return {
        read,
        write,
        identityShaped:
            read.complete &&
            write.complete &&
            typeKey(arm.pattern.type) === typeKey(arm.written.type) &&
            structuralEqual(paths(read), paths(write)),
    };
}
export type Obligation =
    | { kind: 'reconstruct'; loan: string; shape: FocusShape }
    | { kind: 'user'; backing: string; body: IRBlock }
    | { kind: 'incoming'; place: string }
    | { kind: 'unknown' }
    | { kind: 'observe'; step: Cleanup };
export type Obligations = 'unknown' | readonly Obligation[];
export type ViewOwnership = {
    root: SlotRef | 'unknown';
    /** Path through semantic constructors/records, never a physical storage path. */
    path: readonly FocusPathStep[] | 'unknown';
    mapping?: FocusPatternView;
    /** Aggregate children retain their individual roots/paths; the wrapper itself
     * need not exist in root storage (e.g. Some of a borrowed list head). */
    children?: readonly ViewOwnership[];
    /** Acquisition snapshot identity. Calls, writes and joins invalidate it. */
    version: string | 'unknown';
    owner: string | 'unknown';
    /** Obligations ending THIS value executes, in execution order. */
    completion: Obligations;
    /** Parent-owned obligations kept alive by this view, never run by a reborrow. */
    retained: Obligations;
};
export type FocusFact = FocusShape & {
    arm: FocusArm;
    view: ViewOwnership;
    readType: SemanticType;
    writeType: SemanticType;
    exits: {
        normal: 'release-once';
        checkedThrow: 'unwind-once';
        returnedLens: 'transfer-to-consumer';
        trap: 'bypass-cleanup';
        debug: readonly ['fullness', 'restoration'];
    };
};
/** Borrowed argument obligations precede the instruction's explicit unwind steps.
 * These describe ordered attempts: a throwing cleanup follows the executable
 * cleanup body's existing propagation policy; no elision permission is implied. */
export type CompletionEdges = {
    normal: Obligations;
    checkedThrow: Obligations;
    deferred: Obligations;
    trap: 'bypass-cleanup';
    debug: readonly ['fullness', 'disposal', 'restoration'];
};
export type ViewFacts = {
    ownership?: ViewOwnership;
    focus?: readonly FocusFact[];
    completionEdges?: CompletionEdges;
};
export type CompletionSummary = {
    root: IRBlock;
    result: ViewOwnership | 'unknown';
    /** Calls, including recursion and open callbacks, use explicit unknown rather
     * than an optimistic recursive assumption. No unbounded summary iteration. */
    calls: 'unknown';
};
const unknown = (): ViewOwnership => ({
    root: 'unknown',
    path: 'unknown',
    version: 'unknown',
    owner: 'unknown',
    completion: 'unknown',
    retained: 'unknown',
});
const ordered = (parts: readonly Obligations[]): Obligations => {
    if (parts.length && parts.every((p) => p === 'unknown')) return 'unknown';
    return parts.flatMap((p): readonly Obligation[] =>
        p === 'unknown' ? [{ kind: 'unknown' }] : p,
    );
};
/** Conservative join: no root, version or completion is inferred by unioning
 * alternatives. Different restoration bodies must remain selected at runtime. */
export function joinViews(views: readonly ViewOwnership[]): ViewOwnership {
    const first = views[0];
    return first && views.every((v) => structuralEqual(v, first)) ? first : unknown();
}

/** Ownership is separate from shape. Environments are lexical snapshots; joins and
 * calls invalidate versions, while result lenses retain their root and obligations.
 * Cleanup instructions themselves remain executable in the immutable typed oracle. */
export function analyzeViews(body: TypedProgram): {
    instructions: Map<Instruction, ViewFacts>;
    summaries: CompletionSummary[];
} {
    const facts = new Map<Instruction, ViewFacts>();
    const summaries: CompletionSummary[] = [];
    type Env = {
        values: Map<string, ViewOwnership>;
        types: Map<string, SemanticFlow>;
        places: Map<string, ViewOwnership>;
        loans: Map<string, ViewOwnership>;
    };
    const clone = (e: Env): Env => ({
        values: new Map(e.values),
        types: new Map(e.types),
        places: new Map(e.places),
        loans: new Map(e.loans),
    });
    const invalidate = (e: Env) => {
        for (const map of [e.values, e.places, e.loans])
            for (const [key, v] of map) map.set(key, { ...v, version: 'unknown' });
    };
    const walk = (block: IRBlock, env: Env): ViewOwnership => {
        for (const i of block.instructions) {
            let ownership: ViewOwnership | undefined;
            let focus: FocusFact[] | undefined;
            let completionEdges: CompletionEdges | undefined;
            if ('out' in i) env.types.set(i.out.id, i.out.type);
            if (i.op === 'acquire') {
                const parent =
                    (i.slot.permit ? env.loans.get(i.slot.permit) : undefined) ??
                    env.places.get(i.slot.place);
                ownership = parent
                    ? {
                          ...parent,
                          completion: [],
                          retained: ordered([parent.completion, parent.retained]),
                      }
                    : {
                          root: { place: i.slot.place, path: [] },
                          path: pathNames(i.slot.path),
                          version: i.out.id,
                          owner: i.slot.place,
                          completion: [],
                          retained: [],
                      };
                if (parent) {
                    const path = pathNames(i.slot.path);
                    let suffix: readonly FocusPathStep[] | 'unknown' = path;
                    if (parent.mapping) {
                        const field = parent.mapping.fields.find(
                            (f) =>
                                f.view.length <= path.length &&
                                f.view.every((v, n) => v === path[n]),
                        );
                        suffix = field
                            ? [...field.source, ...path.slice(field.view.length)]
                            : 'unknown';
                    }
                    ownership.path =
                        parent.path === 'unknown' || suffix === 'unknown'
                            ? 'unknown'
                            : [...parent.path, ...suffix];
                    delete ownership.mapping;
                }
            } else if (i.op === 'aslens') {
                ownership = {
                    root: { place: i.backing, path: [] },
                    path: [],
                    version: i.out.id,
                    owner: i.out.id,
                    completion: [{ kind: 'user', backing: i.backing, body: i.cleanup }],
                    retained: [],
                };
            } else if (i.op === 'borrow') {
                env.loans.set(i.loan, env.values.get(i.lens) ?? unknown());
            } else if (i.op === 'give') {
                ownership =
                    ('loan' in i.from
                        ? env.loans.get(i.from.loan)
                        : env.places.get(i.from.place)) ?? unknown();
            } else if (i.op === 'bind' && i.pattern.kind === 'bind') {
                const v = env.values.get(i.value);
                if (v) env.places.set(i.pattern.slot.place, v);
            } else if (
                i.op === 'lens-tuple' ||
                i.op === 'lens-construct' ||
                i.op === 'lens-variant'
            ) {
                const children = i.items.map((id) => env.values.get(id) ?? unknown());
                ownership = {
                    ...joinViews(children),
                    path: 'unknown',
                    children,
                    owner: i.out.id,
                    completion: ordered(children.map((c) => c.completion)),
                    retained: ordered(children.map((c) => c.retained)),
                };
            } else if (i.op === 'case-focus') {
                const owner = env.values.get(i.value) ?? unknown();
                focus = i.cases.map((arm) => {
                    const shape = focusShape(arm);
                    const view: ViewOwnership = {
                        ...owner,
                        owner: arm.loan,
                        mapping: shape.read,
                        completion: ordered([
                            [{ kind: 'reconstruct', loan: arm.loan, shape }],
                            owner.completion,
                        ]),
                    };
                    return {
                        ...shape,
                        arm,
                        view,
                        readType: shape.read.type,
                        writeType: shape.write.type,
                        exits: {
                            normal: 'release-once',
                            checkedThrow: 'unwind-once',
                            returnedLens: 'transfer-to-consumer',
                            trap: 'bypass-cleanup',
                            debug: ['fullness', 'restoration'],
                        },
                    };
                });
                const results = focus.map((f) => {
                    const inner = clone(env);
                    inner.places.set(f.arm.place, f.view);
                    inner.loans.set(f.arm.loan, f.view);
                    return walk(f.arm.body, inner);
                });
                ownership = joinViews(results);
                invalidate(env);
            } else if (i.op === 'case' || i.op === 'try') {
                ownership = joinViews(nestedBlocks(i).map((b) => walk(b, clone(env))));
                invalidate(env);
            } else if (i.op === 'loop') {
                // Before the body too: an earlier pass may have written what this one reads.
                invalidate(env);
                walk(i.body, clone(env));
            } else if (i.op === 'scope' || i.op === 'inject') {
                ownership = walk(i.body, env);
            } else if (i.op === 'call' || i.op === 'native') {
                // A returned sublens can carry arbitrary user restoration. Root and
                // completion stay unknown across recursive/indirect calls.
                const callee = i.op === 'call' ? env.types.get(i.callee) : undefined;
                const fn =
                    i.op === 'native'
                        ? i.instance.type
                        : callee?.tag === 'plain'
                          ? callee.value
                          : undefined;
                const argumentsInOrder: Obligations =
                    fn?.tag === 'fn'
                        ? ordered(
                              fn.args
                                  .flatMap((arg, n) =>
                                      arg.tag === 'flow' && arg.lensMode !== 'own'
                                          ? [env.values.get(i.args[n]!)?.completion ?? 'unknown']
                                          : [],
                                  )
                                  .reverse(),
                          )
                        : 'unknown';
                const deferred = i.out.type.tag === 'flow';
                completionEdges = {
                    normal: deferred ? [] : argumentsInOrder,
                    checkedThrow: argumentsInOrder,
                    deferred: deferred ? argumentsInOrder : [],
                    trap: 'bypass-cleanup',
                    debug: ['fullness', 'disposal', 'restoration'],
                };
                invalidate(env);
                if (deferred)
                    ownership = {
                        ...unknown(),
                        completion: ordered(['unknown', argumentsInOrder]),
                    };
            } else if (i.op === 'widen') ownership = env.values.get(i.value);
            if (i.op === 'swap' || i.op === 'move') invalidate(env);
            if (i.op === 'aslens') walk(i.cleanup, clone(env));
            if (ownership && 'out' in i && i.out.type.tag === 'flow')
                env.values.set(i.out.id, ownership);
            facts.set(i, {
                ...(ownership && 'out' in i && i.out.type.tag === 'flow' ? { ownership } : {}),
                ...(focus ? { focus } : {}),
                ...(completionEdges ? { completionEdges } : {}),
            });
        }
        const result = env.values.get(block.result) ?? unknown();
        const isLens =
            block.instructions.some(
                (i) => 'out' in i && i.out.id === block.result && i.out.type.tag === 'flow',
            ) || env.values.has(block.result);
        if (!isLens || !block.cleanup.length) return result;
        const deferred = ordered(
            block.cleanup.map((step): Obligations => {
                if (step.kind === 'release')
                    return env.loans.get(step.loan)?.completion ?? 'unknown';
                if (step.kind === 'end')
                    return env.places.get(step.slot.place)?.completion ?? 'unknown';
                return [{ kind: 'observe', step }];
            }),
        );
        const completion = ordered([result.completion, deferred]);
        const retained =
            Array.isArray(result.retained) && Array.isArray(completion)
                ? result.retained.filter(
                      (o) =>
                          !completion.some(
                              (c) =>
                                  c.kind === 'reconstruct' &&
                                  o.kind === 'reconstruct' &&
                                  c.loan === o.loan,
                          ),
                  )
                : result.retained;
        return { ...result, completion, retained };
    };
    const root = (block: IRBlock, incoming: readonly string[]) => {
        const env: Env = {
            values: new Map(),
            types: new Map(),
            places: new Map(),
            loans: new Map(),
        };
        for (const place of incoming)
            env.places.set(place, {
                root: { place, path: [] },
                path: [],
                version: 'unknown',
                owner: place,
                completion: [{ kind: 'incoming', place }],
                retained: [],
            });
        summaries.push({ root: block, result: walk(block, env), calls: 'unknown' });
    };
    for (const u of body.units) {
        root(u.entry, []);
        for (const fn of u.functions)
            root(fn.body, [
                ...fn.parameters.flatMap((p) => (p.lensPlace ? [p.lensPlace] : [])),
                ...fn.captures.filter((c) => c.lens).map((c) => c.place),
            ]);
    }
    return { instructions: facts, summaries };
}
