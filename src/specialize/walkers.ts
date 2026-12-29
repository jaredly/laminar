import type { BindingRecord, SemanticFlow, SemanticType } from '../frontend/elaborated.ts';
import { nativeDefinition } from '../definition-names.ts';
import { child, key } from '../keys.ts';
import { stableHash } from '../stable-hash.ts';
import { scalarCopyType } from '../typed-ir/place-semantics.ts';
import {
    definedFunction,
    irPlain,
    nestedBlocks,
    specializeScheme,
    typeKey,
    type Instruction,
    type IRBlock,
    type IRFunction,
    type IRUnit,
    type SlotRef,
    type TypedProgram,
    type UnwindStep,
    type ValueId,
} from '../typed-ir/typed-ir.ts';
import { operands } from '../optimized-ir/native.ts';
import { clonePlain } from '../optimized-ir/walk.ts';
import type { SemanticSpecialization } from './specialize.ts';

type Call = Extract<Instruction, { op: 'call' }>;
type Closure = Extract<Instruction, { op: 'closure' }>;
type FunctionType = SemanticType & { tag: 'fn' };

/** The body of a loop as a definition of its own, which takes last what the closure captured. */
type Visit = {
    definition: string;
    type: FunctionType;
    captured: readonly SemanticType[];
    /** What the source calls each of those, for the names that a backend gives. */
    names: readonly (BindingRecord | undefined)[];
};

const sharedPlain = (value: SemanticType): SemanticFlow => ({
    tag: 'plain',
    value,
    mode: 'shared',
});

/** `type` with argument `n` left out, and `captured` taken last. */
const carrying = (
    type: FunctionType,
    n: number | undefined,
    captured: readonly SemanticType[],
): FunctionType => ({
    ...type,
    args: [...type.args.filter((_, at) => at !== n), ...captured.map(sharedPlain)],
});

/** Every block of `root`, nested ones too. */
const blocksIn = (root: IRBlock): IRBlock[] => [
    root,
    ...root.instructions.flatMap((i) => nestedBlocks(i).flatMap(blocksIn)),
];

/** Replaces each list of steps in `root` with what `change` makes of it. */
function changeSteps(root: IRBlock, change: <T extends UnwindStep>(steps: T[]) => T[]): void {
    for (const b of blocksIn(root)) {
        b.cleanup = change(b.cleanup);
        for (const i of b.instructions) {
            if ('unwind' in i && i.unwind) i.unwind = change(i.unwind);
            if (i.op === 'case' || i.op === 'case-focus')
                for (const arm of i.cases) {
                    if (arm.setup) arm.setup = change(arm.setup);
                    if (arm.restored) arm.restored = change(arm.restored);
                }
        }
    }
}

/** The function `id` of `unit` and those that its closures are of. */
function withClosures(unit: IRUnit, id: string, found = new Set<string>()): Set<string> {
    if (found.has(id)) return found;
    found.add(id);
    const body = unit.functions.find((f) => f.id === id)!.body;
    for (const b of blocksIn(body))
        for (const i of b.instructions)
            if (i.op === 'closure') withClosures(unit, i.function, found);
    return found;
}

/** A copy of `unit` with no more functions than `id` needs. */
function cloneFunction(unit: IRUnit, id: string): IRUnit {
    const needed = withClosures(unit, id);
    return clonePlain({ ...unit, functions: unit.functions.filter((f) => needed.has(f.id)) });
}

/** Gives `unit` only the functions that its entry reaches, and their loans. */
function pruneFunctions(unit: IRUnit): void {
    const kept = new Set<string>();
    for (const b of blocksIn(unit.entry))
        for (const i of b.instructions)
            if (i.op === 'closure') withClosures(unit, i.function, kept);
    unit.functions = unit.functions.filter((f) => kept.has(f.id));
    const loans = new Set<string>();
    for (const root of [unit.entry, ...unit.functions.map((f) => f.body)])
        for (const b of blocksIn(root))
            for (const i of b.instructions) {
                if (i.op === 'borrow') loans.add(i.loan);
                if (i.op === 'case-focus') i.cases.forEach((arm) => loans.add(arm.loan));
            }
    unit.loans = unit.loans.filter((l) => loans.has(l.id));
}

/** Renames places all through `value`. */
function renamePlaces(value: unknown, names: ReadonlyMap<string, string>): void {
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (typeof node.place === 'string') node.place = names.get(node.place) ?? node.place;
    Object.values(node).forEach((inner) => renamePlaces(inner, names));
}

const isPlace = (slot: SlotRef, place: string): boolean => slot.place === place;
const readsWhole = (i: Instruction, place: string): boolean =>
    (i.op === 'copy-read' || i.op === 'scalar-read' || i.op === 'move') &&
    isPlace(i.slot, place) &&
    !i.slot.path.length;

/** The place that a function binds parameter `n` in, if it takes it whole. */
const parameterPlace = (f: IRFunction, n: number): string | undefined => {
    const p = f.parameters[n];
    return p && !p.lensPlace && p.pattern.kind === 'bind' && !p.pattern.slot.path.length
        ? p.pattern.slot.place
        : undefined;
};

/** A definition whose unit does nothing but make `function`. */
const definitionOf = (
    from: IRUnit,
    id: string,
    f: { id: string; type: FunctionType },
): Pick<IRUnit, 'id' | 'definition' | 'signature' | 'entry'> => ({
    id,
    definition: id,
    signature: { quantified: [], type: f.type },
    entry: {
        origin: from.entry.origin,
        instructions: [
            {
                op: 'closure',
                origin: from.entry.origin,
                out: { id: `${f.id}/value`, type: irPlain(f.type) },
                function: f.id,
                captures: [],
            },
        ],
        result: `${f.id}/value`,
        cleanup: [],
    },
});

/**
 * Makes a copy of each walker for each loop that calls it (docs/plans/for-loops-plan.md, Lowering).
 * The body of the loop becomes a definition of its own, and what it captured from around the loop
 * becomes parameters of it, which the copy is given in place of `visit` and hands on. So `visit` is
 * a direct call, no closure is made, and nothing is left to release after a walker calls itself.
 *
 * A walker may pass `visit` on, as to the walker of what its type holds, which is copied too. One
 * that does anything else with it, such as to keep it in a value, is called as it is.
 *
 * This is for specialized programs, before calls lend anything. Answers the copies of walkers.
 */
export function specializeWalkers(
    program: TypedProgram,
    roots: ReadonlySet<string>,
    instances: Map<string, SemanticSpecialization>,
): ReadonlySet<string> {
    const isBody = (u: IRUnit) => u.functions.some((f) => f.loop);
    if (!program.units.some(isBody)) return new Set();

    /** The definitions whose own loops have been seen to, in an order that has each before its users. */
    const done = new Map<string, IRUnit>();
    const order: IRUnit[] = [];
    const copies = new Map<string, string>();
    const walkers = new Set<string>();

    const add = (unit: IRUnit, from: IRUnit, arguments_: SemanticType[]): void => {
        order.push(unit);
        done.set(unit.definition!, unit);
        instances.set(unit.id, {
            id: unit.id,
            key: unit.id,
            source: instances.get(from.id)?.source ?? from.id,
            arguments: arguments_,
            type: unit.signature.type,
            imported: false,
            dependencies: [],
        });
    };
    const argumentsOf = (unit: IRUnit) => instances.get(unit.id)?.arguments ?? [];

    /** The definition that `call` names, given the instructions that make values around it. */
    const named = (call: Call, made: ReadonlyMap<ValueId, Instruction>): string | undefined => {
        const callee = made.get(call.callee);
        return callee?.op === 'global' ? callee.instance.definition : undefined;
    };
    const makers = (root: IRBlock): Map<ValueId, Instruction> =>
        new Map(
            blocksIn(root).flatMap((b) =>
                b.instructions.flatMap((i) => ('out' in i ? [[i.out.id, i] as const] : [])),
            ),
        );

    /**
     * Whether the function of `definition` only calls its parameter `n`, or passes it where the same
     * is so. `seen` has those that are supposed to, since functions may call one another.
     */
    const onlyCalls = (definition: string, n: number, seen = new Set<string>()): boolean => {
        const id = `${n}/${definition}`;
        if (seen.has(id)) return true;
        seen.add(id);
        const unit = done.get(definition);
        const f = unit && definedFunction(unit);
        const place = f && parameterPlace(f, n);
        if (!f || place === undefined || unit.entry.instructions.length !== 1) return false;
        const made = makers(f.body);
        const reads = new Set<ValueId>();
        for (const [value, i] of made) if (readsWhole(i, place)) reads.add(value);
        /** What is left of the function once what is allowed is taken out may not name the place. */
        const names = (value: unknown): boolean =>
            !!value &&
            typeof value === 'object' &&
            ((value as { place?: unknown }).place === place || Object.values(value).some(names));
        const allowed = (step: UnwindStep): boolean =>
            !('slot' in step) ||
            !isPlace(step.slot, place) ||
            (step.kind === 'drop-place' && !step.slot.path.length);
        let fine = !unit.shared?.includes(place);
        changeSteps(f.body, (steps) => {
            fine &&= steps.every(allowed);
            return steps;
        });
        for (const b of blocksIn(f.body)) {
            if (!fine || reads.has(b.result)) return false;
            for (const i of b.instructions) {
                if (readsWhole(i, place)) continue;
                if ('slot' in i && isPlace(i.slot, place)) return false;
                if (i.op === 'closure' && i.captures.some((c) => reads.has(c.value))) return false;
                if (i.op === 'aslens' && names(i.holds)) return false;
                if (!operands(i).some((v) => reads.has(v))) continue;
                if (i.op !== 'call') return false;
                const callee = named(i, made);
                const passed = i.args.flatMap((v, at) => (reads.has(v) ? [at] : []));
                if (passed.length > 1) return false;
                if (passed.length && (!callee || !onlyCalls(callee, passed[0]!, seen)))
                    return false;
            }
        }
        return true;
    };

    /** The body that `closure` of `unit` is of, as a definition. */
    const lift = (unit: IRUnit, closure: Closure): Visit | undefined => {
        const id = `spec_${stableHash(key('walker-visit', child(unit.id), closure.function))}`;
        const copy = cloneFunction(unit, closure.function);
        const f = copy.functions.find((x) => x.id === closure.function)!;
        if (f.captures.some((c) => c.lens) || f.parameters.some((p) => !p.pattern))
            return undefined;
        // The function begins by taking each capture into a place, which its parameter now is.
        const renamed = new Map<string, string>();
        const taken = new Set<Instruction>();
        for (const { place } of f.captures) {
            const move = f.body.instructions.find((i) => i.op === 'move' && readsWhole(i, place));
            const bind = f.body.instructions.find(
                (i) => i.op === 'bind' && !!move && 'out' in move && i.value === move.out.id,
            );
            if (!move || bind?.op !== 'bind' || bind.pattern.kind !== 'bind') return undefined;
            taken.add(move).add(bind);
            renamed.set(bind.pattern.slot.place, place);
        }
        const captures = new Set(f.captures.map((c) => c.place));
        const names = f.captures.map(({ place }) =>
            copy.bindings.find((b) => renamed.get(b.place) === place && !b.path.length),
        );
        f.body.instructions = f.body.instructions.filter((i) => !taken.has(i));
        changeSteps(f.body, (steps) =>
            steps.filter((s) => s.kind !== 'drop-place' || !captures.has(s.slot.place)),
        );
        const { capture: _, ...type } = f.type;
        const captured = f.captures.map((c) => c.type);
        f.type = carrying(type, undefined, captured);
        f.parameters.push(
            ...f.captures.map(({ place, type }) => ({
                pattern: { kind: 'bind' as const, type, slot: { place, path: [] } },
            })),
        );
        f.captures = [];
        delete f.loop;
        renamePlaces([copy.functions, copy.loans, copy.bindings], renamed);
        copy.shared &&= copy.shared.map((place) => renamed.get(place) ?? place);
        Object.assign(copy, definitionOf(unit, id, f));
        delete copy.constant;
        pruneFunctions(copy);
        add(copy, unit, argumentsOf(unit));
        return { definition: id, type: f.type, captured, names };
    };

    /** The definition of the function of `definition` that calls `visit` for its parameter `n`. */
    const calling = (definition: string, n: number, visit: Visit): string => {
        const name = key('walker', child(definition), String(n), visit.definition);
        const known = copies.get(name);
        if (known) return known;
        const id = `spec_${stableHash(name)}`;
        copies.set(name, id);
        walkers.add(id);
        const unit = done.get(definition)!;
        const copy = cloneFunction(unit, definedFunction(unit)!.id);
        const f = definedFunction(copy)!;
        const place = parameterPlace(f, n)!;
        const places = visit.captured.map((_, at) => `${place}/captured${at}`);
        f.type = carrying(f.type, n, visit.captured);
        f.parameters.splice(n, 1);
        f.parameters.push(
            ...visit.captured.map((type, at) => ({
                pattern: { kind: 'bind' as const, type, slot: { place: places[at]!, path: [] } },
            })),
        );
        visit.names.forEach(
            (b, at) => b && copy.bindings.push({ ...b, id: places[at]!, place: places[at]! }),
        );
        changeSteps(f.body, (steps) =>
            steps.flatMap((s) =>
                s.kind === 'drop-place' && isPlace(s.slot, place)
                    ? places.map((held) => ({ ...s, slot: { place: held, path: [] } })).reverse()
                    : [s],
            ),
        );
        const made = makers(f.body);
        const reads = new Set<ValueId>();
        for (const [value, i] of made) if (readsWhole(i, place)) reads.add(value);
        changeSteps(f.body, (steps) =>
            steps.filter((s) => s.kind !== 'discard' || !reads.has(s.value)),
        );
        for (const b of blocksIn(f.body))
            b.instructions = b.instructions.flatMap((i): Instruction[] => {
                if (readsWhole(i, place)) return [];
                if (i.op !== 'call') return [i];
                const at = i.args.findIndex((v) => reads.has(v));
                if (at < 0 && !reads.has(i.callee)) return [i];
                const callee = at < 0 ? visit.definition : calling(named(i, made)!, at, visit);
                const type =
                    at < 0
                        ? visit.type
                        : carrying(calleeType(made.get(i.callee)!), at, visit.captured);
                const held = visit.captured.map((type, k): Instruction => {
                    const copied = specializeScheme(program.imports, nativeDefinition('dup'), [
                        type,
                    ]);
                    if (!copied) throw new Error('A program with a loop has no `dup`');
                    return {
                        op: scalarCopyType(type) ? 'scalar-read' : 'copy-read',
                        origin: i.origin,
                        out: { id: `${i.out.id}/captured${k}`, type: sharedPlain(type) },
                        slot: { place: places[k]!, path: [] },
                        copy: copied,
                    };
                });
                return [
                    ...held,
                    ...callOf(
                        i,
                        callee,
                        type,
                        at,
                        held.map((h) => outOf(h)),
                    ),
                ];
            });
        for (const b of blocksIn(f.body)) dropUnusedGlobals(b);
        Object.assign(copy, definitionOf(unit, id, f));
        pruneFunctions(copy);
        add(copy, unit, argumentsOf(unit));
        return id;
    };

    /** `call`, as a call of `definition` without argument `n` and with `captured` last. */
    const callOf = (
        call: Call,
        definition: string,
        type: FunctionType,
        n: number,
        captured: ValueId[],
    ): Instruction[] => {
        const callee = `${call.out.id}/callee`;
        return [
            {
                op: 'global',
                origin: call.origin,
                out: { id: callee, type: irPlain(type) },
                instance: { definition, arguments: [], type },
            },
            { ...call, callee, args: [...call.args.filter((_, at) => at !== n), ...captured] },
        ];
    };

    const specializeLoops = (unit: IRUnit): void => {
        const bodies = new Set(unit.functions.filter((f) => f.loop).map((f) => f.id));
        if (!bodies.size) return;
        let changed = false;
        for (const root of [unit.entry, ...unit.functions.map((f) => f.body)]) {
            const made = makers(root);
            for (const b of blocksIn(root)) {
                const gone = new Set<Instruction>();
                b.instructions = b.instructions.flatMap((i): Instruction[] => {
                    if (i.op !== 'call') return [i];
                    const n = i.args.findIndex((v) => {
                        const given = made.get(v);
                        return given?.op === 'closure' && bodies.has(given.function);
                    });
                    const closure = n < 0 ? undefined : (made.get(i.args[n]!) as Closure);
                    const definition = named(i, made);
                    if (!closure || !definition || !b.instructions.includes(closure)) return [i];
                    if (!onlyCalls(definition, n)) return [i];
                    const given = calleeType(made.get(i.callee)!);
                    const wanted = given.args[n];
                    if (
                        wanted?.tag !== 'plain' ||
                        closure.out.type.tag !== 'plain' ||
                        typeKey(wanted.value) !== typeKey(closure.out.type.value)
                    )
                        return [i];
                    const visit = lift(unit, closure);
                    if (!visit) return [i];
                    changed = true;
                    gone.add(closure);
                    return callOf(
                        i,
                        calling(definition, n, visit),
                        carrying(given, n, visit.captured),
                        n,
                        closure.captures.map((c) => c.value),
                    );
                });
                if (!gone.size) continue;
                b.instructions = b.instructions.filter((i) => !gone.has(i));
                dropUnusedGlobals(b);
            }
        }
        if (changed) pruneFunctions(unit);
    };

    for (const unit of program.units) {
        specializeLoops(unit);
        order.push(unit);
        if (unit.definition) done.set(unit.definition, unit);
    }
    if (!walkers.size) return walkers;
    program.units = reached(order, roots);
    const kept = new Set(program.units.map((u) => u.id));
    for (const { id } of order) if (!kept.has(id)) instances.delete(id);
    return new Set([...walkers].filter((id) => kept.has(id)));
}

const outOf = (i: Instruction): ValueId => (i as { out: { id: ValueId } }).out.id;

const calleeType = (i: Instruction): FunctionType => {
    if (!('out' in i) || i.out.type.tag !== 'plain' || i.out.type.value.tag !== 'fn')
        throw new Error('A walker is not a function');
    return i.out.type.value;
};

/** Removes the names of functions that calls in `b` no longer use. */
function dropUnusedGlobals(b: IRBlock): void {
    const used = new Set<ValueId>();
    for (const inner of blocksIn(b)) {
        used.add(inner.result);
        inner.instructions.forEach((i) => operands(i).forEach((v) => used.add(v)));
    }
    const gone = new Set<ValueId>();
    b.instructions = b.instructions.filter((i) => {
        if (i.op !== 'global' || used.has(i.out.id)) return true;
        gone.add(i.out.id);
        return false;
    });
    if (gone.size)
        changeSteps(b, (steps) => steps.filter((s) => s.kind !== 'discard' || !gone.has(s.value)));
}

/** The units that `roots` use, in the order they came. */
function reached(units: readonly IRUnit[], roots: ReadonlySet<string>): IRUnit[] {
    const definitions = new Map(units.map((u) => [u.definition ?? u.id, u]));
    const found = new Set<IRUnit>();
    const visit = (unit: IRUnit | undefined): void => {
        if (!unit || found.has(unit)) return;
        found.add(unit);
        for (const root of [unit.entry, ...unit.functions.map((f) => f.body)])
            for (const b of blocksIn(root))
                for (const i of b.instructions) {
                    if (i.op === 'global') visit(definitions.get(i.instance.definition));
                    if (i.op === 'call' && i.constant) visit(definitions.get(i.constant));
                }
    };
    units.filter((u) => roots.has(u.id)).forEach(visit);
    return units.filter((u) => found.has(u));
}
