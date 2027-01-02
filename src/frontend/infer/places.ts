import {
    WRITE_LENS,
    NOWHERE,
    OWNED,
    OWN_LENS,
    READ_LENS,
    TypeDiagnostic,
    con,
    flow,
    fn,
    mapEffects,
    endingAt,
    mapType,
    plain,
    record,
    tuple,
    type RecordTy,
    type Scheme,
    type Solver,
    type Ty,
} from '../types.ts';
import type { Id, Linear } from '../ast.ts';
import {
    annotatedLensMode,
    parameterLensMode,
    placeName,
    unwritable,
    viewsConstant,
} from './lens-mode.ts';
import type { NominalDefinition } from '../nominal.ts';
import {
    OPENED,
    UNWRAP,
    type BindingAccess,
    type BindingRecord,
    type Elaboration,
    type ElaborationBuilder,
    type RawState,
    type Step,
} from '../elaborated.ts';
import type { Spot } from '../mismatch.ts';
import type { DiagnosticExplainer } from './explain.ts';
import {
    Env,
    type Binding,
    type Borrow,
    type InferContext,
    type OnceParameters,
    type PathState,
    type ReadOnly,
    type Revision,
    type Root,
    type RootEnds,
} from './context.ts';
import { pathKey } from '../../keys.ts';
import { wholeFlag } from './context.ts';
import type { ImportTable } from './imports.ts';
import type { Copies, Copy } from './copies.ts';

/** What the places need of the body that is being checked. */
export interface PlaceHost {
    /** The expression being checked, which a move or a write is recorded against. */
    current(): object | undefined;
    /** Whether the pattern being bound is a shared one, whose names nothing may take from. */
    sharedPattern(): boolean;
    nominalRecord(name: string): NominalDefinition | undefined;
    /** The result that the signature of the definition being checked states, if `n` is it. */
    statedSignature(n: object): (Ty & { tag: 'fn' }) | undefined;
    /** The whole value of a lens may be replaced: say so, or why not. */
    requireFlag(flag: Ty | undefined, loc: number, what: string): void;
}

/** The part of the common once-called parameters of two states. */
export const commonOnceParameters = (a: OnceParameters, b: OnceParameters): OnceParameters =>
    a && b && a.filter((i) => b.includes(i));

const startsWith = (path: Step[], prefix: Step[]) =>
    prefix.length <= path.length && prefix.every((step, i) => path[i] === step);

/** The diagnostic `refuse` throws. */
const caught = (refuse: () => never): TypeDiagnostic => {
    try {
        return refuse();
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e;
        throw e;
    }
};

/**
 * The places a body reads, writes and moves out of: its bindings, the roots they stand on, and
 * the paths through them. This is the ownership half of the checker; what it says about the
 * body's effects and throws is `EffectAndThrowChecker`'s.
 */
export class PlaceEnvironment implements RootEnds {
    /** The places in scope, with what a throw may not lose. */
    readonly places = new Map<Root, { name: string; kept?: boolean }>();
    /** Values built for an expression that is not finished. */
    readonly temporaries: { type: Ty; loc: number }[] = [];
    /** The ownership of each expression: shared if it is a plain read or holds one. */
    readonly modes = new Map<object, Ty>();
    readonly resultModes = new Map<object, Ty>();
    readonly bindings = new Map<object, Binding>();
    /** Variable reads that consume a closure exactly once: calls, and accepting arguments. */
    readonly consumingUses = new Set<string>();
    /** What a task captured, as it knows it, and calls once on every path. */
    readonly calledCaptures = new Set<string>();
    readonly callsOnce = new WeakMap<object, OnceParameters>();
    /** The places of plain bindings, whose values are shared. */
    readonly plain = new WeakSet<Root>();
    /** The root of each global, which no change may reach. */
    private readonly globalRoots = new WeakSet<Root>();
    private readonly solver: Solver;
    /** Every read left to be decided, in the order they were made. */
    private reads: Copy[] = [];
    /** Recorded states that name places some read had left undecided. */
    private snapshots: { state: RawState; pending: { path: Step[]; copy: Copy }[] }[] = [];
    /** The moves recorded for undecided reads, which are not moves if they turn out copies. */
    private readMoves: { transition: object; copy: Copy }[] = [];
    constructor(
        private readonly context: InferContext,
        private readonly builder: ElaborationBuilder,
        private readonly explain: DiagnosticExplainer,
        private readonly host: PlaceHost,
    ) {
        this.solver = context.solver;
    }
    modeOf(n: object): Ty {
        return this.modes.get(n) ?? OWNED;
    }
    /** Where what `path` held was moved from `root`, if that is known. */
    movedAt(root: Root, path: Step[]) {
        let at: Spot | undefined;
        for (const { path: moved, spot } of root.vacatedAt?.values() ?? [])
            if (this.overlaps(moved, path)) at = spot;
        return this.context.labelled(at, 'it is moved here');
    }
    overlaps(a: Step[], b: Step[]): boolean {
        return a.slice(0, Math.min(a.length, b.length)).every((v, i) => v === b[i]);
    }
    // A computed focus depends on its logical path, including ancestor and
    // descendant writes, rather than the identity of its containing tuple type.
    revision(b: Binding): number {
        let n = 0;
        for (const { path, count } of b.root.revisions.values())
            if (this.overlaps(path, b.path)) n += count;
        return n;
    }
    joinRevisions(states: Map<string, Revision>[]): Map<string, Revision> {
        const joined = new Map<string, Revision>();
        for (const state of states)
            for (const [key, revision] of state) {
                const held = joined.get(key);
                if (!held) joined.set(key, revision);
                else if (revision.count > held.count) joined.set(key, revision);
            }
        return joined;
    }
    isOwnedLens(b: Binding): boolean {
        return !!b.root.ownedLens && !b.path.length && b.permit === b.root.ownedLens.permit;
    }
    freshBinding(type: Ty): Binding {
        return {
            root: {
                place: this.builder.place(),
                type,
                empty: [],
                borrows: new Set(),
                revisions: new Map(),
            },
            path: [],
        };
    }
    /** What a path may change about a place that outlives it. */
    pathState(r: Root): PathState {
        this.settleMoves(r);
        return {
            type: r.type,
            empty: [...r.empty],
            revisions: new Map(r.revisions),
            moved: r.moved,
            callsOnce: r.callsOnce,
            pending: new Map(r.pending),
        };
    }
    restorePaths(roots: Root[], states: PathState[]): void {
        roots.forEach((r, i) => {
            this.assertLocal(r);
            const state = states[i]!;
            r.type = state.type;
            r.empty = [...state.empty];
            r.revisions = new Map(state.revisions);
            r.moved = state.moved;
            r.callsOnce = state.callsOnce;
            r.pending = new Map(state.pending);
        });
    }
    /** The outermost scope of a body: no locals, and `values` as its globals. */
    env(values: ImportTable): Env {
        const bindings = new Map<string, Binding>();
        return new Env({
            get: (name) => {
                const known = bindings.get(name);
                if (known) return known;
                const imported = values.get(name);
                if (!imported) return undefined;
                const b = this.globalBinding(name, imported.scheme, values.definition(name));
                this.globalRoots.add(b.root);
                bindings.set(name, b);
                return b;
            },
            has: (name) => values.has(name),
            names: () => values.published.keys(),
        });
    }
    /** A binding of `name` to `scheme`, which is declared by its first use: see `use`. */
    globalBinding(name: string, scheme: Scheme, definition: string): Binding {
        return { ...this.freshBinding(scheme.body), scheme, global: { name, definition } };
    }
    /**
     * Record that `node` names `b`. This is the only way anything in the elaboration refers to
     * a global, so one that is looked up but not used, as a method the checker considers may be,
     * is not listed there.
     */
    use(node: object, b: Binding, mode: 'value' | 'lens'): void {
        if (b.id === undefined && b.global)
            this.declare(b, b.global.name, undefined, 'global', b.global.definition);
        this.bindings.set(node, b);
        this.builder.uses.push({ node: this.builder.node(node), binding: b.id!, mode });
    }
    /**
     * Refuse to change the place of a global, which nothing may do: every write, move and loan
     * on a place refuses a binding with a scheme before it gets here, and no lens reaches one.
     * Reaching this is a checker bug, so it is not a diagnostic.
     */
    assertLocal(root: Root): void {
        if (this.globalRoots.has(root))
            throw new Error('Internal error: a global place was changed as if it were local');
    }
    declare(
        b: Binding,
        name: string,
        node: object | undefined,
        kind: BindingRecord['kind'],
        definition?: string,
    ): void {
        // Naming a place does not use it: whoever uses it checks that it may.
        const initialType = this.at(b.root.type, b.path, NOWHERE);
        const records = this.records(b.root.type, b.path);
        const loc = (node as { loc?: number } | undefined)?.loc;
        if (kind === 'local' && loc !== undefined && this.context.options.plainBinders?.has(loc))
            this.solver.require('Copyable', initialType, loc, [
                'linear-plain',
                `${name} holds a linear value, so it must be declared \`mut\``,
            ]);
        // A pattern over a lens binds an alias of it, which a part of that keeps being.
        if (kind === 'alias') b.lens = true;
        if (kind === 'local' && loc !== undefined && this.context.options.mutBinders?.has(loc))
            b.mutable = true;
        if (loc !== undefined && this.context.options.plainBinders?.has(loc))
            this.plain.add(b.root);
        // A temporary lens's backing is its cleanup's, not a scope's.
        if (kind !== 'global' && name !== '$temporary' && !this.places.has(b.root))
            this.places.set(b.root, {
                name: placeName(name),
                kept:
                    this.host.sharedPattern() ||
                    name.startsWith('$plain') ||
                    (loc !== undefined && !!this.context.options.plainBinders?.has(loc)),
            });
        b.id = this.builder.binding({
            name,
            declaration: node ? this.builder.node(node) : undefined,
            definition,
            place: b.root.place!,
            path: [...b.path],
            ...records,
            kind,
            borrow: b.permit?.id,
            access: () => this.access(b),
            initialType,
        });
    }
    private access(b: Binding): BindingAccess {
        // Only the whole of an owned lens owns it: a part or a reborrow of it does not.
        if (this.isOwnedLens(b)) return 'own-lens';
        if (b.lens) return b.root.readOnly ? 'lens' : 'mut-lens';
        return b.mutable ? 'mut' : 'shared';
    }
    /** `node`, in a later pattern of an arm, binds what `b` is, declared in the first one. */
    declareAgain(b: Binding, node: object): void {
        this.bindings.set(node, b);
        this.builder.bindAgain(b.id!, node);
    }
    state(root: Root): RawState {
        this.settleMoves(root);
        const state = {
            place: root.place!,
            type: root.type,
            empty: root.empty.map((p) => [...p]),
            borrows: [...new Set([...root.borrows].map((b) => b.id))],
        };
        if (root.pending?.size) this.snapshots.push({ state, pending: [...root.pending.values()] });
        return state;
    }
    /**
     * Whether the whole of what `state` is of has been moved out, or read while untyped. What
     * can be called is never a scalar, so wherever that matters the read turns out to be a move.
     */
    givenUp(state: RawState): boolean {
        return (
            state.empty.some((path) => !path.length) ||
            this.snapshots.some(
                (s) => s.state === state && s.pending.some(({ path }) => !path.length),
            )
        );
    }
    states(env: Env): RawState[] {
        return [
            ...new Set(
                env
                    .locals()
                    .map(([, b]) => b)
                    .filter((b) => !b.scheme)
                    .map((b) => b.root),
            ),
        ]
            .filter((r) => r.place)
            .map((r) => this.state(r));
    }
    transition(
        kind: Elaboration['transitions'][number]['kind'],
        b: Binding,
        before: RawState,
    ): void {
        const current = this.host.current();
        if (b.root.place && current)
            this.builder.transitions.push({
                node: this.builder.node(current),
                kind,
                path: [...b.path],
                before,
                after: this.state(b.root),
            });
    }
    /** Whether `t` is a nominal type over a record, whole or partly moved out of. */
    isWrappedRecord(t: Ty): t is Ty & { tag: 'con' } {
        return t.tag === 'con' && (t.name === OPENED || !!this.host.nominalRecord(t.name));
    }
    /** The record that `t` holds, and the type it is when nothing is moved out of it. */
    unwrap(t: Ty, loc: number): { whole: Ty; held: Ty } {
        if (!this.isWrappedRecord(t))
            return this.context.error(
                'alias-shape',
                loc,
                'Aliased value no longer has its original shape',
            );
        return t.name === OPENED
            ? { whole: this.solver.prune(t.args[0]!), held: t.args[1]! }
            : { whole: t, held: this.backingOf(t) };
    }
    /** What the nominal type \`t\` wraps, with its arguments filled in. */
    backingOf(t: Ty & { tag: 'con' }): Ty {
        const definition = this.host.nominalRecord(t.name)!;
        let backing = definition.backing;
        if (definition.effects) {
            const fresh = this.solver.effects.instantiate(
                definition.effects,
                new Set(),
                this.solver.at?.loc ?? NOWHERE,
                false,
            );
            backing = mapEffects(backing, (id) => fresh.get(id) ?? id);
        }
        return mapType(backing, (v) =>
            v.tag === 'meta' && definition.quantified.includes(v.id)
                ? t.args[definition.quantified.indexOf(v.id)]
                : undefined,
        );
    }
    /**
     * `type` with every wrapper that has nothing `empty` under it closed again. What it holds
     * must then be what its type says, so a field cannot change type for good.
     */
    closeWrappers(type: Ty, empty: Step[][], loc: number, at: Step[] = []): Ty {
        const p = this.solver.prune(type);
        if (!this.hasOpened(p)) return type;
        if (p.tag === 'con' && p.name === OPENED) {
            const { whole, held } = this.unwrap(p, loc);
            const under = [...at, UNWRAP];
            const inner = this.closeWrappers(held, empty, loc, under);
            if (empty.some((path) => under.every((step, i) => path[i] === step)))
                return con(OPENED, whole, inner);
            this.solver.unify(this.backingOf(whole as Ty & { tag: 'con' }), inner, loc);
            return whole;
        }
        if (p.tag === 'tuple')
            return tuple(...p.items.map((v, i) => this.closeWrappers(v, empty, loc, [...at, i])));
        if (p.tag === 'record')
            return record(
                p.fields.map((f) => ({
                    name: f.name,
                    type: this.closeWrappers(f.type, empty, loc, [...at, f.name]),
                })),
                p.rest,
            );
        return type;
    }
    /** Whether some part of `t`, a value's own storage, is partly moved out of a wrapper. */
    hasOpened(t: Ty): boolean {
        const p = this.solver.prune(t);
        if (p.tag === 'tuple') return p.items.some((v) => this.hasOpened(v));
        if (p.tag === 'record') return p.fields.some((f) => this.hasOpened(f.type));
        return p.tag === 'con' && p.name === OPENED;
    }
    replaceAt(type: Ty, path: Step[], value: Ty, loc: number): Ty {
        const [step, ...rest] = path;
        if (step === undefined) return value;
        const p = this.solver.prune(type);
        if (step === UNWRAP) {
            const { whole, held } = this.unwrap(p, loc);
            return con(OPENED, whole, this.replaceAt(held, rest, value, loc));
        }
        if (typeof step === 'string') {
            if (p.tag !== 'record' || !p.fields.some((f) => f.name === step))
                return this.context.error('alias-shape', loc, 'Aliased record shape changed');
            return record(
                p.fields.map((f) =>
                    f.name === step ? { ...f, type: this.replaceAt(f.type, rest, value, loc) } : f,
                ),
                p.rest,
            );
        }
        if (p.tag !== 'tuple' || step >= p.items.length)
            return this.context.error('alias-shape', loc, 'Aliased tuple shape changed');
        return tuple(
            ...p.items.map((v, i) => (i === step ? this.replaceAt(v, rest, value, loc) : v)),
        );
    }
    /** Told of each place that the body of a loop reads, writes or lends. */
    watcher?: (b: Binding) => void;
    accessible(b: Binding, loc: number): void {
        this.watcher?.(b);
        if (b.root.moved)
            this.context.error(
                'use-after-move',
                loc,
                'This owned lens has moved to another holder, which now ends it',
                this.context.labelled(b.root.movedAt, 'it moves here'),
            );
        const permits = new Set<Borrow>(b.through);
        for (let p = b.permit; p; p = p.parent) permits.add(p);
        for (const borrow of b.root.borrows) {
            if (this.overlaps(b.path, borrow.path) && !permits.has(borrow))
                this.context.error(
                    'use-while-borrowed',
                    loc,
                    'Binding is exclusively borrowed until its aliases leave scope',
                    this.context.labelled(borrow.at, 'it is borrowed here'),
                );
        }
    }
    available(b: Binding): boolean {
        return !b.root.empty.some((path) => this.overlaps(path, b.path));
    }
    get(b: Binding, loc: number): Ty {
        this.accessible(b, loc);
        this.requireUndecidedBelow(b, loc);
        return this.at(b.root.type, b.path, loc);
    }
    /**
     * Nothing is inside a place a read may have emptied: a scalar has no parts, and anything
     * else has moved.
     */
    private requireUndecidedBelow(b: Binding, loc: number): void {
        if (this.pendingAbove(b).some((path) => path.length < b.path.length)) this.consumed(b, loc);
    }
    /** Refuse to go into a place a read may have emptied, to name a part of it. */
    requireDecided(b: Binding, loc: number): void {
        if (this.pendingAbove(b).length) this.consumed(b, loc);
    }
    /** The paths of the undecided reads of the place `b` names or one that holds it. */
    private pendingAbove(b: Binding): Step[][] {
        return [...(b.root.pending?.values() ?? [])]
            .map((e) => e.path)
            .filter((path) => startsWith(b.path, path));
    }
    private consumed(b: Binding, loc: number): never {
        return this.context.error(
            'use-after-move',
            loc,
            'Value has already been consumed',
            this.movedAt(b.root, b.path),
        );
    }
    /** The undecided read of exactly the place `b` names. */
    pendingAt(b: Binding): Copy | undefined {
        return b.root.pending?.get(pathKey(b.path))?.copy;
    }
    /** The undecided reads of the place `b` names and of its parts. */
    pendingWithin(b: Binding): { path: Step[]; copy: Copy }[] {
        return [...(b.root.pending?.values() ?? [])].filter((e) => startsWith(e.path, b.path));
    }
    /**
     * The `records` of `path` into a place that holds `type` (see `BindingRecord.records`), to
     * spread into what has the path: nothing where it names no field.
     */
    records(type: Ty, path: Step[]): { records?: Ty[] } {
        const records: Ty[] = [];
        let t = type;
        for (const step of path) {
            if (typeof step === 'string' && step !== UNWRAP) {
                const p = this.solver.prune(t);
                // `at`, below, reports a value that is no longer a record.
                if (p.tag === 'record')
                    records.push(
                        record(
                            p.fields.map((f) => ({ name: f.name, type: tuple() })),
                            p.rest,
                        ),
                    );
            }
            t = this.at(t, [step], NOWHERE);
        }
        return records.length ? { records } : {};
    }
    at(type: Ty, path: Step[], loc: number): Ty {
        let t = type;
        for (const step of path) {
            const p = this.solver.prune(t);
            if (step === UNWRAP) {
                t = this.unwrap(p, loc).held;
                continue;
            }
            if (typeof step === 'string' ? p.tag !== 'record' : p.tag !== 'tuple')
                this.context.error(
                    'alias-shape',
                    loc,
                    'Aliased value no longer has its original shape',
                );
            t =
                (typeof step === 'string'
                    ? (p as RecordTy).fields.find((f) => f.name === step)?.type
                    : (p as Ty & { tag: 'tuple' }).items[step]) ??
                this.context.error('alias-shape', loc, 'Aliased component is missing');
        }
        return t;
    }
    /**
     * The type of the part at `path` once a lens has put it back. What a lens gives may not
     * be known yet, as in a function's call of itself, so a record that holds the part is
     * given the field, as reading it would.
     */
    putBack(type: Ty, path: Step[], loc: number): Ty {
        let t = type;
        for (const step of path) {
            const p = this.solver.prune(t);
            if (
                typeof step === 'string' &&
                (p.tag === 'meta' ||
                    (p.tag === 'record' && p.rest && !p.fields.some((f) => f.name === step)))
            )
                this.solver.unify(
                    p,
                    record([{ name: step, type: this.solver.fresh() }], this.solver.fresh()),
                    loc,
                );
            t = this.at(t, [step], loc);
        }
        return t;
    }
    put(b: Binding, value: Ty, loc: number, record = true, vacating = false): void {
        const before = this.state(b.root);
        this.accessible(b, loc);
        // Nothing writes a shared value, so ending a lens of it leaves it as it was.
        if (b.root.shared) return this.solver.unify(this.get(b, loc), value, loc);
        if (b.scheme)
            this.context.error(
                'immutable-definition',
                loc,
                'Reusable definitions cannot be lens targets',
            );
        this.assertLocal(b.root);
        b.root.callsOnce = undefined;
        b.root.type = this.replaceAt(b.root.type, b.path, value, loc);
        const revisionPath = pathKey(b.path);
        const prior = b.root.revisions.get(revisionPath);
        b.root.revisions.set(revisionPath, {
            path: prior?.path ?? [...b.path],
            count: (prior?.count ?? 0) + 1,
            at: this.solver.at,
        });
        b.root.empty = b.root.empty.filter((path) => !this.overlaps(path, b.path));
        for (const { path } of this.pendingWithin(b)) b.root.pending!.delete(pathKey(path));
        // While moving out, `vacate` has yet to say what is empty.
        if (!vacating && b.path.includes(UNWRAP)) this.close(b.root, loc);
        if (record) this.transition('write', b, before);
    }
    /** The read-only place that any of `bindings` stands on, if one does. */
    readOnlyOf(bindings: readonly Binding[]): ReadOnly | undefined {
        return bindings.find((b) => b.root.readOnly)?.root.readOnly;
    }
    /** A lens names `id`, at `root`: a plain binding is from here on storage that is lent. */
    lend(root: Root, id: Id): void {
        this.assertLocal(root);
        if (id.shared === undefined) return;
        this.markShared(root, {
            name: id.shared,
            source: viewsConstant(id.text) ? 'constant' : 'shared',
        });
    }
    /**
     * `root` stands on `owners`, of a lens that is `readOnly` if it is so. Where all of them are
     * shared, so is what it views.
     */
    viewOf(root: Root, readOnly: ReadOnly | null | undefined, owners: readonly Binding[]): void {
        this.assertLocal(root);
        root.readOnly = readOnly ?? undefined;
        if (readOnly && owners.length && owners.every((b) => b.root.shared))
            this.markShared(root, readOnly);
    }
    private markShared(root: Root, readOnly: ReadOnly): void {
        this.assertLocal(root);
        root.shared = true;
        root.readOnly = readOnly;
        this.builder.shared.add(root.place!);
    }
    /**
     * Writing through a read-only place, or moving out of it, which would empty it: refused
     * where a body does it. `written` is how the body names the place, when that is not the
     * lens parameter it is a part of.
     */
    refuseWrite(
        readOnly: ReadOnly,
        loc: number,
        action: 'write' | 'move',
        written?: string,
    ): never {
        const shared = action === 'write' && unwritable(readOnly, loc);
        if (shared) throw shared;
        const lens = `\`${readOnly.name}\``;
        const place = `\`${written ?? readOnly.name}\``;
        const source = readOnly.derived ? 'the lens it comes from' : lens;
        const copy = 'copy it with `dup(~...)`';
        if (readOnly.source !== 'either')
            return this.context.error(
                'readonly-lens-write',
                loc,
                `Cannot move out of a read-only lens (\`~\`) of ${lens}, which is shared; ${copy}`,
            );
        const fix =
            action === 'move'
                ? `${copy}, or declare ${source} \`mut ~\``
                : `declare ${source} \`mut ~\` to write through it`;
        return this.context.error(
            'readonly-lens-write',
            loc,
            `Cannot ${action === 'move' ? 'move out of' : 'write through'} ${place}: ${lens} is a read-only lens (\`~\`); ${fix}`,
        );
    }
    /**
     * Where the match of a borrowed lens names its owner as a value, which empties the owner
     * only until the focus ends and puts back what it found. Nothing is moved, so that is
     * allowed of a read-only owner too.
     */
    focused<T>(check: () => T): T {
        const was = this.focusing;
        this.focusing = true;
        try {
            return check();
        } finally {
            this.focusing = was;
        }
    }
    private focusing = false;
    consume(b: Binding, loc: number): Ty {
        if (b.root.readOnly && !this.focusing) this.refuseWrite(b.root.readOnly, loc, 'move');
        const flag = wholeFlag(b);
        if (flag) this.host.requireFlag(flag, loc, 'move it out');
        this.requireFilled(b, loc, () => this.consumed(b, loc));
        const type = this.get(b, loc);
        if (!this.available(b)) this.consumed(b, loc);
        // The match lends a shared owner without emptying it, so others can go on reading it.
        if (!(this.focusing && b.root.shared)) this.vacate(b, type, loc);
        return type;
    }
    /**
     * A name or a field read for its value. A scalar is copied, so the place keeps it, and
     * anything else moves. `onCopy` is called for a read that turns out to be a copy. `refuse`
     * is given for a read that has to be one, and throws what to say where it is not.
     */
    read(b: Binding, loc: number, onCopy: () => void, refuse?: () => never): Ty {
        // A match lends the owner it names, which is not a read of it.
        if (this.focusing) return this.consume(b, loc);
        this.settleMoves(b.root);
        const held = this.pendingAt(b);
        if (held) {
            this.accessible(b, loc);
            this.requireCopy(held, refuse ?? (() => this.consumed(b, loc)));
            this.restore(b, loc);
            held.onCopy.push(onCopy);
            return held.type;
        }
        // Part of it is undecided, so it is a record or a tuple, which moves whole.
        const whole = !this.pendingWithin(b).length && this.available(b);
        const type = whole ? this.get(b, loc) : undefined;
        const copies = type && this.solver.copies(type);
        if (type && copies) {
            onCopy();
            return type;
        }
        if (!type || copies === false) {
            if (refuse && type) refuse();
            return this.consume(b, loc);
        }
        const copy: Copy = {
            type,
            left: type,
            others: [],
            group: [],
            loc,
            site: this.host.current(),
            onCopy: [onCopy],
        };
        copy.group.push(copy);
        this.reads.push(copy);
        const { readOnly } = b.root;
        if (refuse || readOnly) {
            // Nothing is moved out of a read-only place, so this has to be a copy too.
            this.requireCopy(copy, refuse ?? (() => this.refuseWrite(readOnly!, loc, 'move')));
            return type;
        }
        const flag = wholeFlag(b);
        if (flag) copy.onMove = () => this.host.requireFlag(flag, loc, 'move it out');
        this.assertLocal(b.root);
        const before = this.state(b.root);
        copy.left = this.solver.fresh();
        b.root.callsOnce = undefined;
        b.root.type = this.replaceAt(b.root.type, b.path, copy.left, loc);
        const key = pathKey(b.path);
        const path = [...b.path];
        (b.root.pending ??= new Map()).set(key, { path, copy });
        (b.root.vacated ??= new Map()).set(key, { path, type });
        if (this.solver.at)
            (b.root.vacatedAt ??= new Map()).set(key, { path, spot: this.solver.at });
        const recorded = this.builder.transitions.length;
        this.transition('move', b, before);
        const transition = this.builder.transitions[recorded];
        if (transition) this.readMoves.push({ transition, copy });
        return type;
    }
    /** Say where `error` is, which is found outside the check of the node it is about. */
    private locate(error: TypeDiagnostic, node: object | undefined): void {
        if (!node) return;
        error.site ??= node;
        endingAt(error, node);
    }
    /** A use that is only good if `copy` was one, which `refuse` otherwise speaks of. */
    requireCopy(copy: Copy, refuse: () => never): void {
        const refusal = caught(refuse);
        this.locate(refusal, this.host.current());
        if (this.solver.copies(copy.type) === false) throw refusal;
        copy.refusal ??= refusal;
        this.agree(copy, refusal);
    }
    /** Refuse a use of a value of `type` that is only good for a scalar, unless it is one. */
    requireScalar(type: Ty, loc: number, refuse: () => never): void {
        if (this.solver.copies(type)) return;
        const copy: Copy = { type, left: type, others: [], group: [], loc, onCopy: [] };
        copy.site = this.host.current();
        copy.group.push(copy);
        this.requireCopy(copy, refuse);
        this.reads.push(copy);
    }
    /** What a copy makes true of every read decided with it. */
    private agree(copy: Copy, refusal: TypeDiagnostic | undefined): void {
        for (const one of copy.group) {
            try {
                this.solver.unify(one.left, one.type, one.loc);
            } catch (e) {
                if (!(e instanceof TypeDiagnostic)) throw e;
                if (refusal) throw refusal;
                this.locate(e, one.site);
                // Something took what the place gave for what a move would have left.
                e.help.push(
                    'this read copies a scalar, so the place keeps it, and `:=` gives back the old value; write `=` to drop it and give `()`',
                );
                throw e;
            }
            try {
                for (const other of one.others) this.solver.unify(other, one.type, one.loc);
            } catch (e) {
                this.explain.explainBranchStates(e);
                if (e instanceof TypeDiagnostic)
                    this.context.error(
                        'branch-state',
                        one.loc,
                        `Branches leave incompatible binding types: ${e.message}`,
                    );
                throw e;
            }
        }
    }
    /** Close the wrappers of `root` that neither a move nor an undecided read holds open. */
    private close(root: Pick<Root, 'type' | 'empty' | 'pending'>, loc: number): void {
        const open = [...root.empty, ...[...(root.pending?.values() ?? [])].map((e) => e.path)];
        root.type = this.closeWrappers(root.type, open, loc);
    }
    /** Forget that the reads within `b` were undecided, now that they must have been copies. */
    private restore(b: Binding, loc: number): void {
        for (const { path } of this.pendingWithin(b)) b.root.pending!.delete(pathKey(path));
        if (b.path.includes(UNWRAP)) this.close(b.root, loc);
    }
    /** The undecided read of exactly `path`, in `state`. */
    undecidedAt(state: PathState, path: Step[]): Copy | undefined {
        return state.pending?.get(pathKey(path))?.copy;
    }
    /** The undecided read of `path` in `state` must have been a copy, as `requireCopy` has it. */
    requireCopyIn(state: PathState, path: Step[], loc: number, refuse: () => never): void {
        const key = pathKey(path);
        this.requireCopy(state.pending!.get(key)!.copy, refuse);
        state.pending!.delete(key);
        if (path.includes(UNWRAP)) this.close(state, loc);
    }
    /** `b` must hold a whole value, so what was read from within it must have been copied. */
    requireFilled(b: Binding, loc: number, refuse: () => never): void {
        this.requireUndecidedBelow(b, loc);
        const within = this.pendingWithin(b);
        if (!within.length) return;
        for (const { copy } of within) this.requireCopy(copy, refuse);
        this.restore(b, loc);
    }
    /**
     * A read whose type has since turned out not to be a scalar was a move, and what looks at
     * which places are empty has to see it: whether a function is called once, say.
     */
    settleMoves(root: Pick<Root, 'empty' | 'pending'>): void {
        for (const [key, { path, copy }] of root.pending ?? []) {
            if (copy.copied === true || copy.refusal) continue;
            if (this.solver.copies(copy.type) !== false) continue;
            this.solver.unify(copy.left, tuple(), copy.loc);
            copy.copied = false;
            root.empty.push(path);
            root.pending!.delete(key);
        }
    }
    /** Settle as copies what can only be copies, and say whether that settled anything. */
    decideCopies(): boolean {
        let progress = false;
        for (const copy of this.reads) {
            if (copy.copied !== undefined) continue;
            const must = copy.group.some(
                (c) => c.refusal || this.solver.copies(c.type) || this.solver.copies(c.left),
            );
            if (!must) continue;
            this.agree(copy, copy.group.find((c) => c.refusal)?.refusal);
            for (const one of copy.group) one.copied = true;
            progress = true;
        }
        return progress;
    }
    /** Every read that nothing made a copy is a move. */
    decideMoves(): void {
        for (const copy of this.reads) {
            if (copy.copied !== undefined) continue;
            this.solver.unify(copy.left, tuple(), copy.loc);
            copy.copied = false;
        }
    }
    /** Make the elaboration say what was decided. */
    finishReads(): void {
        for (const copy of this.reads) {
            if (copy.refusal && !this.solver.copies(copy.type)) throw copy.refusal;
            if (copy.copied) for (const tell of copy.onCopy) tell();
            else copy.onMove?.();
        }
        for (const { state, pending } of this.snapshots)
            for (const { path, copy } of pending) if (!copy.copied) state.empty.push([...path]);
        this.builder.dropTransitions(
            new Set(this.readMoves.filter((m) => m.copy.copied).map((m) => m.transition)),
        );
        this.reads = [];
        this.snapshots = [];
        this.readMoves = [];
    }
    vacate(b: Binding, type: Ty, loc: number): void {
        if (b.root.readOnly && !this.focusing) this.refuseWrite(b.root.readOnly, loc, 'move');
        const before = this.state(b.root);
        this.put(b, tuple(), loc, false, true);
        b.root.empty.push(b.path);
        const vacatedKey = pathKey(b.path);
        const path = [...b.path];
        (b.root.vacated ??= new Map()).set(vacatedKey, { path, type });
        if (this.solver.at)
            (b.root.vacatedAt ??= new Map()).set(vacatedKey, { path, spot: this.solver.at });
        this.transition('move', b, before);
    }
    restored(b: Binding, loc: number): void {
        this.accessible(b, loc);
        this.requireFilled(b, loc, () =>
            this.context.error(
                'unrestored-lens',
                loc,
                'Lens must contain a value at the end of its lifetime',
                this.movedAt(b.root, b.path),
            ),
        );
        if (!this.available(b))
            this.context.error(
                'unrestored-lens',
                loc,
                'Lens must contain a value at the end of its lifetime',
                this.movedAt(b.root, b.path),
            );
    }
    /** The final contents of a lens that is ending, or that already left for another holder. */
    ending(b: Binding, loc: number): Ty {
        if (b.root.moved) return b.root.type;
        this.restored(b, loc);
        return this.get(b, loc);
    }
    /** An owned lens takes its restore with it, so it must have a value to restore from. */
    movable(b: Binding, loc: number): void {
        this.accessible(b, loc);
        this.requireFilled(b, loc, () =>
            this.context.error(
                'unrestored-lens',
                loc,
                'An owned lens must hold a value when it moves',
            ),
        );
        if (!this.available(b))
            this.context.error(
                'unrestored-lens',
                loc,
                'An owned lens must hold a value when it moves',
            );
    }
    /** Close the scope of everything declared since `before`. */
    forget(before: ReadonlySet<Root>): void {
        for (const root of this.places.keys()) if (!before.has(root)) this.places.delete(root);
    }
    inScope(): Set<Root> {
        return new Set(this.places.keys());
    }
    hold(node: Linear, type: Ty): Ty {
        // A shared value is someone else's too, so nothing is lost with it.
        if (this.solver.modeOf(this.modeOf(node)) !== 'shared')
            this.temporaries.push({ type, loc: (node as { loc: number }).loc });
        return type;
    }
    erase(type: Ty, empty: Step[][]): Ty {
        const root: Root = {
            type,
            empty: [],
            borrows: new Set(),
            revisions: new Map(),
        };
        // An empty ancestor subsumes all of its descendants.
        for (const path of [...empty].sort((a, b) => b.length - a.length))
            if (!empty.some((p) => p.length < path.length && this.overlaps(p, path)))
                this.put({ root, path }, tuple(), 0, false, true);
        return root.type;
    }
    partAt(type: Ty, path: readonly Step[]): Ty | undefined {
        let at: Ty | undefined = type;
        for (const step of path) {
            if (!at) return undefined;
            const t: Ty = this.solver.prune(at);
            if (step === UNWRAP) {
                at = this.isWrappedRecord(t) ? this.unwrap(t, NOWHERE).held : undefined;
                continue;
            }
            at =
                typeof step === 'number'
                    ? t.tag === 'tuple'
                        ? t.items[step]
                        : undefined
                    : t.tag === 'record'
                      ? t.fields.find((f) => f.name === step)?.type
                      : undefined;
        }
        return at;
    }
    /**
     * One state for the places `roots` after any of several paths, each given as how they
     * leave them. A place a path emptied is empty, and what the others kept there is dropped.
     */
    joinStates(
        states: PathState[][],
        loc: number,
        /** Says that two types of one place differ, where the paths are not those of a branch. */
        mismatch?: (error: TypeDiagnostic) => never,
    ): PathState[] {
        return states.slice(1).reduce((joined, next) => {
            return joined.map((before, i) => {
                const after = next[i]!;
                try {
                    const empty = [...before.empty, ...after.empty];
                    const sides = [{ ...before }, { ...after }];
                    const pending = this.joinPending(sides, empty, loc);
                    const erase = (type: Ty): Ty => {
                        const root: Root = {
                            type,
                            empty: [],
                            borrows: new Set(),
                            revisions: new Map(),
                        };
                        for (const path of empty.sort((a, b) => b.length - a.length)) {
                            // An empty ancestor subsumes all of its descendants.
                            if (
                                !empty.some((p) => p.length < path.length && this.overlaps(p, path))
                            )
                                this.put({ root, path }, tuple(), loc, true, true);
                        }
                        return root.type;
                    };
                    const type = erase(sides[0]!.type);
                    this.solver.unify(type, erase(sides[1]!.type), loc);
                    return {
                        pending,
                        callsOnce: commonOnceParameters(before.callsOnce, after.callsOnce),
                        type,
                        empty,
                        revisions: this.joinRevisions([before.revisions, after.revisions]),
                        moved: before.moved || after.moved,
                    };
                } catch (e) {
                    if (mismatch && e instanceof TypeDiagnostic) mismatch(e);
                    this.explain.explainBranchStates(e);
                    if (e instanceof TypeDiagnostic)
                        this.context.error(
                            'branch-state',
                            loc,
                            `Branches leave incompatible binding types: ${e.message}`,
                        );
                    throw e;
                }
            });
        }, states[0]!);
    }
    /**
     * The reads left undecided where paths meet. A path that emptied a place settles that it is
     * empty. One that did not read it keeps what a copy has to agree with. Changes the types of
     * `sides` so that they hold the same at each such place, and adds to `empty` the places
     * whose read is already known to have moved them.
     */
    joinPending(sides: { type: Ty; pending?: Copies }[], empty: Step[][], loc: number): Copies {
        const joined: Copies = new Map();
        for (const side of sides)
            for (const [key, { path, copy }] of side.pending ?? []) {
                if (this.solver.copies(copy.type) === false) empty.push(path);
                if (empty.some((p) => this.overlaps(p, path))) {
                    joined.delete(key);
                    continue;
                }
                const held = joined.get(key)?.copy;
                if (!held) joined.set(key, { path, copy });
                else if (!held.group.includes(copy)) {
                    const group = [...held.group, ...copy.group];
                    for (const one of group) one.group = group;
                    this.solver.unify(held.left, copy.left, loc);
                }
            }
        for (const [key, { path, copy }] of joined) {
            for (const side of sides) {
                if (side.pending?.has(key)) continue;
                const kept = this.partAt(side.type, path);
                if (!kept || this.solver.prune(kept) === this.solver.prune(copy.left)) continue;
                copy.others.push(kept);
                side.type = this.replaceAt(side.type, path, copy.left, loc);
            }
            const required = copy.group.find((c) => c.refusal)?.refusal;
            if (required) this.agree(copy, required);
        }
        return joined;
    }
    /**
     * A self-call sees only a type variable while the body is checked, and an unknown callee
     * borrows. Where the signature says otherwise, give the recursion that shape up front.
     */
    seedOwnership(
        n: Linear & { type: 'fn' },
        self: Ty,
        /** The open row of the definition's type, if it declares one. */
        limit: Ty | undefined,
        selfThrows: Ty,
    ): void {
        // Every lens mode is said, so that no order of checking has to guess one.
        const lenses = n.args.some((a) => a.pat.type === 'lens');
        const produces = n.body.type === 'lens';
        if (!lenses && !produces) return;
        const lens = (owned: Ty) =>
            flow(this.solver.fresh(), this.solver.fresh(), this.solver.fresh(), owned);
        const value = () => plain(this.solver.fresh(), this.solver.freshMode());
        this.solver.unify(
            self,
            fn(
                n.args.map((a) => (a.pat.type === 'lens' ? lens(parameterLensMode(a)) : value())),
                n.body.type === 'lens' ? lens(this.resultOwnership(n)) : value(),
                undefined,
                limit ?? this.solver.fresh(),
                selfThrows,
                undefined,
                this.host.statedSignature(n)?.released,
            ),
            n.loc,
        );
    }
    /**
     * A lens a function returns is owned exactly when it keeps no lens borrowed: none that the
     * function borrows, less those its signature releases. A borrowed one is as the function
     * says, in its result annotation or its signature.
     */
    resultOwnership(n: Linear & { type: 'fn' }): Ty {
        const released = this.host.statedSignature(n)?.released;
        const borrowed = n.args.filter(
            (a, i) => a.pat.type === 'lens' && a.lensMode !== 'own' && !released?.includes(i),
        );
        if (!borrowed.length) return OWN_LENS;
        const signature = this.host.statedSignature(n)?.result;
        const stated =
            n.ann?.type === 'lens'
                ? annotatedLensMode(n.ann.access)
                : signature?.tag === 'flow'
                  ? signature.lensMode
                  : undefined;
        // Whether an owned one is right is not for this to say: annotations are checked.
        if (stated && this.solver.lensMode(stated) !== 'own') return stated;
        // Only read-only lenses to borrow from: the result can be no more than read-only.
        return borrowed.every((a) => a.lensMode === 'read') ? READ_LENS : WRITE_LENS;
    }
}
