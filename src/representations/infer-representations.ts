import type { DisplayShape } from '../display-shape.ts';
import { verifyIR } from '../verification.ts';
import {
    deriveNominalLayoutDefinitions,
    type NominalLayoutDefinition,
} from '../concrete-ir/layout-definitions.ts';
import { stableHash } from '../stable-hash.ts';
import { freezeChecked, type SemanticFlow, type SemanticType } from '../frontend/elaborated.ts';
import { BackendDiagnostic, targetKey } from '../backend/target.ts';
import { LayoutTable, type Layout, type LayoutId } from '../concrete-ir/layouts.ts';
import {
    RepresentationTable,
    type LensRep,
    type LensRepId,
    type Backing,
} from './representations.ts';
import type { SpecializedProgram } from '../specialize/specialize.ts';
import { mapFloatDisplay, type FloatDisplay } from '../specialize/float-display.ts';
import {
    type IRUnit,
    type IRBlock,
    type ValueId,
    definedFunction,
    irCon,
    positions,
    focusViewType,
    eachElements,
    eachSource,
} from '../typed-ir/typed-ir.ts';
import { errorTypes } from '../lowering/error-types.ts';
import { typeKey } from '../typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { boundaryFunctions } from './boundary-functions.ts';
import { nativeCallbacks } from './native-callbacks.ts';
import {
    dispatchKey,
    functionIdentityKey,
    memberKey,
    nativeMember,
    representationKey,
    representationVariantKey,
} from './representation-key.ts';
import { escapingValues } from '../specialize/callable-escape.ts';
import { verifyRepresentations } from './verify-representations.ts';
import {
    canonicalCallLensTopology,
    canonicalLensPolicies,
    lensSpecializationSelectors,
    specializeLensCall,
} from '../specialize/lens-specialization.ts';
import { nativeDefinition } from '../definition-names.ts';

const NATIVE_FST = nativeDefinition('fst');
const NATIVE_SLICE = nativeDefinition('slice');
const NATIVE_INDEX = nativeDefinition('[]');

export type ValueRepresentation =
    | { kind: 'data'; layout: LayoutId }
    | { kind: 'aggregate'; items: ValueRepresentation[] }
    | { kind: 'lens'; shape: LensRepId }
    /** Any callable value of a semantic function type (its `typeKey`). Callable
     * values are type-determined; which code may occupy them is the program-wide
     * member set for that type (`RepresentationAnalysis.callables`). */
    | { kind: 'callable'; type: string };
/** Code that can occupy a callable value: a lambda or definition entry with its
 * (type-determined) capture representations, or a native intrinsic. */
export type CallableMember =
    | { kind: 'closure'; unit: string; function: string; captures: ValueRepresentation[] }
    /** `display` sets apart uses of `assertEqual` that would spell their operands differently. */
    | { kind: 'native'; definition: string; display?: DisplayShape };
/** A call target: known code, or every member of the callee's type. */
type Callee = CallableMember | { kind: 'dispatch'; type: string; options: CallableMember[] };
export type RepresentationVariant = {
    id: string;
    key: string;
    unit: string;
    function: string;
    captures: ValueRepresentation[];
    arguments: ValueRepresentation[];
    result: ValueRepresentation;
    values: {
        value: string;
        representation: ValueRepresentation;
    }[];
    calls: {
        value: string;
        target: string;
        targets?: string[];
        arguments: ValueRepresentation[];
        result: ValueRepresentation;
        /** The statically known callee of a direct call; absent for indirect calls,
         * which dispatch over every member of the callee's type. */
        callee?: CallableMember;
        /** The function type called, where a native makes the call (see `nativeCallbacks`). */
        callback?: string;
    }[];
};
/** A call that the host makes of a function of the type `type` (see `boundaryFunctions`). */
export type BoundaryCall = {
    type: string;
    target: string;
    targets: string[];
    arguments: ValueRepresentation[];
    result: ValueRepresentation;
};
export type LensTopology = { kind: 'thin' } | { kind: 'tuple'; items: LensTopology[] };
export type EntryRepresentationArgument =
    | { kind: 'data' }
    | { kind: 'lens'; topology: LensTopology };
export type RepresentationAnalysis = {
    schemaVersion: 1;
    /** Absent/empty uses canonical call ABIs; selectors opt into legal topology variants. */
    specializeLenses?: readonly string[];
    /** Whether functions can come from another version of the program: see `inferRepresentations`. */
    replaceable?: true;
    layoutDefinitions: readonly NominalLayoutDefinition[];
    roots: { unit: string; result: ValueRepresentation }[];
    variants: RepresentationVariant[];
    exports: {
        entry: number;
        variant: string;
        arguments: ValueRepresentation[];
        result: ValueRepresentation;
    }[];
    entries: {
        unit: string;
        values: RepresentationVariant['values'];
        calls: RepresentationVariant['calls'];
    }[];
    /** One for each of `boundaryFunctions` that crosses, in that order. Absent without any. */
    boundary?: BoundaryCall[];
    /** The variant of each function of `SpecializedProgram.floatDisplay`. Absent without any. */
    floatDisplay?: FloatDisplay;
    /** Callable types with the members that may occupy their values, in canonical order. */
    callables: { type: string; signature: SemanticType; members: CallableMember[] }[];
    layouts: readonly Layout[];
    shapes: readonly LensRep[];
    backings: readonly Backing[];
};
type State = {
    values: Map<string, ValueRepresentation>;
    lenses: Map<string, LensRepId>;
    known: Map<string, CallableMember>;
    /** Bounded code hints for whole local slots; never part of a representation key.
     * Borrows and potentially effectful regions invalidate these hints. */
    knownPlaces: Map<string, CallableMember>;
};
/** Infer type-determined values and ordinary lens shapes at each callable ABI. */
export function inferRepresentations(
    input: SpecializedProgram,
    options: {
        specializeLenses?: readonly string[];
        maxVariants?: number;
        maxWorkItems?: number;
        layoutDefinitions?: readonly NominalLayoutDefinition[];
        /**
         * Whether other versions of the program can take over its values while it runs. Then a
         * function of any type may be one that this version does not make.
         */
        replaceable?: boolean;
        entryArguments?: {
            unit: string;
            entry?: number;
            arguments: EntryRepresentationArgument[];
        }[];
    } = {},
): RepresentationAnalysis {
    // Operate on a detached verified snapshot, including when the caller deserialized it.
    const source = freezeChecked(structuredClone(input));
    if (verifyIR) verifyTypedProgram(source.program);
    const thrown = errorTypes(source.program);
    const selected = options.specializeLenses ?? [];
    const validSelectors = lensSpecializationSelectors(source);
    if (
        !Array.isArray(selected) ||
        selected.some((n) => typeof n !== 'string' || !validSelectors.has(n))
    )
        throw new BackendDiagnostic(
            'invalid-lens-specialization',
            'Lens specialization selectors must name source definitions, function IDs, or *',
        );
    const specializeLenses = [...new Set(selected)].sort();
    const replaceable = options.replaceable || undefined;
    // A schema-bearing program reaches the compiler-supplied `Schema` and `Json` libraries as
    // well as the generated codec; ordinary recursion still reuses one variant. The budget is a
    // guard against nonconvergence, not a reachability limit.
    const limit = options.maxVariants ?? 1024;
    if (!Number.isSafeInteger(limit) || limit < 1)
        throw new BackendDiagnostic(
            'invalid-representation-budget',
            'Representation budget must be a positive integer',
        );
    const workLimit = options.maxWorkItems ?? 100_000;
    if (!Number.isSafeInteger(workLimit) || workLimit < 1)
        throw new BackendDiagnostic(
            'invalid-representation-budget',
            'Work item budget must be a positive integer',
        );
    const entryContracts = options.entryArguments ?? [];
    if (
        entryContracts.some(
            (e) =>
                !source.roots.includes(e.unit) ||
                (e.entry !== undefined &&
                    (!Number.isInteger(e.entry) || source.roots[e.entry] !== e.unit)),
        ) ||
        source.roots.some(
            (id, i) =>
                entryContracts.filter(
                    (e) => e.unit === id && (e.entry === undefined || e.entry === i),
                ).length > 1,
        )
    )
        throw new BackendDiagnostic(
            'invalid-entry-contract',
            'Entry contracts must identify requested roots without overlap',
        );
    // Without explicit schemas, unions are derived from every constructor the
    // generic program imports (specialization filters unused ones out).
    const layouts = new LayoutTable(
            source.target,
            options.layoutDefinitions ?? deriveNominalLayoutDefinitions(source.generic.imports),
        ),
        reps = new RepresentationTable(layouts);
    // A call ABI returns an error by its layout, which nothing else may mention.
    thrown.forEach((type) => layouts.intern(type));
    const units = new Map(source.program.units.map((u) => [u.id, u]));
    const crossing = boundaryFunctions(source, layouts.definitions).flatMap((f) =>
        f.crosses ? [{ type: f.type, key: typeKey(f.type) }] : [],
    );
    /** The types whose functions a host may make, so that the program's are not all there are. */
    const open = new Set(crossing.map((f) => f.key));
    source.published?.forEach((type) => layouts.intern(type));
    const definitions = new Map(
        source.program.units.filter((u) => u.definition).map((u) => [u.definition!, u]),
    );
    const variants = new Map<
        string,
        Omit<RepresentationVariant, 'result'> & { result?: ValueRepresentation }
    >();
    const tasks = new Map<string, () => void>();
    const queue = new Set<string>();
    const dependents = new Map<string, Set<string>>();
    const dependencies = new Map<string, Set<string>>();
    let current = '';
    const depend = (key: string): void => {
        if (!current) return;
        if (!dependents.has(key)) dependents.set(key, new Set());
        dependents.get(key)!.add(current);
        if (!dependencies.has(current)) dependencies.set(current, new Set());
        dependencies.get(current)!.add(key);
    };
    const changed = (key: string): void => {
        dependents.get(key)?.forEach((id) => queue.add(id));
    };
    // Member discovery wakes only bodies that read this callable type's member set.
    const callableTypes = new Map<
        string,
        { signature: SemanticType; members: Map<string, CallableMember> }
    >();
    const addMember = (type: SemanticType, member: CallableMember): void => {
        const k = typeKey(type);
        let entry = callableTypes.get(k);
        if (!entry) callableTypes.set(k, (entry = { signature: type, members: new Map() }));
        const identity = memberKey(member);
        if (!entry.members.has(identity)) {
            entry.members.set(identity, member);
            changed(`members:${k}`);
        }
    };
    const membersOf = (type: string): CallableMember[] =>
        [...(callableTypes.get(type)?.members ?? new Map<string, CallableMember>())]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, m]) => m);
    const entries: RepresentationAnalysis['entries'] = [];
    const roots: RepresentationAnalysis['roots'] = [];
    const exports: RepresentationAnalysis['exports'] = [];
    const fresh = (): State => ({
        values: new Map(),
        lenses: new Map(),
        known: new Map(),
        knownPlaces: new Map(),
    });
    const clone = (s: State): State => ({
        values: new Map(s.values),
        lenses: new Map(s.lenses),
        known: new Map(s.known),
        knownPlaces: new Map(s.knownPlaces),
    });
    const fail = (message: string): never => {
        throw new BackendDiagnostic('unsupported-representation', message);
    };
    const escapingBodies = new WeakMap<IRBlock, ReadonlySet<ValueId>>();
    const escapingOf = (body: IRBlock): ReadonlySet<ValueId> => {
        let escaping = escapingBodies.get(body);
        if (!escaping) escapingBodies.set(body, (escaping = escapingValues(body)));
        return escaping;
    };
    const containsCallable = (t: SemanticType): boolean =>
        t.tag === 'fn' || (t.tag === 'tuple' && t.items.some(containsCallable));
    const data = (type: SemanticType): ValueRepresentation => ({
        kind: 'data',
        layout: layouts.intern(type),
    });
    const typeRep = (t: SemanticType): ValueRepresentation =>
        t.tag === 'fn'
            ? { kind: 'callable', type: typeKey(t) }
            : t.tag === 'tuple' && t.items.some(containsCallable)
              ? { kind: 'aggregate', items: t.items.map(typeRep) }
              : data(t);
    const get = (s: State, id: string): ValueRepresentation =>
        s.values.get(id) ?? fail(`Missing representation for ${id}`);
    const shape = (v: ValueRepresentation): LensRepId =>
        v.kind === 'lens' ? v.shape : fail('Expected lens representation');
    const key = representationKey;
    const equal = (a: ValueRepresentation, b: ValueRepresentation) => key(a) === key(b);
    const join = (items: ValueRepresentation[], _aggregate = false): ValueRepresentation => {
        const first = items[0] ?? fail('Empty representation join');
        if (items.every((v) => equal(first, v))) return first;
        // Plain values are type-determined; lens joins normalize before reaching here.
        throw new BackendDiagnostic(
            'invalid-representation',
            'Plain value representations of one semantic type differ',
        );
    };
    /** A lens result is a scattered tag-and-pointers lens when it is not replaceable. */
    const resultShape = (f: SemanticFlow & { tag: 'flow' }): LensRepId =>
        f.replaceable === false && reps.scatterable(f.read, f.write)
            ? reps.sum(f.read, f.write)
            : reps.thin(f.read, f.write);
    /**
     * The lens that stands for whichever of `lenses` there turns out to be. A read-only lens
     * is not replaceable whatever it is built from, so some may be scattered and others not. A
     * scattered one can be put behind a thin one, but not the other way round.
     */
    const joinedShape = (
        f: SemanticFlow & { tag: 'flow' },
        lenses: readonly ValueRepresentation[],
    ): LensRepId => {
        const whole = resultShape(f);
        return lenses.every((v) => shape(v) === whole) ? whole : reps.thin(f.read, f.write);
    };
    const retype = (id: LensRepId, read: SemanticType, write: SemanticType): LensRepId => {
        const r = reps.get(id);
        if (r.kind === 'thin') return reps.thin(read, write);
        // An empty or refilled place (read `()`) is no longer a scattered value: it is thin.
        if (r.kind === 'sum')
            return reps.scatterable(read, write) ? reps.sum(read, write) : reps.thin(read, write);
        if (
            read.tag !== 'tuple' ||
            write.tag !== 'tuple' ||
            read.items.length !== r.items.length ||
            write.items.length !== r.items.length
        )
            return fail('Scattered lens topology changed across a storage transition');
        return reps.tuple(
            r.items.map((child, i) => retype(child, read.items[i]!, write.items[i]!)),
        );
    };
    const canonicalPolicies = canonicalLensPolicies(source, replaceable);
    const canonicalArgument = (
        v: ValueRepresentation,
        type: string,
        argument: number,
        preserve = false,
    ): ValueRepresentation => {
        if (v.kind !== 'lens') return v;
        const topology = (id: LensRepId): LensTopology => {
            const r = reps.get(id);
            if (r.kind === 'sum') return fail('A constructor lens cannot be a call argument');
            return r.kind === 'thin'
                ? { kind: 'thin' }
                : { kind: 'tuple', items: r.items.map(topology) };
        };
        const s = reps.get(v.shape),
            read = layouts.get(s.read).type,
            write = layouts.get(s.replacement).type;
        const build = (
            topology: LensTopology,
            read: SemanticType,
            write: SemanticType,
        ): LensRepId =>
            topology.kind === 'thin'
                ? reps.thin(read, write)
                : reps.tuple(
                      topology.items.map((t, n) =>
                          build(
                              t,
                              (read as Extract<SemanticType, { tag: 'tuple' }>).items[n]!,
                              (write as Extract<SemanticType, { tag: 'tuple' }>).items[n]!,
                          ),
                      ),
                  );
        return {
            kind: 'lens',
            shape: build(
                canonicalCallLensTopology(
                    canonicalPolicies,
                    type,
                    argument,
                    read,
                    write,
                    preserve ? topology(v.shape) : undefined,
                ),
                read,
                write,
            ),
        };
    };
    const nativeCall = (
        name: string,
        args: ValueRepresentation[],
        type: SemanticFlow,
    ): ValueRepresentation => {
        if (type.tag === 'plain') return typeRep(type.value);
        if (name === NATIVE_FST && args[0])
            return {
                kind: 'lens',
                shape: retype(reps.project(shape(args[0]), 0), type.read, type.write),
            };
        // An element focus is a thin pointer into the vector's buffer.
        // So is a slice focus, a vector header of its own over part of the buffer.
        if (name === NATIVE_INDEX || name === NATIVE_SLICE)
            return { kind: 'lens', shape: reps.thin(type.read, type.write) };
        return fail(`No returned-lens representation contract for ${name}`);
    };
    const invoke = (
        callee: Callee,
        args: ValueRepresentation[],
        chain: string[],
        resultType?: SemanticFlow,
    ): {
        target: string;
        targets?: string[];
        result: ValueRepresentation;
    } => {
        if (callee.kind === 'native')
            return {
                target: callee.definition,
                result: nativeCall(
                    callee.definition,
                    args,
                    resultType ?? fail('Missing native result contract'),
                ),
            };
        if (callee.kind === 'dispatch') {
            // Specialize every member at this ABI; recursive members expose their
            // current result-shape approximation until the worklist stabilizes.
            const calls = callee.options.map((option) => invoke(option, args, chain, resultType));
            const results = calls.map((call) => call.result);
            let result: ValueRepresentation;
            if (!resultType) return fail('Missing dynamic result contract');
            if (resultType.tag === 'plain') result = typeRep(resultType.value);
            else if (
                !results.length ||
                (results.every((r) => r.kind === 'lens') &&
                    results.some((r) => !equal(r, results[0]!)))
            )
                result = { kind: 'lens', shape: joinedShape(resultType, results) };
            else result = join(results, true);
            const targets = calls.map((call) => call.target);
            return { target: dispatchKey(targets), targets, result };
        }
        const unit = units.get(callee.unit) ?? fail('Unknown callable unit');
        const fn =
            unit.functions.find((f) => f.id === callee.function) ?? fail('Unknown callable body');
        const identity = functionIdentityKey(unit.id, fn.id);
        const variantKey = representationVariantKey(
            targetKey(source.target),
            unit.id,
            fn.id,
            callee.captures,
            args,
        );
        depend(variantKey);
        const cached = variants.get(variantKey);
        if (cached) {
            if (!cached.result) return fail('Missing recursive result approximation');
            return { target: cached.id, result: cached.result };
        }
        if (variants.size >= limit)
            throw new BackendDiagnostic(
                'representation-resource-limit',
                `Representation resource limit ${limit} exceeded: ${[...chain, identity].join(' -> ')}`,
            );
        const variant: Omit<RepresentationVariant, 'result'> & { result?: ValueRepresentation } = {
            id: `rep_${stableHash(variantKey)}`,
            key: variantKey,
            unit: unit.id,
            function: fn.id,
            captures: callee.captures,
            arguments: args,
            values: [],
            calls: [],
        };
        // Plain results are type-determined even before a recursive body is visited.
        variant.result =
            fn.type.result.tag === 'plain'
                ? typeRep(fn.type.result.value)
                : { kind: 'lens', shape: resultShape(fn.type.result) };
        variants.set(variantKey, variant);
        tasks.set(variantKey, () => {
            const state = fresh();
            fn.parameters.forEach((p, i) => {
                if (p.lensPlace) state.lenses.set(p.lensPlace, shape(args[i]!));
            });
            fn.captures.forEach((c, i) => {
                if (c.lens) state.lenses.set(c.place, shape(callee.captures[i]!));
            });
            variant.values = [];
            variant.calls = [];
            const result = block(unit, fn.body, state, variant, [], escapingOf(fn.body));
            // A function that never returns keeps the result its type gives it.
            if (!fn.body.diverges && !equal(variant.result!, result!)) {
                variant.result = result;
                changed(variantKey);
            }
        });
        queue.add(variantKey);
        return { target: variant.id, result: variant.result! };
    };
    /** Records the calls that `callee` makes of the functions among `args`. */
    const callBack = (
        out: string,
        callee: CallableMember | undefined,
        args: readonly ValueRepresentation[],
        calls: RepresentationVariant['calls'],
        chain: string[],
    ): void => {
        for (const { id, type } of nativeCallbacks(out, callee, args)) {
            depend(`members:${type}`);
            // Until some code makes a function of the type, there is none to call.
            const signature = callableTypes.get(type)?.signature;
            if (signature?.tag !== 'fn') continue;
            if (signature.args.length) fail('A native calls a function that takes arguments');
            const called = invoke(
                { kind: 'dispatch', type, options: membersOf(type) },
                [],
                chain,
                signature.result,
            );
            calls.push({ value: id, ...called, arguments: [], callback: type });
        }
    };
    function block(
        unit: IRUnit,
        body: IRBlock,
        s: State,
        record: Pick<RepresentationVariant, 'values' | 'calls'>,
        chain: string[],
        escaping: ReadonlySet<ValueId>,
    ): ValueRepresentation | undefined {
        for (const i of body.instructions) {
            if (i.op === 'bind') {
                const member = s.known.get(i.value);
                if (i.pattern.kind === 'bind' && member)
                    s.knownPlaces.set(i.pattern.slot.place, member);
                else s.knownPlaces.clear();
                continue;
            }
            if (i.op === 'borrow') {
                const loan = unit.loans.find((l) => l.id === i.loan)!;
                if (loan.owners) s.lenses.set(loan.place, shape(get(s, i.lens)));
                continue;
            }
            let out: ValueRepresentation;
            switch (i.op) {
                case 'record':
                    return fail('Specialization erases records');
                case 'variant':
                case 'lens-variant':
                    return fail('Specialization erases structural unions');
                case 'need':
                case 'inject':
                case 'supply':
                case 'widen':
                    return fail('Specialization passes dependencies as arguments');
                case 'throw':
                    if (i.out.type.tag !== 'plain') return fail('A throw produced a lens');
                    s.knownPlaces.clear();
                    out = typeRep(i.out.type.value);
                    break;
                case 'trap':
                    // A fatal nominal output has no representation or layout demand.
                    s.knownPlaces.clear();
                    continue;
                case 'try': {
                    if (i.out.type.tag !== 'plain' || i.caught.type.tag !== 'plain')
                        return fail('A `try` produced a lens');
                    s.knownPlaces.clear();
                    const body = block(unit, i.body, clone(s), record, chain, escaping);
                    const handling = clone(s),
                        caught = typeRep(i.caught.type.value);
                    handling.values.set(i.caught.id, caught);
                    record.values.push({ value: i.caught.id, representation: caught });
                    const handled = block(unit, i.handler, handling, record, chain, escaping);
                    const reaching = [
                        ...(i.body.diverges ? [] : [body!]),
                        ...(i.handler.diverges ? [] : [handled!]),
                    ];
                    out = reaching.length ? join(reaching, true) : typeRep(i.out.type.value);
                    break;
                }
                case 'copy-read':
                case 'borrow-read':
                case 'scalar-read':
                case 'constant':
                case 'string':
                case 'construct':
                case 'tuple':
                case 'swap':
                    if (i.out.type.tag !== 'plain') return fail('Data instruction produced a lens');
                    out = typeRep(i.out.type.value);
                    break;
                case 'move': {
                    if (i.out.type.tag !== 'plain') return fail('Move produced a lens');
                    const member = !i.slot.path.length && s.knownPlaces.get(i.slot.place);
                    if (member) s.known.set(i.out.id, member);
                    s.knownPlaces.delete(i.slot.place);
                    out = typeRep(i.out.type.value);
                    break;
                }
                case 'acquire': {
                    s.knownPlaces.delete(i.slot.place);
                    if (i.out.type.tag !== 'flow') return fail('Acquire produced data');
                    let base = s.lenses.get(i.slot.place);
                    // Only a tuple's lens has parts of its own. Into what a wrapper holds,
                    // the place is reached through the whole value, as one thin lens.
                    for (const index of positions(i.slot.path)) {
                        if (!base) break;
                        base = reps.projects(base) ? reps.project(base, index) : undefined;
                    }
                    out = {
                        kind: 'lens',
                        shape: base
                            ? retype(base, i.out.type.read, i.out.type.write)
                            : reps.thin(i.out.type.read, i.out.type.write),
                    };
                    break;
                }
                case 'aslens':
                    s.knownPlaces.clear();
                    if (i.out.type.tag !== 'flow') return fail('Temporary lens produced data');
                    out = {
                        kind: 'lens',
                        shape: reps.thin(i.out.type.read, i.out.type.write),
                    };
                    block(unit, i.cleanup, clone(s), record, chain, escaping);
                    break;
                case 'give':
                    // It travels as one lens struct, whose restore field carries its cleanup.
                    if (i.out.type.tag !== 'flow') return fail('Moved lens produced data');
                    out = { kind: 'lens', shape: reps.thin(i.out.type.read, i.out.type.write) };
                    break;
                case 'lens-tuple':
                    out = {
                        kind: 'lens',
                        shape: reps.tuple(i.items.map((id) => shape(get(s, id)))),
                    };
                    break;
                case 'lens-construct':
                    // The lens is backed by a temporary holding the constructed value; the
                    // field lenses are only read when a backend materializes it and written
                    // back when it restores, so the shape is thin whatever the fields' are.
                    s.knownPlaces.clear();
                    if (i.out.type.tag !== 'flow') return fail('Constructor lens produced data');
                    i.items.forEach((id) => shape(get(s, id)));
                    out = { kind: 'lens', shape: resultShape(i.out.type) };
                    break;
                case 'global':
                case 'closure': {
                    if (i.out.type.tag !== 'plain') return fail('Callable produced a lens');
                    let member: CallableMember;
                    if (i.op === 'closure')
                        member = {
                            kind: 'closure',
                            unit: unit.id,
                            function: i.function,
                            captures: i.captures.map((c) => get(s, c.value)),
                        };
                    else {
                        const target = definitions.get(i.instance.definition);
                        if (!target) member = nativeMember(i.instance);
                        else {
                            const closure = target.entry.instructions[0];
                            if (closure?.op !== 'closure' || closure.captures.length)
                                return fail('Reusable definition lacks a closed entry');
                            member = {
                                kind: 'closure',
                                unit: target.id,
                                function: closure.function,
                                captures: [],
                            };
                        }
                    }
                    out = typeRep(i.out.type.value);
                    s.known.set(i.out.id, member);
                    if (escaping.has(i.out.id)) addMember(i.out.type.value, member);
                    break;
                }
                case 'native': {
                    s.knownPlaces.clear();
                    const callee = nativeMember(i.instance);
                    const args = i.args.map((id) => get(s, id));
                    const called = invoke(callee, args, chain, i.out.type);
                    out = called.result;
                    record.calls.push({
                        value: i.out.id,
                        target: called.target,
                        callee,
                        arguments: args,
                        result: out,
                    });
                    callBack(i.out.id, callee, args, record.calls, chain);
                    break;
                }
                case 'call': {
                    s.knownPlaces.clear();
                    const value = get(s, i.callee),
                        incoming = i.args.map((id) => get(s, id));
                    if (value.kind !== 'callable') return fail('Call operand is not callable');
                    depend(`members:${value.type}`);
                    const options = membersOf(value.type);
                    const direct =
                        s.known.get(i.callee) ??
                        (options.length === 1 &&
                        options[0]!.kind === 'native' &&
                        !replaceable &&
                        !open.has(value.type)
                            ? options[0]
                            : undefined);
                    const args =
                        direct?.kind === 'native'
                            ? incoming
                            : incoming.map((a, n) =>
                                  canonicalArgument(
                                      a,
                                      value.type,
                                      n,
                                      specializeLensCall(source, specializeLenses, direct),
                                  ),
                              );
                    const called = invoke(
                        direct ?? { kind: 'dispatch', type: value.type, options },
                        args,
                        chain,
                        i.out.type,
                    );
                    out = called.result;
                    record.calls.push({
                        value: i.out.id,
                        target: called.target,
                        ...(called.targets ? { targets: called.targets } : {}),
                        ...(direct ? { callee: direct } : {}),
                        arguments: args,
                        result: out,
                    });
                    callBack(i.out.id, direct, args, record.calls, chain);
                    break;
                }
                case 'loop': {
                    if (i.out.type.tag !== 'plain') return fail('A loop produced a lens');
                    // An earlier pass may have put another function in a place.
                    s.knownPlaces.clear();
                    const pass = clone(s);
                    if (i.each) {
                        shape(get(s, eachSource(i.each)));
                        const take = i.each.kind === 'table' && i.each.take;
                        for (const element of eachElements(i.each)) {
                            let given: ValueRepresentation;
                            // A move takes the values out, as a table holds them.
                            if (take) {
                                if (element.type.tag !== 'plain')
                                    return fail('A move lends a lens');
                                given = typeRep(element.type.value);
                            } else {
                                if (element.type.tag !== 'flow') return fail('A loop lends data');
                                // Each element is lent where it is, as the native index does.
                                given = {
                                    kind: 'lens',
                                    shape: reps.thin(element.type.read, element.type.write),
                                };
                            }
                            pass.values.set(element.id, given);
                            record.values.push({ value: element.id, representation: given });
                        }
                    }
                    block(unit, i.body, pass, record, chain, escaping);
                    out = typeRep(i.out.type.value);
                    break;
                }
                case 'scope': {
                    s.knownPlaces.clear();
                    const nested = clone(s);
                    out = block(unit, i.body, nested, record, chain, escaping)!;
                    // What a block that never returns ends in says nothing about its result.
                    if (i.body.diverges)
                        out =
                            i.out.type.tag === 'plain'
                                ? typeRep(i.out.type.value)
                                : { kind: 'lens', shape: resultShape(i.out.type) };
                    const member = nested.known.get(i.body.result);
                    if (member) s.known.set(i.out.id, member);
                    break;
                }
                case 'case':
                case 'case-focus': {
                    s.knownPlaces.clear();
                    const branches = i.cases.map((arm) => {
                        const state = clone(s);
                        // A view lends what the owner holds, so it is one thin focus.
                        if ('place' in arm)
                            state.lenses.set(
                                arm.place,
                                reps.thin(focusViewType(arm.pattern), focusViewType(arm.written)),
                            );
                        return block(unit, arm.body, state, record, chain, escaping);
                    });
                    const reaching = branches.flatMap((branch, n) =>
                        i.cases[n]!.body.diverges ? [] : [branch!],
                    );
                    out =
                        i.out.type.tag === 'flow'
                            ? { kind: 'lens', shape: joinedShape(i.out.type, reaching) }
                            : reaching.length
                              ? join(reaching, true)
                              : typeRep(i.out.type.value);
                    break;
                }
            }
            s.values.set(i.out.id, out);
            record.values.push({ value: i.out.id, representation: out });
        }
        return body.diverges ? undefined : get(s, body.result);
    }
    // Roots and variants are independent work items. Reading a result or member
    // set registers a reverse edge, so changes revisit only dependent bodies.
    for (const [rootIndex, id] of source.roots.entries()) {
        const task = `root:${rootIndex}`;
        tasks.set(task, () => {
            const unit = units.get(id) ?? fail('Unknown representation root');
            const entry = {
                unit: id,
                values: [] as RepresentationVariant['values'],
                calls: [] as RepresentationVariant['calls'],
            };
            const rootState = fresh();
            // What runs before a fatal trap still needs its storage.
            const walked = block(unit, unit.entry, rootState, entry, [], escapingOf(unit.entry));
            const result = unit.entry.diverges ? typeRep(unit.signature.type) : walked!;
            const incoming = options.entryArguments?.find(
                (e) => e.unit === id && (e.entry === undefined || e.entry === rootIndex),
            );
            if (!unit.entry.diverges && result.kind === 'callable') {
                const member = rootState.known.get(unit.entry.result);
                if (member?.kind === 'native') fail('Native entry roots require a host contract');
                if (member?.kind !== 'closure')
                    fail('Dynamic callable entry roots require a host adapter');
                const root = member as Extract<CallableMember, { kind: 'closure' }>;
                const contract =
                    incoming ??
                    fail(
                        'Callable entry roots require an explicit argument representation contract',
                    );
                const fn = units.get(root.unit)!.functions.find((f) => f.id === root.function)!;
                if (contract.arguments.length !== fn.type.args.length)
                    fail('Entry representation argument arity mismatch');
                const topology = (
                    t: LensTopology,
                    read: SemanticType,
                    write: SemanticType,
                ): LensRepId => {
                    if (t.kind === 'thin') return reps.thin(read, write);
                    if (
                        read.tag !== 'tuple' ||
                        write.tag !== 'tuple' ||
                        t.items.length !== read.items.length ||
                        t.items.length !== write.items.length
                    )
                        return fail('Entry lens topology does not match semantic endpoints');
                    return reps.tuple(
                        t.items.map((child, i) => topology(child, read.items[i]!, write.items[i]!)),
                    );
                };
                const args = contract.arguments.map((a, i): ValueRepresentation => {
                    const expected = fn.type.args[i]!;
                    if (a.kind === 'data' && expected.tag === 'plain')
                        return typeRep(expected.value);
                    if (a.kind === 'lens' && expected.tag === 'flow')
                        return {
                            kind: 'lens',
                            shape: topology(a.topology, expected.read, expected.write),
                        };
                    return fail('Entry argument representation mode mismatch');
                });
                const called = invoke(root, args, []);
                exports[rootIndex] = {
                    entry: rootIndex,
                    variant: called.target,
                    arguments: args,
                    result: called.result,
                };
            } else if (incoming) fail('Expression root cannot have incoming arguments');
            entries[rootIndex] = entry;
            roots[rootIndex] = { unit: id, result };
        });
        queue.add(task);
    }
    let boundary: BoundaryCall[] | undefined;
    if (crossing.length) {
        tasks.set('boundary', () => {
            boundary = crossing.map(({ type, key }) => {
                depend(`members:${key}`);
                const args = type.args.map((a, n) =>
                    a.tag === 'plain'
                        ? typeRep(a.value)
                        : canonicalArgument(
                              { kind: 'lens', shape: reps.thin(a.read, a.write) },
                              key,
                              n,
                          ),
                );
                const options = membersOf(key);
                const called = invoke(
                    { kind: 'dispatch', type: key, options },
                    args,
                    [],
                    type.result,
                );
                return {
                    type: key,
                    target: called.target,
                    targets: called.targets!,
                    arguments: args,
                    result: called.result,
                };
            });
        });
        queue.add('boundary');
    }
    let floatDisplay: FloatDisplay | undefined;
    if (source.floatDisplay) {
        const units = source.floatDisplay;
        tasks.set('float-display', () => {
            floatDisplay = mapFloatDisplay(units, (id) => {
                const fn = definedFunction(definitions.get(id)!)!;
                const member: CallableMember = {
                    kind: 'closure',
                    unit: id,
                    function: fn.id,
                    captures: [],
                };
                return invoke(member, [data(irCon('Float'))], []).target;
            });
        });
        queue.add('float-display');
    }
    let workItems = 0;
    while (queue.size) {
        if (++workItems > workLimit)
            throw new BackendDiagnostic(
                'representation-resource-limit',
                `Representation work item resource limit ${workLimit} exceeded`,
            );
        const id = queue.values().next().value!;
        queue.delete(id);
        for (const dependency of dependencies.get(id) ?? []) dependents.get(dependency)?.delete(id);
        dependencies.delete(id);
        current = id;
        tasks.get(id)!();
    }
    current = '';
    // Topology changes can leave earlier specializations cached but unreachable.
    const byId = new Map([...variants.values()].map((v) => [v.id, v]));
    const reachable = new Set<string>();
    const visit = (id: string): void => {
        if (reachable.has(id)) return;
        const v = byId.get(id);
        if (!v) return;
        reachable.add(id);
        v.calls.forEach((c) => (c.targets ?? [c.target]).forEach(visit));
    };
    entries.forEach((e) => e.calls.forEach((c) => (c.targets ?? [c.target]).forEach(visit)));
    boundary?.forEach((c) => c.targets.forEach(visit));
    Object.values(floatDisplay ?? {}).forEach(visit);
    const finalExports = exports.filter(Boolean);
    finalExports.forEach((e) => visit(e.variant));
    const analysis: RepresentationAnalysis = {
        schemaVersion: 1,
        ...(specializeLenses.length ? { specializeLenses } : {}),
        ...(replaceable ? { replaceable } : {}),
        layoutDefinitions: layouts.definitions,
        roots,
        entries,
        exports: finalExports,
        variants: [...variants.values()]
            .filter((v) => reachable.has(v.id))
            .map((v) => ({ ...v, result: v.result ?? fail('Unsolved variant result') }))
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
        ...(boundary ? { boundary } : {}),
        ...(floatDisplay ? { floatDisplay } : {}),
        callables: [...callableTypes.keys()].sort().map((type) => ({
            type,
            signature: callableTypes.get(type)!.signature,
            members: membersOf(type),
        })),
        layouts: layouts.snapshot(),
        shapes: reps.snapshot(),
        backings: reps.backingSnapshot(),
    };
    if (verifyIR) verifyRepresentations(source, analysis);
    return freezeChecked(analysis);
}
