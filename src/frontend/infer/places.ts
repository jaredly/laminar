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
    mapType,
    plain,
    record,
    tuple,
    type FlowTy,
    type RecordTy,
    type Scheme,
    type Solver,
    type Ty,
} from '../types.ts';
import type { Id, Linear } from '../ast.ts';
import { annotatedLensMode, parameterLensMode, unwritable, viewsConstant } from './lens-mode.ts';
import type { NominalDefinition } from '../nominal.ts';
import {
    OPENED,
    UNWRAP,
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

/** What the places need of the body that is being checked. */
export interface PlaceHost {
    /** The expression being checked, which a move or a write is recorded against. */
    current(): object | undefined;
    /** Whether the pattern being bound is a shared one, whose names nothing may take from. */
    sharedPattern(): boolean;
    nominalRecord(name: string): NominalDefinition | undefined;
    /** The result that the signature of the definition being checked states, if `n` is it. */
    statedResult(n: object): FlowTy | undefined;
    /** The whole value of a lens may be replaced: say so, or why not. */
    requireFlag(flag: Ty | undefined, loc: number, what: string): void;
}

/** The part of the common once-called parameters of two states. */
export const commonOnceParameters = (a: OnceParameters, b: OnceParameters): OnceParameters =>
    a && b && a.filter((i) => b.includes(i));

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
        return {
            type: r.type,
            empty: [...r.empty],
            revisions: new Map(r.revisions),
            moved: r.moved,
            callsOnce: r.callsOnce,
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
        const loc = (node as { loc?: number } | undefined)?.loc;
        if (kind === 'local' && loc !== undefined && this.context.options.plainBinders?.has(loc))
            this.solver.require('Copyable', initialType, loc, [
                'linear-plain',
                `${name} holds a linear value, so it must be declared \`mut\``,
            ]);
        if (loc !== undefined && this.context.options.plainBinders?.has(loc))
            this.plain.add(b.root);
        // A temporary lens's backing is its cleanup's, not a scope's.
        if (kind !== 'global' && name !== '$temporary' && !this.places.has(b.root))
            this.places.set(b.root, {
                name: name.startsWith('$') ? 'a matched value' : `\`${name}\``,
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
            kind,
            borrow: b.permit?.id,
            initialType,
        });
    }
    state(root: Root): RawState {
        return {
            place: root.place!,
            type: root.type,
            empty: root.empty.map((p) => [...p]),
            borrows: [...new Set([...root.borrows].map((b) => b.id))],
        };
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
        return this.at(b.root.type, b.path, loc);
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
        // While moving out, `vacate` has yet to say what is empty.
        if (!vacating && b.path.includes(UNWRAP))
            b.root.type = this.closeWrappers(b.root.type, b.root.empty, loc);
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
        const type = this.get(b, loc);
        if (!this.available(b))
            this.context.error(
                'use-after-move',
                loc,
                'Value has already been consumed',
                this.movedAt(b.root, b.path),
            );
        // The match lends a shared owner without emptying it, so others can go on reading it.
        if (!(this.focusing && b.root.shared)) this.vacate(b, type, loc);
        return type;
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
                    const type = erase(before.type);
                    this.solver.unify(type, erase(after.type), loc);
                    return {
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
            ),
            n.loc,
        );
    }
    /**
     * A lens a function returns is owned exactly when the function borrows no lens. A borrowed
     * one is as the function says, in its result annotation or its signature.
     */
    resultOwnership(n: Linear & { type: 'fn' }): Ty {
        const borrowed = n.args.filter((a) => a.pat.type === 'lens' && a.lensMode !== 'own');
        if (!borrowed.length) return OWN_LENS;
        const signature = this.host.statedResult(n);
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
