import type { SemanticType } from '../frontend/elaborated.ts';
import { borrowedArguments, copiesFreely } from '../typed-ir/place-semantics.ts';
import {
    armPatterns,
    definedFunction,
    nestedBlocks,
    typeKey,
    type Instruction,
    type IRBlock,
    type IRFunction,
    type IRPattern,
    type IRUnit,
    type TypedProgram,
    type ValueId,
} from '../typed-ir/typed-ir.ts';
import { namesParts } from './borrow.ts';
import { readPlaces } from './last-use.ts';
import { operands } from './native.ts';

type Case = Extract<Instruction, { op: 'case' }>;
type Call = Extract<Instruction, { op: 'call' }>;
type Read = Extract<Instruction, { op: 'copy-read' | 'scalar-read' }>;

/** A shared parameter of a function that calls can name. */
type Parameter = {
    body: Body;
    n: number;
    /** The calls that name the function, and what each passes here. */
    calls: { from: Body; arg: ValueId }[];
};

/**
 * What becomes of the value in a place from some point to where its scope ends. `kept`: on every
 * path, what reads it last takes the reference. `lost`: on some path something only looks at it
 * last, or nothing reads it where others keep it, so it would have to be dropped. `gone`: no
 * path gets there, so it does not matter.
 */
type Fate = 'unread' | 'kept' | 'lost' | 'gone';
const join = (fates: readonly Fate[]): Fate => {
    const reaching = new Set(fates.filter((fate) => fate !== 'gone'));
    if (!reaching.size) return 'gone';
    return reaching.size === 1 ? [...reaching][0]! : 'lost';
};

const typedPlaces = (p: IRPattern): { place: string; type: SemanticType }[] =>
    p.kind === 'bind'
        ? [{ place: p.slot.place, type: p.type }]
        : 'items' in p
          ? p.items.flatMap(typedPlaces)
          : p.kind === 'record'
            ? p.fields.flatMap((f) => typedPlaces(f.pattern))
            : [];

const readsPlace = (i: Instruction, place: string): i is Read =>
    (i.op === 'copy-read' || i.op === 'scalar-read') && i.slot.place === place;

/** The body of a function or of an entry, and what it does with the values it is given. */
class Body {
    readonly calls: Call[] = [];
    readonly made = new Map<ValueId, Instruction>();
    /** The parameters of its own that other bodies may hand over. */
    readonly parameters = new Map<number, Parameter>();
    private readonly consumers = new Map<ValueId, Instruction>();
    /** The block that each value is the result of, and the one that holds each instruction. */
    private readonly results = new Map<ValueId, IRBlock>();
    private readonly blocks = new Map<Instruction, IRBlock>();
    private readonly owners = new Map<IRBlock, Instruction>();
    /** What binds each place: a parameter, or the instruction with the value it is part of. */
    private readonly binders = new Map<
        string,
        number | Extract<Instruction, { op: 'bind' | 'case' }>
    >();
    private readonly known = new Map<ValueId, boolean>();
    private apart: Case[] = [];
    private owned: ReadonlySet<string> | undefined;

    constructor(
        private readonly unit: IRUnit,
        private readonly root: IRBlock,
        readonly f: IRFunction | undefined,
        /** Whether a call hands over argument `n`, as things are now. */
        private readonly isHanded: (call: Call, from: Body, n: number) => boolean,
    ) {
        f?.parameters.forEach(({ pattern }, n) => {
            if (pattern.kind === 'bind') this.binders.set(pattern.slot.place, n);
        });
        this.index(root);
    }

    private index(b: IRBlock): void {
        this.results.set(b.result, b);
        for (const i of b.instructions) {
            this.blocks.set(i, b);
            if (i.op === 'call') this.calls.push(i);
            if ('out' in i) this.made.set(i.out.id, i);
            if (i.op === 'bind' || i.op === 'case')
                for (const pattern of i.op === 'bind'
                    ? [i.pattern]
                    : i.cases.flatMap((c) => armPatterns(c.pattern)))
                    typedPlaces(pattern).forEach(({ place }) => this.binders.set(place, i));
            for (const id of operands(i)) this.consumers.set(id, i);
            for (const nested of nestedBlocks(i)) {
                this.owners.set(nested, i);
                this.index(nested);
            }
        }
    }

    /** The places that would be its own, and that it only reads and drops, if handed everything. */
    private get places(): ReadonlySet<string> {
        const handed = this.f && borrowedArguments(this.f.type);
        return (this.owned ??= readPlaces(this.unit, this.root, this.f && { ...this.f, handed }));
    }

    /**
     * If every path that returns keeps parameter `n`, given what is handed over now: the matches
     * that have to take their value apart for it.
     */
    keeps(n: number): readonly Case[] | undefined {
        const { pattern } = this.f!.parameters[n]!;
        if (pattern.kind !== 'bind') return undefined;
        this.apart = [];
        this.known.clear();
        return this.fate(this.root, pattern.slot.place) === 'kept' ? this.apart : undefined;
    }

    /** The fate of what `place` holds before instruction `from` of `b`, up to where `b` ends. */
    private fate(b: IRBlock, place: string, from = 0): Fate {
        if (!this.places.has(place)) return 'lost';
        if (b.diverges) return 'gone';
        for (const i of b.instructions.slice(from).toReversed()) {
            if (readsPlace(i, place)) return this.isKept(i.out.id) ? 'kept' : 'lost';
            const used = operands(i).filter((id) => {
                const made = this.made.get(id);
                return !!made && readsPlace(made, place);
            });
            if (used.some((id) => !this.isKept(id))) return 'lost';
            const inner = nestedBlocks(i);
            if (!inner.length) continue;
            const fate = join(inner.map((nested) => this.fate(nested, place)));
            if (fate === 'unread') continue;
            // The next pass of a loop needs what this one reads, and there may be no pass.
            if (i.op === 'loop') return 'lost';
            // Whether a `try` that takes a value still holds it would depend on what threw. Nor
            // can the arms of a match take the whole while they use its parts.
            return fate !== 'gone' && (i.op === 'try' || used.length) ? 'lost' : fate;
        }
        return 'unread';
    }

    /** Whether what uses the value `id` takes the reference and puts it somewhere that lasts. */
    private isKept(id: ValueId): boolean {
        let kept = this.known.get(id);
        if (kept === undefined) this.known.set(id, (kept = this.findKept(id)));
        return kept;
    }

    private findKept(id: ValueId): boolean {
        const made = this.made.get(id);
        if (
            made &&
            'slot' in made &&
            // An owned copy may be written, so only a shared one can become a move.
            (made.out.type.tag !== 'plain' ||
                made.out.type.mode !== 'shared' ||
                made.slot.path.length ||
                made.slot.permit)
        )
            return false;
        const from = this.results.get(id);
        if (from) {
            const owner = this.owners.get(from);
            return !owner || ('out' in owner && owner.op !== 'aslens' && this.isKept(owner.out.id));
        }
        const user = this.consumers.get(id);
        switch (user?.op) {
            case 'tuple':
                // Made to match several values at once: only looked at.
                return this.consumers.get(user.out.id)?.op !== 'case';
            case 'construct':
                return true;
            case 'string':
                // Text only looks at its parts, unless it is what an accumulator grows into.
                return this.consumers.get(user.out.id)?.op === 'call' && this.isKept(user.out.id);
            case 'swap':
                return user.value === id;
            case 'case':
                return this.takesApart(user);
            case 'bind': {
                if (user.pattern.kind !== 'bind') return false;
                const block = this.blocks.get(user)!;
                const next = block.instructions.indexOf(user) + 1;
                return this.fate(block, user.pattern.slot.place, next) === 'kept';
            }
            case 'call':
                return user.args.includes(id) && this.isHanded(user, this, user.args.indexOf(id));
            default:
                return false;
        }
    }

    /**
     * Whether a match should empty the box it is given rather than look into it: every arm keeps
     * all that it binds, and one builds another value of the type.
     */
    private takesApart(match: Case): boolean {
        const value = this.made.get(match.value);
        if (!value || !('out' in value) || value.out.type.tag !== 'plain') return false;
        const type = typeKey(value.out.type.value);
        const arms = match.cases.filter((arm) => !arm.body.diverges);
        const taken =
            match.out.type.tag === 'plain' &&
            match.cases.every(
                (arm) =>
                    !arm.setup?.length &&
                    !arm.restored?.length &&
                    armPatterns(arm.pattern).every((p) => namesParts(p, new Set())),
            ) &&
            arms.some((arm) => this.rebuilds(arm.body, type)) &&
            arms.every((arm) =>
                // Its patterns all bind the same places.
                typedPlaces(armPatterns(arm.pattern)[0]!).every(
                    (part) => copiesFreely(part.type) || this.fate(arm.body, part.place) === 'kept',
                ),
            );
        if (taken) this.apart.push(match);
        return taken;
    }

    /** Whether some path through `b` ends by building a value of `type` from others. */
    private rebuilds(b: IRBlock, type: string): boolean {
        if (b.diverges) return false;
        const last = this.made.get(b.result);
        if (last?.op === 'construct')
            return (
                !!last.items.length &&
                last.out.type.tag === 'plain' &&
                typeKey(last.out.type.value) === type
            );
        return (
            (last?.op === 'scope' || last?.op === 'case') &&
            nestedBlocks(last).some((nested) => this.rebuilds(nested, type))
        );
    }

    /**
     * Where the value `id` that it passes comes from: it made the value, or the value is, or is
     * part of, a parameter of its own.
     */
    source(id: ValueId): 'made' | Parameter | undefined {
        const made = this.made.get(id);
        if (!made || made.op === 'constant' || (made.op === 'construct' && !made.items.length))
            return undefined;
        if (made.op !== 'copy-read' && made.op !== 'scalar-read') return 'made';
        const binder = this.binders.get(made.slot.place);
        if (typeof binder === 'number') return this.parameters.get(binder);
        return binder && this.source(binder.value);
    }
}

/**
 * Decides which shared parameters a function owns, because it keeps them on every path that
 * returns, and marks it and the calls that name it. The caller then has nothing to drop after the
 * call, which can be a loop if it is the last thing done. Paths that throw or never return do
 * not count: there the function drops what it still holds, as it does a `mut` parameter.
 *
 * This only chooses who holds a reference. A poor choice costs one and is never unsound, since
 * the later passes and the verifiers go by the marks and not by why they are there.
 *
 * Storing a value and returning it both keep it, and so does passing it on to a parameter that is
 * handed over, or taking it apart to build another of its type (`takesApart`). The last one costs
 * a reference for each part when the value has other holders, where looking into it is free. So
 * it counts only if some call may pass the only one: a value that was just made.
 *
 * It supposes that every shared parameter is handed over, and takes back those that turn out not
 * to be kept, until all that are left are. So functions that pass a value around among themselves
 * are handed it if each path out of them keeps it. The host calls the functions in `roots`, which
 * borrow as their type says.
 *
 * Answers which matches have to take their value apart. This comes before calls lend anything
 * and before matches borrow, since it chooses between that and taking.
 */
export function handParameters(
    program: TypedProgram,
    roots: ReadonlySet<string>,
): ReadonlySet<Instruction> {
    const functions = new Map<string, Body>();
    const handed = new Set<Parameter>();
    /** The function that `call` names, if it names one of the program's. */
    const named = (call: Call, from: Body): Body | undefined => {
        const callee = from.made.get(call.callee);
        return callee?.op === 'global' ? functions.get(callee.instance.definition) : undefined;
    };
    const isHanded = (call: Call, from: Body, n: number): boolean =>
        handed.has(named(call, from)?.parameters.get(n)!);
    const bodies = program.units.flatMap((unit) => {
        const defined = unit.definition && !roots.has(unit.id) ? definedFunction(unit) : undefined;
        return [undefined, ...unit.functions].map((f) => {
            const body = new Body(unit, f ? f.body : unit.entry, f, isHanded);
            if (f && f === defined) functions.set(unit.definition!, body);
            return body;
        });
    });
    for (const body of functions.values())
        for (const n of borrowedArguments(body.f!.type))
            body.parameters.set(n, { body, n, calls: [] });
    for (const from of bodies)
        for (const call of from.calls)
            named(call, from)?.parameters.forEach(({ calls }, n) =>
                calls.push({ from, arg: call.args[n]! }),
            );
    for (const { parameters } of functions.values())
        for (const p of parameters.values()) if (p.calls.length) handed.add(p);

    const apart = new Map<Parameter, readonly Case[]>();
    /** Take back what `doubtful` holds and is not kept, and then what was only kept because of it. */
    const settle = (doubtful: Set<Parameter>): void => {
        for (const p of doubtful) {
            doubtful.delete(p);
            if (!handed.has(p)) continue;
            const matches = p.body.keeps(p.n);
            if (matches) apart.set(p, matches);
            else takeBack(p, doubtful);
        }
    };
    const takeBack = (p: Parameter, doubtful: Set<Parameter>): void => {
        handed.delete(p);
        for (const { from } of p.calls) from.parameters.forEach((q) => doubtful.add(q));
    };
    /** The parameters that may be given a value just made, by a call or by way of each other. */
    const fresh = (): ReadonlySet<Parameter> => {
        const found = new Set<Parameter>();
        const passes = new Map<Parameter, Parameter[]>([...handed].map((p) => [p, []]));
        for (const p of handed)
            for (const { from, arg } of p.calls) {
                const source = from.source(arg);
                if (source === 'made') found.add(p);
                else if (source) passes.get(source)?.push(p);
            }
        for (const p of found) passes.get(p)!.forEach((q) => found.add(q));
        return found;
    };
    settle(new Set(handed));
    for (;;) {
        const given = fresh();
        const doubtful = new Set<Parameter>();
        const costly = [...handed].filter((p) => apart.get(p)!.length && !given.has(p));
        if (!costly.length) break;
        costly.forEach((p) => takeBack(p, doubtful));
        settle(doubtful);
    }

    for (const { parameters, f } of functions.values()) {
        const positions = [...parameters.values()].filter((p) => handed.has(p)).map((p) => p.n);
        if (positions.length) f!.handed = positions;
    }
    for (const from of bodies)
        for (const call of from.calls) {
            const marked = named(call, from)?.f!.handed;
            if (marked) call.handed = [...marked];
        }
    return new Set([...handed].flatMap((p) => apart.get(p)!));
}
