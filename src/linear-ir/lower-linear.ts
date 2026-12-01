/**
 * Typed IR to linear IR. For each typed-IR place it keeps a tree of what the place holds, so
 * every mutation becomes a new binding. A lens is only a description here: it takes nothing
 * until it is used. The program must be verified typed IR, and the result is not yet
 * verified. The contract is in docs/linear-ir.md.
 */
import { BackendDiagnostic } from '../backend/target.ts';
import { semanticRecord, UNWRAP, type SemanticType, type Step } from '../frontend/elaborated.ts';
import { scalarNativeNames } from '../runtime-values.ts';
import { importName } from '../runtime-imports.ts';
import {
    decodeLiteral,
    irUnit,
    nestedBlocks,
    rewrapped,
    wrapperStep,
    type Cleanup,
    type IRBlock,
    type IRFunction,
    type IRPattern,
    type IRScheme,
    type IRUnit,
    type Instruction,
    type RecordPart,
    type SlotRef,
    type TypedProgram,
    type ValueId,
} from '../typed-ir/typed-ir.ts';
import type {
    Arm,
    Expr,
    LinearFunction,
    LinearProgram,
    LinearUnit,
    Literal,
    Pattern,
    Statement,
    Var,
} from './linear-ir.ts';

/** The natives a lowered program may name, each of which a backend has to provide. */
export const linearNatives = [
    ...scalarNativeNames,
    'dup',
    'charList',
    'panic',
    'assert',
    'print',
    'write',
] as const;
export type LinearNative = (typeof linearNatives)[number];

/**
 * What the parts of a value taken apart are parts of. A record's are its fields in name
 * order and then, if it is open, the record of the others. A wrapper has the one.
 */
type Shape =
    | { kind: 'tuple' }
    | { kind: 'record'; names: string[]; open: boolean }
    | { kind: 'wrapper'; whole: SemanticType & { tag: 'con' } };

/** What a place holds. Moving part of a value out takes it apart. */
type Held =
    | { kind: 'empty' }
    | { kind: 'whole'; var: Var; type: SemanticType }
    | { kind: 'parts'; shape: Shape; items: Held[] };

/** The step from a value of this shape to its part `n`. The others of a record have none. */
const stepAt = (shape: Shape, n: number): Step | undefined =>
    shape.kind === 'tuple' ? n : shape.kind === 'record' ? shape.names[n] : UNWRAP;
/** Which part `step` goes to. */
const partAt = (shape: Shape, step: Step): number =>
    shape.kind === 'tuple'
        ? typeof step === 'number'
            ? step
            : -1
        : shape.kind === 'record'
          ? shape.names.indexOf(step as string)
          : step === UNWRAP || step === 0
            ? 0
            : -1;

/** A lens before it is used: storage it focuses, which it has not read. */
type Lens = { kind: 'direct'; slot: SlotRef } | { kind: 'bundle'; items: Lens[] };

/** A typed-IR temporary. Only a `var` has had any code written for it. */
type Owned =
    /** A unit that is known to be one, which needs no variable until something names it. */
    | { kind: 'unit' }
    | { kind: 'var'; var: Var; type: SemanticType }
    /** The tuple of these, not built unless something needs it whole. */
    | { kind: 'bundle'; parts: Owned[]; type: SemanticType }
    | { kind: 'constant'; value: Literal; type: SemanticType }
    | { kind: 'global'; name: string; type: SemanticType };
type Value = Owned | { kind: 'lens'; lens: Lens };
/** A lens passed to a call, and what the callee leaves in it. */
type LensArgument = { lens: Lens; write: SemanticType };

const EMPTY: Held = { kind: 'empty' };
const UNIT: Owned = { kind: 'unit' };

const unsupported = (construct: string, origin?: string): never => {
    throw new BackendDiagnostic(
        'unsupported-linear',
        `The linear backend does not support ${construct} yet`,
        origin,
    );
};
/** Something verified typed IR cannot do, so the lowering is at fault. */
const broken = (message: string): never => {
    throw new BackendDiagnostic('linear-lowering', `Linear lowering failed: ${message}`);
};

const isFull = (held: Held): boolean =>
    held.kind === 'whole' || (held.kind === 'parts' && held.items.every(isFull));
const isSame = (a: Held, b: Held): boolean =>
    a.kind === 'whole'
        ? b.kind === 'whole' && a.var === b.var
        : a.kind === 'parts'
          ? b.kind === 'parts' &&
            a.items.length === b.items.length &&
            a.items.every((item, n) => isSame(item, b.items[n]!))
          : b.kind === 'empty';

/** One arm of a `match` while its places are being joined with the others'. */
type OpenArm = {
    pattern: Pattern;
    statements: Statement[];
    places: Map<string, Held>;
    result: Owned;
    /** What the arm gives back: its result and the places that it or another arm rebound. */
    returns: Var[];
};

/** Lowers one top-level function or unit entry. */
class Lowering {
    private statements: Statement[] = [];
    private places = new Map<string, Held>();
    private readonly values = new Map<ValueId, Value>();
    /** The types typed IR gives its temporaries, by id. */
    private readonly types = new Map<ValueId, SemanticType>();
    /** Variables not yet named after anything in the source, which a binding may rename. */
    private readonly unnamed = new WeakSet<Var>();
    private next = 0;

    constructor(
        /** The constructors, which say what a wrapper holds. */
        private readonly imports: readonly IRScheme[],
        private readonly unit: IRUnit,
        /** The linear name of each definition. */
        private readonly definitions: ReadonlyMap<string, string>,
        body: IRBlock,
    ) {
        const index = (block: IRBlock): void =>
            block.instructions.forEach((i) => {
                if ('out' in i && i.out.type.tag === 'plain')
                    this.types.set(i.out.id, i.out.type.value);
                nestedBlocks(i).forEach(index);
            });
        index(body);
    }

    /** The entry block of a unit. */
    entry(): LinearUnit {
        const result = this.var(this.block(boundary(this.unit.entry)));
        return { entry: { statements: this.statements, result } };
    }

    function(name: string, fn: IRFunction): LinearFunction {
        if (fn.captures.length) unsupported('closures', fn.origin);
        if (fn.type.result.tag === 'flow') unsupported('lens results', fn.origin);
        /** The places of the lens parameters, in order: their final values are returned. */
        const lenses: string[] = [];
        const owned: { param: Var; pattern: IRPattern }[] = [];
        const params = fn.parameters.map(({ pattern, lensPlace }, i) => {
            const type = fn.type.args[i]!;
            if (lensPlace !== undefined) {
                if (type.tag !== 'flow') return broken('a lens parameter without a lens type');
                if (type.owned) unsupported('owned lens parameters', fn.origin);
                // The names in its pattern are paths into it, so they need no code.
                this.checkAliases(pattern, fn.origin);
                const slot = { place: lensPlace, path: [] };
                const name = this.nameOf(slot);
                const param = this.fresh(name === 't' ? 'p' : name, false);
                this.places.set(lensPlace, { kind: 'whole', var: param, type: type.read });
                lenses.push(lensPlace);
                return param;
            }
            // A name takes the argument as it is; any other pattern takes it apart.
            const param = this.fresh(
                pattern.kind === 'bind' ? this.nameOf(pattern.slot) : 'p',
                false,
            );
            owned.push({ param, pattern });
            return param;
        });
        for (const { param, pattern } of owned)
            if (pattern.kind === 'bind')
                this.places.set(pattern.slot.place, {
                    kind: 'whole',
                    var: param,
                    type: pattern.type,
                });
            else this.bind({ kind: 'var', var: param, type: pattern.type }, pattern, fn.origin);
        const restored = new Map<string, Owned>();
        let result = this.block(fn.body, restored);
        if (lenses.length) {
            const items = [
                this.var(result),
                ...lenses.map((place) =>
                    this.var(restored.get(place) ?? broken('a lens parameter is not restored')),
                ),
            ];
            result = {
                kind: 'var',
                var: this.let('t', { op: 'tuple', items }),
                type: irUnit(),
            };
        }
        const returned = this.var(result);
        this.returnDirectly(returned);
        return { name, params, body: { statements: this.statements, result: returned } };
    }

    /**
     * Turns `let (a, b) = e` followed by the result `(a, b)` into the result `e`, which is
     * how a function or arm ends when its last call or `match` already gives what it
     * returns.
     */
    private returnDirectly(result: Var): void {
        const [earlier, last] = this.statements.slice(-2);
        if (earlier?.op !== 'let' || last?.op !== 'let') return;
        const { pattern } = earlier,
            { value } = last;
        if (
            pattern.kind !== 'tuple' ||
            value.op !== 'tuple' ||
            last.pattern.kind !== 'bind' ||
            last.pattern.var !== result ||
            pattern.items.length !== value.items.length ||
            !pattern.items.every((p, n) => p.kind === 'bind' && p.var === value.items[n])
        )
            return;
        this.statements.splice(-2, 2, { ...earlier, pattern: last.pattern });
    }

    /** Checks that a lens parameter's pattern only names parts of what it focuses. */
    private checkAliases(pattern: IRPattern, origin: string): void {
        switch (pattern.kind) {
            case 'bind':
            case 'drop':
                return;
            case 'tuple':
                pattern.items.forEach((item) => this.checkAliases(item, origin));
                return;
            case 'record':
                // Verified typed IR gives a lens pattern no `rest`.
                pattern.fields.forEach((f) => this.checkAliases(f.pattern, origin));
                return;
            case 'literal':
            case 'constructor':
            case 'variant':
            case 'others':
                return unsupported('a refutable lens parameter pattern', origin);
        }
    }

    // Variables and statements.

    private fresh(hint: string, unnamed = hint === 't' || hint === 'r'): Var {
        const made = { id: `v${this.next++}`, hint };
        if (unnamed) this.unnamed.add(made);
        return made;
    }

    /** Names a variable after the source, if nothing has yet. */
    private rename(v: Var, hint: string): void {
        if (hint !== 't' && this.unnamed.delete(v)) v.hint = hint;
    }

    private let(hint: string, value: Expr): Var {
        const made = this.fresh(hint);
        this.statements.push({ op: 'let', pattern: { kind: 'bind', var: made }, value });
        return made;
    }

    /** The variable holding a value, writing the code that makes it if there is none yet. */
    private var(value: Owned, hint = 't'): Var {
        switch (value.kind) {
            case 'var':
                this.rename(value.var, hint);
                return value.var;
            case 'unit':
                return this.let(hint, { op: 'tuple', items: [] });
            case 'bundle': {
                const items = value.parts.map((part) => this.var(part));
                return this.let(hint, { op: 'tuple', items });
            }
            case 'constant':
                return this.let(hint, { op: 'constant', value: value.value });
            case 'global':
                return this.let(hint, { op: 'global', name: value.name });
        }
    }

    private drop(v: Var): void {
        this.statements.push({ op: 'drop', value: v });
    }

    /** Discards a value: only a variable has anything to discard. */
    private discard(value: Owned): void {
        if (value.kind === 'var') this.drop(value.var);
        else if (value.kind === 'bundle') value.parts.forEach((part) => this.discard(part));
    }

    /**
     * Takes `v` apart. A variable with no name of its own is not worth showing, so the
     * pattern goes where the last statement binds it.
     */
    private destructure(v: Var, pattern: Pattern): void {
        const last = this.statements.at(-1);
        if (this.unnamed.has(v) && last?.op === 'let') {
            let found = false;
            const substitute = (p: Pattern): Pattern => {
                if (p.kind === 'bind') {
                    if (p.var !== v) return p;
                    found = true;
                    return pattern;
                }
                if (p.kind === 'tuple' || p.kind === 'construct')
                    return { ...p, items: p.items.map(substitute) };
                if (p.kind === 'record')
                    return {
                        ...p,
                        fields: p.fields.map((f) => ({ ...f, pattern: substitute(f.pattern) })),
                        ...(p.rest ? { rest: substitute(p.rest) } : {}),
                    };
                return p;
            };
            const replaced = substitute(last.pattern);
            if (found) {
                this.statements[this.statements.length - 1] = { ...last, pattern: replaced };
                return;
            }
        }
        this.statements.push({ op: 'let', pattern, value: { op: 'use', value: v } });
    }

    // Places.

    /** What the source calls the storage at `slot`, or failing that what holds it. */
    private nameOf(slot: SlotRef): string {
        const here = this.unit.bindings.filter(
            (b) =>
                b.place === slot.place &&
                b.path.length === slot.path.length &&
                b.path.every((step, n) => step === slot.path[n]),
        );
        const found = here.find((b) => b.borrow === slot.permit) ?? here[0];
        if (found && /^[A-Za-z][A-Za-z0-9_']*$/.test(found.name)) return found.name;
        if (!slot.path.length) return 't';
        // A field has a name of its own.
        const step = slot.path.at(-1)!;
        if (typeof step === 'string' && step !== UNWRAP) return step;
        return this.nameOf({ ...slot, path: slot.path.slice(0, -1) });
    }

    /** The parts of a value of type `type`, with what each holds. */
    private shapeOf(type: SemanticType): { shape: Shape; types: SemanticType[] } {
        switch (type.tag) {
            case 'tuple':
                return { shape: { kind: 'tuple' }, types: type.items };
            case 'record':
                return {
                    shape: {
                        kind: 'record',
                        names: type.fields.map((f) => f.name),
                        open: !!type.rest,
                    },
                    types: [...type.fields.map((f) => f.type), ...(type.rest ? [type.rest] : [])],
                };
            case 'con': {
                const wrapper = wrapperStep(this.imports, type, UNWRAP);
                if (!wrapper) return broken(`a path into a ${type.name}, which is not a wrapper`);
                return {
                    shape: { kind: 'wrapper', whole: wrapper.whole },
                    types: [wrapper.held],
                };
            }
            default:
                return broken(`a path into a value of ${type.tag} type`);
        }
    }

    /** The pattern that takes a value of this shape apart into `parts`. */
    private shapePattern(shape: Shape, parts: Var[]): Pattern {
        const all = parts.map((v): Pattern => ({ kind: 'bind', var: v }));
        switch (shape.kind) {
            case 'tuple':
                return { kind: 'tuple', items: all };
            case 'record':
                return {
                    kind: 'record',
                    fields: shape.names.map((name, n) => ({ name, pattern: all[n]! })),
                    ...(shape.open ? { rest: all[shape.names.length]! } : {}),
                };
            case 'wrapper':
                return { kind: 'construct', name: shape.whole.name, items: all };
        }
    }

    /** Takes a whole value at `slot` apart, so that a part of it can move. */
    private split(held: Held & { kind: 'whole' }, slot: SlotRef): Held & { kind: 'parts' } {
        const { shape, types } = this.shapeOf(held.type);
        const items = types.map((type, n) => {
            const step = stepAt(shape, n);
            const hint =
                step === undefined ? 'rest' : this.nameOf({ ...slot, path: [...slot.path, step] });
            return { type, var: this.fresh(hint) };
        });
        this.destructure(
            held.var,
            this.shapePattern(
                shape,
                items.map((item) => item.var),
            ),
        );
        return {
            kind: 'parts',
            shape,
            items: items.map((item) => ({ kind: 'whole', ...item })),
        };
    }

    private root(slot: SlotRef): Held {
        return this.places.get(slot.place) ?? broken(`no place ${slot.place}`);
    }

    /** Replaces what is at `slot`, giving what was there. */
    private exchange(slot: SlotRef, replacement: Held): Held {
        let old: Held = EMPTY;
        const visit = (held: Held, depth: number): Held => {
            if (depth === slot.path.length) {
                old = held;
                return replacement;
            }
            const parts =
                held.kind === 'parts'
                    ? held
                    : held.kind === 'whole'
                      ? this.split(held, { ...slot, path: slot.path.slice(0, depth) })
                      : broken('a path into an empty place');
            const at = partAt(parts.shape, slot.path[depth]!);
            if (!parts.items[at]) return broken('a path outside what a value holds');
            return {
                ...parts,
                items: parts.items.map((item, n) => (n === at ? visit(item, depth + 1) : item)),
            };
        };
        this.places.set(slot.place, visit(this.root(slot), 0));
        return old;
    }

    /** Whether `slot` is inside storage that has not been moved out as a whole. */
    private reaches(slot: SlotRef): boolean {
        let held = this.root(slot);
        for (const step of slot.path) {
            if (held.kind === 'empty') return false;
            if (held.kind === 'whole') return true;
            held =
                held.items[partAt(held.shape, step)] ?? broken('a path outside what a value holds');
        }
        return true;
    }

    /** One value for what is held at `slot`, with a unit in each emptied part. */
    private assemble(held: Held, slot: SlotRef): Owned {
        switch (held.kind) {
            case 'empty':
                return UNIT;
            case 'whole':
                return { kind: 'var', var: held.var, type: held.type };
            case 'parts': {
                const { shape } = held;
                const parts = held.items.map((item, n) => {
                    const step = stepAt(shape, n);
                    return this.assemble(item, {
                        ...slot,
                        path: step === undefined ? slot.path : [...slot.path, step],
                    });
                });
                const items = parts.map((part) => this.var(part));
                return this.rebuild(shape, items, parts.map(typeOf), this.nameOf(slot));
            }
        }
    }

    /** The value of this shape that holds `items`. */
    private rebuild(shape: Shape, items: Var[], types: SemanticType[], hint: string): Owned {
        const made = (value: Expr, type: SemanticType): Owned => ({
            kind: 'var',
            var: this.let(hint, value),
            type,
        });
        switch (shape.kind) {
            case 'tuple':
                return made({ op: 'tuple', items }, { tag: 'tuple', items: types });
            case 'record': {
                const { names } = shape;
                const fields = names.map((name, n) => ({ name, value: items[n]! }));
                const type = semanticRecord(
                    names.map((name, n) => ({ name, type: types[n]! })),
                    shape.open ? types[names.length] : undefined,
                );
                const rest = shape.open ? { rest: items[names.length]! } : {};
                return made({ op: 'record', fields, ...rest }, type);
            }
            case 'wrapper':
                return made(
                    { op: 'construct', name: shape.whole.name, items },
                    rewrapped(this.imports, shape.whole, types[0]!),
                );
        }
    }

    private dropHeld(held: Held): void {
        if (held.kind === 'whole') this.drop(held.var);
        else if (held.kind === 'parts') held.items.forEach((item) => this.dropHeld(item));
    }

    // Lenses.

    private takeFocus(lens: Lens): Owned {
        if (lens.kind === 'direct')
            return this.assemble(this.exchange(lens.slot, EMPTY), lens.slot);
        if (!lens.items.length) return UNIT;
        const parts = lens.items.map((item) => this.takeFocus(item));
        return { kind: 'bundle', parts, type: { tag: 'tuple', items: parts.map(typeOf) } };
    }

    private lensName(lens: Lens): string {
        return lens.kind === 'direct' ? this.nameOf(lens.slot) : 't';
    }

    /** Puts a value into what a lens focuses, which has been taken. */
    private putFocus(lens: Lens, value: Owned): void {
        if (lens.kind === 'direct') {
            // A place holding only a unit is as good as empty, and needs no variable.
            const held: Held =
                value.kind === 'unit'
                    ? EMPTY
                    : {
                          kind: 'whole',
                          var: this.var(value, this.nameOf(lens.slot)),
                          type: value.type,
                      };
            if (this.exchange(lens.slot, held).kind !== 'empty')
                broken('a value is put over another');
            return;
        }
        if (!lens.items.length) {
            this.discard(value);
            return;
        }
        const type = typeOf(value);
        if (type.tag !== 'tuple' || type.items.length !== lens.items.length)
            return broken('a bundle is given something other than its tuple');
        const whole = this.var(value);
        const parts = lens.items.map((item) => this.fresh(this.lensName(item)));
        this.destructure(whole, {
            kind: 'tuple',
            items: parts.map((v) => ({ kind: 'bind', var: v })),
        });
        lens.items.forEach((item, n) =>
            this.putFocus(item, { kind: 'var', var: parts[n]!, type: type.items[n]! }),
        );
    }

    // Temporaries.

    private take(id: ValueId): Value {
        const value = this.values.get(id) ?? broken(`no temporary ${id}`);
        this.values.delete(id);
        return value;
    }

    private owned(id: ValueId): Owned {
        const value = this.take(id);
        return value.kind === 'lens' ? broken(`${id} is a lens`) : value;
    }

    private lens(id: ValueId): Lens {
        const value = this.take(id);
        return value.kind === 'lens' ? value.lens : broken(`${id} is not a lens`);
    }

    /** Variables for several temporaries, made in order. */
    private vars(ids: ValueId[]): Var[] {
        return ids.map((id) => this.var(this.owned(id)));
    }

    // Patterns.

    /**
     * A linear pattern for `pattern`, putting what it names into places. Variables for what
     * it discards go in `discarded`, to be dropped once the pattern has bound them.
     */
    private pattern(pattern: IRPattern, discarded: Var[], origin: string): Pattern {
        const all = (items: IRPattern[]) =>
            items.map((item) => this.pattern(item, discarded, origin));
        switch (pattern.kind) {
            case 'bind': {
                if (pattern.slot.path.length) return broken('a binding of part of a place');
                const made = this.fresh(this.nameOf(pattern.slot), false);
                this.places.set(pattern.slot.place, {
                    kind: 'whole',
                    var: made,
                    type: pattern.type,
                });
                return { kind: 'bind', var: made };
            }
            case 'drop': {
                // The IR has no wildcard, so this names what it then drops.
                const made = this.fresh('_', false);
                discarded.push(made);
                return { kind: 'bind', var: made };
            }
            // A value is a label and what it holds, whatever type it has.
            case 'others':
                return this.pattern(pattern.inner, discarded, origin);
            case 'literal':
                return {
                    kind: 'literal',
                    value:
                        typeof pattern.value === 'object'
                            ? decodeLiteral(pattern.value)
                            : pattern.value,
                };
            case 'tuple':
                return { kind: 'tuple', items: all(pattern.items) };
            case 'constructor':
            case 'variant':
                return { kind: 'construct', name: pattern.name, items: all(pattern.items) };
            case 'record': {
                const fields = pattern.fields.map((f) => ({
                    name: f.name,
                    pattern: this.pattern(f.pattern, discarded, origin),
                }));
                // A linear pattern without `rest` matches a record with just these fields,
                // so any others the source leaves out are bound, and dropped.
                const { type } = pattern;
                const others =
                    type.tag === 'variable' ||
                    (type.tag === 'record' &&
                        (!!type.rest ||
                            type.fields.some((f) => !fields.some((g) => g.name === f.name))));
                const rest: IRPattern | undefined =
                    pattern.rest ?? (others ? { kind: 'drop', type } : undefined);
                return {
                    kind: 'record',
                    fields,
                    ...(rest ? { rest: this.pattern(rest, discarded, origin) } : {}),
                };
            }
        }
    }

    private bind(value: Owned, pattern: IRPattern, origin: string): void {
        switch (pattern.kind) {
            case 'bind': {
                if (pattern.slot.path.length) return broken('a binding of part of a place');
                const name = this.nameOf(pattern.slot);
                this.places.set(
                    pattern.slot.place,
                    value.kind === 'unit'
                        ? EMPTY
                        : { kind: 'whole', var: this.var(value, name), type: pattern.type },
                );
                return;
            }
            case 'drop':
                this.discard(value);
                return;
            case 'others':
                return this.bind(value, pattern.inner, origin);
            case 'tuple':
                if (!pattern.items.length) return this.bind(value, { ...pattern, kind: 'drop' }, origin); // prettier-ignore
            // Falls through: any other tuple is taken apart.
            case 'literal':
            case 'constructor':
            case 'variant':
            case 'record': {
                const whole = this.var(value);
                const discarded: Var[] = [];
                this.destructure(whole, this.pattern(pattern, discarded, origin));
                discarded.forEach((v) => this.drop(v));
                return;
            }
        }
    }

    // Blocks.

    /** A block's result, taken before its cleanup runs. */
    private block(block: IRBlock, restored?: Map<string, Owned>): Owned {
        for (const instruction of block.instructions) this.instruction(instruction);
        const result = this.owned(block.result);
        for (const cleanup of block.cleanup) this.cleanup(cleanup, block.origin, restored);
        return result;
    }

    private cleanup(cleanup: Cleanup, origin: string, restored?: Map<string, Owned>): void {
        switch (cleanup.kind) {
            case 'drop-place':
                if (this.reaches(cleanup.slot)) this.dropHeld(this.exchange(cleanup.slot, EMPTY));
                return;
            case 'release':
                // Every loan so far is of a direct lens, which wrote to its owner as it went.
                return;
            case 'end':
                return unsupported('owned lenses', origin);
            case 'restored': {
                if (!restored) return broken('a restored parameter outside a function body');
                const value = this.assemble(this.exchange(cleanup.slot, EMPTY), cleanup.slot);
                restored.set(cleanup.slot.place, value);
                return;
            }
        }
    }

    private instruction(i: Instruction): void {
        if (i.op === 'bind') {
            this.bind(this.owned(i.value), i.pattern, i.origin);
            return;
        }
        if (i.op === 'borrow') {
            const loan = this.unit.loans.find((l) => l.id === i.loan) ?? broken('a missing loan');
            // A direct loan's aliases name the owner's own storage.
            if (loan.owners || this.lens(i.lens).kind !== 'direct')
                unsupported('computed loans', i.origin);
            return;
        }
        const result = this.produce(i);
        this.values.set(i.out.id, result);
    }

    private produce(i: Exclude<Instruction, { op: 'bind' | 'borrow' }>): Value {
        const type = (): SemanticType =>
            i.out.type.tag === 'plain' ? i.out.type.value : broken('a lens where a value belongs');
        const made = (value: Expr): Value => ({
            kind: 'var',
            var: this.let('t', value),
            type: type(),
        });
        switch (i.op) {
            case 'constant':
                return i.value === null
                    ? UNIT
                    : {
                          kind: 'constant',
                          value: typeof i.value === 'object' ? decodeLiteral(i.value) : i.value,
                          type: type(),
                      };
            case 'string': {
                if (!i.parts.length) return { kind: 'constant', value: i.head, type: type() };
                const parts = i.parts.map((p) => ({
                    value: this.var(this.owned(p.value)),
                    tail: p.tail,
                }));
                return made({ op: 'string', head: i.head, parts });
            }
            case 'tuple': {
                const out = type();
                // A record is written as its values in name order.
                if (out.tag === 'record') {
                    const values = this.vars(i.items);
                    return made({
                        op: 'record',
                        fields: out.fields.map((f, n) => ({ name: f.name, value: values[n]! })),
                    });
                }
                return i.items.length ? made({ op: 'tuple', items: this.vars(i.items) }) : UNIT;
            }
            case 'construct':
            case 'variant':
                return made({ op: 'construct', name: i.name, items: this.vars(i.items) });
            case 'global':
                return { kind: 'global', name: this.global(i), type: type() };
            // It only changes a type: what a function may throw, or needs of nothing. A real
            // dependency is read by `need`, which is rejected.
            case 'widen':
                return this.take(i.value);
            case 'move': {
                if (!this.reaches(i.slot)) return broken('a move out of an empty place');
                return this.assemble(this.exchange(i.slot, EMPTY), i.slot);
            }
            case 'acquire':
                return { kind: 'lens', lens: { kind: 'direct', slot: i.slot } };
            case 'lens-tuple':
                return {
                    kind: 'lens',
                    lens: { kind: 'bundle', items: i.items.map((id) => this.lens(id)) },
                };
            case 'swap': {
                const lens = this.lens(i.lens),
                    replacement = this.owned(i.value);
                const old = this.takeFocus(lens);
                this.putFocus(lens, replacement);
                return old;
            }
            case 'call':
                return this.call(i);
            case 'scope':
                if (i.out.type.tag === 'flow') return unsupported('lens-valued scopes', i.origin);
                return this.block(i.body);
            case 'case':
                if (i.out.type.tag === 'flow') return unsupported('lens-valued matches', i.origin);
                return this.match(i);
            case 'case-focus':
                return unsupported('borrowed matches', i.origin);
            case 'lens-construct':
            case 'lens-variant':
                return unsupported('constructor lenses', i.origin);
            case 'aslens':
                return unsupported('temporary lenses', i.origin);
            case 'closure':
                return unsupported('closures', i.origin);
            case 'give':
                return unsupported('owned lenses', i.origin);
            case 'record':
                return this.update(i);
            case 'throw':
                return unsupported('`throw`', i.origin);
            case 'try':
                return unsupported('`try`', i.origin);
            case 'need':
            case 'inject':
            case 'supply':
                return unsupported('dependencies', i.origin);
        }
    }

    /**
     * A record update: its parts apply in order to an empty record. A spread takes its source
     * apart, and the fields that are left, with those of an open source's others, are built
     * into the result.
     */
    private update(i: Instruction & { op: 'record' }): Value {
        const fields = new Map<string, Owned>();
        /** The record of the fields of an open source that its type does not list. */
        let rest: { var: Var; type: SemanticType } | undefined;
        const keep = (v: Var, type: SemanticType): void => {
            if (rest) broken('a record update that spreads two open records');
            rest = { var: v, type };
        };
        for (const [at, part] of i.parts.entries()) {
            if (part.kind === 'field') {
                const value = part.value === undefined ? undefined : this.owned(part.value);
                const old = fields.get(part.name);
                if (old && part.op !== 'extend') this.discard(old);
                if (part.op === 'remove') fields.delete(part.name);
                else fields.set(part.name, value!);
                continue;
            }
            let held: Held;
            let slot: SlotRef | undefined;
            if ('slot' in part.source) {
                slot = part.source.slot;
                held = this.exchange(slot, EMPTY);
            } else {
                const value = this.owned(part.source.value);
                held = { kind: 'whole', var: this.var(value), type: typeOf(value) };
            }
            // A bare row shows no fields: all of it is the others.
            if (part.type.tag === 'variable') {
                if (held.kind !== 'whole') return broken('a spread of a row taken apart');
                keep(held.var, part.type);
                continue;
            }
            if (part.type.tag !== 'record')
                return unsupported('a spread of a non-record', i.origin);
            if (held.kind === 'whole')
                held = this.split({ ...held, type: part.type }, slot ?? { place: '', path: [] });
            if (held.kind !== 'parts' || held.shape.kind !== 'record')
                return broken('a spread of something other than a record');
            const { names, open } = held.shape;
            for (const [n, name] of names.entries()) {
                const item = held.items[n]!;
                // What a later part removes or replaces is dropped where it is, in however
                // many pieces. An emptied field must be one of these. A place that holds
                // only a unit looks empty too, and may be kept: it is read as a unit.
                if (i.parts.slice(at + 1).some((later) => replaces(later, name))) {
                    this.dropHeld(item);
                    fields.set(name, UNIT);
                    continue;
                }
                const path = [...(slot?.path ?? []), name];
                fields.set(name, this.assemble(item, { place: slot?.place ?? '', path }));
            }
            if (open) {
                const others = held.items[names.length]!;
                if (others.kind !== 'whole') return broken('the others of a record are not whole');
                keep(others.var, others.type);
            }
        }
        if (i.out.type.tag !== 'plain') return broken('a record update that gives a lens');
        const type = i.out.type.value;
        if (rest && !fields.size) return { kind: 'var', var: rest.var, type };
        const names = [...fields.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const values = names.map((name) => this.var(fields.get(name)!, name));
        return {
            kind: 'var',
            var: this.let('t', {
                op: 'record',
                fields: names.map((name, n) => ({ name, value: values[n]! })),
                ...(rest ? { rest: rest.var } : {}),
            }),
            type,
        };
    }

    private global(i: Instruction & { op: 'global' }): string {
        const definition = i.instance.definition;
        if (definition.startsWith('native/')) {
            const name = importName(definition);
            if (i.out.type.tag !== 'plain' || i.out.type.value.tag !== 'fn')
                return unsupported('native constants', i.origin);
            if (!(linearNatives as readonly string[]).includes(name))
                return unsupported(`the native \`${name}\``, i.origin);
            return name;
        }
        return this.definitions.get(definition) ?? unsupported(`the global ${definition}`, i.origin); // prettier-ignore
    }

    private call(i: Instruction & { op: 'call' }): Value {
        if (i.share) return unsupported('dual mode', i.origin);
        if (i.detached) return unsupported('tasks', i.origin);
        // Nothing can catch yet, so what an error would unwind is never needed.
        const signature = this.types.get(i.callee);
        const callee = this.owned(i.callee);
        if (callee.kind !== 'global') return unsupported('indirect calls', i.origin);
        if (signature?.tag !== 'fn') return broken('a callee that is not a function');
        if (signature.result.tag === 'flow') return unsupported('lens results', i.origin);
        const result = signature.result.value;
        const args = i.args.map((id, n): { value: Owned } | LensArgument => {
            const parameter = signature.args[n]!;
            const value = this.take(id);
            if (parameter.tag !== 'flow')
                return value.kind === 'lens' ? broken('a lens passed as a value') : { value };
            if (parameter.owned) return unsupported('owned lens parameters', i.origin);
            return value.kind === 'lens'
                ? { lens: value.lens, write: parameter.write }
                : broken('a value passed as a lens');
        });
        const fn = this.var(callee);
        // A lens argument is read here, once everything else has been evaluated.
        const passed = args.map((a) => this.var('lens' in a ? this.takeFocus(a.lens) : a.value));
        const call: Expr = { op: 'call', callee: fn, args: passed };
        const lenses = args.flatMap((a): LensArgument[] => ('lens' in a ? [a] : []));
        if (!lenses.length) return { kind: 'var', var: this.let('t', call), type: result };
        const returned = this.fresh('r');
        const finals = lenses.map((a) => ({ ...a, var: this.fresh(this.lensName(a.lens)) }));
        this.statements.push({
            op: 'let',
            pattern: {
                kind: 'tuple',
                items: [returned, ...finals.map((f) => f.var)].map((v) => ({
                    kind: 'bind',
                    var: v,
                })),
            },
            value: call,
        });
        for (const final of finals)
            this.putFocus(final.lens, { kind: 'var', var: final.var, type: final.write });
        return { kind: 'var', var: returned, type: result };
    }

    /**
     * An owned match. Each arm is lowered from the same places, and then returns, after its
     * result, every place that some arm rebound.
     */
    private match(i: Instruction & { op: 'case' }): Value {
        const scrutinee = this.var(this.owned(i.value));
        const before = this.places,
            outer = this.statements;
        const arms: OpenArm[] = i.cases.map((arm) => {
            this.places = new Map(before);
            this.statements = [];
            const discarded: Var[] = [];
            const pattern = this.pattern(arm.pattern, discarded, i.origin);
            discarded.forEach((v) => this.drop(v));
            const result = this.block(arm.body);
            return {
                pattern,
                statements: this.statements,
                places: this.places,
                result,
                returns: [],
            };
        });
        const inArm = <T>(arm: OpenArm, work: () => T): T => {
            this.statements = arm.statements;
            this.places = arm.places;
            return work();
        };
        const rebound: Var[] = [];
        /** The state after the match of what each arm leaves at `slot`. */
        const join = (earlier: Held | undefined, held: Held[], slot: SlotRef): Held => {
            if (earlier && held.every((h) => isSame(h, earlier))) return earlier;
            // Whatever one arm lost is gone afterwards, so the others drop it.
            if (held.some((h) => h.kind === 'empty')) {
                arms.forEach((arm, n) => inArm(arm, () => this.dropHeld(held[n]!)));
                return EMPTY;
            }
            const splitBefore = earlier?.kind === 'parts' && held.every((h) => h.kind === 'parts');
            if (!splitBefore && held.every(isFull)) {
                let type: SemanticType | undefined;
                arms.forEach((arm, n) =>
                    inArm(arm, () => {
                        const value = this.assemble(held[n]!, slot);
                        type ??= typeOf(value);
                        arm.returns.push(this.var(value));
                    }),
                );
                const joined = this.fresh(this.nameOf(slot), false);
                rebound.push(joined);
                return { kind: 'whole', var: joined, type: type! };
            }
            const parts = arms.map((arm, n) => {
                const h = held[n]!;
                if (h.kind === 'parts') return h;
                return inArm(arm, () => this.split(h as Held & { kind: 'whole' }, slot));
            });
            const { shape, items } = parts[0]!;
            if (parts.some((p) => p.items.length !== items.length))
                return broken('the arms of a match leave different parts in a place');
            return {
                kind: 'parts',
                shape,
                items: items.map((_, k) => {
                    const step = stepAt(shape, k);
                    return join(
                        earlier?.kind === 'parts' ? earlier.items[k] : undefined,
                        parts.map((p) => p.items[k]!),
                        { ...slot, path: step === undefined ? slot.path : [...slot.path, step] },
                    );
                }),
            };
        };
        const after = new Map(before);
        for (const [place, held] of before)
            after.set(
                place,
                join(
                    held,
                    arms.map((arm) => arm.places.get(place)!),
                    { place, path: [] },
                ),
            );
        const unit = arms.every((arm) => arm.result.kind === 'unit');
        const closed: Arm[] = arms.map((arm) =>
            inArm(arm, () => {
                if (!unit) arm.returns.unshift(this.var(arm.result));
                const result =
                    arm.returns.length === 1
                        ? arm.returns[0]!
                        : this.let('t', { op: 'tuple', items: arm.returns });
                this.returnDirectly(result);
                return { pattern: arm.pattern, body: { statements: arm.statements, result } };
            }),
        );
        this.places = after;
        this.statements = outer;
        const result = unit ? undefined : this.fresh('t');
        const bound: Pattern[] = [...(result ? [result] : []), ...rebound].map((v) => ({
            kind: 'bind',
            var: v,
        }));
        this.statements.push({
            op: 'let',
            pattern: bound.length === 1 ? bound[0]! : { kind: 'tuple', items: bound },
            value: { op: 'match', value: scrutinee, arms: closed },
        });
        if (!result) return UNIT;
        if (i.out.type.tag !== 'plain') return broken('a match that gives a lens');
        return { kind: 'var', var: result, type: i.out.type.value };
    }
}

/**
 * The checker requires a `try` around anything that can fail, so a program that so much as
 * divides has one. Where it is the last thing an entry does, only the host sees its result,
 * and it is lowered as its body alone: nothing can be caught yet, so a failure ends the run
 * there. Every other `try` is rejected.
 */
function boundary(entry: IRBlock): IRBlock {
    const last = entry.instructions.at(-1);
    return last?.op === 'try' && last.out.id === entry.result && !entry.cleanup.length
        ? {
              ...entry,
              instructions: [
                  ...entry.instructions.slice(0, -1),
                  { op: 'scope', origin: last.origin, out: last.out, body: last.body },
              ],
          }
        : entry;
}

/** Whether a part of a record update discards what the record had as `name`. */
const replaces = (part: RecordPart, name: string): boolean =>
    part.kind === 'field' && part.op !== 'extend' && part.name === name;

const typeOf = (value: Owned): SemanticType => (value.kind === 'unit' ? irUnit() : value.type);

/**
 * Names for the definitions: what the source calls them, unless a native or another
 * definition has that name.
 */
function definitionNames(program: TypedProgram): Map<string, string> {
    const taken = new Set<string>(linearNatives);
    const names = new Map<string, string>();
    for (const unit of program.units) {
        if (!unit.definition) continue;
        const base = unit.definition.replace(/^unit\/definition\//, '');
        let name = base;
        for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
        taken.add(name);
        names.set(unit.definition, name);
    }
    return names;
}

/**
 * Lowers a verified typed program. What it does not support raises `unsupported-linear`,
 * naming the construct. The caller verifies the result.
 */
export function lowerLinearProgram(program: TypedProgram): LinearProgram {
    const definitions = definitionNames(program);
    const linear: LinearProgram = { functions: [], units: [] };
    for (const unit of program.units) {
        if (!unit.definition) {
            linear.units.push(new Lowering(program.imports, unit, definitions, unit.entry).entry());
            continue;
        }
        // A definition's entry only makes its function.
        const [made, ...rest] = unit.entry.instructions;
        const fn =
            made?.op === 'closure' && !rest.length && !made.captures.length
                ? unit.functions.find((f) => f.id === made.function)
                : undefined;
        if (!fn) return unsupported('this definition', unit.entry.origin);
        linear.functions.push(
            new Lowering(program.imports, unit, definitions, fn.body).function(
                definitions.get(unit.definition)!,
                fn,
            ),
        );
    }
    return linear;
}
