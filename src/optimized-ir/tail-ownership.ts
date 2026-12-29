import type { SemanticType } from '../frontend/elaborated.ts';
import { borrowedArguments, copiesFreely } from '../typed-ir/place-semantics.ts';
import {
    armPatterns,
    definedFunction,
    nestedBlocks,
    specializeScheme,
    type Cleanup,
    type Instruction,
    type IRBlock,
    type IRFunction,
    type IRArmPattern,
    type IRPattern,
    type IRUnit,
    type TypedProgram,
    type ValueId,
} from '../typed-ir/typed-ir.ts';
import { nativeDefinition } from '../definition-names.ts';
import { readPlaces } from './last-use.ts';
import { instructionSlots } from './permissions.ts';

type Call = Extract<Instruction, { op: 'call' }>;
type Match = Extract<Instruction, { op: 'case' }>;

/** What a function does last in some path: call itself. `path` has the blocks around it, outermost first. */
type TailCall = { call: Call; path: { block: IRBlock; match?: Match; arm?: IRArmPattern }[] };

const typedPlaces = (p: IRPattern): { place: string; type: SemanticType }[] =>
    p.kind === 'bind'
        ? [{ place: p.slot.place, type: p.type }]
        : 'items' in p
          ? p.items.flatMap(typedPlaces)
          : [];

/** What the arm of a match binds. Its patterns all bind the same places. */
const armPlaces = (p: IRArmPattern) => typedPlaces(armPatterns(p)[0]!);

const isUnit = (type: SemanticType): boolean => type.tag === 'tuple' && !type.items.length;

/**
 * A function that a backend turns into a loop has to have nothing left to do after it calls itself
 * (`src/backend/imperative/tail-calls.ts`). In these functions, what is left is only the end of
 * values that the call does not use, which this puts ahead of it.
 *
 * - A shared parameter that some last call is given a new value for becomes the function's own
 *   (`IRFunction.handed`), as its caller would have to drop that value afterwards.
 * - What the function owns there, and does not lend to the call, it drops before the call. That is
 *   written as a last read whose value is dropped, which `moveLastUses` makes a move.
 *
 * Like `handParameters`, which comes before it, it chooses only who holds a reference. It answers
 * which matches have to take their value apart, as that does.
 */
export function freeBeforeTailCalls(
    program: TypedProgram,
    functions: ReadonlySet<string>,
): ReadonlySet<Instruction> {
    const apart = new Set<Instruction>();
    const changed = new Map<string, number[]>();
    for (const unit of program.units) {
        const f = functions.has(unit.id) ? definedFunction(unit) : undefined;
        if (!f || f.type.result.tag !== 'plain') continue;
        const before = f.handed?.length ?? 0;
        freeIn(program, unit, f).forEach((match) => apart.add(match));
        if ((f.handed?.length ?? 0) !== before) changed.set(unit.definition!, f.handed!);
    }
    if (!changed.size) return apart;
    for (const unit of program.units)
        for (const root of [unit.entry, ...unit.functions.map((f) => f.body)]) {
            const globals = new Map<ValueId, string>();
            const visit = (b: IRBlock): void =>
                b.instructions.forEach((i) => {
                    if (i.op === 'global') globals.set(i.out.id, i.instance.definition);
                    const handed = i.op === 'call' && changed.get(globals.get(i.callee) ?? '');
                    if (i.op === 'call' && handed) i.handed = [...handed];
                    nestedBlocks(i).forEach(visit);
                });
            visit(root);
        }
    return apart;
}

function freeIn(program: TypedProgram, unit: IRUnit, f: IRFunction): Match[] {
    const made = new Map<ValueId, Instruction>();
    const binders = new Map<string, number | Extract<Instruction, { op: 'bind' | 'case' }>>();
    f.parameters.forEach(({ pattern }, n) =>
        typedPlaces(pattern).forEach(({ place }) => binders.set(place, n)),
    );
    const index = (b: IRBlock): void =>
        b.instructions.forEach((i) => {
            if ('out' in i) made.set(i.out.id, i);
            if (i.op === 'bind')
                typedPlaces(i.pattern).forEach(({ place }) => binders.set(place, i));
            if (i.op === 'case')
                i.cases.forEach((arm) =>
                    armPlaces(arm.pattern).forEach(({ place }) => binders.set(place, i)),
                );
            nestedBlocks(i).forEach(index);
        });
    index(f.body);

    const calls = tailCalls(unit, f, made);
    if (!calls.length) return [];
    const handed = new Set(f.handed);
    const borrowed = () => borrowedArguments(f.type, [...handed]);
    /** The place that the value `id` is a shared read of. */
    const source = (id: ValueId): string | undefined => {
        const read = made.get(id);
        return (read?.op === 'copy-read' || read?.op === 'scalar-read') &&
            !read.slot.permit &&
            read.out.type.tag === 'plain' &&
            read.out.type.mode === 'shared'
            ? read.slot.place
            : undefined;
    };
    /** Whether what `place` holds stays with a caller, as a parameter that is lent or part of one. */
    const lent = (place: string): boolean => {
        const binder = binders.get(place);
        if (typeof binder === 'number') return borrowed().includes(binder);
        if (binder?.op !== 'case') return false;
        const matched = source(binder.value);
        return matched !== undefined && lent(matched);
    };
    for (let grew = true; grew;) {
        grew = false;
        for (const { call } of calls)
            for (const n of borrowed()) {
                const from = source(call.args[n]!);
                if (from !== undefined && lent(from)) continue;
                // Only a parameter that is taken whole can be one of its own.
                if (f.parameters[n]!.pattern.kind !== 'bind') continue;
                handed.add(n);
                grew = true;
            }
    }
    if (handed.size) f.handed = [...handed].sort((a, b) => a - b);

    const apart = new Set<Match>();
    const free = readPlaces(unit, f.body, f);
    for (const { call, path } of calls) {
        const used = new Set(call.args.flatMap((id) => source(id) ?? []));
        const inView = [
            ...f.parameters.flatMap((p) => (p.lensPlace ? [] : typedPlaces(p.pattern))),
            ...path.flatMap(({ block, arm }) => [
                ...(arm ? armPlaces(arm) : []),
                ...block.instructions.flatMap((i) =>
                    i.op === 'bind' ? typedPlaces(i.pattern) : [],
                ),
            ]),
        ];
        const last = path[path.length - 1]!.block;
        const dropped: Instruction[] = [];
        for (const { place, type } of inView.reverse()) {
            if (!free.has(place) || copiesFreely(type) || lent(place)) continue;
            // What takes it whole is its last use: a match, or the call.
            const matching = path.findIndex(({ match }) => match && source(match.value) === place);
            if (matching >= 0) apart.add(path[matching]!.match!);
            if (matching >= 0 && !mentions(path[matching]!.block, place)) continue;
            if (used.has(place)) continue;
            const copy = specializeScheme(program.imports, nativeDefinition('dup'), [type]);
            if (!copy) continue;
            const id = `${call.out.id}/ends/${place}`;
            dropped.push(
                {
                    op: 'copy-read',
                    origin: call.origin,
                    out: { id, type: { tag: 'plain', value: type, mode: 'shared' } },
                    slot: { place, path: [] },
                    copy,
                },
                { op: 'bind', origin: call.origin, value: id, pattern: { kind: 'drop', type } },
            );
        }
        last.instructions.splice(last.instructions.indexOf(call), 0, ...dropped);
    }
    return [...apart];
}

/** Whether something in `b` reads `place`, or part of it. */
const mentions = (b: IRBlock, place: string): boolean =>
    b.instructions.some(
        (i) =>
            instructionSlots(i).some((slot) => slot.place === place) ||
            nestedBlocks(i).some((nested) => mentions(nested, place)),
    );

/** The calls of itself that `f` ends with. */
function tailCalls(
    unit: IRUnit,
    f: IRFunction,
    made: ReadonlyMap<ValueId, Instruction>,
): TailCall[] {
    const found: TailCall[] = [];
    const result = f.type.result;
    const givesUnit = result.tag === 'plain' && isUnit(result.value);
    /** Only drops can be put ahead of a call: anything else that is left to do keeps its place. */
    const ends = (steps: readonly Cleanup[] = []) =>
        steps.every(
            (s) => s.kind === 'drop-place' || s.kind === 'restored' || s.kind === 'release',
        );
    const visit = (block: IRBlock, around: TailCall['path'], own: object): void => {
        if (block.diverges || !ends(block.cleanup)) return;
        const path = [...around, { block, ...own }];
        const list = [...block.instructions];
        let value = block.result;
        // A function that gives unit may do nothing more with that of the call.
        while (givesUnit && list.length > 1) {
            const i = list[list.length - 1]!;
            if (i.op === 'bind' && i.pattern.kind === 'drop' && isUnit(i.pattern.type))
                value = i.value;
            else if (i.op !== 'constant' || i.value !== null || i.out.id !== value) break;
            list.pop();
        }
        const last = list[list.length - 1];
        if (!last || !('out' in last) || last.out.id !== value) return;
        if (last.op === 'scope') visit(last.body, path, {});
        else if (last.op === 'case')
            for (const arm of last.cases) visit(arm.body, path, { match: last, arm: arm.pattern });
        else if (last.op === 'case-focus') last.cases.forEach((arm) => visit(arm.body, path, {}));
        else if (last.op === 'call') {
            const callee = made.get(last.callee);
            if (callee?.op === 'global' && callee.instance.definition === unit.definition)
                found.push({ call: last, path });
        }
    };
    visit(f.body, [], {});
    return found;
}
