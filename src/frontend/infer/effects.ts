import { isLinear } from '../linear.ts';
import { similarName } from '../similar-name.ts';
import {
    NOWHERE,
    TypeDiagnostic,
    NO_THROWS,
    rebuildFn,
    cancelledCase,
    mapType,
    namedCases,
    record,
    tuple,
    union,
    type FlowTy,
    type Solver,
    type Ty,
} from '../types.ts';
import type { Linear, Pat, Type } from '../ast.ts';
import { isAvoidableError } from '../../runtime-imports.ts';
import { runtimeErrorRow } from '../../runtime-errors.ts';
import { Throws, type Later, type Sink, type ThrowSighting, type Variable } from '../../throws.ts';
import { EffectTrace, type FunctionValue } from '../../effect-sightings.ts';
import { freshEffect } from '../../effects.ts';
import { structuralEqual } from '../../structural-equal.ts';
import {
    copiedType,
    unwind,
    type Handler,
    type Hazard,
    type Pending,
    type State,
} from '../../unwind.ts';
import type { DiagnosticExplainer } from './explain.ts';
import type { InferContext, InferOptions, Root, RootEnds } from './context.ts';
import type { Copy } from './copies.ts';
import { child, key } from '../../keys.ts';

/**
 * A structural key for solver types, for comparing two resolved types without unifying them.
 * Metas that are still unknown compare by identity, so attempting a comparison commits nothing.
 * Effects are not part of type identity, as in `typeKey`.
 */
export const tyKey = (t: Ty): string => {
    switch (t.tag) {
        case 'meta':
            return key('meta', t.id);
        case 'rigid':
            return key('rigid', t.id);
        case 'con':
            return key('con', t.name, ...t.args.map((arg) => child(tyKey(arg))));
        case 'tuple':
            return key('tuple', ...t.items.map((item) => child(tyKey(item))));
        case 'record':
            return key(
                'record',
                ...t.fields.flatMap((field) => [field.name, child(tyKey(field.type))]),
                t.rest ? child(tyKey(t.rest)) : null,
            );
        case 'union':
            return key('union', child(tyKey(t.row)));
        case 'needs':
            return key(
                'needs',
                ...t.entries.flatMap((entry) => [entry.name, child(tyKey(entry.type))]),
                t.rest ? child(tyKey(t.rest)) : null,
            );
        case 'fn':
            return key(
                'fn',
                ...t.args.map((arg) => child(flowTyKey(arg))),
                child(flowTyKey(t.result)),
                t.needs ? child(tyKey(t.needs)) : null,
                t.throws ? child(tyKey(t.throws)) : null,
            );
    }
};
const flowTyKey = (f: FlowTy): string =>
    f.tag === 'plain'
        ? key('plain', child(tyKey(f.value)), child(tyKey(f.mode)))
        : key(
              'lens',
              child(tyKey(f.read)),
              child(tyKey(f.write)),
              child(tyKey(f.replaceable)),
              child(tyKey(f.lensMode)),
          );
/** What to do about a linear value that a call which waits would lose. */
const HOLD_IN_LENS =
    'Finish with it first, or hold it in an owned lens, whose cleanup runs on the way out';
/** What the checker asks of the body being checked, which is the inferencer's to know. */
export interface EffectsHost {
    /** Whether the named type is declared linear. */
    declaredLinear(name: string): boolean;
    /** The expression being checked as a definition, and the type it turned out to have. */
    ast(): Linear;
    type(): Ty | undefined;
    /** The types of every body in the group, once each is known. */
    memberTypes(): Ty[];
    /** The variables that something outside the code being checked has a say in. */
    externalVariables(): Set<number>;
    /** The way to leave a row to be included once every body of a group is checked. */
    later(): Later | undefined;
    /** The cases of `type` that the patterns take whatever they hold. */
    coveredCases(type: Ty, patterns: Pat[]): Set<string>;
    /** A function value that went where its parameter's throws row is narrower. */
    throwsCoercion(node: Linear, expected: Ty, actual: Ty): void;
}

/**
 * What each body performs and throws: the effect variable being collected, the lenses whose
 * ends are pending, the handlers a throw leaves to, and the hazards that throws leave to be
 * judged once types are known. A lens end names roots, which `RootEnds` answers for.
 */
export class EffectAndThrowChecker {
    private readonly solver: Solver;
    private readonly options: InferOptions;
    /** What each body did that may perform an effect. */
    readonly trace = new EffectTrace();
    /** The effect variables of the definition's own body and of its returned lens's end. */
    ownPerforms?: { body: number; cleanup?: number };
    /** The effect variable of each closure's body, for the calls that are given it. */
    closurePerforms = new WeakMap<object, number>();
    /** What `injected` holds, as far as effects are concerned. */
    injectedEffects: ReadonlyMap<string, readonly FunctionValue[]> = new Map();
    /** Every place the definition's own body saw each case. */
    ownSightings: ReadonlyMap<string, readonly ThrowSighting[]> = new Map();
    /** What each closure's own body saw thrown, for the calls that are given it. */
    closureSightings = new WeakMap<object, ReadonlyMap<string, readonly ThrowSighting[]>>();
    readonly throws: Throws;
    /** The effect variable of the body being checked, which what it calls goes into. */
    performs = freshEffect();
    /** The throws rows opened by `widen`, which are empty unless something fills them. */
    widenedThrows: Ty[] = [];
    /** Lenses whose ends are pending, oldest first. */
    pending: Pending<Root>[] = [];
    handlers: Handler<Root>[] = [];
    /** What would go wrong if rows turn out to throw, judged once every type is known. */
    hazards: Hazard[] = [];
    /** Places a throw could leave still holding something, if its row can throw. */
    liveAtThrow: { root: Root; row: Ty }[] = [];
    constructor(
        private readonly context: InferContext,
        private readonly explain: DiagnosticExplainer,
        private readonly ends: RootEnds,
        private readonly host: EffectsHost,
        /** The group's, so that a member's scheme says why, whichever body required it. */
        private readonly silenced: Set<string>,
    ) {
        this.solver = context.solver;
        this.options = context.options;
        this.throws = new Throws(this.solver);
    }
    /** Run `run`, collecting what it performs in `effects` and not in the body around it. */
    under<T>(effects: number, run: () => T): T {
        const surrounding = this.performs;
        this.performs = effects;
        try {
            return run();
        } finally {
            this.performs = surrounding;
        }
    }
    /** The body being checked ends a lens, or may: it performs what that does. */
    performsEnd(effects: number, at = this.solver.at?.loc ?? NOWHERE): void {
        this.includeEnd(effects, this.performs, this.solver.at?.loc ?? NOWHERE, at);
    }
    /** `into` performs the end of a lens, which provenance places at `at`. */
    includeEnd(effects: number, into: number, loc: number, at = loc): void {
        this.solver.effects.include(effects, into, loc, 'end');
        this.trace.record(into, { kind: 'end', loc: at, effects });
    }
    /** End a lens here: `run` is its end, and `effects` collects what that performs. */
    endLens(effects: number, run: () => void, at?: number): void {
        this.under(effects, run);
        this.performsEnd(effects, at);
    }
    endPending(end: Pending<Root>): void {
        this.pending.splice(this.pending.lastIndexOf(end), 1);
    }
    /** End a lens, learning what that puts back where it left nothing. */
    watch(end: Pending<Root>, run: () => void): void {
        this.endPending(end);
        // A place an undecided read may have emptied counts as empty here too.
        const unfilled = (root: Root) => [
            ...root.empty,
            ...[...(root.pending?.values() ?? [])].map((e) => e.path),
        ];
        const before: [Root, Root['empty']][] = [];
        for (const root of this.ends.places.keys())
            if (root.empty.length || root.pending?.size)
                before.push([root, unfilled(root).map((p) => [...p])]);
        run();
        end.restores = before.flatMap(([root, empty]) =>
            empty
                .filter((path) => !unfilled(root).some((p) => structuralEqual(p, path)))
                .map((path) => ({
                    root,
                    path,
                    type: this.ends.putBack(root.type, path, NOWHERE),
                })),
        );
    }
    /** The cases of `row` that a source can name. */
    listed(row: Ty): { name: string; type: Ty }[] {
        const t = this.solver.prune(row);
        return t.tag === 'record' ? namedCases(t.fields) : [];
    }
    neverThrows(row: Ty): boolean {
        const t = this.solver.prune(row);
        return t.tag === 'record' && !t.fields.length && !t.rest;
    }
    throwPoint(row: Ty, loc: number, what: string): void {
        if (this.neverThrows(row)) return;
        // Leaving by throwing ends the lenses this body still holds on the way to the handler.
        const { pending, outer } = this.handlers[this.handlers.length - 1]!;
        for (const end of this.pending.slice(pending))
            if (end.effects !== undefined && !end.holds?.root.moved)
                this.performsEnd(end.effects, loc);
        for (const [root] of this.ends.places)
            if (root.ownedLens && !root.moved && !outer.has(root))
                this.performsEnd(root.ownedLens.effects, loc);
        this.handlers[this.handlers.length - 1]!.points.push({
            row,
            loc,
            what,
            places: [...this.ends.places].map(([root, place]) => ({
                root,
                ...place,
                type: root.type,
                empty: root.empty.map((p) => [...p]),
                moved: root.moved,
                pending: new Map(root.pending),
                owned: !!root.ownedLens,
            })),
            temporaries: [...this.ends.temporaries],
            pending: [...this.pending],
        });
    }
    newHandler(outer: Set<Root>): Handler<Root> {
        const handler: Handler<Root> = {
            outer,
            pending: this.pending.length,
            temporaries: this.ends.temporaries.length,
            points: [],
        };
        this.handlers.push(handler);
        return handler;
    }
    /** What `state` holds where every undecided read in it was a copy. */
    copied(state: State, loc: number): Ty {
        return copiedType(state, (type, path, value, empty) =>
            this.ends.closeWrappers(this.ends.replaceAt(type, path, value, loc), empty, loc),
        );
    }
    unwound(point: Handler<Root>['points'][number], handler: Handler<Root>) {
        const result = unwind(point, handler, {
            at: (type, path) => this.ends.at(type, path, point.loc),
            replace: (type, path, value, empty) =>
                this.ends.closeWrappers(
                    this.ends.replaceAt(type, path, value, point.loc),
                    empty,
                    point.loc,
                ),
            erase: (type, empty) => this.ends.erase(type, empty),
        });
        this.hazards.push(...result.hazards);
        result.lost.forEach((root) => this.liveAtThrow.push({ root, row: point.row }));
        return result;
    }
    /**
     * Judge each thing a throw would leave wrong, now that types are known. Where the row may
     * still be anything, such as a callback's, the first resort is to require that it throw
     * nothing.
     */
    resolveHazards(items: readonly Ty[]): void {
        // A row no member's type mentions is one nothing can add to any more. A recursive
        // call in a function that throws nothing is such a case.
        const mentioned = new Set(items.flatMap((t) => [...this.solver.free(t)]));
        for (const { row } of this.hazards) {
            const tail = this.throws.tail(row);
            if (tail && !mentioned.has(tail.id)) this.solver.closeRow(tail, NOWHERE);
            const presence = this.solver.presence(row);
            if (presence?.tag === 'meta' && !mentioned.has(presence.id))
                this.solver.refusePresence(presence, NOWHERE);
        }
        const certain = (h: Hazard) =>
            h.kind === 'hole' ||
            (h.kind === 'lost' && isLinear(this.solver.resolve(h.type), this.host.declaredLinear));
        // What depends on whether a read was a copy waits for that to be decided: see
        // `judgeCopies`.
        const undecided = (copies?: Copy[]) =>
            !!copies?.some((copy) => !this.solver.copies(copy.type));
        const waiting = (h: Hazard) =>
            (h.kind === 'hole' && undecided(h.unless)) ||
            (h.kind === 'retyped' && undecided(h.ifCopied));
        this.waiting = this.hazards.filter(waiting).map((hazard) => ({ hazard, mentioned }));
        this.hazards = this.hazards.filter((h) => !waiting(h) && !(h.kind === 'hole' && h.unless));
        for (const hazard of this.hazards.filter(certain)) this.forbidThrow(hazard, mentioned);
        for (const hazard of this.hazards.filter((h) => !certain(h))) {
            if (this.neverThrows(hazard.row)) continue;
            if (hazard.kind === 'lost') {
                // What is dropped on the way out must be something that can be dropped.
                this.solver.abandoned(hazard.type);
                this.solver.require('Droppable', hazard.type, hazard.loc, [
                    'linear-live-at-throw',
                    `${this.explain.describe(hazard)}. ${
                        this.solver.onlyCancelled(hazard.row)
                            ? HOLD_IN_LENS
                            : 'To hold a linear value across it, write a signature in which it throws nothing, as in `={e, []}>`'
                    }`,
                ]);
            } else if (hazard.kind === 'retyped') this.judgeRetyped(hazard, mentioned);
        }
        this.hazards = [];
    }
    private waiting: { hazard: Hazard; mentioned: ReadonlySet<number> }[] = [];
    /** Refuse a throw that would leave empty what a read turned out to move. */
    judgeCopies(): void {
        for (const { hazard, mentioned } of this.waiting)
            if (hazard.kind === 'hole' && hazard.unless!.some((copy) => !copy.copied))
                this.forbidThrow(hazard, mentioned);
            else if (hazard.kind === 'retyped' && hazard.ifCopied!.every((copy) => copy.copied))
                this.judgeRetyped(hazard, mentioned);
        this.waiting = [];
    }
    /** The throw at fault must never happen, unless the lens has the type expected of it. */
    private judgeRetyped(
        hazard: Hazard & { kind: 'retyped' },
        mentioned: ReadonlySet<number>,
    ): void {
        if (this.neverThrows(hazard.row)) return;
        const same = (a: Ty, b: Ty) =>
            structuralEqual(this.solver.resolve(a), this.solver.resolve(b));
        if (same(hazard.found, hazard.expected)) return;
        // A row not yet known gives way before the types do: a lens that may change
        // type stays able to, and what it is given has to throw nothing.
        const row = this.solver.prune(hazard.row);
        if (
            !this.listed(row).length &&
            this.silence(row, hazard.loc, mentioned, () => this.explain.describe(hazard))
        )
            return;
        try {
            this.solver.unify(hazard.found, hazard.expected, hazard.loc);
        } catch (e) {
            if (!(e instanceof TypeDiagnostic)) throw e;
            this.forbidThrow(hazard, mentioned);
        }
    }
    /** The throw at fault must be one that never happens. */
    private forbidThrow(hazard: Hazard, mentioned: ReadonlySet<number>): void {
        if (this.neverThrows(hazard.row)) return;
        const why = () => this.explain.describe(hazard);
        if (this.listed(hazard.row).length || !this.silence(hazard.row, hazard.loc, mentioned, why))
            this.context.error(
                hazard.kind === 'lost' ? 'linear-live-at-throw' : 'unrestored-lens-on-throw',
                hazard.loc,
                hazard.kind === 'lost' && this.solver.onlyCancelled(hazard.row)
                    ? `${why()}. ${HOLD_IN_LENS}`
                    : why(),
            );
    }
    /**
     * Require that a row which lists no case hold nothing, the reserved case included. If
     * something outside has a say in it, a caller may later find it cannot pass what it meant
     * to, and `why` is what to tell it.
     */
    private silence(
        row: Ty,
        loc: number,
        outside: ReadonlySet<number>,
        why: () => string,
    ): boolean {
        const tail = this.throws.tail(row),
            presence = this.solver.presence(row);
        const reason = [tail, presence].some((t) => t?.tag === 'meta' && outside.has(t.id))
            ? why()
            : undefined;
        if (tail && !this.solver.closeRow(tail, loc)) return false;
        if (presence && !this.solver.refusePresence(presence, loc)) return false;
        if (reason) this.silenced.add(reason);
        return true;
    }
    /** The item itself must not throw: nothing would catch it. */
    requireNoThrows(item: Sink): void {
        this.throws.settle(item, new Set());
        const row = this.solver.prune(item.row);
        const listed = this.listed(row).map((f) => f.name);
        if (listed.length) {
            // In defer mode a top-level expression may throw beyond the entry's row: the throw
            // escapes and aborts the run. A named definition, strict mode, and every other
            // item still report it, since none of them has anywhere to carry it.
            const ast = this.host.ast();
            const named = ast.type === 'fn' && !!ast.name;
            if (named || !this.options.allowEntryThrows) {
                this.context.error(
                    'uncaught-error',
                    item.origins.get(listed[0]!) ?? NOWHERE,
                    `Nothing catches ${listed.join(', ')}, thrown here`,
                );
            } else this.options.onLeniency?.();
        }
        const tail = this.throws.tail(row);
        if (tail) this.solver.closeRow(tail, NOWHERE);
    }
    /**
     * Evaluating a constant happens when the program is compiled, with no platform behind it.
     * Its value is the body of the function that stands for it, so that function's arrow is
     * what it holds to: it can have no effects, whether an effect is named or only a variable
     * stands for one, and it can need nothing, since nothing supplies a dependency but an
     * `inject` inside the initializer. In strict checking no error can escape it either.
     * Deferring, an error that does escape aborts compilation when the constant is evaluated.
     */
    requireConstantContract(): void {
        const n = this.host.ast();
        if (n.type !== 'fn' || !n.constant) return;
        const type = this.solver.prune(this.host.type()!);
        if (type.tag !== 'fn') return;
        const found = this.solver.effects.held(type.effects);
        if (found)
            this.context.error(
                'effect-in-constant',
                found.path.filter((e) => e.loc >= 0).at(-1)?.loc ?? n.loc,
                `The constant \`${n.name}\` can have no effects, but this performs \`${found.written}\``,
            );
        const needs = type.needs && this.solver.prune(type.needs);
        if (needs?.tag === 'needs' && needs.entries.length) {
            const listed = [...new Set(needs.entries.map((e) => e.name))];
            this.context.error(
                'effect-in-constant',
                needs.entries[0]!.from ?? n.loc,
                `The constant \`${n.name}\` can have no dependencies, but this needs ${listed.join(', ')}`,
            );
        }
        const listed = this.listed(type.throws ?? NO_THROWS).map((f) => f.name);
        if (!listed.length) return;
        if (this.options.allowEntryThrows) {
            this.options.onLeniency?.();
            return;
        }
        this.context.error(
            'uncaught-error',
            this.ownSightings.get(listed[0]!)?.[0]?.loc ?? n.loc,
            `The constant \`${n.name}\` lets ${listed.join(', ')} escape, and nothing catches it`,
        );
    }
    /**
     * An arrow the definition answers with throws only what its body does: a remainder that
     * nothing else mentions is empty. It can still go where more may be thrown: see `widen`.
     */
    closeOwnThrows(
        type: Ty,
        written: Type | undefined,
        /** What a parameter of some member mentions, so a caller has a say in. */
        given: ReadonlySet<number>,
    ): void {
        const uses = new Map<number, number>();
        mapType(this.solver.resolve(type), (v) => {
            if (v.tag === 'meta') uses.set(v.id, (uses.get(v.id) ?? 0) + 1);
            return undefined;
        });
        // Where a signature lists errors, it says what that arrow throws.
        const visit = (type: Ty, said: Type | undefined): void => {
            const t = this.solver.prune(type);
            const written = said?.type === 'mut' ? said.value : said;
            if (t.tag === 'tuple')
                t.items.forEach((v, i) =>
                    visit(v, written?.type === 'tuple' ? written.items[i] : undefined),
                );
            if (t.tag !== 'fn') return;
            const arrow = written?.type === 'fn' ? written : undefined;
            const tail = t.throws && this.throws.tail(t.throws);
            if (
                tail &&
                uses.get(tail.id) === 1 &&
                !given.has(tail.id) &&
                arrow?.needs === undefined
            )
                this.solver.closeRow(tail, NOWHERE);
            if (t.result.tag === 'plain') visit(t.result.value, arrow?.body);
        };
        visit(type, written);
        this.solver.closePresences(type, given);
        // What `widen` opened and no use filled, and no member's type mentions.
        const mentioned = new Set(this.host.memberTypes().flatMap((t) => [...this.solver.free(t)]));
        for (const row of this.widenedThrows) {
            const tail = this.throws.tail(row);
            if (tail && !mentioned.has(tail.id)) this.solver.closeRow(tail, NOWHERE);
        }
        this.widenedThrows = [];
    }
    /** Have `thrown` hold each case the `patterns` of the arms name, whether or not anything throws it. */
    includeNamed(thrown: Sink, patterns: readonly Pat[]): void {
        for (const pat of patterns) {
            if (pat.type !== 'constructor' || pat.of) continue;
            const row = this.solver.prune(thrown.row);
            if (row.tag === 'record' && row.fields.some((f) => f.name === pat.name)) continue;
            const held = tuple(...pat.args.map(() => this.solver.fresh()));
            this.throws.include(thrown, record([{ name: pat.name, type: held }]), pat.loc, {
                kind: 'throw',
            });
        }
    }
    /**
     * The `try` body is done: close the part of what it throws that nothing can add to, unless it is
     * to stay `open`. `patterns` are those of the arms.
     */
    settleTry(thrown: Sink, patterns: readonly Pat[], open = false): void {
        const external = this.host.externalVariables();
        this.throws.settle(thrown, external, this.host.later());
        if (open) return;
        const tail = this.throws.tail(thrown.row);
        // Still open if what the group's other bodies throw is yet to arrive.
        if (tail?.tag !== 'meta' || this.host.externalVariables().has(tail.id)) return;
        // An arm for an error that arguments can rule out is no mistake, though nothing throws it.
        const listed = new Set(this.listed(thrown.row).map((f) => f.name));
        for (const pat of patterns)
            if (pat.type === 'constructor' && !pat.of && isAvoidableError(pat.name)) {
                if (listed.has(pat.name)) continue;
                listed.add(pat.name);
                const row = runtimeErrorRow(pat.name);
                this.throws.include(thrown, row, pat.loc, { kind: 'throw' });
            }
        const rest = this.throws.tail(thrown.row);
        if (rest) this.solver.closeRow(rest, NOWHERE);
    }
    /** An arm for something that is never thrown is most likely a misspelled case. */
    requireCatchable(pat: Pat, thrown: Sink): void {
        if (pat.type !== 'constructor' || pat.of) return;
        const row = this.solver.prune(thrown.row);
        if (row.tag !== 'record' || row.rest) return;
        const listed = row.fields.map((f) => f.name);
        if (listed.includes(pat.name)) return;
        const meant = similarName(pat.name, listed);
        this.context.error(
            'unreachable-catch',
            pat.loc,
            `Nothing in this \`try\` throws ${pat.name}${meant ? `. Did you mean ${meant}?` : ''}`,
        );
    }
    /** What the arms do not take is thrown on, and what they never see: the reserved case. */
    rethrow(n: Linear & { type: 'try' }, patterns: Pat[], thrown: Sink, into: Sink): void {
        const cancelled = thrown.aside?.cancelled;
        const passed = cancelled ? [cancelledCase(cancelled)] : [];
        if (patterns.some((pat) => ['id', 'drop', 'others'].includes(pat.type))) {
            if (!passed.length) return;
            this.throws.include(into, record(passed), n.loc, { kind: 'rethrow' });
            this.throwPoint(record(passed), n.loc, 'this `try`');
            return;
        }
        // A case is caught if the arms take it whatever it holds.
        const handled = this.host.coveredCases(union(thrown.row), patterns);
        const row = this.solver.prune(thrown.row);
        const rest =
            row.tag === 'record'
                ? this.solver.row(
                      [...passed, ...row.fields.filter((f) => !handled.has(f.name))],
                      row.rest,
                      n.loc,
                      'union',
                  )
                : passed.length
                  ? this.solver.row(passed, row, n.loc, 'union')
                  : row;
        this.throws.include(into, rest, n.loc, { kind: 'rethrow' }, thrown);
        this.throwPoint(rest, n.loc, 'this `try`');
    }
    /**
     * Defer mode: a function value may throw cases its parameter's row does not list. Accept it
     * when every case both rows name has the same payload type; the cases only the value names
     * escape uncaught at the boundary lowering builds. Returns the row to fit the call with (the
     * parameter's), or `undefined` when the argument still fits as it is.
     *
     * The comparison is structural and commits no substitution. Open rows other than the empty
     * remainder `widen` adds are left to the ordinary unify/widen path.
     */
    coercedThrows(
        argument: Ty & { tag: 'fn' },
        expected: Ty & { tag: 'fn' },
        node: Linear,
    ): Ty | undefined {
        if (!this.options.allowEntryThrows) return undefined;
        const actual = this.solver.prune(argument.throws ?? NO_THROWS);
        const wanted = this.solver.prune(expected.throws ?? NO_THROWS);
        if (actual.tag !== 'record' || wanted.tag !== 'record') return undefined;
        // What the parameter says it can catch must be settled.
        if (this.throws.tail(wanted)) return undefined;
        const tail = this.throws.tail(actual);
        if (tail && !this.openedByWiden(tail)) return undefined;
        let extra = false;
        for (const field of this.listed(actual)) {
            const match = wanted.fields.find((f) => f.name === field.name);
            if (!match) {
                extra = true;
                continue;
            }
            // A shared case must carry the same payload, or the consumer's arm binds wrongly.
            if (tyKey(this.solver.resolve(field.type)) !== tyKey(this.solver.resolve(match.type)))
                return undefined;
        }
        // The accepted direction is `widen`'s, and records nothing here.
        if (!extra) return undefined;
        this.options.onLeniency?.();
        const loc = (node as { loc: number }).loc;
        // The adapter lets a case escape, which may end the program. One that waits is not
        // passed where nothing expects it to be cancelled.
        const waits = this.solver.presence(actual),
            may = this.solver.presence(wanted) ?? tuple();
        if (waits?.tag === 'con' && may.tag === 'tuple') return undefined;
        if (waits) this.solver.unifyPresence(waits, may, loc);
        // Only `widen`'s own remainder may be closed here; nothing else can add to it.
        if (tail && !this.solver.closeRow(tail, loc)) return undefined;
        const actualType = rebuildFn(argument, {
            throws: this.solver.prune(argument.throws ?? NO_THROWS),
        });
        this.host.throwsCoercion(node, expected, actualType);
        return wanted;
    }
    /** Whether `row` is a remainder that `widen` opened, which nothing else can fill. */
    private openedByWiden(row: Variable): boolean {
        return this.widenedThrows.some((opened) => {
            const t = this.solver.prune(opened);
            return (t.tag === 'meta' || t.tag === 'rigid') && t.id === row.id;
        });
    }
    /** A cleanup runs while an error may already be on its way out. */
    requireNoCleanupThrows(cleanup: Sink, loc: number): void {
        const names = this.listed(cleanup.row).map((f) => f.name);
        const tail = this.throws.tail(cleanup.row);
        const why = () => 'it is called in the cleanup of a lens, which cannot throw';
        if (names.length || (tail && !this.silence(tail, loc, this.host.externalVariables(), why)))
            this.context.error(
                'throw-in-cleanup',
                cleanup.origins.get(names[0]!) ?? loc,
                'The cleanup of a lens cannot throw; catch the error inside it',
            );
    }
}
