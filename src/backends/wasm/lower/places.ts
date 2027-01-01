import {
    concreteBlocks,
    type ConcreteBlock,
    type ConcreteCode,
    type ConcreteInstruction,
} from '@/src/concrete-ir/concrete-ir.ts';
import { armPatterns, type IRPattern, type SlotRef } from '@/src/typed-ir/typed-ir.ts';
import { children, layout, scalarKind, variantLayout, type WasmLowering } from './module.ts';

type CleanupStep = ConcreteBlock['cleanup'][number] | { kind: 'discard'; value: string };

type PlaceInfo = {
    bound: boolean;
    ok: boolean;
    layouts: Set<string>;
};

/**
 * Finds the bound places that can live in typed Wasm locals instead of a place cell and lens.
 *
 * Only a place bound to one fixed scalar layout, never addressed (`acquire`/`borrow`), moved,
 * swapped or given away, and never referenced by a deferred restoration cleanup qualifies. With
 * `writes`, a place may also be moved out of, and written by the swap of an acquire listed there.
 * Reads and non-deferred drops of a scalar are allowed: reading a scalar local needs no typed
 * load, and a scalar's logical disposer is a no-op.
 */
export function eligibleScalarPlaces(
    low: WasmLowering,
    code: ConcreteCode,
    writes?: ReadonlyMap<string, string>,
    readOnlyAcquires?: ReadonlySet<string>,
): Map<string, string> {
    const valueLayouts = new Map<string, string>(),
        flowValues = new Set<string>();

    const collectBlock = (block: ConcreteBlock): void => {
        for (const i of block.instructions) {
            const one = i as ConcreteInstruction & {
                out?: { id: string; layout?: string; type?: { tag: string } };
            };
            if (one.out?.layout) valueLayouts.set(one.out.id, one.out.layout);
            if (one.out?.type?.tag === 'flow') flowValues.add(one.out.id);
            if (i.op === 'try') valueLayouts.set(i.caught.id, i.caught.layout);
            for (const nested of concreteBlocks(i)) collectBlock(nested);
        }
    };
    collectBlock(code.body);

    const places = new Map<string, PlaceInfo>();
    const info = (place: string): PlaceInfo => {
        let found = places.get(place);
        if (!found) places.set(place, (found = { bound: false, ok: true, layouts: new Set() }));
        return found;
    };
    const bindPlace = (place: string, layoutId: string, deferred: boolean): void => {
        const found = info(place);
        found.bound = true;
        found.layouts.add(layoutId);
        if (deferred) found.ok = false;
    };
    const reject = (place: string): void => {
        info(place).ok = false;
    };
    const rejectPattern = (pattern: IRPattern): void => {
        switch (pattern.kind) {
            case 'bind':
                reject(pattern.slot.place);
                break;
            case 'tuple':
                pattern.items.forEach(rejectPattern);
                break;
            case 'constructor':
            case 'variant':
                pattern.items.forEach(rejectPattern);
                break;
            case 'others':
                rejectPattern(pattern.inner);
                break;
            case 'record':
                pattern.fields.forEach((field) => rejectPattern(field.pattern));
                if (pattern.rest) rejectPattern(pattern.rest);
                break;
            default:
                break;
        }
    };
    const bindPattern = (pattern: IRPattern, layoutId: string, deferred: boolean): void => {
        switch (pattern.kind) {
            case 'bind':
                if (pattern.slot.path.length || pattern.slot.permit || deferred) {
                    reject(pattern.slot.place);
                    return;
                }
                bindPlace(pattern.slot.place, layoutId, deferred);
                break;
            case 'tuple':
                children(low, layoutId).forEach((child, n) => {
                    if (pattern.items[n]) bindPattern(pattern.items[n]!, child, deferred);
                    else rejectPattern(pattern.items[n]!);
                });
                break;
            case 'constructor':
            case 'variant': {
                const variantId = variantLayout(low, layoutId, pattern.name);
                if (pattern.items.length === 1) bindPattern(pattern.items[0]!, variantId, deferred);
                else
                    children(low, variantId).forEach((child, n) => {
                        if (pattern.items[n]) bindPattern(pattern.items[n]!, child, deferred);
                    });
                break;
            }
            case 'others':
                bindPattern(pattern.inner, layoutId, deferred);
                break;
            case 'literal':
            case 'drop':
                break;
            case 'record':
                rejectPattern(pattern);
                break;
            default:
                rejectPattern(pattern);
                break;
        }
    };
    const allowRead = (slot: SlotRef, deferred: boolean): void => {
        if (slot.path.length || slot.permit || deferred) reject(slot.place);
    };
    const walkCleanup = (steps: readonly CleanupStep[], deferred: boolean): void => {
        for (const step of steps) {
            if (step.kind === 'drop-place') {
                if (deferred || step.slot.path.length || step.slot.permit) reject(step.slot.place);
            } else if (step.kind === 'end' || step.kind === 'restored') {
                reject(step.slot.place);
            } else if (step.kind === 'discard') {
                // A discarded value is a value id, not a place.
            }
        }
    };
    const walkBlock = (block: ConcreteBlock, deferred: boolean): void => {
        for (const i of block.instructions) walkInstruction(i, deferred);
        const cleanupDeferred =
            deferred || (flowValues.has(block.result) && block.cleanup.length > 0);
        walkCleanup(block.cleanup, cleanupDeferred);
    };
    const walkInstruction = (i: ConcreteInstruction, deferred: boolean): void => {
        switch (i.op) {
            case 'bind': {
                const valueLayout = valueLayouts.get(i.value);
                if (valueLayout) bindPattern(i.pattern, valueLayout, deferred);
                else rejectPattern(i.pattern);
                break;
            }
            case 'borrow': {
                const loan = low.loans.get(i.loan);
                if (loan) {
                    reject(loan.place);
                    for (const owner of loan.owners ?? []) reject(owner.place);
                }
                break;
            }
            case 'move':
                if (writes && !i.slot.path.length && !i.slot.permit && !deferred)
                    info(i.slot.place).layouts.add(i.out.layout);
                else reject(i.slot.place);
                break;
            case 'acquire': {
                if (readOnlyAcquires?.has(i.out.id)) break;
                const written = writes?.get(i.out.id);
                if (written) info(i.slot.place).layouts.add(written);
                else reject(i.slot.place);
                break;
            }
            case 'scalar-read':
            case 'copy-read':
            case 'borrow-read':
                allowRead(i.slot, deferred);
                break;
            case 'give':
                if ('place' in i.from) reject(i.from.place);
                break;
            case 'aslens': {
                reject(i.backing);
                const holds = (i as { holds?: { place: string }[] }).holds ?? [];
                for (const hold of holds) reject(hold.place);
                // The cleanup block is lowered inside the deferred restoration callback.
                walkBlock(i.cleanup, true);
                break;
            }
            case 'loop':
            case 'scope':
                walkBlock(i.body, deferred);
                break;
            case 'try':
                walkBlock(i.body, deferred);
                walkBlock(i.handler, deferred);
                break;
            case 'case': {
                const subjectLayout = valueLayouts.get(i.value);
                for (const arm of i.cases) {
                    if (subjectLayout)
                        for (const p of armPatterns(arm.pattern))
                            bindPattern(p, subjectLayout, deferred);
                    walkCleanup(arm.setup ?? [], deferred);
                    walkBlock(arm.body, deferred);
                    walkCleanup(arm.restored ?? [], deferred);
                }
                break;
            }
            case 'case-focus': {
                for (const arm of i.cases) {
                    const place = (arm as { place?: string }).place;
                    if (place) reject(place);
                    const loan = low.loans.get((arm as { loan?: string }).loan ?? '');
                    if (loan) reject(loan.place);
                    walkCleanup(arm.setup ?? [], deferred);
                    walkBlock(arm.body, deferred);
                    walkCleanup(arm.restored ?? [], deferred);
                }
                break;
            }
            default:
                break;
        }
        const unwind = (i as { unwind?: readonly CleanupStep[] }).unwind;
        if (unwind) walkCleanup(unwind, deferred);
    };

    code.parameters.forEach((parameter) => {
        if (parameter.lensPlace) reject(parameter.lensPlace);
        else bindPattern(parameter.pattern, parameter.layout, false);
    });
    code.captures.forEach((capture) => {
        if (layout(low, capture.layout).origin.kind === 'lens') reject(capture.place);
        else bindPlace(capture.place, capture.layout, false);
    });
    walkBlock(code.body, false);

    const eligible = new Map<string, string>();
    for (const [place, found] of places) {
        if (!found.ok || !found.bound || found.layouts.size !== 1) continue;
        const layoutId = [...found.layouts][0]!;
        if (!scalarKind(low, layoutId)) continue;
        eligible.set(place, layoutId);
    }
    return eligible;
}
