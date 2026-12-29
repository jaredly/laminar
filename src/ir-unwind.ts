/**
 * What each throw has to do on its way out (docs/done/exceptions-plan.md). This runs over a unit's
 * finished IR. Code after something that always throws is dropped, so no later stage sees a
 * path that cannot run. Then each throw point is given the steps that leave, newest first,
 * everything the scopes between it and its handler hold: temporaries, loans, places and
 * owned lenses. The IR verifier checks the result against its own account of the same code.
 */
import type {
    Cleanup,
    IRBlock,
    IRFunction,
    IRPattern,
    Instruction,
    SlotRef,
    UnwindStep,
    ValueId,
} from './typed-ir/typed-ir.ts';
import { nestedBlocks, subpatterns } from './typed-ir/typed-ir.ts';
import type { SemanticFlow } from './frontend/elaborated.ts';

/** Whether control never gets past `i`. */
export function diverges(i: Instruction): boolean {
    switch (i.op) {
        case 'throw':
        case 'trap':
            return true;
        case 'loop':
            // A list may have no element to run it for.
            return !i.each && !!i.body.diverges;
        case 'scope':
        case 'inject':
            return !!i.body.diverges;
        case 'case':
        case 'case-focus':
            return i.cases.every((c) => c.body.diverges);
        case 'try':
            return !!i.body.diverges && !!i.handler.diverges;
        default:
            return false;
    }
}

export function pruneDeadCode(block: IRBlock): void {
    for (let at = 0; at < block.instructions.length; at++) {
        const i = block.instructions[at]!;
        nestedBlocks(i).forEach(pruneDeadCode);
        if (i.op === 'case' || i.op === 'case-focus')
            for (const arm of i.cases)
                if (arm.body.diverges) {
                    delete arm.setup;
                    delete arm.restored;
                }
        if (diverges(i) && 'out' in i) {
            block.instructions.length = at + 1;
            block.result = i.out.id;
            block.cleanup = [];
            block.diverges = true;
        }
    }
}

/**
 * For a later pass that gives a block a place of its own, alive from instruction `from` on:
 * every throw there that leaves the block has to drop it too.
 */
export function alsoDropping(block: IRBlock, drops: readonly Cleanup[], from = 0): IRBlock {
    if (!drops.length) return block;
    const extend = (b: IRBlock, start: number): IRBlock => ({
        ...b,
        instructions: b.instructions.map((i, at) => (at < start ? i : change(i))),
    });
    const change = (i: Instruction): Instruction => {
        switch (i.op) {
            case 'throw':
                return { ...i, unwind: [...i.unwind, ...drops] };
            case 'call':
            case 'native':
                return i.unwind ? { ...i, unwind: [...i.unwind, ...drops] } : i;
            case 'scope':
            case 'loop':
            case 'inject':
                return { ...i, body: extend(i.body, 0) };
            case 'case':
                return { ...i, cases: i.cases.map((c) => ({ ...c, body: extend(c.body, 0) })) };
            case 'case-focus':
                return { ...i, cases: i.cases.map((c) => ({ ...c, body: extend(c.body, 0) })) };
            // What its body throws stops at its handler, which may throw further.
            case 'try':
                return { ...i, handler: extend(i.handler, 0) };
            default:
                return i;
        }
    };
    return extend(block, from);
}

/** The values an instruction consumes. */
function operands(i: Instruction): ValueId[] {
    switch (i.op) {
        case 'string':
            return i.parts.map((p) => p.value);
        case 'tuple':
        case 'construct':
        case 'variant':
        case 'lens-tuple':
        case 'lens-variant':
        case 'lens-construct':
            return i.items;
        case 'record':
            return i.parts.flatMap((p) =>
                p.kind === 'field'
                    ? p.value
                        ? [p.value]
                        : []
                    : 'value' in p.source
                      ? [p.source.value]
                      : [],
            );
        case 'inject':
        case 'supply':
        case 'widen':
        case 'bind':
        case 'case':
        case 'case-focus':
        case 'throw':
            return [i.value];
        case 'aslens':
            return [i.initial];
        case 'swap':
            return [i.lens, i.value];
        case 'borrow':
            return [i.lens];
        case 'call':
            return [i.callee, ...i.args];
        case 'native':
            return i.args;
        case 'closure':
            return i.captures.map((c) => c.value);
        case 'loop':
            return i.each ? [i.each.list] : [];
        default:
            return [];
    }
}

const places = (p: IRPattern): string[] =>
    p.kind === 'bind'
        ? [p.slot.place]
        : p.kind === 'others'
          ? places(p.inner)
          : p.kind === 'tuple' || p.kind === 'constructor' || p.kind === 'variant'
            ? p.items.flatMap(places)
            : p.kind === 'record'
              ? subpatterns(p).flatMap(places)
              : [];

/** Something a scope holds, which leaving it has to deal with. */
type Owed =
    | { kind: 'value'; id: ValueId }
    | { kind: 'loan'; loan: string }
    | { kind: 'place'; place: string }
    | { kind: 'held'; place: string };
const keyOf = (o: Owed): string =>
    o.kind === 'value' ? `v:${o.id}` : o.kind === 'loan' ? `l:${o.loan}` : `p:${o.place}`;
const step = (o: Owed): UnwindStep => {
    const slot = (place: string): SlotRef => ({ place, path: [] });
    return o.kind === 'value'
        ? { kind: 'discard', value: o.id }
        : o.kind === 'loan'
          ? { kind: 'release', loan: o.loan }
          : o.kind === 'held'
            ? { kind: 'end', slot: slot(o.place) }
            : { kind: 'drop-place', slot: slot(o.place) };
};
/** The lens a cleanup ends, as something owed. */
const ended = (c: Cleanup): string | undefined =>
    c.kind === 'release' ? `l:${c.loan}` : c.kind === 'end' ? `p:${c.slot.place}` : undefined;
/** The lens a `give` moves away, as something owed. */
const given = (i: Instruction & { op: 'give' }): string =>
    'loan' in i.from ? `l:${i.from.loan}` : `p:${i.from.place}`;

type Handler = {
    /**
     * What was owed outside, which stays. By identity, since the body may give some of it
     * away.
     */
    outer: ReadonlySet<string>;
    /** Lenses from outside that the `try` body gives away on some path. */
    moved: ReadonlySet<string>;
    /** What the `catch` expects to find emptied outside. */
    drops: Cleanup[];
};

export function insertUnwind(
    entry: IRBlock,
    functions: IRFunction[],
    types: ReadonlyMap<ValueId, SemanticFlow>,
    /** For each `try`, by its output, what its `catch` expects to find emptied. */
    catches: ReadonlyMap<ValueId, Cleanup[]>,
): void {
    const throwing = (callee: ValueId): boolean => {
        const t = types.get(callee);
        return t?.tag === 'plain' && t.value.tag === 'fn' && !!t.value.throws;
    };
    const unwinding = (owed: Owed[], handler: Handler): UnwindStep[] => {
        const outside = owed.filter((o) => handler.outer.has(keyOf(o)));
        return [
            ...owed
                .filter((o) => !handler.outer.has(keyOf(o)))
                .reverse()
                .map(step),
            // A lens the body would have given away is ended here instead.
            ...outside
                .filter((o) => o.kind !== 'value' && handler.moved.has(keyOf(o)))
                .reverse()
                .map(step),
            ...handler.drops,
        ];
    };
    /** The places of the function being walked. */
    let local = new Set<string>();
    const placesOf = (body: IRBlock, bound: readonly string[]): Set<string> => {
        const found = new Set(bound);
        const find = (b: IRBlock): void =>
            b.instructions.forEach((i) => {
                if (i.op === 'bind') places(i.pattern).forEach((p) => found.add(p));
                if (i.op === 'case')
                    i.cases.forEach((c) => places(c.pattern).forEach((p) => found.add(p)));
                if (i.op === 'aslens') found.add(i.backing);
                nestedBlocks(i).forEach(find);
            });
        find(body);
        return found;
    };
    /** Walk a block, changing `owed` only by what the block takes from outside it. */
    const walk = (block: IRBlock, owed: Owed[], handler: Handler, first: Owed[] = []): void => {
        const mine = [...owed, ...first];
        const taken = new Set<string>();
        const consume = (key: string): void => {
            const at = mine.findIndex((o) => keyOf(o) === key);
            if (at >= 0) mine.splice(at, 1);
            taken.add(key);
        };
        const nested = (inner: IRBlock, to: Handler, bound: Owed[] = []): Set<string> => {
            const copy = [...mine];
            walk(inner, copy, to, bound);
            const left = new Set(copy.map(keyOf));
            return new Set(mine.map(keyOf).filter((key) => !left.has(key)));
        };
        for (const i of block.instructions) {
            if (i.op === 'bind') {
                consume(`v:${i.value}`);
                for (const place of new Set(places(i.pattern))) mine.push({ kind: 'place', place });
                continue;
            }
            if (i.op === 'borrow') {
                consume(`v:${i.lens}`);
                mine.push({ kind: 'loan', loan: i.loan });
                continue;
            }
            operands(i).forEach((id) => consume(`v:${id}`));
            if (i.op === 'give') consume(given(i));
            if (i.op === 'throw') i.unwind = unwinding(mine, handler);
            else if (i.op === 'call') {
                if (throwing(i.callee)) i.unwind = unwinding(mine, handler);
            } else if (i.op === 'native') {
                const t = i.instance.type;
                if (t.tag === 'fn' && t.throws) i.unwind = unwinding(mine, handler);
            } else if (i.op === 'aslens') {
                // A cleanup can handle errors locally even though no error may escape it.
                // It executes later, with its own backing and exception boundaries; walking
                // it as part of the producer's live stack would drop unrelated caller data.
                const surrounding = local;
                local = placesOf(i.cleanup, [i.backing]);
                walk(i.cleanup, [], { outer: new Set(), moved: new Set(), drops: [] }, [
                    { kind: 'place', place: i.backing },
                ]);
                local = surrounding;
            } else if (i.op === 'scope' || i.op === 'inject')
                nested(i.body, handler).forEach(consume);
            else if (i.op === 'loop')
                nested(i.body, handler, i.each ? [{ kind: 'value', id: i.each.element.id }] : []);
            else if (i.op === 'case') {
                const gone = i.cases.map((c) =>
                    nested(
                        c.body,
                        handler,
                        [...new Set(places(c.pattern))].map((place) => ({
                            kind: 'place',
                            place,
                        })),
                    ),
                );
                // What only a path that throws gave away, the others still hold.
                const reaching = gone.filter((_, n) => !i.cases[n]!.body.diverges);
                (reaching.length ? reaching : gone).forEach((keys) => keys.forEach(consume));
            } else if (i.op === 'case-focus') {
                // Each arm holds the loan on its view until it releases it.
                const gone = i.cases.map((c) =>
                    nested(c.body, handler, [{ kind: 'loan', loan: c.loan }]),
                );
                const reaching = gone.filter((_, n) => !i.cases[n]!.body.diverges);
                (reaching.length ? reaching : gone).forEach((keys) => keys.forEach(consume));
            } else if (i.op === 'try') {
                const moved = new Set<string>();
                const find = (b: IRBlock): void => {
                    b.instructions.forEach((v) => {
                        if (v.op === 'give') moved.add(given(v));
                        nestedBlocks(v).forEach(find);
                    });
                    for (const action of b.cleanup) {
                        const key = ended(action);
                        if (key) moved.add(key);
                    }
                };
                find(i.body);
                const inside: Handler = {
                    outer: new Set(mine.map(keyOf)),
                    moved,
                    // The checker lists every place in view, and those of an enclosing
                    // function are not this one's to drop.
                    drops: (catches.get(i.out.id) ?? []).filter(
                        (d) => d.kind === 'release' || local.has(d.slot.place),
                    ),
                };
                const left = nested(i.body, inside);
                // Every way into the handler has moved or ended what the body moves.
                const held = mine.filter((o) => o.kind !== 'value' && moved.has(keyOf(o)));
                const kept = [...mine];
                for (const o of held) mine.splice(mine.indexOf(o), 1);
                const handled = nested(i.handler, handler, [{ kind: 'value', id: i.caught.id }]);
                mine.splice(0, mine.length, ...kept);
                const reaching = [
                    ...(i.body.diverges ? [] : [left]),
                    ...(i.handler.diverges ? [] : [new Set([...handled, ...held.map(keyOf)])]),
                ];
                (reaching.length ? reaching : [left, handled]).forEach((keys) =>
                    keys.forEach(consume),
                );
            }
            // A cleanup throws nothing, so there is nothing to work out inside one.
            if ('out' in i) mine.push({ kind: 'value', id: i.out.id });
        }
        // A branch edge ends a lens that another path moves.
        for (const action of block.cleanup) {
            const key = ended(action);
            if (key) consume(key);
        }
        // What the block took from outside is gone for its surroundings too.
        for (let at = owed.length - 1; at >= 0; at--)
            if (taken.has(keyOf(owed[at]!))) owed.splice(at, 1);
    };
    const nowhere: Handler = { outer: new Set(), moved: new Set(), drops: [] };
    local = placesOf(entry, []);
    walk(entry, [], nowhere);
    for (const f of functions) {
        const owed: Owed[] = f.captures.map((c) =>
            c.lens ? { kind: 'held', place: c.place } : { kind: 'place', place: c.place },
        );
        f.parameters.forEach((p, n) => {
            const argument = f.type.args[n]!;
            if (!p.lensPlace)
                for (const place of new Set(places(p.pattern))) owed.push({ kind: 'place', place });
            else if (argument.tag === 'flow' && argument.lensMode === 'own')
                owed.push({ kind: 'held', place: p.lensPlace });
        });
        local = placesOf(f.body, [
            ...f.captures.map((c) => c.place),
            ...f.parameters.flatMap((p) => [
                ...places(p.pattern),
                ...(p.lensPlace ? [p.lensPlace] : []),
            ]),
        ]);
        walk(f.body, owed, nowhere);
    }
}
