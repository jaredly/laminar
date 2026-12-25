import { isNative, withoutNativePrefix } from '@/src/definition-names.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import {
    nestedBlocks,
    type IRBlock,
    type IRFunction,
    type IRUnit,
    type Instance,
    type Instruction,
} from '@/src/typed-ir/typed-ir.ts';
import type { TsModule } from './module.ts';

/**
 * What the end of a lens means to the function that holds it.
 * - `none`: a plain pointer, which has nothing to finish. Finishing it would do no harm.
 * - `lent`: someone else's lens, passed on as it is, which only they may finish. The checker keeps one
 *   from an `own ~` parameter and from a closure, so only a result or an aggregate can pass it to
 *   someone who would.
 * - `ends`: whoever holds it has to finish it, because that may run code.
 */
export type LensEnding = 'none' | 'lent' | 'ends';

export type LensEndings = {
    /** By value and loan. */
    readonly of: ReadonlyMap<string, LensEnding>;
    /** The lenses that each aggregate lens is made of. */
    readonly parts: ReadonlyMap<string, readonly string[]>;
};

/** The natives whose lens is a pointer into what their argument lends. */
const pointing = new Set(['[]', 'fst', 'snd']);

/** The type of what a call or a native calls. */
export function signatureOf(
    i: Extract<Instruction, { op: 'call' | 'native' }>,
    values: ReadonlyMap<string, SemanticFlow>,
) {
    const t = i.op === 'native' ? undefined : values.get(i.callee);
    const type = i.op === 'native' ? i.instance.type : t?.tag === 'plain' ? t.value : undefined;
    return type?.tag === 'fn' ? type : undefined;
}

/**
 * Decides, for each lens in `fn`, who finishes it. This is static, so that a reborrow can be the same
 * object as what it borrows, and nothing records at run time that it is one.
 */
export function lensEndings(
    m: TsModule,
    unit: IRUnit,
    fn: IRFunction,
    values: ReadonlyMap<string, SemanticFlow>,
    instances: ReadonlyMap<string, Instance>,
    functionalPlaces: ReadonlySet<string>,
): LensEndings {
    const of = new Map<string, LensEnding>();
    const parts = new Map<string, readonly string[]>();
    /** The places that hold a lens which is not known to be a plain pointer. */
    const holders = new Set([
        ...fn.parameters.flatMap((p) => (p.lensPlace ? [p.lensPlace] : [])),
        ...fn.captures.flatMap((c) => (c.lens ? [c.place] : [])),
    ]);
    const visit = (block: IRBlock): void => block.instructions.forEach(step);
    const step = (i: Instruction): void => {
        if (i.op === 'case-focus')
            for (const c of i.cases) {
                of.set(c.loan, 'ends');
                if (!functionalPlaces.has(c.place)) holders.add(c.place);
            }
        nestedBlocks(i).forEach(visit);
        if (i.op === 'borrow') {
            const ending = of.get(i.lens) ?? 'ends';
            of.set(i.loan, ending);
            const loan = unit.loans.find((l) => l.id === i.loan)!;
            if (loan.owners && ending !== 'none') holders.add(loan.place);
        } else if (i.op !== 'bind' && i.out.type.tag === 'flow') of.set(i.out.id, ending(i));
    };
    const ending = (i: Exclude<Instruction, { op: 'bind' | 'borrow' }>): LensEnding => {
        switch (i.op) {
            case 'acquire':
                return !i.slot.path.length && holders.has(i.slot.place) ? 'lent' : 'none';
            case 'lens-tuple':
            case 'lens-construct':
            case 'lens-variant': {
                parts.set(i.out.id, i.items);
                const each = i.items.map((id) => of.get(id) ?? 'ends');
                return each.includes('ends') ? 'ends' : each.includes('lent') ? 'lent' : 'none';
            }
            case 'give':
                return 'loan' in i.from ? (of.get(i.from.loan) ?? 'ends') : 'ends';
            case 'widen':
                return of.get(i.value) ?? 'ends';
            case 'native':
            case 'call': {
                const instance = i.op === 'native' ? i.instance : instances.get(i.callee);
                if (!instance || m.options.debug) return 'ends';
                const callee = runtimeDefinition(m.program, instance.definition);
                const points = isNative(callee) && pointing.has(withoutNativePrefix(callee));
                return points && !endingArguments(i, signatureOf(i, values), of).length
                    ? 'none'
                    : 'ends';
            }
            default:
                return 'ends';
        }
    };
    visit(fn.body);
    return { of, parts };
}

/** The positions of the borrowed arguments of a call that the caller has to finish after it. */
export function endingArguments(
    i: Extract<Instruction, { op: 'call' | 'native' }>,
    signature: ReturnType<typeof signatureOf>,
    endings: LensEndings['of'],
): number[] {
    return i.args.flatMap((a, k) => {
        const t = signature?.args[k];
        return t?.tag === 'flow' && t.lensMode !== 'own' && (endings.get(a) ?? 'ends') === 'ends'
            ? [k]
            : [];
    });
}
