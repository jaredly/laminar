/**
 * Writes an arm with several patterns (`IRArmPattern`) out as an arm for each, in their order. Each
 * has a copy of the body, with names of its own for all that the body defines, so the result is the
 * IR of a source that repeats the arm.
 *
 * This is for what cannot reach one body from several patterns. Targets share the body of an arm
 * of a `case`, which only finds its places set. The body of a borrowed match instead works on parts
 * of the owner where they are, which every target but the reference has to know as it emits it.
 */
import { BackendDiagnostic } from '../core/errors.ts';
import {
    sameStep,
    type IRStep,
    armPatterns,
    eachElements,
    focusPatternView,
    nestedBlocks,
    patternBinders,
    subpatterns,
    unboundPattern,
    type Cleanup,
    type Instruction,
    type IRArmPattern,
    type IRBlock,
    type IRFunction,
    type IRPattern,
    type IRUnit,
    type IRValue,
    type LoopEach,
    type SlotRef,
    type TypedProgram,
    type UnwindStep,
} from './typed-ir.ts';

type Match = Extract<Instruction, { op: 'case' | 'case-focus' }>;
type Arm = Match['cases'][number];
/** Whether to write out an arm of `match` that has several patterns. */
export type ArmChoice = (arm: Arm, match: Match) => boolean;

/** The one pattern of an arm, where `expandArms` has already written out any that had several. */
export function onePattern(p: IRArmPattern, origin?: string): IRPattern {
    if (p.kind !== 'or') return p;
    throw new BackendDiagnostic(
        'invalid-optimized-ir',
        'An arm still has several patterns where only one is possible',
        origin,
    );
}

/** The arms of a borrowed match, whose body depends on which pattern matched. */
export const borrowedArms: ArmChoice = (_, match) => match.op === 'case-focus';
export const everyArm: ArmChoice = () => true;

const mentions = (block: IRBlock, chosen: ArmChoice): boolean =>
    block.instructions.some(
        (i) =>
            ((i.op === 'case' || i.op === 'case-focus') &&
                i.cases.some((arm: Arm) => arm.pattern.kind === 'or' && chosen(arm, i))) ||
            nestedBlocks(i).some((b) => mentions(b, chosen)),
    );
/** Whether `expandArms` would change `unit`. */
const hasArms = (unit: IRUnit, chosen: ArmChoice): boolean =>
    [unit.entry, ...unit.functions.map((f) => f.body)].some((b) => mentions(b, chosen));

/** Writes out the arms of `unit`, which it changes, that have several patterns and are `chosen`. */
export function expandArms(unit: IRUnit, chosen: ArmChoice): void {
    if (!hasArms(unit, chosen)) return;
    // The unit may have copies from before, so what they are called is taken.
    const { values, places, loans, functions } = definitions(unit, [
        unit.entry,
        ...unit.functions.map((f) => f.body),
    ]);
    const taken = new Set([...values, ...places, ...loans, ...functions]);
    let copies = 0;
    const mark = (ids: string[]): string => {
        let found: string;
        do found = `/or${copies++}`;
        while (ids.some((id) => taken.has(id + found)));
        ids.forEach((id) => taken.add(id + found));
        return found;
    };
    const visit = (block: IRBlock): void =>
        block.instructions.forEach((i) => {
            if (i.op === 'case' || i.op === 'case-focus') {
                const arms = (i.cases as Arm[]).flatMap((arm) =>
                    arm.pattern.kind === 'or' && chosen(arm, i) ? writeOut(unit, arm, mark) : [arm],
                );
                i.cases = arms as typeof i.cases;
            }
            // An arm within the one written out is now in each copy, and is written out in each.
            nestedBlocks(i).forEach(visit);
        });
    visit(unit.entry);
    // A copy of a closure's function goes at the end, so this comes to it too.
    for (const f of unit.functions) visit(f.body);
}

/** `program` after `expandArms` of each unit. It is left as it was. */
export const withArmsExpanded = (program: TypedProgram, chosen: ArmChoice): TypedProgram => ({
    ...program,
    units: program.units.map((unit) => {
        if (!hasArms(unit, chosen)) return unit;
        const copy = structuredClone(unit);
        expandArms(copy, chosen);
        return copy;
    }),
});

/** What a copy calls each thing that the original defines. What is not in here keeps its name. */
type Names = Record<'values' | 'places' | 'loans' | 'functions', Map<string, string>>;

function writeOut(unit: IRUnit, arm: Arm, suffix: (ids: string[]) => string): Arm[] {
    const written = 'written' in arm ? armPatterns(arm.written) : [];
    const defined = definitions(unit, [arm.body], arm);
    const ids = Object.values(defined).flatMap((found) => [...found]);
    // Copied from the arm as it was, before the first takes the original's names.
    return armPatterns(arm.pattern)
        .map((pattern, n) => {
            // The first keeps the names, so that nothing that knows the arm by them loses it.
            const mark = n ? suffix(ids) : '';
            const renamed = (ids: Set<string>) =>
                new Map(n ? [...ids].map((id) => [id, id + mark]) : []);
            const names: Names = {
                values: renamed(defined.values),
                places: renamed(defined.places),
                loans: renamed(defined.loans),
                functions: renamed(defined.functions),
            };
            const copy = new Copy(
                names,
                'place' in arm ? viewPaths(arm.place, pattern) : undefined,
            );
            const { body, setup, restored, ...rest } = arm;
            const common = {
                ...rest,
                body: copy.block(body),
                ...(setup ? { setup: setup.map(copy.cleanup) } : {}),
                ...(restored ? { restored: restored.map(copy.cleanup) } : {}),
            };
            const made: Arm = !('place' in arm)
                ? { ...common, pattern: copy.pattern(pattern) }
                : {
                      ...common,
                      pattern: unboundPattern(pattern),
                      written: unboundPattern(written[n]!),
                      place: copy.place(arm.place),
                      loan: copy.loan(arm.loan),
                  };
            const functions = unit.functions
                .filter((f) => names.functions.has(f.id))
                .map((f) => copy.function(f));
            const declared = declarations(unit, copy, names, mark, arm);
            return () => {
                unit.functions.push(...structuredClone(functions));
                declared();
                return structuredClone(made);
            };
        })
        .map((commit) => commit());
}

/** The copy's own records of the bindings and loans of the arm, to add to those of `unit`. */
function declarations(unit: IRUnit, copy: Copy, names: Names, mark: string, arm: Arm): () => void {
    const view = 'place' in arm ? arm : undefined;
    const own = (place: string) => names.places.has(place) || (!mark && place === view?.place);
    const bindings = unit.bindings
        .filter((b) => own(b.place))
        .map((b) => ({
            ...b,
            id: b.id + mark,
            ...copy.recorded(b),
            ...(b.borrow === undefined ? {} : { borrow: copy.loan(b.borrow) }),
        }));
    const loans = unit.loans
        // A loan on a part of the view has it as its place, or among its owners.
        .filter((l) => !mark || names.loans.has(l.id))
        .map((l) => ({
            ...l,
            id: copy.loan(l.id),
            ...(l.id === view?.loan ? { place: copy.place(l.place) } : copy.recorded(l)),
            ...(l.parent === undefined ? {} : { parent: copy.loan(l.parent) }),
            ...(l.owners ? { owners: l.owners.map(copy.slot) } : {}),
        }));
    const shared = (unit.shared ?? []).flatMap((place) => names.places.get(place) ?? []);
    return () => {
        if (mark) {
            unit.bindings.push(...structuredClone(bindings));
            unit.loans.push(...structuredClone(loans));
            if (shared.length) unit.shared = [...unit.shared!, ...shared];
            return;
        }
        const replaced = <T extends { id: string }>(all: T[], by: T[]): T[] =>
            all.map((one) => by.find((b) => b.id === one.id) ?? one);
        unit.bindings = replaced(unit.bindings, structuredClone(bindings));
        unit.loans = replaced(unit.loans, structuredClone(loans));
    };
}

/** Everything that `blocks`, or `arm`, defines, with the functions that their closures make. */
function definitions(unit: IRUnit, blocks: IRBlock[], arm?: Arm) {
    const values = new Set<string>(),
        places = new Set<string>(),
        loans = new Set<string>(),
        functions = new Set<string>();
    const pattern = (p: IRArmPattern) =>
        armPatterns(p)
            .flatMap(patternBinders)
            .forEach((b) => places.add(b.slot.place));
    const opened = (a: Arm): void => {
        pattern(a.pattern);
        if ('place' in a) {
            places.add(a.place);
            loans.add(a.loan);
        }
    };
    const block = (b: IRBlock): void =>
        b.instructions.forEach((i) => {
            if ('out' in i) values.add(i.out.id);
            if (i.op === 'bind') pattern(i.pattern);
            else if (i.op === 'borrow') loans.add(i.loan);
            else if (i.op === 'aslens') places.add(i.backing);
            else if (i.op === 'try') values.add(i.caught.id);
            else if (i.op === 'loop' && i.each)
                eachElements(i.each).forEach((e) => values.add(e.id));
            else if (i.op === 'case' || i.op === 'case-focus') i.cases.forEach(opened);
            else if (i.op === 'closure' && !functions.has(i.function)) {
                functions.add(i.function);
                const f = unit.functions.find((f) => f.id === i.function)!;
                f.captures.forEach((c) => places.add(c.place));
                f.parameters.forEach((p) => {
                    pattern(p.pattern);
                    if (p.lensPlace !== undefined) places.add(p.lensPlace);
                });
                block(f.body);
            }
            nestedBlocks(i).forEach(block);
        });
    if (arm) opened(arm);
    blocks.forEach(block);
    return { values, places, loans, functions };
}

/** The view of a focus arm, whose parts are elsewhere in the view of its one pattern. */
type View = { place: string; parts: { from: IRStep[]; to: number[] }[] };

/**
 * Where each part that `p`, one of the patterns of a focus arm, binds is in the view that it has as
 * the arm's only pattern, which also has what it passes over (`focusPatternView`).
 */
function viewPaths(place: string, p: IRPattern): View {
    const leaves = (p: IRPattern): IRPattern[] =>
        p.kind === 'bind' || p.kind === 'drop'
            ? [p]
            : p.kind === 'record'
              ? subpatterns(p).flatMap(leaves)
              : 'items' in p
                ? p.items.flatMap(leaves)
                : [];
    const { fields } = focusPatternView(p);
    return {
        place,
        parts: leaves(p).flatMap((leaf, n) =>
            leaf.kind === 'bind' ? [{ from: leaf.slot.path, to: fields[n]!.view }] : [],
        ),
    };
}

/** Copies the parts of an arm under other names. */
class Copy {
    constructor(
        private readonly names: Names,
        private readonly view: View | undefined,
    ) {}
    readonly value = (id: string): string => this.names.values.get(id) ?? id;
    readonly place = (id: string): string => this.names.places.get(id) ?? id;
    readonly loan = (id: string): string => this.names.loans.get(id) ?? id;

    /** `path` of `place`, in the view that the arm now has if that is where it is. */
    private path(place: string, path: IRStep[]): IRStep[] {
        if (place !== this.view?.place) return path;
        const part = this.view.parts.find(({ from }) =>
            from.every((step, n) => sameStep(step, path[n])),
        );
        if (part) return [...part.to, ...path.slice(part.from.length)];
        throw new BackendDiagnostic(
            'invalid-optimized-ir',
            'An arm with several patterns uses its view as a whole',
        );
    }
    readonly recorded = <T extends { place: string; path: IRStep[] }>({ place, path }: T) => ({
        place: this.place(place),
        path: this.path(place, path),
    });
    readonly slot = <T extends SlotRef>(s: T): T => ({
        ...s,
        ...this.recorded(s),
        ...(s.permit === undefined ? {} : { permit: this.loan(s.permit) }),
    });
    readonly cleanup = (s: Cleanup): Cleanup =>
        s.kind === 'release'
            ? { ...s, loan: this.loan(s.loan) }
            : { ...s, slot: this.slot(s.slot) };
    private readonly step = (s: UnwindStep): UnwindStep =>
        s.kind === 'discard' ? { ...s, value: this.value(s.value) } : this.cleanup(s);

    pattern(p: IRPattern): IRPattern {
        switch (p.kind) {
            case 'bind':
                return { ...p, slot: this.slot(p.slot) };
            case 'tuple':
            case 'constructor':
            case 'variant':
                return { ...p, items: p.items.map((q) => this.pattern(q)) };
            case 'record':
                return {
                    ...p,
                    fields: p.fields.map((f) => ({ ...f, pattern: this.pattern(f.pattern) })),
                    ...(p.rest ? { rest: this.pattern(p.rest) } : {}),
                };
            case 'others':
                return { ...p, inner: this.pattern(p.inner) };
            default:
                return p;
        }
    }
    private armPattern(p: IRArmPattern): IRArmPattern {
        return p.kind === 'or'
            ? { ...p, alternatives: p.alternatives.map((q) => this.pattern(q)) }
            : this.pattern(p);
    }
    function(f: IRFunction): IRFunction {
        return {
            ...f,
            id: this.names.functions.get(f.id) ?? f.id,
            captures: f.captures.map((c) => ({ ...c, place: this.place(c.place) })),
            parameters: f.parameters.map((p) => ({
                ...p,
                pattern: this.pattern(p.pattern),
                ...(p.lensPlace === undefined ? {} : { lensPlace: this.place(p.lensPlace) }),
            })),
            body: this.block(f.body),
        };
    }
    readonly block = (b: IRBlock): IRBlock => ({
        ...b,
        instructions: b.instructions.map((i) => this.instruction(i)),
        result: this.value(b.result),
        cleanup: b.cleanup.map(this.cleanup),
    });
    private arm<T extends Arm>(arm: T): T {
        return {
            ...arm,
            pattern: this.armPattern(arm.pattern),
            ...('place' in arm
                ? {
                      written: this.armPattern(arm.written),
                      place: this.place(arm.place),
                      loan: this.loan(arm.loan),
                  }
                : {}),
            body: this.block(arm.body),
            ...(arm.setup ? { setup: arm.setup.map(this.cleanup) } : {}),
            ...(arm.restored ? { restored: arm.restored.map(this.cleanup) } : {}),
        };
    }
    private each(each: LoopEach): LoopEach {
        const part = (v: IRValue): IRValue => ({ ...v, id: this.value(v.id) });
        if (each.kind === 'list')
            return { kind: 'list', list: this.value(each.list), element: part(each.element) };
        const { key, value, take } = each;
        return {
            kind: 'table',
            table: this.value(each.table),
            ...(key ? { key: part(key) } : {}),
            ...(value ? { value: part(value) } : {}),
            take,
        };
    }

    private instruction(i: Instruction): Instruction {
        const next = { ...i };
        if ('out' in next) next.out = { ...next.out, id: this.value(next.out.id) };
        if (next.op !== 'constant' && 'value' in next) next.value = this.value(next.value);
        if ('items' in next) next.items = next.items.map(this.value);
        if ('args' in next) next.args = next.args.map(this.value);
        if ('slot' in next) next.slot = this.slot(next.slot);
        if ('unwind' in next && next.unwind) next.unwind = next.unwind.map(this.step);
        if ('body' in next) next.body = this.block(next.body);
        if ('lens' in next) next.lens = this.value(next.lens);
        switch (next.op) {
            case 'string':
                next.parts = next.parts.map((p) => ({ ...p, value: this.value(p.value) }));
                break;
            case 'record':
                next.parts = next.parts.map((p) =>
                    p.kind === 'field'
                        ? { ...p, ...(p.value === undefined ? {} : { value: this.value(p.value) }) }
                        : {
                              ...p,
                              source:
                                  'slot' in p.source
                                      ? { slot: this.slot(p.source.slot) }
                                      : { value: this.value(p.source.value) },
                          },
                );
                break;
            case 'call':
                next.callee = this.value(next.callee);
                break;
            case 'aslens':
                next.initial = this.value(next.initial);
                next.backing = this.place(next.backing);
                next.holds = next.holds.map(this.slot);
                next.cleanup = this.block(next.cleanup);
                break;
            case 'give':
                next.from =
                    'loan' in next.from
                        ? { loan: this.loan(next.from.loan) }
                        : { place: this.place(next.from.place) };
                break;
            case 'borrow':
                next.loan = this.loan(next.loan);
                break;
            case 'try':
                next.caught = { ...next.caught, id: this.value(next.caught.id) };
                next.handler = this.block(next.handler);
                break;
            case 'loop':
                if (next.each) next.each = this.each(next.each);
                break;
            case 'closure':
                next.function = this.names.functions.get(next.function) ?? next.function;
                next.captures = next.captures.map((c) => ({
                    place: this.place(c.place),
                    value: this.value(c.value),
                }));
                break;
            case 'bind':
                next.pattern = this.pattern(next.pattern);
                break;
            case 'case':
                next.cases = next.cases.map((arm) => this.arm(arm));
                break;
            case 'case-focus':
                next.cases = next.cases.map((arm) => this.arm(arm));
                break;
        }
        return next;
    }
}
