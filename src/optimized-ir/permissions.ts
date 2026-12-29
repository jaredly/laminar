import type { SemanticFlow, SemanticType } from '../frontend/elaborated.ts';
import { scalarCopyType } from '../typed-ir/place-semantics.ts';
import { countUses } from './native.ts';
import type { InstructionFacts } from './optimized-ir.ts';
import {
    withoutEffects,
    nestedBlocks,
    type Cleanup,
    type Instruction,
    type IRBlock,
    type IRFunction,
    type SlotRef,
    type TypedProgram,
    type UnwindStep,
} from '../typed-ir/typed-ir.ts';

export type StorageFacts = {
    readonly root: IRBlock;
    readonly releaseTypedPlaces: readonly { place: string; type: SemanticType }[];
    readonly releaseDirectPlaces: readonly string[];
    readonly releaseCells: readonly string[];
    readonly debugCells: readonly string[];
    readonly releaseTerminalMoves: readonly (Instruction & { op: 'move' })[];
};

/** Explicit semantic place operands, excluding binding patterns and output metadata. */
export function instructionSlots(i: Instruction): readonly SlotRef[] {
    switch (i.op) {
        case 'move':
        case 'acquire':
        case 'copy-read':
        case 'borrow-read':
        case 'scalar-read':
            return [i.slot];
        case 'record':
            return i.parts.flatMap((p) =>
                p.kind === 'spread' && 'slot' in p.source ? [p.source.slot] : [],
            );
        case 'aslens':
            return i.holds;
        default:
            return [];
    }
}
const cleanupSlots = (steps: readonly Cleanup[]) =>
    steps.flatMap((s) => ('slot' in s ? [s.slot] : []));

/** Backward may-liveness on structured normal/checked edges. Address taking, incoming
 * restoration, projections and deferred cleanup are global barriers for a root. We
 * deliberately do not attempt alias killing or interprocedural retained-alias proofs. */
function analyzeRoot(
    root: IRBlock,
    factByInstruction: ReadonlyMap<Instruction, InstructionFacts>,
    fn?: IRFunction,
): StorageFacts {
    const instructions: Instruction[] = [];
    const collect = (b: IRBlock) => {
        for (const i of b.instructions) {
            instructions.push(i);
            nestedBlocks(i).forEach(collect);
        }
    };
    collect(root);
    const uses = new Map<string, number>();
    countUses(root, uses);
    const consumers = new Map<string, Instruction>();
    for (const i of instructions) {
        if (i.op === 'swap') consumers.set(i.lens, i);
        if (i.op === 'call') i.args.forEach((arg) => consumers.set(arg, i));
    }
    const safeAcquires = new Set(
        instructions.filter((i) => {
            if (
                i.op !== 'acquire' ||
                i.slot.path.length ||
                i.slot.permit ||
                uses.get(i.out.id) !== 1
            )
                return false;
            const use = consumers.get(i.out.id);
            return (
                use?.op === 'swap' ||
                (use?.op === 'call' &&
                    use.out.type.tag === 'plain' &&
                    factByInstruction.get(use)?.call?.normal === 'empty')
            );
        }),
    );
    const acquired = new Set(
        instructions.flatMap((i) => (i.op === 'acquire' ? [i.slot.place] : [])),
    );
    const typed = new Map<string, SemanticType>();
    for (const i of instructions)
        if (i.op === 'bind' && i.pattern.kind === 'bind' && scalarCopyType(i.pattern.type))
            typed.set(i.pattern.slot.place, i.pattern.type);
    // A typed root never changes type or exposes a partial/projection state. Captured,
    // owned and deferred roots retain the erased representation.
    const reject = new Set(fn?.captures.map((c) => c.place));
    for (const i of instructions) {
        for (const slot of instructionSlots(i)) {
            if (slot.path.length || slot.permit || i.op === 'aslens') reject.add(slot.place);
            if (i.op === 'acquire') {
                const t = typed.get(slot.place),
                    f = i.out.type;
                if (
                    !safeAcquires.has(i) ||
                    f.tag !== 'flow' ||
                    withoutEffects(f.read) !== withoutEffects(t) ||
                    withoutEffects(f.write) !== withoutEffects(t)
                )
                    reject.add(slot.place);
            }
        }
        if (i.op === 'give' && 'place' in i.from) reject.add(i.from.place);
    }
    reject.forEach((p) => typed.delete(p));
    const release = new Set<string>(fn?.captures.map((c) => c.place));
    const debug = new Set(release);
    const barriers = new Set(release);
    /** Each binding, with the innermost loop body that it is in. */
    const bindings = new Map<string, IRBlock | undefined>();
    fn?.parameters.forEach((p) => {
        if (p.lensPlace) barriers.add(p.lensPlace);
        else if (p.pattern.kind === 'bind') bindings.set(p.pattern.slot.place, undefined);
    });
    const observeCleanup = (steps: readonly Cleanup[]) => {
        cleanupSlots(steps).forEach((s) => {
            debug.add(s.place);
            if (steps.some((c) => 'slot' in c && c.slot === s && c.kind === 'end')) {
                release.add(s.place);
                barriers.add(s.place);
            }
        });
        // A release can invoke retained restoration. Its place is not a local
        // SlotRef, so roots with lexical releases stay conservative as a whole.
        if (steps.some((c) => c.kind === 'release')) hasRelease = true;
    };
    let hasRelease = false;
    const moves: (Instruction & { op: 'move' })[] = [];
    // Places a number is copied out of, and those anything else is done with.
    const copiedOut = new Set<string>(),
        otherwiseUsed = new Set<string>();
    const scan = (b: IRBlock, deferred = false, loop?: IRBlock) => {
        observeCleanup(b.cleanup);
        for (const i of b.instructions) {
            if (i.op === 'move') moves.push(i);
            if (i.op === 'bind' && i.pattern.kind === 'bind')
                bindings.set(i.pattern.slot.place, loop);
            for (const s of instructionSlots(i)) {
                release.add(s.place);
                debug.add(s.place);
                if (i.op === 'scalar-read') copiedOut.add(s.place);
                else if (i.op !== 'move') otherwiseUsed.add(s.place);
                if (
                    (i.op !== 'move' &&
                        i.op !== 'copy-read' &&
                        i.op !== 'borrow-read' &&
                        i.op !== 'scalar-read' &&
                        !safeAcquires.has(i)) ||
                    s.path.length ||
                    s.permit ||
                    deferred
                )
                    barriers.add(s.place);
            }
            if (i.op === 'give' && 'place' in i.from) {
                release.add(i.from.place);
                debug.add(i.from.place);
                barriers.add(i.from.place);
            }
            if ('unwind' in i)
                observeCleanup(i.unwind?.filter((s): s is Cleanup => s.kind !== 'discard') ?? []);
            if (i.op === 'case' || i.op === 'case-focus')
                for (const arm of i.cases) {
                    observeCleanup(arm.setup ?? []);
                    observeCleanup(arm.restored ?? []);
                }
            nestedBlocks(i).forEach((n) =>
                scan(n, deferred || i.op === 'aslens', i.op === 'loop' ? n : loop),
            );
        }
    };
    scan(root);
    for (const place of acquired) if (!typed.has(place)) barriers.add(place);
    const terminal: (Instruction & { op: 'move' })[] = [];
    const walk = (b: IRBlock, after: ReadonlySet<string>, loop?: IRBlock): Set<string> => {
        const live = new Set(after);
        // Debug cleanup remains observable; release-only drop/restored observations
        // do not require retaining an empty cell. End/release are barriers above.
        for (const i of [...b.instructions].reverse()) {
            if ('unwind' in i)
                for (const step of i.unwind ?? [])
                    if ('slot' in step && step.kind === 'end') live.add(step.slot.place);
            if (i.op === 'try') {
                const handler = walk(i.handler, live, loop);
                walk(i.body, new Set([...live, ...handler]), loop).forEach((p) => live.add(p));
                handler.forEach((p) => live.add(p));
            } else {
                const branches = nestedBlocks(i).map((n) =>
                    walk(n, new Set(live), i.op === 'loop' ? n : loop),
                );
                branches.forEach((branch) => branch.forEach((p) => live.add(p)));
            }
            if (
                i.op === 'move' &&
                !live.has(i.slot.place) &&
                !barriers.has(i.slot.place) &&
                bindings.has(i.slot.place) &&
                // What is bound outside a loop is there for its next pass.
                bindings.get(i.slot.place) === loop &&
                !hasRelease
            )
                terminal.push(i);
            instructionSlots(i).forEach((s) => live.add(s.place));
        }
        return live;
    };
    walk(root, new Set());
    return {
        root,
        releaseTypedPlaces: [...typed].map(([place, type]) => ({ place, type })),
        releaseDirectPlaces: [...release].filter(
            (p) =>
                !acquired.has(p) &&
                (terminal.some((i) => i.slot.place === p) ||
                    // Nothing changes a place that is only copied out of, so it needs no cell.
                    (copiedOut.has(p) &&
                        !otherwiseUsed.has(p) &&
                        !barriers.has(p) &&
                        bindings.has(p) &&
                        !hasRelease)) &&
                moves.filter((i) => i.slot.place === p).every((i) => terminal.includes(i)),
        ),
        releaseCells: [...release],
        debugCells: [...debug],
        releaseTerminalMoves: terminal,
    };
}

export function analyzeStorage(
    body: TypedProgram,
    facts: readonly InstructionFacts[],
): readonly StorageFacts[] {
    const factByInstruction = new Map(facts.map((f) => [f.instruction, f]));
    return body.units.flatMap((u) => [
        analyzeRoot(u.entry, factByInstruction),
        ...u.functions.map((f) => analyzeRoot(f.body, factByInstruction, f)),
    ]);
}

export type CleanupPermission = {
    readonly step: UnwindStep;
    /** Plain-value disposal/fullness are debug observations. Storage reclamation
     * remains the concrete backend's responsibility, even for these steps. */
    readonly observation: 'discard' | 'fullness' | 'completion';
    readonly release: 'elide-observation' | 'retain';
};
/** These permissions delete observations, never evaluation of their operands, lens
 * ending, user restoration, or concrete storage releases. Debug uses the original list. */
export function cleanupPermissions(
    steps: readonly UnwindStep[],
    types: ReadonlyMap<string, SemanticFlow>,
): readonly CleanupPermission[] {
    return steps.map((step) => {
        const plainDiscard = step.kind === 'discard' && types.get(step.value)?.tag === 'plain';
        const observation =
            step.kind === 'discard'
                ? 'discard'
                : step.kind === 'restored'
                  ? 'fullness'
                  : step.kind === 'drop-place'
                    ? 'discard'
                    : 'completion';
        return {
            step,
            observation,
            release:
                plainDiscard || step.kind === 'drop-place' || step.kind === 'restored'
                    ? 'elide-observation'
                    : 'retain',
        };
    });
}
