import { runtimeDefinition } from '../runtime-services.ts';
import {
    reportingDescriptors,
    reportingDescriptor,
    type ReportingDescriptor,
} from '../reporting.ts';
/**
 * Typed IR to linear IR. For each typed-IR place it keeps a tree of what the place holds, so
 * every mutation becomes a new binding. A lens is only a description here: it takes nothing
 * until it is used. A call that may throw divides what is being written into the paths that
 * return and that threw. The program must be verified typed IR, and the result is not yet
 * verified. The contract is in docs/linear-ir.md.
 */
import { BackendDiagnostic } from '../backend/target.ts';
import { structuralEqual } from '../structural-equal.ts';
import {
    semanticRecord,
    UNWRAP,
    type SemanticFlow,
    type SemanticType,
    type Step,
} from '../frontend/elaborated.ts';
import { scalarNativeNames } from '../runtime-values.ts';
import { everyArm, onePattern, withArmsExpanded } from '../typed-ir/expand-arms.ts';
import {
    decodeLiteral,
    irUnit,
    nestedBlocks,
    rewrapped,
    type Cleanup,
    type IRBlock,
    type IRFunction,
    type IRArmPattern,
    type IRPattern,
    type IRScheme,
    type IRUnit,
    type Instruction,
    type FocusArm,
    type RecordPart,
    type SlotRef,
    type IRStep,
    stepName,
    pathNames,
    sameStep,
    type TypedProgram,
    type UnwindStep,
    type ValueId,
} from '../typed-ir/typed-ir.ts';
import { readOnlyLenses } from '../typed-ir/read-only.ts';
import { expandReads } from '../optimized-ir/expand.ts';
import { reachableArms } from '../typed-ir/cancellation.ts';
import { isNoThrows, throwsParameters, unfilledRows, withNoThrows } from './throws-rows.ts';
import {
    boundVars,
    freeVars,
    innerBlocks,
    patternVars,
    type Arm,
    type Block,
    type Expr,
    type LinearFunction,
    type LinearProgram,
    type LinearSignature,
    type LinearType,
    type LinearUnit,
    type Literal,
    type Pattern,
    type Statement,
    type Var,
} from './linear-ir.ts';

/** The natives a lowered program may name, each of which a backend has to provide. */
export const linearNatives = [
    ...scalarNativeNames,
    'dup',
    'charList',
    'stringCharCount',
    'stringByteCount',
    'stringSplit',
    'stringJoin',
    'stringStripPrefix',
    'stringCompare',
    'panic',
    'assert',
    'print',
    'write',
    'fst',
    '[::]',
    '[:push:]',
    '[:reverse:]',
    '[:pop:]',
    '[]',
    'array',
    'size',
    'swapElements',
    'slice',
    'vectorPush',
    'vectorTakeLast',
    'vectorMove',
] as const;
export type LinearNative = (typeof linearNatives)[number];

import {
    type PlaceShape as Shape,
    stepAt,
    partAt,
    placeShape,
    releasedArguments,
} from '../typed-ir/place-semantics.ts';
import { constructorKeyOf, nativeName } from '../definition-names.ts';
import { runtimeErrorRow } from '../runtime-errors.ts';
import { isHashCollectionNative, runtimeImportErrors } from '../runtime-imports.ts';
import { annotateLinearTypes } from './annotate-linear-types.ts';
import { linearConstructorId, lowerLinearSignature, lowerLinearType } from './linear-types.ts';

/** What a place holds. Moving part of a value out takes it apart. */
type Held =
    /** `lent`: a joined lens holds what was here, until it is put back. */
    | { kind: 'empty'; lent?: true }
    | { kind: 'whole'; var: Var; type: SemanticType }
    | { kind: 'parts'; shape: Shape; items: Held[] };

/**
 * A lens before it is used, which is no code yet: how to get its focus, and the code its
 * put-back will be, written where the lens is used. That code becomes a `lambda` only when
 * the lens leaves the function body, or joins the lenses of other arms.
 */
type Lens =
    /**
     * Storage, which it has not read. With `reads`, others may read that storage while this lens
     * is in use, so the lens is given a view of what it holds and puts nothing back.
     */
    | { kind: 'direct'; slot: Spot; reads: boolean }
    | { kind: 'bundle'; items: Lens[] }
    /** A constructor of lenses, whose focus is built from theirs. */
    | {
          kind: 'constructor';
          name: string;
          items: Lens[];
          type: SemanticType;
          /** What each field is put back as. */
          writes: SemanticType[];
      }
    /**
     * A lens whose put-back is followed by the cleanup of the scope that made it, which
     * releases the loans `releases` names.
     */
    | { kind: 'scope'; inner: Lens; releases: string[]; close: () => void }
    /**
     * A focus already in hand: of a call's result, of a join, or of a temporary lens.
     * `owners` is the storage that `back` writes.
     */
    | {
          kind: 'computed';
          focus: Owned;
          owners: Spot[];
          back: (value: Owned) => void;
      };
/** The lens parameters of a function that returns a lens: what `back` gives, and the released. */
type TailFinals = { kept: (restored: Map<string, Owned>) => Var[]; released: string[] };
/** A cleanup that waits for a lens's put-back. `restored` collects the lens parameters. */
type Close = (restored: Map<string, Owned>) => void;

/** A typed-IR temporary. Only a `var` has had any code written for it. */
type Owned =
    /** A unit that is known to be one, which needs no variable until something names it. */
    | { kind: 'unit' }
    | { kind: 'var'; var: Var; type: SemanticType }
    /** The tuple of these, not built unless something needs it whole. */
    | { kind: 'bundle'; parts: Owned[]; type: SemanticType }
    | { kind: 'constant'; value: Literal; type: SemanticType }
    | { kind: 'global'; name: string; definition: string; type: SemanticType };
type Value = Owned | { kind: 'lens'; lens: Lens };
/** A lens passed to a call, what the callee leaves in it, and whether it may only read it. */
type LensArgument = { lens: Lens; write: SemanticType; reads: boolean };
/** An argument of a call: a value, a borrowed lens, or a lens that moves to the callee. */
type Argument = { value: Owned } | LensArgument | { moved: LensArgument };

/**
 * Where the put-back of the owned lens in `place` is kept, as a place of its own, so that
 * arms and put-back functions track it as they do any other. The focus is in `place`.
 */
/**
 * A slot of the typed IR, or a part of one. Only the names of its path are looked at, so a step
 * added here to a record's field does not say what record it is of.
 */
type Spot = Omit<SlotRef, 'path'> & { path: readonly (IRStep | Step)[] };

const backOf = (place: string): Spot => ({ place: `${place} back`, path: [] });
/** Whether a place is one the lowering made to keep a put-back in. */
const isBackPlace = (place: string): boolean => place.endsWith(' back');
const EMPTY: Held = { kind: 'empty' };
const LENT: Held = { kind: 'empty', lent: true };
/** A slot of nothing, which is named only `t`. */
const NOWHERE: Spot = { place: '', path: [] };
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
/** Whether nothing at all is left of what was here. */
const isBare = (held: Held): boolean =>
    held.kind === 'empty' || (held.kind === 'parts' && held.items.every(isBare));
const isSame = (a: Held, b: Held): boolean =>
    a.kind === 'whole'
        ? b.kind === 'whole' && a.var.id === b.var.id
        : a.kind === 'parts'
          ? b.kind === 'parts' &&
            a.items.length === b.items.length &&
            a.items.every((item, n) => isSame(item, b.items[n]!))
          : b.kind === 'empty';

type Loan = { owners: Spot[]; close: () => void };

/**
 * One path of what is being written: the block at its end, and what holds there. A call that
 * may throw moves the path into its `Ok` arm, so `block` is not always where the path began.
 */
type Context = {
    block: Block;
    places: Map<string, Held>;
    values: Map<ValueId, Value>;
    /**
     * How each computed loan is put back, and each `case-focus` arm's loan on its view,
     * with the storage that putting it back writes.
     */
    loans: Map<string, Loan>;
    /** What it gives back when it is joined: any result, and the places that were rebound. */
    returns: Var[];
    /** Set once the path has thrown: nothing more is written on it. */
    dead?: true;
    /** The pattern that `block` is the arm of, which can take what it binds apart. */
    opened?: Pattern;
};
/** The result of a block that is still being written. */
const OPEN: Var = { id: 'open', hint: 'open' };
const emptyBlock = (): Block => ({ statements: [], result: OPEN });
const emptyContext = (places = new Map<string, Held>()): Context => ({
    block: emptyBlock(),
    places,
    values: new Map(),
    loans: new Map(),
    returns: [],
});

/**
 * A path that has thrown. It has done what is its own to undo, and `deferred` is what is
 * left for where the error goes next, newest first.
 */
type Raised = { context: Context; error: Var; deferred: UnwindStep[]; origin: string };
/** Where a call that may throw, or a construct that may, divides the path in two. */
type Division = {
    /** The block that the `match` on the outcome ends. */
    parent: Block;
    /** What the places held just before it, of what neither side has used up. */
    places: Map<string, Held>;
    raised: Context;
};
/**
 * What one error handler, or one construct inside it with several paths, is lowered under.
 * An error leaves such a construct as part of what the construct gives.
 */
type Frame = {
    /** What there was when it was opened, which is not its own to undo. */
    floor: { places: Set<string>; values: Set<ValueId>; loans: Set<string> };
    raised: Raised[];
    divisions: Division[];
    /** Whether this is a function that may throw, whose lens result is wrapped in `Ok`. */
    throws?: boolean;
};
const newFrame = (context?: Context, throws?: boolean): Frame => ({
    floor: {
        places: new Set(context?.places.keys()),
        values: new Set(context?.values.keys()),
        loans: new Set(context?.loans.keys()),
    },
    raised: [],
    divisions: [],
    ...(throws ? { throws } : {}),
});

/** One arm of a `match` while it is open. Its path starts at `root`. */
type OpenArm<T> = { pattern: Pattern; root: Block; context: Context; made: T };
/**
 * An arm of a `match` before it is lowered: its pattern, which also binds the places it
 * introduces, and its body.
 */
type ArmSource = { open: (discarded: Var[]) => Pattern; arm: CaseArm | FocusArm };
type CaseArm = (Instruction & { op: 'case' })['cases'][number];
type Branching = Instruction & { op: 'case' | 'case-focus' };

/** Lowers one top-level function or unit entry. */
class Lowering {
    private at = emptyContext();
    private frame = newFrame();
    /** The `match`es on the outcomes of what may throw, which may turn out to do nothing. */
    private readonly outcomes: WeakSet<Expr>;
    /** The types typed IR gives its temporaries, by id. */
    private readonly types = new Map<ValueId, SemanticType>();
    private readonly flows = new Map<ValueId, SemanticFlow & { tag: 'flow' }>();
    /** The lenses that only read, which may be of storage that others read too. */
    private readonly readOnly = new Set<ValueId>();
    /** The calls of `v[i]` whose lens the next instruction uses up, so nothing else is used meanwhile. */
    private readonly usedAtOnce = new Set<ValueId>();
    /** Variables not yet named after anything in the source, which a binding may rename. */
    private readonly unnamed = new WeakSet<Var>();
    /** The statements that take a variable apart, with the parts each makes. */
    private readonly splits = new WeakMap<Statement, Held & { kind: 'parts' }>();
    /** The storage behind the focus of such a loan, by the focus's place. */
    private readonly loanOwners = new Map<string, Spot[]>();
    /** The natives whose call throws nothing, though they may: see `restoreErrors`. */
    private readonly silent = new Set<ValueId>();
    private next = 0;
    private origin: string;

    constructor(
        /** The constructors, which say what a wrapper holds. */
        private readonly imports: readonly IRScheme[],
        private readonly unit: IRUnit,
        /** The linear name of the definition that an instance refers to. */
        private readonly definition: (i: Instruction & { op: 'global' }) => string,
        outcomes: WeakSet<Expr>,
        body: IRBlock,
        private readonly descriptors: ReadonlyMap<string, ReportingDescriptor>,
        private readonly runtime: (definition: string) => string,
    ) {
        this.outcomes = outcomes;
        this.origin = body.origin;
        const index = (block: IRBlock): void => {
            this.findUsedAtOnce(block);
            block.instructions.forEach((i) => {
                if (i.op === 'loop' && i.each?.kind === 'table')
                    throw new BackendDiagnostic(
                        'unsupported-import',
                        'A loop over a `Map` or a `Set` has no linear implementation, so the linear, JavaScript and Lean targets cannot run one',
                        i.origin,
                    );
                if (
                    i.op === 'loop' &&
                    i.each?.kind === 'list' &&
                    i.each.element.type.tag === 'flow'
                )
                    this.flows.set(i.each.element.id, i.each.element.type);
                if (i.op === 'try' && i.caught.type.tag === 'plain')
                    this.types.set(i.caught.id, i.caught.type.value);
                if ('out' in i && i.out.type.tag === 'plain')
                    this.types.set(i.out.id, i.out.type.value);
                if ('out' in i && i.out.type.tag === 'flow') this.flows.set(i.out.id, i.out.type);
                if (i.op === 'global') this.restoreErrors(i);
                nestedBlocks(i).forEach(index);
            });
        };
        index(body);
        unit.functions.forEach((fn) => index(fn.body));
        for (const { lenses } of [
            readOnlyLenses(unit, body),
            ...unit.functions.map((fn) => readOnlyLenses(unit, fn.body, fn)),
        ])
            lenses.forEach((id) => this.readOnly.add(id));
    }

    /**
     * A native that may throw gives an outcome however it is called. Where the arguments of a call
     * leave it nothing to throw, its type here still says that it may, and `silent` that this does
     * not.
     */
    private restoreErrors(i: Instruction & { op: 'global' }): void {
        const type = this.types.get(i.out.id);
        const errors = runtimeImportErrors(this.runtime(i.instance.definition));
        if (type?.tag !== 'fn' || type.throws || !errors.length) return;
        this.types.set(i.out.id, {
            ...type,
            throws: runtimeErrorRow(...errors) as SemanticType,
        });
        this.silent.add(i.out.id);
    }

    /** Fills in `usedAtOnce` for `dup(~v[i])` and `dup(~v[i][j])`. */
    private findUsedAtOnce({ instructions }: IRBlock): void {
        const natives = new Map(
            instructions.flatMap((i) =>
                i.op === 'global'
                    ? [[i.out.id, nativeName(this.runtime(i.instance.definition))] as const]
                    : [],
            ),
        );
        const calls = instructions.filter((i) => i.op !== 'global');
        for (let n = calls.length - 2; n >= 0; n--) {
            const [i, next] = [calls[n]!, calls[n + 1]!];
            if (i.op !== 'call' || next.op !== 'call' || !next.args.includes(i.out.id)) continue;
            const by = natives.get(next.callee);
            if (natives.get(i.callee) === '[]')
                if (by === 'dup' || by === 'size' || this.usedAtOnce.has(next.out.id))
                    this.usedAtOnce.add(i.out.id);
        }
    }

    private get statements(): Statement[] {
        return this.at.block.statements;
    }
    private get places(): Map<string, Held> {
        return this.at.places;
    }
    private set places(places: Map<string, Held>) {
        this.at.places = places;
    }
    private get values(): Map<ValueId, Value> {
        return this.at.values;
    }
    private get loans(): Map<string, Loan> {
        return this.at.loans;
    }

    private flowOf(id: ValueId): SemanticFlow & { tag: 'flow' } {
        return this.flows.get(id) ?? broken(`${id} is not a lens`);
    }

    /**
     * The entry block of a unit. In defer mode a top-level expression may throw beyond the
     * entry's empty row; that error is uncaught and would have to be reported by `runJs` and
     * `emitJs`, which this backend cannot do yet.
     */
    entry(): LinearUnit {
        const root = this.at.block;
        const made =
            this.block(this.unit.entry) ??
            unsupported('a top-level expression that always throws', this.unit.entry.origin);
        this.at.block.result = this.var(made);
        if (this.frame.raised.length)
            unsupported('a top-level expression that throws', this.unit.entry.origin);
        this.endAtTraps(root);
        return { entry: root };
    }

    /** A definition, which captures nothing. */
    function(name: string, fn: IRFunction): LinearFunction {
        const { params, body, signature } = this.functionBody(fn);
        this.endAtTraps(body);
        return {
            name,
            definition: this.unit.definition,
            origin: fn.origin,
            signature,
            ...(this.unit.signature.quantified.length
                ? {
                      generics: {
                          quantified: this.unit.signature.quantified,
                          bounds: this.unit.signature.bounds,
                      },
                  }
                : {}),
            params,
            body,
        };
    }

    /**
     * Lowering writes what follows a fatal trap as if it returned, such as the joining of a
     * branch or the putting back of a lens. Ends each block at its trap, or at a `match`
     * that no arm returns from, and says whether it has one.
     */
    private endAtTraps(block: Block): boolean {
        for (const [at, statement] of block.statements.entries()) {
            if (statement.op !== 'let') continue;
            const { value } = statement;
            if (value.op === 'lambda') this.endAtTraps(value.body);
            let ends = value.op === 'trap';
            if (value.op === 'loop') ends = this.endAtTraps(value.body) && !value.each;
            if (value.op === 'match') {
                const arms = value.arms.map((arm) => this.endAtTraps(arm.body));
                ends = arms.length > 0 && arms.every(Boolean);
            }
            if (!ends) continue;
            if (statement.pattern.kind !== 'bind')
                statement.pattern = { kind: 'bind', var: this.fresh('t') };
            block.statements.length = at + 1;
            block.result = (statement.pattern as Pattern & { kind: 'bind' }).var;
            return true;
        }
        return false;
    }

    /**
     * Writes the body of a definition or a closure, whose captures are already in their
     * places, and gives its parameters and result. Every function value has the one calling
     * convention, which its type alone decides. One that may throw gives `Ok` of what it
     * returns, or `Raised` of the error and the lens parameters' final values.
     */
    private functionBody(fn: IRFunction): {
        params: Var[];
        body: Block;
        signature: LinearSignature;
    } {
        return this.atOrigin(fn.origin, () => this.lowerFunctionBody(fn));
    }

    private lowerFunctionBody(fn: IRFunction): {
        params: Var[];
        body: Block;
        signature: LinearSignature;
    } {
        const signature = lowerLinearSignature(fn.type);
        const root = this.at.block;
        const surrounding = this.frame;
        const frame = (this.frame = newFrame(undefined, !!fn.type.throws));
        /** The places of the borrowed lens parameters, in order: their values are returned. */
        const lenses: string[] = [];
        /** Those of them that a lens result does not keep borrowed. */
        const released = new Set<string>();
        /** What takes a parameter apart, once all of them are named. */
        const opens: (() => void)[] = [];
        const params = fn.parameters.map(({ pattern, lensPlace }, i) => {
            const type = fn.type.args[i]!;
            if (lensPlace !== undefined) {
                if (type.tag !== 'flow') return broken('a lens parameter without a lens type');
                // The names in its pattern are paths into it, so they need no code.
                this.checkAliases(pattern, fn.origin);
                const slot = { place: lensPlace, path: [] };
                const name = this.nameOf(slot);
                if (type.lensMode !== 'own') {
                    const param = this.fresh(name === 't' ? 'p' : name, false);
                    this.places.set(lensPlace, { kind: 'whole', var: param, type: type.read });
                    lenses.push(lensPlace);
                    if (releasedArguments(fn.type).includes(i)) released.add(lensPlace);
                    return param;
                }
                // An owned lens is passed as the pair itself, which this function now holds.
                const param = this.fresh('p', false);
                opens.push(() => {
                    const focus = this.fresh(name, false),
                        back = this.backVar();
                    this.destructure(param, {
                        kind: 'tuple',
                        items: [
                            { kind: 'bind', var: focus },
                            { kind: 'bind', var: back },
                        ],
                    });
                    this.hold(lensPlace, focus, type.read, back);
                });
                return param;
            }
            // A name takes the argument as it is; any other pattern takes it apart.
            const param = this.fresh(
                pattern.kind === 'bind' ? this.nameOf(pattern.slot) : 'p',
                false,
            );
            opens.push(() => {
                if (pattern.kind === 'bind')
                    this.places.set(pattern.slot.place, {
                        kind: 'whole',
                        var: param,
                        type: pattern.type,
                    });
                else this.bind({ kind: 'var', var: param, type: pattern.type }, pattern, fn.origin);
            });
            return param;
        });
        params.forEach((param, i) => {
            param.type = signature.args[i];
        });
        opens.forEach((open) => open());
        /** The final values of these lens parameters, which cleanup has `restored`. */
        const finals = (restored: Map<string, Owned>, places = lenses): Var[] =>
            places.map((place) =>
                this.var(restored.get(place) ?? broken('a lens parameter is not restored')),
            );
        // A body that ends in a fatal trap returns nothing: there is no result to wrap, and no
        // lens parameter is given back. The trap's variable stands for the block's result.
        if (fn.body.diverges && endsInTrap(fn.body)) {
            if (!this.run(fn.body.instructions)) broken('code before a trap throws');
            this.at.block.result = this.var(this.owned(fn.body.result));
            this.frame = surrounding;
            return { params, body: root, signature };
        }
        let returned: Var | undefined;
        if (fn.type.result.tag === 'flow') {
            const kept = lenses.filter((place) => !released.has(place));
            returned = this.lensTail(
                fn.body,
                { kept: (restored) => finals(restored, kept), released: [...released] },
                [],
            );
        } else {
            const restored = new Map<string, Owned>();
            const result = this.block(fn.body, restored);
            if (result) {
                const values = lenses.length || frame.throws;
                const items = values ? [this.var(result), ...finals(restored)] : [];
                returned = frame.throws
                    ? this.let('t', { op: 'construct', name: 'Ok', outcome: 'ok', items })
                    : lenses.length
                      ? this.let('t', { op: 'tuple', items })
                      : this.var(result);
            }
        }
        if (returned) {
            this.returnDirectly(returned);
            this.at.block.result = returned;
        }
        if (!frame.throws && (frame.raised.length || this.at.dead))
            broken('a function that throws, though its type says it cannot');
        // What each path that threw gives: the error, and what the lens parameters hold.
        for (const { context, error, deferred, origin } of frame.raised)
            this.within(context, () =>
                this.atOrigin(origin, () => {
                    this.unwind(deferred);
                    const left = lenses.map((place) => {
                        const slot = { place, path: [] };
                        return this.var(this.assemble(this.exchange(slot, EMPTY), slot));
                    });
                    this.at.block.result = this.let('t', {
                        op: 'construct',
                        name: 'Raised',
                        outcome: 'raised',
                        items: [error, ...left],
                    });
                }),
            );
        this.frame = surrounding;
        return { params, body: root, signature };
    }

    /**
     * The end of a function that returns a lens: `(focus, back)`, where `back` takes the new
     * focus and gives the final values of the lens parameters that the lens keeps borrowed.
     * Those it releases are returned beside them, as they are now: the body restores none of
     * them, and nothing may reach one from here. A `match` that gives the lens is
     * the end in each of its arms, so each has a `back` of its own. `after` is the cleanup
     * of the enclosing blocks, innermost first, which `back` runs, and `made` what has to be
     * done once the lens is made.
     */
    private lensTail(
        block: IRBlock,
        finals: TailFinals,
        after: Close[],
        made: (() => void)[] = [],
    ): Var | undefined {
        const last = block.instructions.at(-1);
        const nested =
            last &&
            'out' in last &&
            last.out.id === block.result &&
            last.out.type.tag === 'flow' &&
            (last.op === 'scope' || last.op === 'case' || last.op === 'case-focus')
                ? last
                : undefined;
        if (!this.run(nested ? block.instructions.slice(0, -1) : block.instructions)) return;
        const close: Close = (restored) =>
            this.atOrigin(block.origin, () => this.cleanups(block.cleanup, restored));
        const chain = [close, ...after];
        if (nested?.op === 'scope') return this.lensTail(nested.body, finals, chain, made);
        if (nested) return this.tailMatch(nested, finals, chain, made);
        const lens = this.lens(block.result);
        made.forEach((work) => work());
        const released = finals.released.map((place) => {
            const slot = { place, path: [] };
            return this.var(this.assemble(this.exchange(slot, EMPTY), slot));
        });
        const { focus, back } = this.reify(lens, this.flowOf(block.result).write, () => {
            const restored = new Map<string, Owned>();
            chain.forEach((c) => c(restored));
            return this.together(finals.kept(restored));
        });
        const items = [focus, back, ...released];
        return this.let(
            't',
            this.frame.throws
                ? { op: 'construct', name: 'Ok', outcome: 'ok', items }
                : { op: 'tuple', items },
        );
    }

    /**
     * A lens as values, which is what it is once it leaves the body that made it: its focus,
     * and a `back` that takes what is put back, puts that into the lens, and gives what
     * `end` writes after. `context` is what the places hold once `back` has run.
     */
    private reify(
        lens: Lens,
        write: SemanticType,
        end: () => Var,
    ): { focus: Var; back: Var; context: Context } {
        const focus = this.var(this.takeFocus(lens));
        const param = this.fresh('v', false, lowerLinearType(write));
        const context = this.fork();
        const result = this.within(context, () => {
            this.putFocus(lens, { kind: 'var', var: param, type: write });
            const result = end();
            this.returnDirectly(result);
            return result;
        });
        return { focus, back: this.lambda(param, context, result), context };
    }

    /**
     * An owned lens as it moves to a new holder: its focus, and the `back` that ends it. It
     * borrows nothing, so `back` gives unit, and whatever it needs moves in with it.
     */
    private ownedPair(lens: Lens, write: SemanticType): { focus: Var; back: Var } {
        const { focus, back, context } = this.reify(lens, write, () => this.together([]));
        for (const [place, held] of this.places) {
            const after = context.places.get(place) ?? EMPTY;
            if (isSame(after, held)) continue;
            if (!isBare(after)) broken('an owned lens writes storage outside it');
            this.places.set(place, EMPTY);
        }
        // Whoever holds it has to end it.
        back.must = true;
        return { focus, back };
    }

    /** Makes `place` hold an owned lens, which its function or closure has to end or pass on. */
    private hold(place: string, focus: Var, type: SemanticType, back: Var): void {
        this.places.set(place, { kind: 'whole', var: focus, type });
        this.places.set(backOf(place).place, { kind: 'whole', var: back, type: irUnit() });
    }

    /**
     * Takes the owned lens that `place` holds. Its focus is read now, since only its new
     * holder can reach it.
     */
    private unhold(place: string): Lens & { kind: 'computed' } {
        const held = this.exchange(backOf(place), EMPTY);
        if (held.kind !== 'whole') return broken('a place without an owned lens to end');
        const slot = { place, path: [] };
        const focus = this.assemble(this.exchange(slot, EMPTY), slot);
        const kept = this.keepBack(held.var);
        const back = (value: Owned) => this.callBack(this.takeBack(kept), value, []);
        return { kind: 'computed', focus, owners: [], back };
    }

    /**
     * Takes an owned lens out of its holder, which ends nothing. From a scope's loan, what
     * is still to be done to put the loan back goes with it.
     */
    private give(i: Instruction & { op: 'give' }): Lens {
        if ('place' in i.from) return this.unhold(i.from.place);
        const id = i.from.loan;
        const loan = this.unit.loans.find((l) => l.id === id) ?? broken('a missing loan');
        const { close } = this.loans.get(id) ?? broken('an owned lens that is not on loan');
        const slot = { place: loan.place, path: [] };
        const focus = this.assemble(this.exchange(slot, EMPTY), slot);
        const back = (value: Owned) => {
            this.fill(slot, this.holding(value, this.nameOf(slot)));
            close();
        };
        return { kind: 'computed', focus, owners: [], back };
    }

    /** A function value, which moves what it captures into a `lambda`. */
    private closure(i: Instruction & { op: 'closure' }): Value {
        const fn =
            this.unit.functions.find((f) => f.id === i.function) ?? broken('a missing function');
        const type = i.out.type.tag === 'plain' ? i.out.type.value : broken('a lens as a closure');
        // The body sees only what it captures, in the places it knows them by.
        const inner = emptyContext();
        const entering: (() => void)[] = [];
        for (const [n, capture] of i.captures.entries()) {
            const declared = fn.captures[n] ?? broken('a capture the function does not take');
            const { place } = capture;
            if (declared.lens) {
                const lens = this.lens(capture.value);
                const { focus, back } = this.ownedPair(lens, declared.lens.write);
                entering.push(() => this.hold(place, focus, declared.type, back));
                continue;
            }
            const held = this.holding(this.owned(capture.value), this.nameOf({ place, path: [] }));
            entering.push(() => this.places.set(place, held));
        }
        const { params, body, signature } = this.within(inner, () => {
            entering.forEach((enter) => enter());
            return this.functionBody(fn);
        });
        return { kind: 'var', var: this.functionValue(params, body, signature), type };
    }

    private functionValue(params: Var[], body: Block, type: LinearSignature): Var {
        const lambda: Expr & { op: 'lambda' } = { op: 'lambda', params, body, type };
        const made = this.let('t', lambda);
        // One that holds a put-back has to be called, as the put-back does.
        if (freeVars(lambda).some((v) => v.must)) made.must = true;
        return made;
    }

    /**
     * A function that cannot throw where one that may is expected. How it is called has to
     * change, so this calls it and gives what it returns as `Ok`.
     */
    private widen(i: Instruction & { op: 'widen' }): Value {
        const from = this.types.get(i.value);
        const to = i.out.type.tag === 'plain' ? i.out.type.value : undefined;
        if (from?.tag !== 'fn' || to?.tag !== 'fn' || !!from.throws === !!to.throws)
            return this.take(i.value);
        if (from.throws) return broken('a widening that loses what a function throws');
        // The checker gives no such conversion to a function with lenses.
        if (from.result.tag === 'flow' || from.args.some((a) => a.tag === 'flow'))
            return unsupported('widening what a function with lenses throws', i.origin);
        const callee = this.var(this.owned(i.value));
        const inner = emptyContext();
        const signature = lowerLinearSignature(to);
        const params = signature.args.map((type) => this.fresh('x', false, type));
        const body = inner.block;
        this.within(inner, () => {
            const returned = this.let('r', { op: 'call', callee, args: params });
            body.result = this.let('t', {
                op: 'construct',
                name: 'Ok',
                outcome: 'ok',
                items: [returned],
            });
        });
        return { kind: 'var', var: this.functionValue(params, body, signature), type: to };
    }

    /** A function's last `match`, which gives its lens: each arm ends the function. */
    private tailMatch(i: Branching, finals: TailFinals, after: Close[], made: (() => void)[]): Var {
        const { scrutinee, sources } = this.branches(i);
        const arms = this.openArms(sources, ({ arm }) => {
            const close: Close = () =>
                this.atOrigin(arm.body.origin, () => this.cleanups(arm.restored ?? []));
            const setup = () => this.cleanups(arm.setup ?? []);
            return this.lensTail(arm.body, finals, [close, ...after], [setup, ...made]);
        });
        this.hoistSplits(arms, this.places);
        for (const { context, made: result } of arms) {
            if (!result) continue;
            this.within(context, () => {
                this.returnDirectly(result);
                this.at.block.result = result;
            });
        }
        const closed = arms.map((arm): Arm => ({ pattern: arm.pattern, body: arm.root }));
        return this.let('t', { op: 'match', value: scrutinee, arms: closed });
    }

    /**
     * Turns `let (a, b) = e` followed by the result `(a, b)` into the result `e`, which is
     * how a function or arm ends when its last call or `match` already gives what it
     * returns.
     */
    private returnDirectly(result: Var, statements = this.statements): void {
        const [earlier, last] = statements.slice(-2);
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
        statements.splice(-2, 2, { ...earlier, pattern: last.pattern });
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

    private fresh(hint: string, unnamed = hint === 't' || hint === 'r', type?: LinearType): Var {
        const made = {
            id: `v${this.next++}`,
            hint,
            origin: this.origin,
            ...(type ? { type } : {}),
        };
        if (unnamed) this.unnamed.add(made);
        return made;
    }

    /** Names a variable after the source, if nothing has yet. */
    private rename(v: Var, hint: string): void {
        if (hint !== 't' && this.unnamed.delete(v)) v.hint = hint;
    }

    private atOrigin<T>(origin: string, work: () => T): T {
        const previous = this.origin;
        this.origin = origin;
        try {
            return work();
        } finally {
            this.origin = previous;
        }
    }

    private write(statement: Statement): void {
        this.statements.push({ ...statement, origin: this.origin });
    }

    private let(hint: string, value: Expr): Var {
        const made = this.fresh(hint, undefined, value.type);
        this.write({ op: 'let', pattern: { kind: 'bind', var: made }, value });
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
                return this.let(hint, {
                    op: 'constant',
                    value: value.value,
                    type: lowerLinearType(value.type),
                });
            case 'global':
                return this.let(hint, {
                    op: 'global',
                    name: value.name,
                    definition: value.definition,
                    type: lowerLinearType(value.type),
                });
        }
    }

    private drop(v: Var): void {
        this.write({ op: 'drop', value: v });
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
        // What binds it is the last statement, or the pattern of the arm just opened.
        const binder = last ? (last.op === 'let' ? last.pattern : undefined) : this.at.opened;
        if (this.unnamed.has(v) && binder) {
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
            const replaced = substitute(binder);
            if (found) {
                if (last?.op === 'let')
                    this.statements[this.statements.length - 1] = { ...last, pattern: replaced };
                // The arm holds this object, so it is changed where it is.
                else Object.assign(binder, replaced);
                return;
            }
        }
        this.write({ op: 'let', pattern, value: { op: 'use', value: v } });
    }

    // Places.

    /** What the source calls the storage at `slot`, or failing that what holds it. */
    private nameOf(slot: Spot): string {
        if (isBackPlace(slot.place)) return 'back';
        const here = this.unit.bindings.filter(
            (b) =>
                b.place === slot.place &&
                b.path.length === slot.path.length &&
                b.path.every((step, n) => sameStep(step, slot.path[n])),
        );
        const found = here.find((b) => b.borrow === slot.permit) ?? here[0];
        if (found && /^[A-Za-z][A-Za-z0-9_']*$/.test(found.name)) return found.name;
        if (!slot.path.length) return 't';
        // A field has a name of its own.
        const step = stepName(slot.path.at(-1)!);
        if (typeof step === 'string' && step !== UNWRAP) return step;
        return this.nameOf({ ...slot, path: slot.path.slice(0, -1) });
    }

    /** The parts of a value of type `type`, with what each holds. */
    private shapeOf(type: SemanticType): { shape: Shape; types: SemanticType[] } {
        return placeShape(this.imports, type) ?? broken(`a path into a value of ${type.tag} type`);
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
                return {
                    kind: 'construct',
                    name: shape.whole.name,
                    items: all,
                    constructorId: linearConstructorId(
                        lowerLinearType(shape.whole),
                        shape.whole.name,
                    ),
                };
        }
    }

    /** Takes a whole value at `slot` apart, so that a part of it can move. */
    private split(held: Held & { kind: 'whole' }, slot: Spot): Held & { kind: 'parts' } {
        const { shape, types } = this.shapeOf(held.type);
        const items = types.map((type, n) => {
            const step = stepAt(shape, n);
            const hint =
                step === undefined ? 'rest' : this.nameOf({ ...slot, path: [...slot.path, step] });
            return { type, var: this.fresh(hint, undefined, lowerLinearType(type)) };
        });
        const parts: Held & { kind: 'parts' } = {
            kind: 'parts',
            shape,
            items: items.map((item) => ({ kind: 'whole', ...item })),
        };
        this.destructure(
            held.var,
            this.shapePattern(
                shape,
                items.map((item) => item.var),
            ),
        );
        const made = this.statements.at(-1);
        if (made?.op === 'let' && made.value.op === 'use') this.splits.set(made, parts);
        return parts;
    }

    private root(slot: Spot): Held {
        return this.places.get(slot.place) ?? broken(`no place ${slot.place}`);
    }

    /**
     * Rejects use of storage that a joined lens holds. Typed IR protects what such a lens
     * focuses, but not what only a loan that one arm leaves open will put back.
     */
    private available(slot: Spot, origin: string): void {
        const lent = (held: Held): boolean =>
            held.kind === 'parts' ? held.items.some(lent) : held.kind === 'empty' && !!held.lent;
        let held = this.root(slot);
        for (const step of slot.path) {
            if (held.kind !== 'parts') break;
            held =
                held.items[partAt(held.shape, stepName(step))] ??
                broken('a path outside what a value holds');
        }
        if (lent(held))
            unsupported(
                'early access to what an open loan in an arm of a joined lens holds',
                origin,
            );
    }

    /** Replaces what is at `slot`, giving what was there. */
    private exchange(slot: Spot, replacement: Held): Held {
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
            const at = partAt(parts.shape, stepName(slot.path[depth]!));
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
    private reaches(slot: Spot): boolean {
        let held = this.root(slot);
        for (const step of slot.path) {
            if (held.kind === 'empty') return false;
            if (held.kind === 'whole') return true;
            held =
                held.items[partAt(held.shape, stepName(step))] ??
                broken('a path outside what a value holds');
        }
        return true;
    }

    /** One value for what is held at `slot`, with a unit in each emptied part. */
    private assemble(held: Held, slot: Spot): Owned {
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

    /** Like `assemble`, but a tuple in parts is not built unless something needs it whole. */
    private unbuilt(held: Held, slot: Spot): Owned {
        if (held.kind !== 'parts' || held.shape.kind !== 'tuple') return this.assemble(held, slot);
        const parts = held.items.map((item, n) =>
            this.unbuilt(item, { ...slot, path: [...slot.path, n] }),
        );
        return { kind: 'bundle', parts, type: { tag: 'tuple', items: parts.map(typeOf) } };
    }

    /** The value of this shape that holds `items`. */
    private rebuild(shape: Shape, items: Var[], types: SemanticType[], hint: string): Owned {
        const made = (value: Expr, type: SemanticType): Owned => ({
            kind: 'var',
            var: this.let(hint, { ...value, type: lowerLinearType(type) }),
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
                    {
                        op: 'construct',
                        name: shape.whole.name,
                        items,
                        reporting: reportingDescriptor(shape.whole, this.descriptors),
                    },
                    rewrapped(this.imports, shape.whole, types[0]!),
                );
        }
    }

    private dropHeld(held: Held): void {
        if (held.kind === 'whole') this.drop(held.var);
        else if (held.kind === 'parts') held.items.forEach((item) => this.dropHeld(item));
    }

    // Lenses.

    /** What is held at `slot`, for something that only reads it. It stays there too. */
    private viewed(slot: Spot): Held {
        const view = (held: Held): { seen: Held; kept: Held } => {
            if (held.kind === 'empty') return { seen: held, kept: held };
            if (held.kind === 'parts') {
                const items = held.items.map(view);
                return {
                    seen: { ...held, items: items.map((item) => item.seen) },
                    kept: { ...held, items: items.map((item) => item.kept) },
                };
            }
            const [seen, kept] = this.see(held.var);
            return { seen: { ...held, var: seen }, kept: { ...held, var: kept } };
        };
        const { seen, kept } = view(this.exchange(slot, EMPTY));
        this.exchange(slot, kept);
        return seen;
    }

    /** `let (seen, value) = view value`. */
    private see(value: Var): [Var, Var] {
        const both: [Var, Var] = [this.fresh(value.hint, false), this.fresh(value.hint, false)];
        this.write({ op: 'let', pattern: tupleOf(both), value: { op: 'view', value } });
        return both;
    }

    /**
     * What a read-only lens focuses, for a `match` to take apart, and what ends the lens. What it
     * held already is kept as it was, and goes back.
     */
    private seen(lens: Lens): { focus: Owned; end: () => void } {
        switch (lens.kind) {
            case 'direct':
                return { focus: this.takeFocus({ ...lens, reads: true }), end: () => {} };
            case 'scope': {
                const { focus, end } = this.seen(lens.inner);
                return {
                    focus,
                    end: () => {
                        end();
                        lens.close();
                    },
                };
            }
            case 'bundle':
            case 'constructor': {
                const items = lens.items.map((item) => this.seen(item));
                const parts = items.map(({ focus }) => focus);
                const end = () => items.toReversed().forEach((item) => item.end());
                if (lens.kind === 'constructor')
                    return { focus: this.constructed(lens, parts, 't'), end };
                const type: SemanticType = { tag: 'tuple', items: parts.map(typeOf) };
                return { focus: parts.length ? { kind: 'bundle', parts, type } : UNIT, end };
            }
            case 'computed': {
                const type = typeOf(lens.focus);
                const [seen, kept] = this.see(this.var(lens.focus));
                // As a put-back is, so that every path that ends the lens is seen to use it.
                const slot = backOf(`${kept.id} seen`);
                this.places.set(slot.place, { kind: 'whole', var: kept, type });
                return {
                    focus: { kind: 'var', var: seen, type },
                    end: () => lens.back({ kind: 'var', var: this.takeBack(slot), type }),
                };
            }
        }
    }

    private constructed(lens: Lens & { kind: 'constructor' }, parts: Owned[], hint: string) {
        const made = this.let(hint, {
            op: 'construct',
            name: lens.name,
            items: parts.map((part) => this.var(part)),
            type: lowerLinearType(lens.type),
            reporting: reportingDescriptor(lens.type, this.descriptors),
        });
        return { kind: 'var', var: made, type: lens.type } as const;
    }

    /** The storage a lens is named after, if it focuses storage. */
    private slotOf(lens: Lens): Spot {
        if (lens.kind === 'direct') return lens.slot;
        return lens.kind === 'scope' ? this.slotOf(lens.inner) : NOWHERE;
    }

    private lensName(lens: Lens): string {
        return this.nameOf(this.slotOf(lens));
    }

    /** A place that holds a value: one that holds a known unit is as good as empty. */
    private holding(value: Owned, hint: string): Held {
        return value.kind === 'unit'
            ? EMPTY
            : { kind: 'whole', var: this.var(value, hint), type: value.type };
    }

    /**
     * Takes what a lens focuses, as a place would hold it. Storage is moved as it is, so a
     * tuple of places is not built.
     */
    private takeHeld(lens: Lens, hint = 't'): Held {
        switch (lens.kind) {
            case 'direct':
                return lens.reads ? this.viewed(lens.slot) : this.exchange(lens.slot, EMPTY);
            case 'bundle':
                return lens.items.length
                    ? {
                          kind: 'parts',
                          shape: { kind: 'tuple' },
                          items: lens.items.map((item) => this.takeHeld(item)),
                      }
                    : EMPTY;
            case 'constructor': {
                const parts = lens.items.map((item): Owned => {
                    const focus = this.takeFocus(item);
                    return { kind: 'var', var: this.var(focus), type: typeOf(focus) };
                });
                return { ...this.constructed(lens, parts, hint), kind: 'whole' };
            }
            case 'scope':
                return this.takeHeld(lens.inner, hint);
            case 'computed':
                return this.holding(lens.focus, hint);
        }
    }

    /** Takes what a lens focuses, as a value. */
    private takeFocus(lens: Lens): Owned {
        switch (lens.kind) {
            case 'bundle': {
                if (!lens.items.length) return UNIT;
                const parts = lens.items.map((item) => this.takeFocus(item));
                return { kind: 'bundle', parts, type: { tag: 'tuple', items: parts.map(typeOf) } };
            }
            case 'scope':
                return this.takeFocus(lens.inner);
            case 'computed':
                return lens.focus;
            case 'direct':
            case 'constructor':
                return this.assemble(this.takeHeld(lens), this.slotOf(lens));
        }
    }

    /** Puts a value back into what a lens focuses, which has been taken. */
    private putFocus(lens: Lens, value: Owned): void {
        switch (lens.kind) {
            case 'direct':
                if (lens.reads) this.discard(value);
                else this.fill(lens.slot, this.holding(value, this.nameOf(lens.slot)));
                return;
            case 'bundle': {
                if (!lens.items.length) {
                    this.discard(value);
                    return;
                }
                const type = typeOf(value);
                if (type.tag !== 'tuple' || type.items.length !== lens.items.length)
                    return broken('a bundle is given something other than its tuple');
                this.putParts(lens.items, type.items, value, (items) => ({ kind: 'tuple', items }));
                return;
            }
            case 'constructor': {
                const { name } = lens;
                this.putParts(lens.items, lens.writes, value, (items) => ({
                    kind: 'construct',
                    name,
                    items,
                }));
                return;
            }
            case 'scope':
                this.putFocus(lens.inner, value);
                lens.close();
                return;
            case 'computed':
                lens.back(value);
                return;
        }
    }

    /** Takes a value apart and puts each part back into its lens, first to last. */
    private putParts(
        lenses: Lens[],
        types: SemanticType[],
        value: Owned,
        pattern: (items: Pattern[]) => Pattern,
    ): void {
        const whole = this.var(value);
        const parts = lenses.map((item) => this.fresh(this.lensName(item)));
        this.destructure(whole, pattern(parts.map((v) => ({ kind: 'bind', var: v }))));
        // Last to first: putting back a computed part ends it, and parts end in reverse.
        for (let n = lenses.length - 1; n >= 0; n--)
            this.putFocus(lenses[n]!, { kind: 'var', var: parts[n]!, type: types[n]! });
    }

    /** Like `putFocus`, but storage takes what a place held without building it. */
    private putHeld(lens: Lens, held: Held): void {
        if (lens.kind === 'direct') {
            if (lens.reads) this.dropHeld(held);
            else this.fill(lens.slot, held);
        } else if (lens.kind === 'scope') {
            this.putHeld(lens.inner, held);
            lens.close();
        } else if (
            lens.kind === 'bundle' &&
            held.kind === 'parts' &&
            held.shape.kind === 'tuple' &&
            held.items.length === lens.items.length
        )
            // Last to first, as putting back a computed part ends it.
            for (let n = lens.items.length - 1; n >= 0; n--)
                this.putHeld(lens.items[n]!, held.items[n]!);
        else this.putFocus(lens, this.assemble(held, this.slotOf(lens)));
    }

    private fill(slot: Spot, held: Held): void {
        if (this.exchange(slot, held).kind !== 'empty') broken('a value is put over another');
    }

    // The storage behind lenses. The typed verifier derives this for itself, to protect it.

    /** The storage that putting a lens back writes, as its places are named here. */
    private ownersOf(lens: Lens): Spot[] {
        switch (lens.kind) {
            case 'direct':
                return lens.reads ? [] : [lens.slot];
            case 'bundle':
            case 'constructor':
                return lens.items.flatMap((item) => this.ownersOf(item));
            // The cleanup may put back loans on storage that the lens does not focus.
            case 'scope':
                return [...this.ownersOf(lens.inner), ...this.releasedOwners(lens.releases)];
            case 'computed':
                return lens.owners;
        }
    }

    /**
     * `slots` in terms of the places `outer`. A place made since is behind them if it is the
     * focus of a loan, and is otherwise storage of its own.
     */
    private external(slots: Spot[], outer: ReadonlyMap<string, Held>): Spot[] {
        return slots.flatMap((slot) =>
            outer.has(slot.place)
                ? [slot]
                : this.external(this.loanOwners.get(slot.place) ?? [], outer),
        );
    }

    /** Splits what is held along the way to `slot`, so that it can move on its own. */
    private isolate(slot: Spot): void {
        if (this.reaches(slot)) this.exchange(slot, this.exchange(slot, EMPTY));
    }

    private release(loan: string): void {
        // A direct loan has nothing to put back: its aliases wrote to the owner as they went.
        this.loans.get(loan)?.close();
    }

    /** The storage that releasing these loans writes. */
    private releasedOwners(loans: string[]): Spot[] {
        return loans.flatMap((loan) => this.loans.get(loan)?.owners ?? []);
    }

    /** Opens a computed loan: its focus is a place until the loan is released. */
    private lend(loan: string, place: string, lens: Lens): void {
        const slot = { place, path: [] };
        const owners = this.ownersOf(lens);
        const name = this.nameOf(slot);
        const held = this.takeHeld(lens, name);
        if (held.kind === 'whole') this.rename(held.var, name);
        this.places.set(place, held);
        this.loanOwners.set(place, owners);
        const close = () => this.putHeld(lens, this.exchange(slot, EMPTY));
        this.loans.set(loan, { owners, close });
    }

    // Put-back functions.

    /** Writes on another path, leaving this one as it was. */
    private within<T>(context: Context, work: () => T): T {
        const surrounding = this.at;
        this.at = context;
        try {
            return work();
        } finally {
            this.at = surrounding;
        }
    }

    /** A new path that starts from what holds here. */
    private fork(places = this.places): Context {
        return {
            block: emptyBlock(),
            places: new Map(places),
            values: new Map(this.values),
            loans: new Map(this.loans),
            returns: [],
        };
    }

    /**
     * The `lambda` of a put-back function, whose body is `context` and gives `result`. What
     * it would only drop is dropped here instead, which no program can tell apart. One that
     * only calls another put-back function is that function.
     */
    private lambda(param: Var, context: Context, result: Var): Var {
        // Nothing a put-back function does can throw, so its path is the one block.
        const written = context.block.statements;
        const inside = new Set(
            [param, ...boundVars({ statements: written, result })].map((v) => v.id),
        );
        const statements = written.filter((s) => {
            if (s.op !== 'drop' || inside.has(s.value.id)) return true;
            this.statements.push(s);
            return false;
        });
        // Without them, what makes the result may follow the call that gives its parts.
        this.returnDirectly(result, statements);
        const [only, ...others] = statements;
        if (
            !others.length &&
            only?.op === 'let' &&
            only.pattern.kind === 'bind' &&
            only.pattern.var === result &&
            only.value.op === 'call' &&
            only.value.args.length === 1 &&
            only.value.args[0] === param &&
            only.value.callee !== param
        )
            return only.value.callee;
        const body = { statements, result };
        return this.let('back', { op: 'lambda', params: [param], body, putBack: true });
    }

    /** One value of these: unit if there are none, and a tuple if there are several. */
    private together(values: Var[]): Var {
        return values.length === 1 ? values[0]! : this.let('t', { op: 'tuple', items: values });
    }

    /**
     * Keeps a put-back function until it is called. It is held in a place of its own, so
     * that joins see which paths have called it: one that some paths call, and others
     * leave for later, the others give back.
     */
    private keepBack(back: Var): Spot {
        const slot = backOf(back.id);
        this.places.set(slot.place, { kind: 'whole', var: back, type: irUnit() });
        return slot;
    }

    private takeBack(slot: Spot): Var {
        const held = this.exchange(slot, EMPTY);
        return held.kind === 'whole' ? held.var : broken('a put-back that is not there');
    }

    /** `let (...results) = back(value)`. */
    private callBack(back: Var, value: Owned, results: Var[]): void {
        const argument = this.var(value);
        const items = results.map((v): Pattern => ({ kind: 'bind', var: v }));
        this.write({
            op: 'let',
            pattern: items.length === 1 ? items[0]! : { kind: 'tuple', items },
            value: { op: 'call', callee: back, args: [argument] },
        });
    }

    /** A variable for a put-back function that came from elsewhere, which must be called. */
    private backVar(): Var {
        const made = this.fresh('back', false);
        made.must = true;
        return made;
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
                return {
                    kind: 'construct',
                    name: pattern.name,
                    items: all(pattern.items),
                    constructorId: linearConstructorId(lowerLinearType(pattern.type), pattern.name),
                };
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

    /** Lowers instructions in order, and says whether the path gets past them. */
    private run(instructions: Instruction[]): boolean {
        for (const instruction of instructions) {
            if (this.at.dead) break;
            this.atOrigin(instruction.origin, () => this.instruction(instruction));
        }
        return !this.at.dead;
    }

    /**
     * A block's result, taken before its cleanup runs. A block that throws has none: what
     * leaving it has to do is part of the throw.
     */
    private block(block: IRBlock, restored?: Map<string, Owned>): Owned | undefined {
        if (!this.run(block.instructions)) return undefined;
        const result = this.owned(block.result);
        this.atOrigin(block.origin, () => this.cleanups(block.cleanup, restored));
        return result;
    }

    private cleanups(actions: Cleanup[], restored?: Map<string, Owned>): void {
        for (const action of actions) this.cleanup(action, restored);
    }

    private cleanup(cleanup: Cleanup, restored?: Map<string, Owned>): void {
        switch (cleanup.kind) {
            case 'drop-place':
                if (this.reaches(cleanup.slot)) this.dropHeld(this.exchange(cleanup.slot, EMPTY));
                return;
            case 'release':
                this.release(cleanup.loan);
                return;
            case 'end': {
                const lens = this.unhold(cleanup.slot.place);
                lens.back(lens.focus);
                return;
            }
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
            const lens = this.lens(i.lens);
            if (loan.owners) this.lend(loan.id, loan.place, lens);
            // A direct loan's aliases name the owner's own storage.
            else if (lens.kind !== 'direct') broken('a direct loan of a computed lens');
            return;
        }
        const result = this.produce(i);
        if (!this.at.dead) this.values.set(i.out.id, result);
    }

    private produce(i: Exclude<Instruction, { op: 'bind' | 'borrow' }>): Value {
        const type = (): SemanticType =>
            i.out.type.tag === 'plain' ? i.out.type.value : broken('a lens where a value belongs');
        const made = (value: Expr): Value => ({
            kind: 'var',
            var: this.let('t', { ...value, type: lowerLinearType(type()) }),
            type: type(),
        });
        switch (i.op) {
            case 'trap':
                return made({ op: 'trap', diagnostic: i.diagnostic });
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
                return made({
                    op: 'construct',
                    name: i.name,
                    constructorId:
                        i.op === 'construct' ? i.instance.definition : `variant/${i.name}`,
                    items: this.vars(i.items),
                    reporting: reportingDescriptor(type(), this.descriptors),
                });
            case 'global':
                return {
                    kind: 'global',
                    name: this.global(i),
                    definition: this.runtime(i.instance.definition),
                    type: this.types.get(i.out.id) ?? type(),
                };
            // What a function needs of nothing changes only its type. A real dependency is
            // read by `need`, which is rejected.
            case 'widen':
                return this.widen(i);
            case 'move': {
                this.available(i.slot, i.origin);
                if (!this.reaches(i.slot)) return broken('a move out of an empty place');
                return this.assemble(this.exchange(i.slot, EMPTY), i.slot);
            }
            case 'acquire':
                this.available(i.slot, i.origin);
                return {
                    kind: 'lens',
                    lens: { kind: 'direct', slot: i.slot, reads: this.readOnly.has(i.out.id) },
                };
            case 'lens-tuple':
                return {
                    kind: 'lens',
                    lens: { kind: 'bundle', items: i.items.map((id) => this.lens(id)) },
                };
            case 'swap': {
                const lens = this.lens(i.lens),
                    replacement = this.owned(i.value);
                // The old value is usually discarded, so a tuple of places is not built here.
                const old =
                    lens.kind === 'direct'
                        ? this.unbuilt(this.exchange(lens.slot, EMPTY), lens.slot)
                        : this.takeFocus(lens);
                this.putFocus(lens, replacement);
                return old;
            }
            case 'call':
                return this.call(i);
            case 'copy-read':
            case 'scalar-read':
                return unsupported(
                    'canonical scalar reads (expand before linear lowering)',
                    i.origin,
                );
            case 'borrow-read':
                return unsupported('borrowed matches', i.origin);
            case 'native':
                return unsupported('direct native calls', i.origin);
            case 'loop':
                return this.loop(i);
            case 'scope': {
                if (i.out.type.tag !== 'flow') return this.block(i.body) ?? UNIT;
                if (!this.run(i.body.instructions)) return UNIT;
                const inner = this.lens(i.body.result);
                const close = () =>
                    this.atOrigin(i.body.origin, () => this.cleanups(i.body.cleanup));
                const releases = released(i.body.cleanup);
                return { kind: 'lens', lens: { kind: 'scope', inner, releases, close } };
            }
            case 'case':
            case 'case-focus':
                return i.out.type.tag === 'flow' ? this.lensMatch(i) : this.match(i);
            case 'lens-construct':
            case 'lens-variant': {
                const items = i.items.map((id) => this.lens(id));
                const out = i.out.type.tag === 'flow' ? i.out.type : broken('not a lens');
                const writes =
                    i.op === 'lens-construct'
                        ? constructorFields(i.writeInstance.type)
                        : variantFields(out.write, i.name);
                return {
                    kind: 'lens',
                    lens: { kind: 'constructor', name: i.name, items, type: out.read, writes },
                };
            }
            case 'aslens':
                return this.temporaryLens(i);
            case 'closure':
                return this.closure(i);
            case 'give':
                return { kind: 'lens', lens: this.give(i) };
            case 'record':
                return this.update(i);
            case 'throw':
                this.throwPoint(this.var(this.owned(i.value), 'e'), i.unwind);
                return UNIT;
            case 'try':
                return this.attempt(i);
            case 'need':
            case 'inject':
            case 'supply':
                return unsupported('dependencies', i.origin);
        }
    }

    /**
     * A temporary lens focuses the value it is given. Its put-back moves the final value into
     * the backing, which the cleanup takes first.
     */
    private temporaryLens(i: Instruction & { op: 'aslens' }): Value {
        const focus = this.owned(i.initial);
        const back = (value: Owned): void => {
            const name = this.nameOf({ place: i.backing, path: [] });
            this.places.set(i.backing, this.holding(value, name));
            // Whatever the cleanup catches, it catches itself.
            const frame = newFrame(this.at);
            const done = this.inFrame(frame, () => this.block(i.cleanup));
            if (!done || frame.raised.length) broken('a cleanup that throws');
            this.discard(done!);
            this.places.delete(i.backing);
        };
        return { kind: 'lens', lens: { kind: 'computed', focus, owners: i.holds, back } };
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
            let slot: Spot | undefined;
            if ('slot' in part.source) {
                slot = part.source.slot;
                this.available(slot, i.origin);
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
        const definition = this.runtime(i.instance.definition);
        const name = nativeName(definition);
        if (name && isHashCollectionNative(name))
            throw new BackendDiagnostic(
                'unsupported-import',
                `Runtime import ${name} has no linear implementation`,
                i.origin,
            );
        if (name !== undefined) {
            if (i.out.type.tag !== 'plain' || i.out.type.value.tag !== 'fn')
                return unsupported('native constants', i.origin);
            if (!(linearNatives as readonly string[]).includes(name))
                return unsupported(`the native \`${name}\``, i.origin);
            return name;
        }
        return this.definition(i);
    }

    private call(i: Instruction & { op: 'call' }): Value {
        // The type alone says how to call: a global and any other function value are alike.
        const signature = this.types.get(i.callee);
        const callee = this.owned(i.callee);
        if (signature?.tag !== 'fn') return broken('a callee that is not a function');
        const args = i.args.map((id, n): Argument => {
            const parameter = signature.args[n]!;
            const value = this.take(id);
            if (parameter.tag !== 'flow')
                return value.kind === 'lens' ? broken('a lens passed as a value') : { value };
            if (value.kind !== 'lens') return broken('a value passed as a lens');
            const reads = parameter.lensMode === 'read';
            const argument = { lens: value.lens, write: parameter.write, reads };
            // A `mut ~` parameter takes the lens itself, and ends it.
            return parameter.lensMode === 'own' ? { moved: argument } : argument;
        });
        const fn = this.var(callee);
        const lenses: LensArgument[] = [];
        /** Those the lens result releases, which end as the call returns, and the rest. */
        const released: LensArgument[] = [],
            retained: LensArgument[] = [];
        args.forEach((a, n) => {
            if (!('lens' in a)) return;
            lenses.push(a);
            (releasedArguments(signature).includes(n) ? released : retained).push(a);
        });
        this.shareReads(i, signature, lenses);
        const owners = retained.flatMap((a) => this.ownersOf(a.lens));
        // A lens argument is read here, once everything else has been evaluated.
        const passed = args.map((a) => {
            if ('value' in a) return this.var(a.value);
            if ('lens' in a) return this.var(this.takeFocus(a.lens));
            const { focus, back } = this.ownedPair(a.moved.lens, a.moved.write);
            return this.let('t', { op: 'tuple', items: [focus, back] });
        });
        const call: Expr = {
            op: 'call',
            callee: fn,
            args: passed,
            type: lowerLinearSignature(signature).result,
        };
        const finals = (of = lenses) => of.map((a) => this.fresh(this.lensName(a.lens)));
        /** Lenses are put back as nested scopes end, the last argument first. */
        const putBack = (values: Var[], of = lenses) => {
            for (let n = of.length - 1; n >= 0; n--)
                this.putFocus(of[n]!.lens, { kind: 'var', var: values[n]!, type: of[n]!.write });
        };
        const { result } = signature;
        /**
         * Writes the call, binding `given`. One that may throw divides the path: `Raised`
         * carries what the lenses hold, which goes back as it would after a return.
         */
        const make = (given: Var[]): void => {
            // Its type says that it may throw, and there is no path for what it will not do.
            if (signature.throws && (i.throwsNothing || this.silent.has(i.callee)))
                this.write({ op: 'let', pattern: constructOf('Ok', given), value: call });
            else if (signature.throws) {
                const left = finals();
                this.guard(call, given, left, () => putBack(left), i.unwind);
            } else
                this.write({
                    op: 'let',
                    pattern: given.length === 1 ? bindOf(given[0]!) : tupleOf(given),
                    value: call,
                });
        };
        if (result.tag === 'flow') {
            // The callee gives the focus, what puts it and the retained arguments back, and
            // the released arguments.
            const focus = this.fresh('t'),
                back = this.backVar(),
                ended = finals(released);
            make([focus, back, ...ended]);
            const kept = this.keepBack(back);
            putBack(ended, released);
            return {
                kind: 'lens',
                lens: {
                    kind: 'computed',
                    focus: { kind: 'var', var: focus, type: result.read },
                    owners,
                    back: (value) => {
                        const values = finals(retained);
                        this.callBack(this.takeBack(kept), value, values);
                        putBack(values, retained);
                    },
                },
            };
        }
        if (!lenses.length && !signature.throws)
            return { kind: 'var', var: this.let('t', call), type: result.value };
        const returned = this.fresh('r'),
            values = finals();
        make([returned, ...values]);
        putBack(values);
        return { kind: 'var', var: returned, type: result.value };
    }

    /**
     * Says which of the read-only lenses among the arguments of a call are given a view. A place
     * can be lent as it is, and filled again after the call, unless something else may read it
     * before then: another argument, or whatever comes before a lens that the call gives ends.
     */
    private shareReads(
        i: Instruction & { op: 'call' },
        signature: SemanticType & { tag: 'fn' },
        lenses: LensArgument[],
    ): void {
        type Direct = Lens & { kind: 'direct' };
        const leaves = (lens: Lens): Direct[] => {
            if (lens.kind === 'direct') return [lens];
            if (lens.kind === 'scope') return leaves(lens.inner);
            return lens.kind === 'computed' ? [] : lens.items.flatMap(leaves);
        };
        const { result } = signature;
        const lasting = result.tag === 'flow' && !this.usedAtOnce.has(i.out.id);
        const all = lenses.flatMap(({ lens, reads }) =>
            leaves(lens).map((leaf) => ({ leaf, reads })),
        );
        const each = all.map(({ leaf, reads }) => {
            const shared = all.some(
                ({ leaf: other }) =>
                    other !== leaf &&
                    (covers(other.slot, leaf.slot) || covers(leaf.slot, other.slot)),
            );
            // A lens that may be written through borrows `mut` storage, which nothing reads meanwhile.
            const borrows = !reads || (result.tag === 'flow' && result.lensMode !== 'read');
            return shared || (lasting && (leaf.reads || !borrows));
        });
        all.forEach(({ leaf }, n) => (leaf.reads = each[n]!));
    }

    // Errors.

    private inFrame<T>(frame: Frame, work: () => T): T {
        const surrounding = this.frame;
        this.frame = frame;
        try {
            return work();
        } finally {
            this.frame = surrounding;
        }
    }

    /** `match call {Ok(...given) -> the rest ; Raised(error, ...left) -> unwind}`. */
    private guard(
        call: Expr,
        given: Var[],
        left: Var[],
        restore: () => void,
        steps: UnwindStep[] | undefined,
    ): void {
        const outcome = this.let('t', call),
            error = this.fresh('e', false);
        this.splitOn(
            outcome,
            constructOf('Ok', given),
            constructOf('Raised', [error, ...left]),
            new Map(this.places),
            this.places,
            () => {
                restore();
                this.throwPoint(error, steps ?? broken('a call that does not say how to unwind'));
            },
        );
    }

    /**
     * Divides the path by what `outcome` turns out to be. This one goes on in the `Ok` arm,
     * if there is one, and `onRaised` writes the other. `before` is what the places hold
     * of what neither has used up, and `thrown` what they hold where `Raised` begins.
     */
    private splitOn(
        outcome: Var,
        ok: Pattern | undefined,
        raised: Pattern,
        before: Map<string, Held>,
        thrown: Map<string, Held>,
        onRaised: () => void,
    ): void {
        const parent = this.at.block;
        const path = this.fork(thrown);
        path.opened = raised;
        const after = emptyBlock();
        const match: Expr = {
            op: 'match',
            value: outcome,
            arms: [
                ...(ok ? [{ pattern: ok, body: after }] : []),
                { pattern: raised, body: path.block },
            ],
        };
        this.outcomes.add(match);
        parent.result = this.let('t', match);
        this.frame.divisions.push({ parent, places: before, raised: path });
        this.within(path, onRaised);
        if (ok) {
            this.at.block = after;
            this.at.opened = ok;
        } else this.at.dead = true;
    }

    /**
     * Whose an unwind step is to do: this frame's, if what it names was made inside it, and
     * otherwise whatever lies outside. Some have nothing to do at all.
     */
    private reach(step: UnwindStep): 'nothing' | 'own' | 'outer' {
        const { floor } = this.frame;
        const whose = (outer: boolean) => (outer ? 'outer' : 'own');
        switch (step.kind) {
            case 'discard': {
                const value = this.values.get(step.value) ?? broken(`no temporary ${step.value}`);
                return acts(value) ? whose(floor.values.has(step.value)) : 'nothing';
            }
            // A direct loan has nothing to put back.
            case 'release':
                return this.loans.has(step.loan) ? whose(floor.loans.has(step.loan)) : 'nothing';
            case 'end':
                return whose(floor.places.has(backOf(step.slot.place).place));
            case 'drop-place':
                return this.places.has(step.slot.place)
                    ? whose(floor.places.has(step.slot.place))
                    : 'nothing';
            case 'restored':
                return broken('a restored parameter on the way out of a throw');
        }
    }

    /**
     * Ends this path with a throw. It does the steps that are its frame's to do, and leaves
     * the rest, which are older, to where the error goes next.
     */
    private throwPoint(error: Var, steps: UnwindStep[]): void {
        const found = steps.flatMap((step) => {
            const reach = this.reach(step);
            return reach === 'nothing' ? [] : [{ step, reach }];
        });
        const own = found.map((f) => f.reach).lastIndexOf('own') + 1;
        this.unwind(found.slice(0, own).map((f) => f.step));
        this.at.dead = true;
        const deferred = found.slice(own).map((f) => f.step);
        this.frame.raised.push({ context: this.at, error, deferred, origin: this.origin });
    }

    private unwind(steps: UnwindStep[]): void {
        for (const step of steps) {
            if (step.kind !== 'discard') this.cleanup(step);
            else {
                const value = this.take(step.value);
                if (value.kind === 'lens') this.discardLens(value.lens);
                else this.discard(value);
            }
        }
    }

    /** Ends a lens that nothing will now use, with what it holds. */
    private discardLens(lens: Lens): void {
        switch (lens.kind) {
            case 'direct':
                return;
            case 'bundle':
            case 'constructor':
                lens.items.forEach((item) => this.discardLens(item));
                return;
            case 'scope':
                this.discardLens(lens.inner);
                lens.close();
                return;
            case 'computed':
                lens.back(lens.focus);
                return;
        }
    }

    /** Takes the statements of a path that is still one block, and what holds at its end. */
    private adopt(path: Context, root: Block): void {
        if (path.block !== root) broken('a path that has divided');
        this.statements.push(...root.statements);
        this.at.places = path.places;
        this.at.values = path.values;
        this.at.loans = path.loans;
        if (path.dead) this.at.dead = true;
    }

    /**
     * A `try`. Its handler goes where the body's errors do. With one place that throws, the
     * handler is written right there. With more, the body gives `Ok` or `Raised`, and the
     * handler is the `Raised` arm of a `match` on that.
     */
    private attempt(i: Instruction & { op: 'try' }): Value {
        if (i.out.type.tag !== 'plain') return unsupported('a `try` that gives a lens', i.origin);
        const type = i.out.type.value;
        const caught = this.types.get(i.caught.id) ?? broken('an error without a type');
        const body = this.fork(),
            root = body.block;
        const frame = newFrame(this.at);
        const made = this.inFrame(frame, () => this.within(body, () => this.block(i.body)));
        // What is left lies outside the body, and the handler expects it done.
        for (const raised of frame.raised)
            this.within(raised.context, () =>
                this.atOrigin(raised.origin, () => this.unwind(raised.deferred)),
            );
        const handle = (error: Var): Owned | undefined => {
            this.values.set(i.caught.id, { kind: 'var', var: error, type: caught });
            return this.block(i.handler);
        };
        const [first, ...others] = frame.raised;
        // Nothing arrives at the handler of a body that cannot throw.
        if (!first) {
            this.adopt(body, root);
            return made ?? UNIT;
        }
        if (!others.length && first.context === body) {
            this.adopt(body, root);
            delete this.at.dead;
            return handle(first.error) ?? UNIT;
        }
        const division =
            frame.divisions.find((v) => v.parent === root) ?? broken('a throw without a `match`');
        const last = root.statements.at(-1);
        if (last?.op !== 'let' || last.value.op !== 'match')
            return broken('a path that goes on after dividing');
        const outer = this.fork(division.places);
        /** The handler as an arm: what it throws passes out of the `match` it is in. */
        const handler = (pattern: Pattern, path: Context, error: Var) => {
            const inner = newFrame(outer);
            const start = path.block;
            const result = this.inFrame(inner, () => this.within(path, () => handle(error)));
            return { arm: { pattern, root: start, context: path, made: result }, inner };
        };
        if (!others.length) {
            if (division.raised !== first.context) broken('an error that arrives from elsewhere');
            const { value } = last;
            const raised = value.arms.at(-1)!;
            const returns = value.arms.length > 1 ? value.arms[0] : undefined;
            this.statements.push(...root.statements.slice(0, -1));
            this.places = division.places;
            delete first.context.dead;
            const { arm, inner } = handler(raised.pattern, first.context, first.error);
            const arms = [
                ...(returns
                    ? [{ pattern: returns.pattern, root: returns.body, context: body, made }]
                    : []),
                arm,
            ];
            return this.finishMatch(value.value, arms, inner.raised, type);
        }
        const unit = !made || made.kind === 'unit';
        const outcome = this.closeOutcome(
            body.dead ? [] : [body],
            () => (unit ? [] : [this.var(made!)]),
            frame.raised,
            division.places,
        );
        this.statements.push(...root.statements);
        this.places = outcome.left;
        const arms: OpenArm<Owned | undefined>[] = [];
        if (outcome.returned) {
            const result = unit ? undefined : this.fresh('r');
            const pattern = constructOf('Ok', [
                ...(result ? [result] : []),
                ...outcome.returned.rebound,
            ]);
            const path = this.fork(outcome.returned.places);
            path.opened = pattern;
            const given: Owned = result ? { kind: 'var', var: result, type } : UNIT;
            arms.push({ pattern, root: path.block, context: path, made: given });
        }
        const error = this.fresh('e', false);
        const pattern = constructOf('Raised', [error, ...outcome.thrown.rebound]);
        const path = this.fork(outcome.thrown.places);
        path.opened = pattern;
        const { arm, inner } = handler(pattern, path, error);
        arms.push(arm);
        return this.finishMatch(root.result, arms, inner.raised, type);
    }

    // Loops.

    /**
     * A `loop`. Its passes hand on, as parameters, whatever is in the places from outside that
     * they use. A pass leaves each place as full or empty as it found it, which typed IR checks,
     * so what it leaves fits the next.
     */
    private loop(i: Instruction & { op: 'loop' }): Value {
        // The index of the body has refused a walk over the slots of a table.
        const each = i.each?.kind === 'list' ? i.each : undefined;
        const lens = each && this.lens(each.list);
        const reads = !!each && this.readOnly.has(each.list);
        const seen = lens && reads ? this.seen(lens) : undefined;
        const list = lens && this.var(seen?.focus ?? this.takeFocus(lens));
        const outside = this.places;
        const leaves: { param: Var; outer: Var; used: boolean }[] = [];
        const enter = (held: Held): Entry => {
            if (held.kind === 'empty') return { held };
            if (held.kind === 'parts') {
                const items = held.items.map(enter);
                return { held: { ...held, items: items.map((item) => item.held) }, items };
            }
            const param = this.fresh(held.var.hint, false);
            // Each pass is handed the obligation, and hands it on.
            if (held.var.must) param.must = true;
            const leaf = { param, outer: held.var, used: false };
            leaves.push(leaf);
            return { held: { ...held, var: param }, leaf };
        };
        const entries = new Map([...outside].map(([place, held]) => [place, enter(held)]));
        const pass = this.fork(new Map([...entries].map(([place, { held }]) => [place, held])));
        const root = pass.block;
        const frame = newFrame(pass);
        /** The element is lent out of a place of its own, and given back from there. */
        const slot = { place: `${i.out.id} element`, path: [] };
        const element = each && this.fresh('x', false);
        if (each) {
            const type = this.flowOf(each.element.id).read;
            pass.places.set(slot.place, { kind: 'whole', var: element!, type });
            const lent: Lens = { kind: 'direct', slot, reads };
            pass.values.set(each.element.id, { kind: 'lens', lens: lent });
        }
        const again = this.inFrame(frame, () => this.within(pass, () => this.block(i.body)));
        const shared = this.unwindInside(frame.raised);
        const thrown = frame.raised.map((r) => r.context);

        const exits = pass.dead ? thrown : [pass, ...thrown];
        for (const [place, entry] of entries)
            markUsed(
                entry,
                exits.map((path) => path.places.get(place) ?? EMPTY),
            );
        const used = leaves.filter((leaf) => leaf.used);
        const throws = !!thrown.length;
        /** The element as a pass leaves it, unless nothing is given back. */
        const given = (): Var[] => {
            if (!each) return [];
            const held = this.exchange(slot, EMPTY);
            if (!reads) return [this.var(this.assemble(held, slot))];
            this.dropHeld(held);
            return [];
        };
        if (!pass.dead)
            this.within(pass, () => {
                const items = [this.var(again ?? broken('a pass without an answer')), ...given()];
                for (const [place, entry] of entries)
                    this.settle(entry, pass.places.get(place) ?? EMPTY, { place, path: [] }, items);
                pass.block.result = throws
                    ? this.let('t', { op: 'construct', name: 'Ok', outcome: 'ok', items })
                    : this.together(items);
            });
        const rebound: Var[] = [];
        const raisedPlaces = new Map(
            [...entries].map(([place, entry]) => {
                const held = thrown.map((path) => path.places.get(place) ?? EMPTY);
                const at = { place, path: [] };
                return [place, this.leave(entry, outside.get(place)!, thrown, held, at, rebound)];
            }),
        );
        for (const { context, error, origin } of frame.raised)
            this.atOrigin(origin, () =>
                this.within(context, () => {
                    const items = [error, ...given(), ...context.returns];
                    const raised: Expr = {
                        op: 'construct',
                        name: 'Raised',
                        outcome: 'raised',
                        items,
                    };
                    context.block.result = this.let('t', raised);
                }),
            );

        const outputs = new Map(used.map((leaf) => [leaf, this.outputOf(leaf.param)]));
        const back = () => (each && !reads ? [this.fresh(list!.hint, false)] : []);
        const restore = ([whole]: Var[]) => {
            if (seen) seen.end();
            else if (lens)
                this.putFocus(lens, {
                    kind: 'var',
                    var: whole!,
                    type: this.flowOf(each!.list).read,
                });
        };
        const value: Expr = {
            op: 'loop',
            initial: used.map((leaf) => leaf.outer),
            params: used.map((leaf) => leaf.param),
            body: root,
            ...(throws ? { throws } : {}),
            ...(each
                ? { each: { list: list!, element: element!, ...(reads ? { reads } : {}) } }
                : {}),
        };
        const after = new Map(
            [...entries].map(([place, entry]) => [
                place,
                replaced(entry, outside.get(place)!, (leaf, held) => ({
                    ...held,
                    var: outputs.get(leaf)!,
                })),
            ]),
        );
        const returned = back();
        const results = [...returned, ...outputs.values()];
        if (!throws) {
            const pattern = results.length === 1 ? bindOf(results[0]!) : tupleOf(results);
            this.write({ op: 'let', pattern, value });
        } else {
            const error = this.fresh('e', false);
            const left = back();
            this.splitOn(
                this.let('t', value),
                pass.dead && !each ? undefined : constructOf('Ok', results),
                constructOf('Raised', [error, ...left, ...rebound]),
                new Map(
                    [...entries].map(([place, entry]) => [
                        place,
                        replaced(entry, outside.get(place)!, () => EMPTY),
                    ]),
                ),
                raisedPlaces,
                () => {
                    restore(left);
                    this.throwPoint(error, shared);
                },
            );
            if (this.at.dead) return UNIT;
        }
        this.places = after;
        restore(returned);
        return UNIT;
    }

    private outputOf(param: Var): Var {
        const made = this.fresh(param.hint, false);
        if (param.must) made.must = true;
        return made;
    }

    /**
     * Does, on each path that throws out of a loop, what the others do not have to: the steps that
     * are not in every list. The answer is the rest, to be done once, after the loop.
     */
    private unwindInside(raised: Raised[]): UnwindStep[] {
        const lists = raised.map((r) => r.deferred);
        const [first = [], ...others] = lists;
        const everywhere = first.filter((step) =>
            others.every((list) => list.some((other) => sameStepTaken(other, step))),
        );
        // Dropping a place does nothing that can be seen, so it can come before the rest.
        const early = lists.map((list) =>
            list.filter((step) => !everywhere.some((other) => sameStepTaken(other, step))),
        );
        const dropsOnly = early.flat().every((step) => step.kind === 'drop-place');
        const shared = dropsOnly ? everywhere : commonSuffix(lists);
        raised.forEach(({ context, deferred, origin }, n) =>
            this.within(context, () =>
                this.atOrigin(origin, () =>
                    this.unwind(
                        dropsOnly ? early[n]! : deferred.slice(0, deferred.length - shared.length),
                    ),
                ),
            ),
        );
        return shared;
    }

    /** Adds what a pass leaves in the parameters it was given to `next`, in their order. */
    private settle(entry: Entry, held: Held, slot: Spot, next: Var[]): void {
        if (entry.leaf) {
            if (entry.leaf.used) next.push(this.var(this.assemble(held, slot)));
        } else if (entry.items && entry.held.kind === 'parts') {
            const { shape } = entry.held;
            const parts = held.kind === 'whole' ? this.split(held, slot) : held;
            entry.items.forEach((item, n) => {
                const part = parts.kind === 'parts' ? parts.items[n]! : EMPTY;
                this.settle(item, part, partOf(slot, shape, n), next);
            });
        }
        // Only a unit can be where there was nothing.
        else this.dropHeld(held);
    }

    /** What a place holds after a throw out of a loop. `rebound` gets what the throw gives for it. */
    private leave(
        entry: Entry,
        outer: Held,
        paths: Context[],
        held: Held[],
        slot: Spot,
        rebound: Var[],
    ): Held {
        if (!isUsed(entry) && held.every((h) => isSame(h, entry.held))) return outer;
        if (entry.items && outer.kind === 'parts' && held.every((h) => h.kind === 'parts')) {
            const { shape } = outer;
            const items = entry.items.map((item, n) =>
                this.leave(
                    item,
                    outer.items[n]!,
                    paths,
                    held.map((h) => (h as Held & { kind: 'parts' }).items[n]!),
                    partOf(slot, shape, n),
                    rebound,
                ),
            );
            return { kind: 'parts', shape, items };
        }
        return this.joinPaths(paths, undefined, held, slot, rebound);
    }

    // Matches.

    /**
     * What a `match` takes apart, and its arms. A borrowed match takes the owner's focus,
     * which each arm's loan on its view puts back, built again from the view.
     */
    private branches(i: Branching): {
        scrutinee: Var;
        sources: ArmSource[];
        /** The storage that every arm puts back, besides what its own lens does. */
        owners: Spot[];
    } {
        if (i.op === 'case') {
            const scrutinee = this.var(this.owned(i.value));
            const sources = reachable<CaseArm>(i.cases, i.origin).map((arm): ArmSource => ({
                arm,
                open: (discarded) =>
                    this.pattern(onePattern(arm.pattern, i.origin), discarded, i.origin),
            }));
            return { scrutinee, sources, owners: [] };
        }
        const owner = this.lens(i.value);
        const owners = this.ownersOf(owner);
        const reads = this.readOnly.has(i.value) ? this.seen(owner) : undefined;
        const scrutinee = this.var(reads?.focus ?? this.takeFocus(owner));
        const sources = reachable<FocusArm>(i.cases, i.origin).map((arm): ArmSource => ({
            arm,
            open: (discarded) => {
                const slot = { place: arm.place, path: [] };
                const { pattern, held } = this.view(
                    onePattern(arm.pattern, i.origin),
                    slot,
                    i.origin,
                    reads && discarded,
                );
                this.places.set(arm.place, held);
                this.loanOwners.set(arm.place, owners);
                const close = () => {
                    if (!reads)
                        return this.putFocus(owner, this.unview(onePattern(arm.written), slot));
                    this.dropHeld(this.exchange(slot, EMPTY));
                    reads.end();
                };
                this.loans.set(arm.loan, { owners, close });
                return pattern;
            },
        }));
        return { scrutinee, sources, owners };
    }

    /**
     * The pattern of a borrowed match's arm, and what its view then holds: the tree the
     * pattern names, with each constructor of one field standing for that field. Where the value
     * is only read, what the view leaves out goes in `discarded`, to be dropped.
     */
    private view(
        p: IRPattern,
        slot: Spot,
        origin: string,
        discarded?: Var[],
    ): { pattern: Pattern; held: Held } {
        const parts = (items: IRPattern[]) =>
            items.map((item, n) =>
                this.view(item, { ...slot, path: [...slot.path, n] }, origin, discarded),
            );
        const tuple = (items: { held: Held }[]): Held =>
            items.length
                ? { kind: 'parts', shape: { kind: 'tuple' }, items: items.map((v) => v.held) }
                : EMPTY;
        switch (p.kind) {
            case 'bind':
            case 'drop':
            case 'others': {
                const made = this.fresh(this.nameOf(slot), false);
                return {
                    pattern: { kind: 'bind', var: made },
                    held: { kind: 'whole', var: made, type: p.type },
                };
            }
            case 'literal':
                return { pattern: { kind: 'literal', value: literalOf(p.value) }, held: EMPTY };
            case 'tuple': {
                const items = parts(p.items);
                return {
                    pattern: { kind: 'tuple', items: items.map((v) => v.pattern) },
                    held: tuple(items),
                };
            }
            case 'record': {
                const { type } = p;
                const others =
                    type.tag !== 'record' || type.rest || type.fields.length !== p.fields.length;
                // They would be lost when the value is built again.
                if (others && !discarded)
                    return unsupported('a borrowed record pattern that leaves fields out', origin);
                const rest = others ? this.fresh('_', false) : undefined;
                if (rest) discarded!.push(rest);
                const items = parts(p.fields.map((f) => f.pattern));
                const fields = p.fields.map((f, n) => ({
                    name: f.name,
                    pattern: items[n]!.pattern,
                }));
                return {
                    pattern: { kind: 'record', fields, ...(rest ? { rest: bindOf(rest) } : {}) },
                    held: tuple(items),
                };
            }
            case 'constructor':
            case 'variant': {
                const items =
                    p.items.length === 1
                        ? [this.view(p.items[0]!, slot, origin, discarded)]
                        : parts(p.items);
                return {
                    pattern: {
                        kind: 'construct',
                        name: p.name,
                        constructorId: linearConstructorId(lowerLinearType(p.type), p.name),
                        items: items.map((v) => v.pattern),
                    },
                    held: items.length === 1 ? items[0]!.held : tuple(items),
                };
            }
        }
    }

    /** The value a view is put back as: `view` run backwards, through the written pattern. */
    private unview(p: IRPattern, slot: Spot): Owned {
        const parts = (items: IRPattern[]) =>
            items.map((item, n) => this.unview(item, { ...slot, path: [...slot.path, n] }));
        const made = (value: Expr): Owned => ({
            kind: 'var',
            var: this.let('t', { ...value, type: lowerLinearType(p.type) }),
            type: p.type,
        });
        switch (p.kind) {
            case 'bind':
            case 'drop':
            case 'others':
                return this.assemble(this.exchange(slot, EMPTY), slot);
            case 'literal':
                return { kind: 'constant', value: literalOf(p.value), type: p.type };
            case 'tuple': {
                const items = parts(p.items);
                return items.length
                    ? {
                          kind: 'bundle',
                          parts: items,
                          type: { tag: 'tuple', items: items.map(typeOf) },
                      }
                    : UNIT;
            }
            case 'record': {
                const values = parts(p.fields.map((f) => f.pattern)).map((v) => this.var(v));
                const fields = p.fields.map((f, n) => ({ name: f.name, value: values[n]! }));
                return made({ op: 'record', fields });
            }
            case 'constructor':
            case 'variant': {
                const items = (
                    p.items.length === 1 ? [this.unview(p.items[0]!, slot)] : parts(p.items)
                ).map((v) => this.var(v));
                return made({
                    op: 'construct',
                    name: p.name,
                    items,
                    reporting: reportingDescriptor(p.type, this.descriptors),
                });
            }
        }
    }

    /** Lowers each arm of a `match` from the same places, with `lower` making its end. */
    private openArms<T>(sources: ArmSource[], lower: (source: ArmSource) => T): OpenArm<T>[] {
        return sources.map((source) => {
            const context = this.fork();
            const root = context.block;
            const { pattern, made } = this.within(context, () => {
                const discarded: Var[] = [];
                const pattern = source.open(discarded);
                discarded.forEach((v) => this.drop(v));
                return { pattern, made: lower(source) };
            });
            return { pattern, root, context, made };
        });
    }

    /**
     * Where every arm takes apart the same variable from before the `match`, does it once,
     * before the `match`. Taking a value apart cannot be observed.
     */
    private hoistSplits(arms: { root: Block }[], before: Map<string, Held>): void {
        const takes = (s: Statement, from: string): s is Statement & { op: 'let' } =>
            s.op === 'let' && s.value.op === 'use' && s.value.value.id === from;
        const hoisted = (): boolean => {
            for (const first of arms[0]?.root.statements ?? []) {
                const parts = this.splits.get(first);
                if (!parts || first.op !== 'let' || first.value.op !== 'use') continue;
                const from = first.value.value.id;
                const found = arms.map(({ root }) =>
                    root.statements.find((s) => takes(s, from) && alike(s.pattern, first.pattern)),
                );
                if (found.some((s) => !s) || !replaceIn(before, from, parts)) continue;
                arms.forEach(({ root }, n) => {
                    const statement = found[n] as Statement & { op: 'let' };
                    root.statements.splice(root.statements.indexOf(statement), 1);
                    if (statement === first) return;
                    // Whatever names a part in this arm holds the same variable object.
                    const kept = patternVars(first.pattern);
                    patternVars(statement.pattern).forEach((v, k) => {
                        v.id = kept[k]!.id;
                        v.hint = kept[k]!.hint;
                    });
                });
                this.statements.push(first);
                return true;
            }
            return false;
        };
        while (hoisted());
    }

    /**
     * The state after a construct of what each way out of it leaves at `slot`. There is
     * one group of paths for each way out: one, unless something inside may throw. Each
     * path returns the variables added to its group's `rebound`. `earlier` is what was
     * there before, and `left` what of that no path has used up. Since all the arms of a
     * `match` use the same variables, a variable that any path uses, every path returns.
     */
    private join(
        groups: Context[][],
        earlier: Held | undefined,
        held: Held[][],
        slot: Spot,
        rebound: Var[][],
    ): { after: Held[]; left: Held } {
        if (earlier && held.every((paths) => paths.every((h) => isSame(h, earlier))))
            return { after: groups.map(() => earlier), left: earlier };
        if (groups.length === 1)
            return {
                after: [this.joinPaths(groups[0]!, earlier, held[0]!, slot, rebound[0]!)],
                left: EMPTY,
            };
        const all = held.flat();
        if (earlier?.kind === 'parts' && all.every((h) => h.kind === 'parts')) {
            const { shape } = earlier;
            const each = earlier.items.map((item, k) =>
                this.join(
                    groups,
                    item,
                    held.map((paths) => paths.map((h) => (h as typeof earlier).items[k]!)),
                    partOf(slot, shape, k),
                    rebound,
                ),
            );
            const parts = (items: Held[]): Held => ({ kind: 'parts', shape, items });
            return {
                after: groups.map((_, g) => parts(each.map((v) => v.after[g]!))),
                left: parts(each.map((v) => v.left)),
            };
        }
        return {
            after: groups.map((paths, g) =>
                this.joinPaths(paths, undefined, held[g]!, slot, rebound[g]!),
            ),
            left: EMPTY,
        };
    }

    /** `join` of the paths of one way out. */
    private joinPaths(
        arms: Context[],
        earlier: Held | undefined,
        held: Held[],
        slot: Spot,
        rebound: Var[],
    ): Held {
        if (earlier && held.every((h) => isSame(h, earlier))) return earlier;
        // Whatever one arm lost is gone afterwards, so the others drop it.
        if (held.some((h) => h.kind === 'empty')) {
            arms.forEach((arm, n) => this.within(arm, () => this.dropHeld(held[n]!)));
            return EMPTY;
        }
        const splitBefore = earlier?.kind === 'parts' && held.every((h) => h.kind === 'parts');
        if (!splitBefore && held.every(isFull)) {
            let type: SemanticType | undefined;
            let must = false;
            arms.forEach((arm, n) =>
                this.within(arm, () => {
                    const value = this.assemble(held[n]!, slot);
                    type ??= typeOf(value);
                    const returned = this.var(value);
                    must ||= !!returned.must;
                    arm.returns.push(returned);
                }),
            );
            const joined = this.fresh(this.nameOf(slot), false);
            // What has to be used on one path has to be once the paths are one.
            if (must) joined.must = true;
            rebound.push(joined);
            return { kind: 'whole', var: joined, type: type! };
        }
        const parts = arms.map((arm, n) => {
            const h = held[n]!;
            if (h.kind === 'parts') return h;
            return this.within(arm, () => this.split(h as Held & { kind: 'whole' }, slot));
        });
        const { shape, items } = parts[0]!;
        if (parts.some((p) => p.items.length !== items.length))
            return broken('the arms of a match leave different parts in a place');
        return {
            kind: 'parts',
            shape,
            items: items.map((_, k) =>
                this.joinPaths(
                    arms,
                    earlier?.kind === 'parts' ? earlier.items[k] : undefined,
                    parts.map((p) => p.items[k]!),
                    partOf(slot, shape, k),
                    rebound,
                ),
            ),
        };
    }

    /** Joins every place there was before a construct. */
    private joinPlaces(
        groups: Context[][],
        earlier: Map<string, Held>,
    ): { after: Map<string, Held>[]; left: Map<string, Held>; rebound: Var[][] } {
        const after = groups.map(() => new Map(earlier));
        const left = new Map(earlier);
        const rebound = groups.map((): Var[] => []);
        for (const [place, held] of earlier) {
            const joined = this.join(
                groups,
                held,
                groups.map((paths) => paths.map((path) => path.places.get(place) ?? EMPTY)),
                { place, path: [] },
                rebound,
            );
            joined.after.forEach((h, g) => after[g]!.set(place, h));
            left.set(place, joined.left);
        }
        return { after, left, rebound };
    }

    /**
     * Ends the paths of something that may throw. Each that gets through gives `Ok` of
     * what `lead` makes and of the places it rebound, and each that threw gives `Raised`
     * of its error and of those it did.
     */
    private closeOutcome(
        tips: Context[],
        lead: (n: number) => Var[],
        raised: Raised[],
        earlier: Map<string, Held>,
    ): {
        left: Map<string, Held>;
        returned?: { places: Map<string, Held>; rebound: Var[] };
        thrown: { places: Map<string, Held>; rebound: Var[] };
    } {
        const thrown = raised.map((r) => r.context);
        const groups = tips.length ? [tips, thrown] : [thrown];
        const { after, left, rebound } = this.joinPlaces(groups, earlier);
        const finish = (path: Context, outcome: 'ok' | 'raised', items: () => Var[]) =>
            this.within(path, () => {
                const name = outcome === 'ok' ? 'Ok' : 'Raised';
                path.block.result = this.let('t', {
                    op: 'construct',
                    name,
                    outcome,
                    items: items(),
                });
            });
        tips.forEach((tip, n) => finish(tip, 'ok', () => [...lead(n), ...tip.returns]));
        for (const { context, error, origin } of raised)
            this.atOrigin(origin, () =>
                finish(context, 'raised', () => [error, ...context.returns]),
            );
        const of = (g: number) => ({ places: after[g]!, rebound: rebound[g]! });
        return {
            left,
            thrown: of(groups.length - 1),
            ...(tips.length ? { returned: of(0) } : {}),
        };
    }

    /** The body of an arm, which gives its `returns`. */
    private closeArm(arm: OpenArm<unknown>): Arm {
        if (!arm.context.dead)
            this.within(arm.context, () => {
                const result = this.together(arm.context.returns);
                this.returnDirectly(result);
                this.at.block.result = result;
            });
        return { pattern: arm.pattern, body: arm.root };
    }

    /**
     * Joins the arms of a `match` and writes it, binding `bound`, which each arm that gets
     * through gives as `lead` makes it, and then every place that was rebound. `earlier`
     * is what the places held before. If something in an arm may throw, the `match` gives
     * an outcome, which is matched in turn.
     */
    private closeBranches<T>(
        scrutinee: Var,
        arms: OpenArm<T>[],
        raised: Raised[],
        bound: Var[],
        lead: (arm: OpenArm<T>) => Var[],
        earlier: Map<string, Held>,
    ): void {
        const tips = arms.filter((arm) => !arm.context.dead);
        const paths = tips.map((arm) => arm.context);
        if (!raised.length) {
            if (!tips.length) return broken('a match that no arm gets through');
            const { after, rebound } = this.joinPlaces([paths], earlier);
            for (const arm of tips)
                this.within(arm.context, () => arm.context.returns.unshift(...lead(arm)));
            const closed = arms.map((arm) => this.closeArm(arm));
            this.places = after[0]!;
            this.bindMatch(scrutinee, closed, [...bound, ...rebound[0]!]);
            return;
        }
        // What every path leaves undone is done once, after the `match`.
        const shared = commonSuffix(raised.map((r) => r.deferred));
        for (const { context, deferred } of raised)
            this.within(context, () =>
                this.unwind(deferred.slice(0, deferred.length - shared.length)),
            );
        const outcome = this.closeOutcome(paths, (n) => lead(tips[n]!), raised, earlier);
        const given = this.let('t', {
            op: 'match',
            value: scrutinee,
            arms: arms.map((arm) => ({ pattern: arm.pattern, body: arm.root })),
        });
        const error = this.fresh('e', false);
        const { returned, thrown } = outcome;
        this.splitOn(
            given,
            returned && constructOf('Ok', [...bound, ...returned.rebound]),
            constructOf('Raised', [error, ...thrown.rebound]),
            outcome.left,
            thrown.places,
            () => this.throwPoint(error, shared),
        );
        if (returned) this.places = returned.places;
    }

    /** `let pattern = match scrutinee {...}`, binding what the arms return. */
    private bindMatch(scrutinee: Var, arms: Arm[], results: Var[]): void {
        const bound = results.map((v): Pattern => ({ kind: 'bind', var: v }));
        this.write({
            op: 'let',
            pattern: bound.length === 1 ? bound[0]! : { kind: 'tuple', items: bound },
            value: { op: 'match', value: scrutinee, arms },
        });
    }

    /**
     * An owned or borrowed match. Each arm is lowered from the same places, and then
     * returns, after its result, every place that some arm rebound.
     */
    private match(i: Branching): Value {
        // One arm that takes anything, as in `catch { _ -> ... }`, is no choice: what it
        // takes is bound or discarded, and its body follows.
        const [only, ...others] = i.op === 'case' ? i.cases : [];
        const anything = only?.pattern.kind === 'drop' || only?.pattern.kind === 'bind';
        if (i.op === 'case' && only && anything && !others.length) {
            this.bind(this.owned(i.value), onePattern(only.pattern), i.origin);
            return this.block(only.body) ?? UNIT;
        }
        const { scrutinee, sources } = this.branches(i);
        const frame = newFrame(this.at);
        const arms = this.inFrame(frame, () =>
            this.openArms(sources, ({ arm }) => {
                if (arm.setup?.length || arm.restored?.length)
                    broken('an owned match with cleanup on its edges');
                return this.block(arm.body);
            }),
        );
        if (i.out.type.tag !== 'plain') return broken('a match that gives a lens');
        return this.finishMatch(scrutinee, arms, frame.raised, i.out.type.value);
    }

    /** Closes the arms of a `match` that gives a value of type `type`, or of a `try`. */
    private finishMatch(
        scrutinee: Var,
        arms: OpenArm<Owned | undefined>[],
        raised: Raised[],
        type: SemanticType,
    ): Value {
        const unit = arms.every((arm) => arm.context.dead || arm.made!.kind === 'unit');
        const result = unit ? undefined : this.fresh('t');
        this.closeBranches(
            scrutinee,
            arms,
            raised,
            result ? [result] : [],
            (arm) => (result ? [this.var(arm.made!)] : []),
            this.places,
        );
        return result ? { kind: 'var', var: result, type } : UNIT;
    }

    /**
     * A `match` that gives a lens: the arms' lenses become one. Each arm gives its focus and
     * a `back` that puts it into the arm's own lens, runs the arm's cleanup, and returns the
     * owners of every arm. An arm's `back` holds the owners it did not borrow, and returns
     * them as they are.
     */
    private lensMatch(i: Branching): Value {
        const type = i.out.type.tag === 'flow' ? i.out.type : broken('a match without a lens');
        const { scrutinee, sources, owners: through } = this.branches(i);
        const frame = newFrame(this.at);
        const arms = this.inFrame(frame, () =>
            this.openArms(sources, ({ arm }) => {
                if (!this.run(arm.body.instructions)) return undefined;
                const lens = this.lens(arm.body.result);
                this.cleanups(arm.setup ?? []);
                return { lens, arm };
            }),
        );
        const tips = arms.flatMap((arm) => (arm.made ? [{ ...arm, made: arm.made }] : []));
        const before = this.places;
        const owners = distinctSlots(
            tips.flatMap(({ context, made: { lens, arm } }) =>
                this.within(context, () => {
                    // What the arm discards or puts back only once the lens is back is the
                    // lens's to hold too.
                    const deferred = [...arm.body.cleanup, ...(arm.restored ?? [])];
                    const discarded = deferred.flatMap((c) =>
                        c.kind === 'drop-place' ? [c.slot] : [],
                    );
                    const written = [
                        ...this.ownersOf(lens),
                        ...through,
                        ...this.releasedOwners(released(deferred)),
                        ...discarded,
                    ];
                    return this.external(written, before);
                }),
            ),
            [...this.places.keys()],
        );
        for (const { context } of tips)
            this.within(context, () => owners.forEach((slot) => this.isolate(slot)));
        this.hoistSplits(arms, this.places);
        const backs = tips.map(({ context, made }) => {
            const { lens, arm: source } = made;
            const focus = this.within(context, () => this.var(this.takeFocus(lens)));
            const param = this.fresh('v', false, lowerLinearType(type.write));
            const inner = this.within(context, () => this.fork());
            const held = this.within(inner, () => {
                this.putFocus(lens, { kind: 'var', var: param, type: type.write });
                this.cleanups(source.body.cleanup);
                this.cleanups(source.restored ?? []);
                return owners.map((slot) =>
                    this.reaches(slot) ? this.exchange(slot, EMPTY) : EMPTY,
                );
            });
            return { focus, param, context: inner, held };
        });
        /** The variables each `back` gives, as the `match`'s own `back` will bind them. */
        const given: Var[] = [];
        const contexts = backs.map((b) => b.context);
        // With no arm that gets through, there is no lens, and nothing will use one.
        const returned = tips.length
            ? owners.map(
                  (slot, n) =>
                      this.join([contexts], EMPTY, [backs.map((b) => b.held[n]!)], slot, [given])
                          .after[0]!,
              )
            : [];
        const outer = [...this.places.keys()];
        /** The focus and `back` that each arm gives, ahead of the places it rebound. */
        const own = new Map<Context, Var[]>();
        tips.forEach(({ context: arm }, n) => {
            const { focus, param, context } = backs[n]!;
            const result = this.within(context, () => {
                const result = this.together(context.returns);
                this.returnDirectly(result);
                return result;
            });
            this.within(arm, () => {
                // The `back` holds the owners that the arm did not borrow.
                for (const slot of owners) if (this.reaches(slot)) this.exchange(slot, EMPTY);
                // And whatever put-backs from outside it calls.
                for (const place of outer)
                    if (isBackPlace(place) && isBare(context.places.get(place)!))
                        this.places.set(place, EMPTY);
                // What it leaves everywhere else is what the arm left.
                if (outer.some((p) => !isSame(context.places.get(p)!, this.places.get(p)!)))
                    broken('a put-back writes storage its lens does not own');
                own.set(arm, [focus, this.lambda(param, context, result)]);
            });
        });
        const focus = this.fresh('t'),
            back = this.backVar();
        this.closeBranches(
            scrutinee,
            arms,
            frame.raised,
            [focus, back],
            (arm) => own.get(arm.context)!,
            this.places,
        );
        if (!tips.length) return UNIT;
        for (const slot of owners) if (this.reaches(slot)) this.exchange(slot, LENT);
        const kept = this.keepBack(back);
        return {
            kind: 'lens',
            lens: {
                kind: 'computed',
                focus: { kind: 'var', var: focus, type: type.read },
                owners,
                back: (value) => {
                    // Written once for each path the lens is used on, so with new variables.
                    const named = new Map(given.map((v) => [v.id, this.fresh(v.hint, false)]));
                    this.callBack(this.takeBack(kept), value, [...named.values()]);
                    owners.forEach((slot, n) => {
                        if (this.reaches(slot)) this.fill(slot, renamed(returned[n]!, named));
                    });
                },
            },
        };
    }
}

/** Whether a part of a record update discards what the record had as `name`. */
const replaces = (part: RecordPart, name: string): boolean =>
    part.kind === 'field' && part.op !== 'extend' && part.name === name;

/** The loans that these cleanups release. */
const released = (actions: Cleanup[]): string[] =>
    actions.flatMap((c) => (c.kind === 'release' ? [c.loan] : []));

const literalOf = (value: (IRPattern & { kind: 'literal' })['value']): Literal =>
    typeof value === 'object' ? decodeLiteral(value) : value;

/** The types of the fields of a constructor at one of a constructor lens's instances. */
const constructorFields = (type: SemanticType): SemanticType[] =>
    type.tag === 'fn'
        ? type.args.map((a) => (a.tag === 'plain' ? a.value : broken('a constructor of lenses')))
        : broken('a constructor that is not a function');

/** The types of the fields of the case `name` of a structural union. */
const variantFields = (type: SemanticType, name: string): SemanticType[] => {
    const row = type.tag === 'union' && type.row.tag === 'record' ? type.row : undefined;
    const held = row?.fields.find((f) => f.name === name)?.type;
    return held?.tag === 'tuple' ? held.items : broken(`a union without the case ${name}`);
};

/** Whether two patterns take a value apart the same way, whatever they call the parts. */
const alike = (a: Pattern, b: Pattern): boolean => {
    switch (a.kind) {
        case 'bind':
        case 'literal':
            return a.kind === b.kind;
        case 'tuple':
        case 'construct':
            return (
                b.kind === a.kind &&
                a.items.length === b.items.length &&
                a.items.every((item, n) => alike(item, b.items[n]!))
            );
        case 'record':
            return (
                b.kind === 'record' &&
                a.fields.length === b.fields.length &&
                a.fields.every(
                    (f, n) =>
                        f.name === b.fields[n]!.name && alike(f.pattern, b.fields[n]!.pattern),
                ) &&
                (a.rest ? !!b.rest && alike(a.rest, b.rest) : !b.rest)
            );
    }
};

/** Replaces the whole variable `from`, wherever a place holds it, by its parts. */
function replaceIn(places: Map<string, Held>, from: string, parts: Held): boolean {
    let found = false;
    const visit = (held: Held): Held => {
        if (held.kind === 'whole' && held.var.id === from) {
            found = true;
            return parts;
        }
        return held.kind === 'parts' ? { ...held, items: held.items.map(visit) } : held;
    };
    for (const [place, held] of places) places.set(place, visit(held));
    return found;
}

/** What is held, with each variable replaced by its new name. */
const renamed = (held: Held, names: ReadonlyMap<string, Var>): Held =>
    held.kind === 'whole'
        ? { ...held, var: names.get(held.var.id)! }
        : held.kind === 'parts'
          ? { ...held, items: held.items.map((item) => renamed(item, names)) }
          : held;

/** What a place holds as each pass of a loop starts: a parameter for each variable it held. */
type Entry = {
    held: Held;
    leaf?: { param: Var; outer: Var; used: boolean };
    /** Those of its parts. */
    items?: Entry[];
};
const isUsed = ({ leaf, items }: Entry): boolean => !!leaf?.used || !!items?.some(isUsed);

/** Marks the parameters that some way out of a pass does not leave where they were. */
function markUsed(entry: Entry, held: Held[]): void {
    if (entry.leaf) entry.leaf.used ||= !held.every((h) => isSame(h, entry.held));
    else
        entry.items?.forEach((item, n) => {
            const parts = held.map((h) => (h.kind === 'parts' ? h.items[n]! : EMPTY));
            markUsed(item, parts);
        });
}

/** What a place held before a loop, with something else for each variable that the loop used. */
const replaced = (
    entry: Entry,
    outer: Held,
    made: (leaf: NonNullable<Entry['leaf']>, held: Held & { kind: 'whole' }) => Held,
): Held =>
    entry.leaf
        ? entry.leaf.used && outer.kind === 'whole'
            ? made(entry.leaf, outer)
            : outer
        : entry.items && outer.kind === 'parts'
          ? {
                ...outer,
                items: outer.items.map((item, n) => replaced(entry.items![n]!, item, made)),
            }
          : outer;

/** Whether what is at `b` is part of what is at `a`, or all of it. */
const covers = (a: Spot, b: Spot): boolean =>
    a.place === b.place &&
    a.path.length <= b.path.length &&
    a.path.every((step, n) => sameStep(step, b.path[n]));

/**
 * `slots` without any that another covers, in the order of their places and then of their
 * paths, so that the order does not depend on which arm borrowed what.
 */
function distinctSlots(slots: Spot[], places: string[]): Spot[] {
    const compare = (a: Step, b: Step): number =>
        typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : 1;
    return slots
        .filter(
            (slot, i) =>
                !slots.some(
                    (other, j) => j !== i && covers(other, slot) && (!covers(slot, other) || j < i),
                ),
        )
        .sort((a, b) => {
            const place = places.indexOf(a.place) - places.indexOf(b.place);
            if (place) return place;
            const at = a.path.findIndex((step, n) => !sameStep(step, b.path[n]));
            return compare(stepName(a.path[at]!), stepName(b.path[at]!));
        });
}

const bindOf = (v: Var): Pattern => ({ kind: 'bind', var: v });
const tupleOf = (items: Var[]): Pattern => ({ kind: 'tuple', items: items.map(bindOf) });
const constructOf = (name: 'Ok' | 'Raised', items: Var[]): Pattern => ({
    kind: 'construct',
    name,
    outcome: name === 'Ok' ? 'ok' : 'raised',
    items: items.map(bindOf),
});

/** Whether discarding a temporary writes any code. */
const acts = (value: Value): boolean => {
    if (value.kind === 'lens') return lensActs(value.lens);
    return value.kind === 'var' || (value.kind === 'bundle' && value.parts.some(acts));
};
const lensActs = (lens: Lens): boolean =>
    lens.kind === 'bundle' || lens.kind === 'constructor'
        ? lens.items.some(lensActs)
        : lens.kind !== 'direct';

/** Whether two steps do the same, whatever each says of the records on the way. */
const sameStepTaken = (a: UnwindStep, b: UnwindStep): boolean => {
    const named = (step: UnwindStep) =>
        'slot' in step
            ? { ...step, slot: { ...step.slot, path: pathNames(step.slot.path) } }
            : step;
    return structuralEqual(named(a), named(b));
};

/** The steps that every list ends with. */
function commonSuffix(lists: UnwindStep[][]): UnwindStep[] {
    const [first = [], ...others] = lists;
    let length = 0;
    while (
        length < first.length &&
        others.every(
            (list) =>
                list.length > length &&
                sameStepTaken(list[list.length - 1 - length]!, first[first.length - 1 - length]!),
        )
    )
        length++;
    return first.slice(first.length - length);
}

/**
 * The arms that some value can reach. Where an instance throws nothing, an arm that takes
 * the rest of what it throws takes a value of no cases, and no such value exists.
 */
function reachable<T extends { pattern: IRArmPattern }>(arms: T[], origin: string): T[] {
    const found = reachableArms(arms).filter(({ pattern }) => {
        if (pattern.kind !== 'others') return true;
        const { type } = pattern.inner;
        return !(
            type.tag === 'union' &&
            type.row.tag === 'record' &&
            !type.row.fields.length &&
            !type.row.rest
        );
    });
    return found.length ? found : unsupported('a `match` of a value of no cases', origin);
}

/** The step from `slot`, which holds a value of this shape, to its part `n`. */
const partOf = (slot: Spot, shape: Shape, n: number): Spot => {
    const step = stepAt(shape, n);
    return { ...slot, path: step === undefined ? slot.path : [...slot.path, step] };
};

/** Whether an arm gives what it matched, built again as it was. */
const passesOn = ({ pattern, body }: Arm): boolean => {
    const [only, ...others] = body.statements;
    return (
        !others.length &&
        pattern.kind === 'construct' &&
        only?.op === 'let' &&
        only.pattern.kind === 'bind' &&
        only.pattern.var === body.result &&
        only.value.op === 'construct' &&
        only.value.name === pattern.name &&
        only.value.items.length === pattern.items.length &&
        pattern.items.every((p, n) => {
            const item = (only.value as Expr & { op: 'construct' }).items[n];
            return p.kind === 'bind' && p.var === item;
        })
    );
};

/**
 * Removes each `match` on an outcome that gives that outcome as it is, so that a function
 * or arm that ends with a call that may throw ends with the call.
 */
function removePassingOn(block: Block, outcomes: WeakSet<Expr>): void {
    for (const s of block.statements) {
        if (s.op !== 'let') continue;
        innerBlocks(s.value).forEach(({ body }) => removePassingOn(body, outcomes));
    }
    for (let at = 0; at < block.statements.length; at++) {
        const s = block.statements[at]!;
        if (s.op !== 'let' || s.value.op !== 'match' || !outcomes.has(s.value)) continue;
        if (!s.value.arms.every(passesOn)) continue;
        const outcome = s.value.value;
        const before = block.statements[at - 1];
        if (
            before?.op === 'let' &&
            before.pattern.kind === 'bind' &&
            before.pattern.var === outcome
        )
            block.statements.splice(--at, 2, { ...s, value: before.value });
        else block.statements[at] = { ...s, value: { op: 'use', value: outcome } };
    }
}

/** Gives each reference to a global its name. */
function nameGlobals(block: Block, names: ReadonlyMap<string, string>): void {
    for (const s of block.statements) {
        if (s.op !== 'let') continue;
        const { value } = s;
        if (value.op === 'global') value.name = names.get(value.name) ?? value.name;
        innerBlocks(value).forEach(({ body }) => nameGlobals(body, names));
    }
}

const typeOf = (value: Owned): SemanticType => (value.kind === 'unit' ? irUnit() : value.type);

/** A definition's variants, those that may throw more first. */
const byRows = (made: Variant[]): Variant[] =>
    [...made].sort((a, b) => a.empty.length - b.empty.length);

/**
 * Names for the definitions' variants, by their keys: what the source calls the
 * definition, unless a native or another definition has that name. Most have one variant.
 * Where there are more, those that throw less are named `_nothrow`.
 */
function definitionNames(variants: ReadonlyMap<string, Variant[]>): Map<string, string> {
    const taken = new Set<string>(linearNatives);
    const names = new Map<string, string>();
    const claim = (base: string): string => {
        let name = base;
        for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
        taken.add(name);
        return name;
    };
    const bases = new Map(
        [...variants.keys()].map((d) => [d, claim(d.replace(/^unit\/definition\//, ''))]),
    );
    for (const [definition, made] of variants)
        byRows(made).forEach((v, n) => {
            const base = bases.get(definition)!;
            names.set(v.key, n ? claim(`${base}_nothrow`) : base);
        });
    return names;
}

/** A definition lowered with the rows `empty` filled in as throwing nothing. */
type Variant = { unit: IRUnit; empty: string[]; key: string; made?: LinearFunction };

/**
 * Lowers a verified typed program. What it does not support raises `unsupported-linear`,
 * naming the construct. The caller verifies the result.
 */
/** Whether the only way a block ends is a fatal trap. */
function endsInTrap(block: IRBlock): boolean {
    const last = block.instructions.at(-1);
    if (last?.op === 'trap') return true;
    if (last?.op === 'scope') return endsInTrap(last.body);
    if (last?.op === 'case' || last?.op === 'case-focus')
        return last.cases.every((c) => endsInTrap(c.body));
    return false;
}

export function lowerLinearProgram(typed: TypedProgram, root?: string): LinearProgram {
    // A scalar is read into a copy, which this has as the call of `dup` that it is. An arm of a
    // `match` here binds variables of its own, so each pattern needs its own body.
    const program = withArmsExpanded(expandReads(typed), everyArm);
    const constant = program.units.find((unit) => unit.constant);
    if (constant && root === undefined) return unsupported('constants', constant.entry.origin);
    const descriptors = reportingDescriptors(program.nominalTypes);
    const rows = throwsParameters(program);
    const outcomes = new WeakSet<Expr>();
    const definitions = program.units.filter((u) => u.definition);
    const variants = new Map<string, Variant[]>(definitions.map((u) => [u.definition!, []]));
    const waiting: Variant[] = [];
    const variant = (definition: string, empty: string[]): Variant => {
        const made = variants.get(definition) ?? unsupported(`the global ${definition}`);
        const found = made.find((v) => v.empty.join() === empty.join());
        if (found) return found;
        const unit = definitions.find((u) => u.definition === definition)!;
        // No name in a program holds a space, so this stands apart until it is named.
        const added = { unit, empty, key: `${definition} ${empty.join()}` };
        made.push(added);
        waiting.push(added);
        return added;
    };
    const refer = ({ instance }: Instruction & { op: 'global' }): string => {
        const empty = (rows.get(instance.definition) ?? []).filter((parameter) => {
            const found = instance.arguments.find((a) => a.parameter === parameter);
            return !!found && isNoThrows(found.type);
        });
        return variant(instance.definition, empty).key;
    };
    const lowering = (unit: IRUnit, body: IRBlock) =>
        new Lowering(program.imports, unit, refer, outcomes, body, descriptors, (d) =>
            runtimeDefinition(program, d),
        );
    const drain = (): void => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
            if (next.unit.constant) return unsupported('constants', next.unit.entry.origin);
            const unit = withNoThrows(next.unit, [...next.empty, ...unfilledRows(next.unit)]);
            // A definition's entry only makes its function.
            const [made, ...rest] = unit.entry.instructions;
            const fn =
                made?.op === 'closure' && !rest.length && !made.captures.length
                    ? unit.functions.find((f) => f.id === made.function)
                    : undefined;
            if (!fn) return unsupported('this definition', unit.entry.origin);
            next.made = lowering(unit, fn.body).function(next.key, fn);
        }
    };
    const units = program.units
        .filter((u) => root === undefined && !u.definition)
        .map((generic) => {
            const unit = withNoThrows(generic, unfilledRows(generic));
            return lowering(unit, unit.entry).entry();
        });
    if (root !== undefined) variant(root, []);
    drain();
    // Every definition is lowered, so one that nothing uses is lowered as it is declared.
    for (const [definition, made] of variants)
        if (root === undefined && !made.length) {
            variant(definition, []);
            drain();
        }
    const names = definitionNames(variants);
    const functions = [...variants.values()].flatMap((made) =>
        byRows(made).map((v) => ({ ...v.made!, name: names.get(v.key)! })),
    );
    for (const body of [...functions.map((f) => f.body), ...units.map((u) => u.entry)]) {
        removePassingOn(body, outcomes);
        nameGlobals(body, names);
    }
    const constructors = program.imports.flatMap((scheme) => {
        const key = constructorKeyOf(scheme.definition);
        if (key === undefined || scheme.type.tag !== 'fn') return [];
        return [
            {
                id: scheme.definition,
                name: key.slice(key.lastIndexOf('/') + 1),
                signature: lowerLinearSignature(scheme.type),
            },
        ];
    });
    const natives = program.imports.flatMap((scheme) => {
        const id = runtimeDefinition(program, scheme.definition);
        const name = nativeName(id);
        if (name === undefined || scheme.type.tag !== 'fn') return [];
        return [{ id, name, signature: lowerLinearSignature(scheme.type) }];
    });
    const origins = program.units.flatMap((u) => u.origins);
    const lowered = {
        functions,
        units,
        constructors,
        natives,
        nominalTypes: program.nominalTypes,
        origins,
    };
    annotateLinearTypes(lowered);
    return lowered;
}
