/**
 * What each throw has to do on its way out (docs/exceptions-plan.md). This runs over a unit's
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
} from './typed-ir.ts';
import { nestedBlocks, subpatterns } from './typed-ir.ts';
import type { SemanticFlow } from './elaborated.ts';

/** Whether control never gets past `i`. */
export function diverges(i: Instruction): boolean {
    switch (i.op) {
        case 'throw':
            return true;
        case 'scope':
        case 'inject':
            return !!i.body.diverges;
        case 'case':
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
        if (i.op === 'case')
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
        case 'closure':
            return i.captures.map((c) => c.value);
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
/** The lens a `give` moves away, as something owed. */
const given = (i: Instruction & { op: 'give' }): string =>
    'loan' in i.from ? `l:${i.from.loan}` : `p:${i.from.place}`;

type Handler = {
    /** How much of what is owed lies outside, and stays. */
    depth: number;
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
        const outside = owed.slice(0, handler.depth);
        return [
            ...owed.slice(handler.depth).reverse().map(step),
            // A lens the body would have given away is ended here instead.
            ...outside
                .filter((o) => o.kind !== 'value' && handler.moved.has(keyOf(o)))
                .reverse()
                .map(step),
            ...handler.drops,
        ];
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
                for (const place of new Set(places(i.pattern)))
                    mine.push({ kind: 'place', place });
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
                if (!i.detached && throwing(i.callee)) i.unwind = unwinding(mine, handler);
            } else if (i.op === 'scope' || i.op === 'inject')
                nested(i.body, handler).forEach(consume);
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
                gone.forEach((keys) => keys.forEach(consume));
            } else if (i.op === 'try') {
                const moved = new Set<string>();
                const find = (b: IRBlock): void =>
                    b.instructions.forEach((v) => {
                        if (v.op === 'give') moved.add(given(v));
                        nestedBlocks(v).forEach(find);
                    });
                find(i.body);
                const inside: Handler = {
                    depth: mine.length,
                    moved,
                    drops: catches.get(i.out.id) ?? [],
                };
                const gone = [
                    nested(i.body, inside),
                    nested(i.handler, handler, [{ kind: 'value', id: i.caught.id }]),
                ];
                gone.forEach((keys) => keys.forEach(consume));
            }
            // A cleanup throws nothing, so there is nothing to work out inside one.
            if ('out' in i) mine.push({ kind: 'value', id: i.out.id });
        }
        // What the block took from outside is gone for its surroundings too.
        for (let at = owed.length - 1; at >= 0; at--)
            if (taken.has(keyOf(owed[at]!))) owed.splice(at, 1);
    };
    const nowhere: Handler = { depth: 0, moved: new Set(), drops: [] };
    walk(entry, [], nowhere);
    for (const f of functions) {
        const owed: Owed[] = f.captures.map((c) =>
            c.lens ? { kind: 'held', place: c.place } : { kind: 'place', place: c.place },
        );
        f.parameters.forEach((p, n) => {
            const argument = f.type.args[n]!;
            if (!p.lensPlace)
                for (const place of new Set(places(p.pattern)))
                    owed.push({ kind: 'place', place });
            else if (argument.tag === 'flow' && argument.owned)
                owed.push({ kind: 'held', place: p.lensPlace });
        });
        walk(f.body, owed, nowhere);
    }
}
