import {
    nestedBlocks,
    type Cleanup,
    type Instruction,
    type IRBlock,
    type IRFunction,
    type SlotRef,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';

export type StorageFacts = {
    readonly root: IRBlock;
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
function analyzeRoot(root: IRBlock, fn?: IRFunction): StorageFacts {
    const release = new Set<string>(fn?.captures.map((c) => c.place));
    const debug = new Set(release);
    const barriers = new Set(release);
    const bindings = new Set<string>();
    fn?.parameters.forEach((p) => {
        if (p.lensPlace) barriers.add(p.lensPlace);
        else if (p.pattern.kind === 'bind') bindings.add(p.pattern.slot.place);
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
    const scan = (b: IRBlock, deferred = false) => {
        observeCleanup(b.cleanup);
        for (const i of b.instructions) {
            if (i.op === 'move') moves.push(i);
            if (i.op === 'bind' && i.pattern.kind === 'bind') bindings.add(i.pattern.slot.place);
            for (const s of instructionSlots(i)) {
                release.add(s.place);
                debug.add(s.place);
                if (
                    (i.op !== 'move' && i.op !== 'scalar-read') ||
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
            nestedBlocks(i).forEach((n) => scan(n, deferred || i.op === 'aslens'));
        }
    };
    scan(root);
    const terminal: (Instruction & { op: 'move' })[] = [];
    const walk = (b: IRBlock, after: ReadonlySet<string>): Set<string> => {
        const live = new Set(after);
        // Debug cleanup remains observable; release-only drop/restored observations
        // do not require retaining an empty cell. End/release are barriers above.
        for (const i of [...b.instructions].reverse()) {
            if ('unwind' in i)
                for (const step of i.unwind ?? [])
                    if ('slot' in step && step.kind === 'end') live.add(step.slot.place);
            if (i.op === 'try') {
                const handler = walk(i.handler, live);
                walk(i.body, new Set([...live, ...handler])).forEach((p) => live.add(p));
                handler.forEach((p) => live.add(p));
            } else {
                const branches = nestedBlocks(i).map((n) => walk(n, new Set(live)));
                branches.forEach((branch) => branch.forEach((p) => live.add(p)));
            }
            if (
                i.op === 'move' &&
                !live.has(i.slot.place) &&
                !barriers.has(i.slot.place) &&
                bindings.has(i.slot.place) &&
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
        releaseDirectPlaces: [...release].filter(
            (p) =>
                terminal.some((i) => i.slot.place === p) &&
                moves.filter((i) => i.slot.place === p).every((i) => terminal.includes(i)),
        ),
        releaseCells: [...release],
        debugCells: [...debug],
        releaseTerminalMoves: terminal,
    };
}

export function analyzeStorage(body: TypedProgram): readonly StorageFacts[] {
    return body.units.flatMap((u) => [
        analyzeRoot(u.entry),
        ...u.functions.map((f) => analyzeRoot(f.body, f)),
    ]);
}
