import { handleStorage, isScalarType, scalarTypes } from '../scalars.ts';
import { layoutSchemaKey, scatterVariants } from '../concrete-ir/layout-definitions.ts';
import {
    mapSemantic,
    type Instance,
    type IRFunction,
    positions,
    eachElements,
    eachSource,
} from '../typed-ir/typed-ir.ts';
import { stableHash } from '../stable-hash.ts';
import { structuralEqual } from '../structural-equal.ts';
import type { SemanticType, SemanticFlow } from '../frontend/elaborated.ts';
import { BackendDiagnostic, targetKey } from '../backend/target.ts';
import {
    armPatterns,
    definedFunction,
    typeKey,
    irPlain,
    focusViewType,
    type IRBlock,
    type IRUnit,
    type IRPattern,
    type ValueId,
} from '../typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { boundaryFunctions } from './boundary-functions.ts';
import { nativeCallbacks } from './native-callbacks.ts';
import {
    backingKey,
    dispatchKey,
    lensSumKey,
    lensTupleKey,
    memberKey,
    nativeMember,
    representationKey,
    representationVariantKey,
    thinShapeKey,
} from './representation-key.ts';
import { escapingValues } from '../specialize/callable-escape.ts';
import type { SpecializedProgram } from '../specialize/specialize.ts';
import { mapFloatDisplay } from '../specialize/float-display.ts';
import type {
    CallableMember,
    RepresentationAnalysis,
    RepresentationVariant,
    ValueRepresentation,
} from './infer-representations.ts';
import { layoutIdKey, type Layout } from '../concrete-ir/layouts.ts';
import type { LensRep } from './representations.ts';
import {
    canonicalLensTopology,
    canonicalCallLensTopology,
    canonicalLensPolicies,
    lensSpecializationSelectors,
    specializeLensCall,
} from '../specialize/lens-specialization.ts';
import { nativeDefinition } from '../definition-names.ts';

const NATIVE_FST = nativeDefinition('fst');
const NATIVE_SLICE = nativeDefinition('slice');
const NATIVE_INDEX = nativeDefinition('[]');

/** Independent validation of serialized analysis against semantic IR; never invokes inference. */
export function verifyRepresentations(
    source: SpecializedProgram,
    analysis: RepresentationAnalysis,
    // createHash: (input: string) => string = CH,
): void {
    const fail = (message: string): never => {
        throw new BackendDiagnostic('invalid-representation-analysis', message);
    };
    const same = (a: unknown, b: unknown): boolean => structuralEqual(a, b);
    const requireEqual = (a: unknown, b: unknown, message: string) => {
        if (!same(a, b)) fail(message);
    };
    const escapingBodies = new WeakMap<IRBlock, ReadonlySet<ValueId>>();
    const escapingOf = (body: IRBlock): ReadonlySet<ValueId> => {
        let escaping = escapingBodies.get(body);
        if (!escaping) escapingBodies.set(body, (escaping = escapingValues(body)));
        return escaping;
    };
    function unique<T>(items: readonly T[], id: (v: T) => string, label: string): Map<string, T> {
        if (!Array.isArray(items)) fail(`Missing ${label} table`);
        const map = new Map<string, T>();
        for (const item of items) {
            if (!item || typeof item !== 'object') fail(`Malformed ${label} record`);
            const k = id(item);
            if (typeof k !== 'string' || !k) fail(`Missing ${label} identity`);
            if (map.has(k)) fail(`Duplicate ${label}: ${k}`);
            map.set(k, item);
        }
        return map;
    }
    verifyTypedProgram(source.program);
    if (analysis.schemaVersion !== 1) fail('Unknown representation analysis version');
    const selected = analysis.specializeLenses ?? [];
    const validSelectors = lensSpecializationSelectors(source);
    if (
        !Array.isArray(selected) ||
        selected.some((n) => typeof n !== 'string' || !validSelectors.has(n))
    )
        fail('Invalid lens specialization policy');
    if (
        !Array.isArray(analysis.roots) ||
        !Array.isArray(analysis.entries) ||
        !Array.isArray(analysis.exports)
    )
        fail('Missing analysis roots or entries');
    const repKey = (v: ValueRepresentation): string => {
        if (!v || typeof v !== 'object') return fail('Missing value representation');
        switch (v.kind) {
            case 'data':
            case 'lens':
                break;
            case 'aggregate':
                if (!Array.isArray(v.items)) return fail('Missing aggregate members');
                v.items.forEach(repKey);
                break;
            case 'callable':
                if (typeof v.type !== 'string') return fail('Missing callable type');
                break;
            default:
                return fail('Unknown value representation');
        }
        return representationKey(v);
    };
    const target = targetKey(source.target);
    const schemas = analysis.layoutDefinitions ?? [];
    const layouts = unique(analysis.layouts, (l) => l.id, 'layout');
    const shapes = unique(analysis.shapes, (s) => s.id, 'shape');
    const backings = unique(analysis.backings, (b) => b.id, 'backing');
    const variants = unique(analysis.variants, (v) => v.id, 'variant');
    const units = new Map(source.program.units.map((u) => [u.id, u]));
    const definitions = new Map(
        source.program.units.filter((u) => u.definition).map((u) => [u.definition!, u]),
    );
    const crossing = boundaryFunctions(source, schemas).filter((f) => f.crosses);
    /** The types whose functions a host may make besides. */
    const open = new Set(crossing.map((f) => typeKey(f.type)));
    const imports = new Map(source.program.imports.map((i) => [i.definition, i]));
    // Callable member sets: the analysis lists them; verification derives every
    // escaping member from the verified code and requires the same sets.
    const callableTypes = new Map<string, CallableMember[]>();
    const membersOf = (type: string): CallableMember[] => callableTypes.get(type) ?? [];
    const derived = new Map<string, Set<string>>();
    const derivedMember = (type: SemanticType, member: CallableMember): void => {
        const k = typeKey(type);
        if (!derived.has(k)) derived.set(k, new Set());
        derived.get(k)!.add(memberKey(member));
    };
    const layout = (id: string): Layout => layouts.get(id) ?? fail('Missing or foreign layout');
    const shape = (id: string): LensRep => shapes.get(id) ?? fail('Missing or foreign lens shape');
    /** The shape a lens result must have: scattered when not replaceable and scatterable. */
    const resultKind = (f: SemanticFlow & { tag: 'flow' }): 'thin' | 'sum' =>
        f.replaceable === false &&
        layoutId(f.read) === layoutId(f.write) &&
        scatterVariants(analysis.layoutDefinitions, f.read)
            ? 'sum'
            : 'thin';
    /** The shape of the lens for whichever of `lenses` it turns out to be: scattered if all are. */
    const joinedKind = (
        f: SemanticFlow & { tag: 'flow' },
        lenses: readonly (ValueRepresentation | undefined)[],
    ): 'thin' | 'sum' =>
        lenses.every((v) => v?.kind === 'lens' && shape(v.shape).kind === resultKind(f))
            ? resultKind(f)
            : 'thin';
    const layoutId = (t: SemanticType): string =>
        layoutIdKey(target, t, layoutSchemaKey(schemas, t));
    const typeEqual = (a: SemanticType, b: SemanticType) => {
        if (typeKey(a) !== typeKey(b)) fail('Representation semantic type mismatch');
    };
    const layoutOrder = new Map(analysis.layouts.map((l, i) => [l.id, i]));
    function storageType(t: SemanticType): void {
        if (!t || typeof t !== 'object') return fail('Missing layout semantic type');
        if (t.tag === 'fn') return;
        if (t.tag === 'tuple' && Array.isArray(t.items)) {
            t.items.forEach(storageType);
            return;
        }
        if (t.tag === 'con' && Array.isArray(t.args) && t.args.length === 0 && isScalarType(t.name))
            return;
        // A channel is a handle: what it carries has no storage in it.
        if (t.tag === 'con' && t.name === 'Chan' && t.args.length === 1) return;
        if (t.tag === 'con') {
            const d = schemas.find((d) => d.name === t.name);
            if (d && d.parameters.length === t.args.length) {
                t.args.forEach(storageType);
                return;
            }
        }
        fail('Unsupported concrete data layout');
    }
    for (const l of layouts.values()) {
        storageType(l.type);
        if (l.id !== layoutId(l.type)) fail('Noncanonical or wrong-target layout ID');
        let storage: Layout['storage'],
            dependencies: string[] = [];
        switch (l.type.tag) {
            case 'con': {
                if (!l.type.args.length && isScalarType(l.type.name))
                    storage = scalarTypes[l.type.name].storage;
                else if (l.type.name === 'Chan') storage = handleStorage;
                else {
                    const t = l.type,
                        d = schemas.find((d) => d.name === t.name)!;
                    const substitution = new Map(d.parameters.map((p, i) => [p, t.args[i]!]));
                    storage = 'nominal';
                    dependencies = d.fields.map((f) =>
                        layoutId(mapSemantic(f.type, (p) => substitution.get(p))),
                    );
                    requireEqual(
                        l.indirect,
                        d.fields.map((f) => !!f.indirect),
                        'Nominal indirection contract mismatch',
                    );
                }
                break;
            }
            case 'fn':
                storage = 'callable';
                break;
            case 'tuple':
                storage = l.type.items.length ? 'tuple' : 'unit';
                dependencies = l.type.items.map(layoutId);
                break;
            default:
                return fail('Unresolved or callable data layout');
        }
        requireEqual(
            l.dependencies,
            dependencies,
            'Layout dependencies disagree with semantic tuple fields',
        );
        if (l.storage !== storage) fail('Incorrect storage kind');
        dependencies.forEach((id, i) => {
            layout(id);
            if (!l.indirect?.[i] && layoutOrder.get(id)! >= layoutOrder.get(l.id)!)
                fail('Layout dependencies must precede users');
        });
    }
    for (const b of backings.values()) {
        layout(b.read);
        layout(b.replacement);
        if (b.id !== backingKey(b.read, b.replacement)) fail('Noncanonical backing ID');
        if (b.access !== (b.read === b.replacement ? 'same-layout' : 'separate-slots'))
            fail('Incorrect backing access convention');
    }
    const visiting = new Set<string>(),
        checked = new Set<string>();
    function checkShape(id: string): void {
        if (checked.has(id)) return;
        if (visiting.has(id)) fail('Cyclic lens shape');
        visiting.add(id);
        const s = shape(id),
            read = layout(s.read).type,
            write = layout(s.replacement).type;
        if (s.kind === 'thin') {
            const b = backings.get(s.backing) ?? fail('Missing lens backing');
            if (
                s.id !== thinShapeKey(s.backing) ||
                b.read !== s.read ||
                b.replacement !== s.replacement
            )
                fail('Thin lens backing mismatch');
        } else if (s.kind === 'sum') {
            if (
                s.id !== lensSumKey(s.read) ||
                s.read !== s.replacement ||
                !scatterVariants(analysis.layoutDefinitions, read)
            )
                fail('Noncanonical or unscatterable sum lens shape');
        } else if (s.kind === 'tuple') {
            if (!Array.isArray(s.items)) fail('Missing tuple shape items');
            if (s.id !== lensTupleKey(s.items)) fail('Noncanonical tuple shape ID');
            s.items.forEach(checkShape);
            typeEqual(read, {
                tag: 'tuple',
                items: s.items.map((i) => layout(shape(i).read).type),
            });
            typeEqual(write, {
                tag: 'tuple',
                items: s.items.map((i) => layout(shape(i).replacement).type),
            });
        } else fail('Unknown lens shape');
        visiting.delete(id);
        checked.add(id);
    }
    shapes.forEach((s) => checkShape(s.id));
    const fnFor = (unit: string, id: string) =>
        units.get(unit)?.functions.find((f) => f.id === id) ?? fail('Unknown callable function');
    const canonicalPolicies = canonicalLensPolicies(source, analysis.replaceable);
    const canonicalArgument = (
        v: ValueRepresentation,
        type: string,
        argument: number,
        preserve = false,
    ): ValueRepresentation => {
        if (v.kind !== 'lens') return v;
        const topology = (id: string): ReturnType<typeof canonicalLensTopology> => {
            const r = shape(id);
            if (r.kind === 'sum') return fail('A constructor lens cannot be a call argument');
            return r.kind === 'thin'
                ? { kind: 'thin' }
                : { kind: 'tuple', items: r.items.map(topology) };
        };
        const s = shape(v.shape),
            read = layout(s.read).type,
            write = layout(s.replacement).type;
        const build = (
            t: ReturnType<typeof canonicalLensTopology>,
            r: SemanticType,
            w: SemanticType,
        ): string =>
            t.kind === 'thin'
                ? thinShapeKey(backingKey(layoutId(r), layoutId(w)))
                : lensTupleKey(
                      t.items.map((child, n) =>
                          build(
                              child,
                              (r as Extract<SemanticType, { tag: 'tuple' }>).items[n]!,
                              (w as Extract<SemanticType, { tag: 'tuple' }>).items[n]!,
                          ),
                      ),
                  );
        const result: ValueRepresentation = {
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
        shape(result.shape);
        return result;
    };
    const containsCallable = (t: SemanticType): boolean =>
        t.tag === 'fn' || (t.tag === 'tuple' && t.items.some(containsCallable));
    const captureFlow = (c: IRFunction['captures'][number]): SemanticFlow =>
        c.lens ? { tag: 'flow', read: c.type, write: c.lens.write } : irPlain(c.type);
    function fitMember(m: CallableMember, t: SemanticType): void {
        if (!m || typeof m !== 'object' || t.tag !== 'fn') return fail('Invalid callable member');
        if (m.kind === 'native') {
            if (!imports.has(m.definition)) fail('Unknown native callable');
            return;
        }
        if (m.kind !== 'closure' || !Array.isArray(m.captures))
            return fail('Invalid callable member');
        const fn = fnFor(m.unit, m.function);
        typeEqual(fn.type, t);
        if (fn.captures.length !== m.captures.length) fail('Callable capture arity mismatch');
        fn.captures.forEach((c, i) => fit(m.captures[i]!, captureFlow(c)));
    }
    function fit(v: ValueRepresentation, t: SemanticFlow): void {
        if (!v || typeof v !== 'object') return fail('Missing value representation');
        if (t.tag === 'flow') {
            if (v.kind !== 'lens') return fail('Lens contract has a non-lens representation');
            const s = shape(v.shape);
            typeEqual(layout(s.read).type, t.read);
            typeEqual(layout(s.replacement).type, t.write);
            return;
        }
        if (v.kind === 'aggregate') {
            if (
                t.value.tag !== 'tuple' ||
                !Array.isArray(v.items) ||
                v.items.length !== t.value.items.length
            )
                return fail('Aggregate semantic shape mismatch');
            if (!containsCallable(t.value)) return fail('Noncanonical data aggregate');
            const types = t.value.items;
            v.items.forEach((child, i) => fit(child, irPlain(types[i]!)));
            return;
        }
        if (v.kind === 'data') {
            if (containsCallable(t.value))
                return fail('Noncanonical callable value representation');
            typeEqual(layout(v.layout).type, t.value);
            return;
        }
        if (v.kind === 'callable') {
            if (t.value.tag !== 'fn' || v.type !== typeKey(t.value))
                fail('Callable value type mismatch');
            return;
        }
        fail('Unknown or mismatched value representation');
    }
    function topology(a: LensRep, b: LensRep): void {
        if (a.kind !== b.kind) fail('Lens topology changed');
        if (a.kind === 'tuple' && b.kind === 'tuple') {
            if (a.items.length !== b.items.length) fail('Lens tuple topology arity changed');
            a.items.forEach((id, i) => topology(shape(id), shape(b.items[i]!)));
        }
    }
    const lens = (v: ValueRepresentation): LensRep =>
        v.kind === 'lens' ? shape(v.shape) : fail('Expected lens annotation');
    /** The shape of one lens from `read` to `write`, which inference must have published. */
    const thinShape = (read: SemanticType, write: SemanticType): LensRep =>
        shapes.get(thinShapeKey(backingKey(layoutId(read), layoutId(write)))) ??
        fail('Missing focus view shape');
    function projectedShape(s: LensRep, path: number[]): LensRep {
        // A projected thin location remains thin, even though its endpoints change.
        for (const index of path)
            if (s.kind === 'tuple') s = shape(s.items[index] ?? fail('Invalid lens projection'));
        return s;
    }
    type State = {
        values: Map<string, ValueRepresentation>;
        lenses: Map<string, LensRep>;
        known: Map<string, CallableMember>;
        knownPlaces: Map<string, CallableMember>;
    };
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
    const get = (s: State, id: string): ValueRepresentation =>
        s.values.get(id) ?? fail('Missing operand annotation');
    function checkConstructor(name: string, instance: Instance): void {
        const t = instance.type;
        if (t.tag !== 'fn' || t.result.tag !== 'plain' || t.result.value.tag !== 'con')
            return fail('Constructor lacks nominal result');
        const result = t.result.value,
            d = schemas.find((d) => d.name === result.name);
        if (!d) return fail('Constructor lacks a storage schema');
        const substitution = new Map(d.parameters.map((p, i) => [p, result.args[i]!]));
        const args = t.args.map((a) =>
            a.tag === 'plain' ? a.value : fail('Constructor field is a lens'),
        );
        if (d.kind === 'record') {
            if (d.fields.length !== args.length) fail('Record constructor/storage arity mismatch');
            d.fields.forEach((f, i) =>
                typeEqual(
                    mapSemantic(f.type, (p) => substitution.get(p)),
                    args[i]!,
                ),
            );
        } else {
            const field = d.fields.find((f) => f.name === name);
            if (!field) return fail('Constructor tag is absent from union storage');
            const payload: SemanticType =
                args.length === 1 ? args[0]! : { tag: 'tuple', items: args };
            typeEqual(
                mapSemantic(field.type, (p) => substitution.get(p)),
                payload,
            );
        }
    }
    function bind(p: IRPattern, _v: ValueRepresentation, _s: State): void {
        if (p.kind === 'constructor') checkConstructor(p.name, p.instance);
        if (p.kind === 'tuple' || p.kind === 'constructor') p.items.forEach((c) => bind(c, _v, _s));
    }
    const edges = new Map<string, Set<string>>();
    function verifyBody(
        unit: IRUnit,
        body: IRBlock,
        record: Pick<RepresentationVariant, 'values' | 'calls'>,
        state: State,
        owner: string,
    ): ValueRepresentation | undefined {
        const escaping = escapingOf(body);
        const annotations = unique(record.values, (v) => v.value, 'value annotation');
        const calls = unique(record.calls, (c) => c.value, 'call annotation');
        const usedValues = new Set<string>(),
            usedCalls = new Set<string>();
        edges.set(owner, new Set());
        /** A native calls what it is given as an indirect call without arguments does. */
        const verifyCallback = (call: RepresentationVariant['calls'][number], type: string) => {
            const targets = membersOf(type).map((member, n) => {
                if (member.kind === 'native') return member.definition;
                const target =
                    variants.get(call.targets?.[n] ?? '') ??
                    fail('Native callback references an absent variant');
                if (target.unit !== member.unit || target.function !== member.function)
                    fail('Native callback selects the wrong callable body');
                requireEqual(target.captures, member.captures, 'Native callback captures changed');
                requireEqual(target.arguments, [], 'Native callback takes arguments');
                requireEqual(target.result, call.result, 'Native callback result changed');
                edges.get(owner)!.add(target.id);
                return target.id;
            });
            requireEqual(
                call,
                {
                    value: call.value,
                    target: dispatchKey(targets),
                    targets,
                    result: call.result,
                    arguments: [],
                    callback: type,
                },
                'Native callback contract changed',
            );
        };
        function block(b: IRBlock, s: State): ValueRepresentation | undefined {
            for (const i of b.instructions) {
                if (i.op === 'bind') {
                    bind(i.pattern, get(s, i.value), s);
                    const member = s.known.get(i.value);
                    if (i.pattern.kind === 'bind' && member)
                        s.knownPlaces.set(i.pattern.slot.place, member);
                    else s.knownPlaces.clear();
                    continue;
                }
                if (i.op === 'borrow') {
                    const loan = unit.loans.find((l) => l.id === i.loan)!;
                    if (loan.owners) s.lenses.set(loan.place, lens(get(s, i.lens)));
                    continue;
                }
                if (i.op === 'trap') {
                    if (annotations.has(i.out.id)) fail('A trap output has a storage annotation');
                    s.knownPlaces.clear();
                    continue;
                }
                const annotation =
                    annotations.get(i.out.id) ?? fail('Missing temporary annotation');
                if (Object.keys(annotation).some((k) => !['value', 'representation'].includes(k)))
                    fail('Unexpected storage annotation');
                usedValues.add(i.out.id);
                const v = annotation.representation;
                repKey(v);
                fit(v, i.out.type);
                switch (i.op) {
                    case 'construct':
                        checkConstructor(i.name, i.instance);
                        break;
                    case 'throw':
                        s.knownPlaces.clear();
                        break;
                    case 'try': {
                        s.knownPlaces.clear();
                        const body = block(i.body, clone(s));
                        const caught =
                            annotations.get(i.caught.id) ?? fail('Missing temporary annotation');
                        usedValues.add(i.caught.id);
                        fit(caught.representation, i.caught.type);
                        const handling = clone(s);
                        handling.values.set(i.caught.id, caught.representation);
                        const handled = block(i.handler, handling);
                        if (!i.body.diverges)
                            requireEqual(v, body, '`try` result representation mismatch');
                        if (!i.handler.diverges)
                            requireEqual(v, handled, '`try` result representation mismatch');
                        break;
                    }
                    case 'copy-read':
                    case 'borrow-read':
                    case 'scalar-read':
                    case 'constant':
                    case 'string':
                    case 'tuple':
                    case 'swap':
                        break;
                    case 'move': {
                        const member = !i.slot.path.length && s.knownPlaces.get(i.slot.place);
                        if (member) s.known.set(i.out.id, member);
                        s.knownPlaces.delete(i.slot.place);
                        break;
                    }
                    case 'acquire': {
                        s.knownPlaces.delete(i.slot.place);
                        const base = s.lenses.get(i.slot.place);
                        if (base) {
                            const projected = projectedShape(base, positions(i.slot.path));
                            // A scattered lens's place can be acquired as an empty or refilled thin slot.
                            if (!(projected.kind === 'sum' && lens(v).kind === 'thin'))
                                topology(projected, lens(v));
                        } else if (lens(v).kind !== 'thin')
                            fail('Owned local must expose a thin lens');
                        break;
                    }
                    case 'aslens':
                        s.knownPlaces.clear();
                        if (lens(v).kind !== 'thin') fail('Temporary lens must have owned storage');
                        block(i.cleanup, clone(s));
                        break;
                    case 'give':
                        if (lens(v).kind !== 'thin') fail('A moved lens must be one lens');
                        break;
                    case 'lens-construct':
                        s.knownPlaces.clear();
                        if (i.out.type.tag !== 'flow' || lens(v).kind !== resultKind(i.out.type))
                            fail(
                                'Constructor lens must have its canonical scattered or thin shape',
                            );
                        i.items.forEach((id) => lens(get(s, id)));
                        break;
                    case 'lens-tuple': {
                        const r = lens(v);
                        if (r.kind !== 'tuple') return fail('Lens tuple lost its topology');
                        requireEqual(
                            r.items,
                            i.items.map((id) => lens(get(s, id)).id),
                            'Lens tuple children changed',
                        );
                        break;
                    }
                    case 'loop': {
                        s.knownPlaces.clear();
                        const pass = clone(s);
                        if (i.each) {
                            // `List` holds itself and a table is not a union, so no lens on one
                            // is scattered.
                            if (lens(get(s, eachSource(i.each))).kind !== 'thin')
                                fail('A loop must go over its source through one lens');
                            const take = i.each.kind === 'table' && i.each.take;
                            for (const element of eachElements(i.each)) {
                                const given =
                                    annotations.get(element.id) ??
                                    fail('Missing temporary annotation');
                                usedValues.add(element.id);
                                fit(given.representation, element.type);
                                if (!take && lens(given.representation).kind !== 'thin')
                                    fail('A loop must lend each element as one lens');
                                pass.values.set(element.id, given.representation);
                            }
                        }
                        block(i.body, pass);
                        break;
                    }
                    case 'scope': {
                        s.knownPlaces.clear();
                        const nested = clone(s);
                        const result = block(i.body, nested);
                        if (!i.body.diverges)
                            requireEqual(v, result, 'Scope result representation mismatch');
                        const member = nested.known.get(i.body.result);
                        if (member) s.known.set(i.out.id, member);
                        break;
                    }
                    case 'case':
                    case 'case-focus': {
                        s.knownPlaces.clear();
                        const results = i.cases.map((arm) => {
                            if (!('place' in arm)) {
                                for (const p of armPatterns(arm.pattern))
                                    bind(p, get(s, i.value), s);
                                return block(arm.body, clone(s));
                            }
                            const state = clone(s);
                            state.lenses.set(
                                arm.place,
                                thinShape(focusViewType(arm.pattern), focusViewType(arm.written)),
                            );
                            return block(arm.body, state);
                        });
                        if (i.out.type.tag === 'flow') {
                            const kind = joinedKind(
                                i.out.type,
                                results.filter((_, n) => !i.cases[n]!.body.diverges),
                            );
                            if (lens(v).kind !== kind)
                                fail(
                                    `Selected-branch adapter must expose a ${kind === 'thin' ? 'thin' : 'scattered'} focus`,
                                );
                        } else
                            results.forEach((r, n) => {
                                if (!i.cases[n]!.body.diverges)
                                    requireEqual(v, r, 'Branch needs a representation adapter');
                            });
                        break;
                    }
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
                            const target = definitions.get(i.instance.definition),
                                entry = target?.entry.instructions[0];
                            if (target) {
                                if (entry?.op !== 'closure' || entry.captures.length)
                                    return fail('Reusable definition lacks a closed entry');
                                member = {
                                    kind: 'closure',
                                    unit: target.id,
                                    function: entry.function,
                                    captures: [],
                                };
                            } else member = nativeMember(i.instance);
                        }
                        fitMember(member, i.out.type.value);
                        s.known.set(i.out.id, member);
                        if (escaping.has(i.out.id)) derivedMember(i.out.type.value, member);
                        break;
                    }
                    case 'native':
                    case 'call': {
                        s.knownPlaces.clear();
                        const call = calls.get(i.out.id) ?? fail('Missing call annotation');
                        if (
                            Object.keys(call).some(
                                (k) =>
                                    ![
                                        'value',
                                        'target',
                                        'targets',
                                        'arguments',
                                        'result',
                                        'callee',
                                    ].includes(k),
                            )
                        )
                            fail('Unexpected call annotation');
                        usedCalls.add(i.out.id);
                        const calleeValue =
                                i.op === 'native'
                                    ? { kind: 'callable' as const, type: typeKey(i.instance.type) }
                                    : get(s, i.callee),
                            incoming = i.args.map((id) => get(s, id));
                        if (calleeValue.kind !== 'callable')
                            return fail('Call operand is not callable');
                        const members = membersOf(calleeValue.type);
                        const known =
                            (i.op === 'native'
                                ? nativeMember(i.instance)
                                : s.known.get(i.callee)) ??
                            (members.length === 1 &&
                            members[0]!.kind === 'native' &&
                            !analysis.replaceable &&
                            !open.has(calleeValue.type)
                                ? members[0]
                                : undefined);
                        requireEqual(
                            call.callee && memberKey(call.callee),
                            known && memberKey(known),
                            'Call callee provenance changed',
                        );
                        const args =
                            known?.kind === 'native'
                                ? incoming
                                : incoming.map((a, n) =>
                                      canonicalArgument(
                                          a,
                                          calleeValue.type,
                                          n,
                                          specializeLensCall(source, selected, known),
                                      ),
                                  );
                        requireEqual(call.arguments, args, 'Call argument representations changed');
                        for (const { id, type } of nativeCallbacks(i.out.id, known, args)) {
                            const called = calls.get(id);
                            if (!called && !callableTypes.has(type)) continue;
                            verifyCallback(called ?? fail('Missing native callback'), type);
                            usedCalls.add(id);
                        }
                        requireEqual(call.result, v, 'Call result annotation mismatch');
                        const options = known ? [known] : members,
                            targets = known ? [call.target] : call.targets;
                        if (!targets || targets.length !== options.length)
                            return fail('Dynamic call target coverage mismatch');
                        if (known) {
                            if (call.targets !== undefined) fail('Static call has dynamic targets');
                        } else
                            requireEqual(
                                call.target,
                                dispatchKey(targets),
                                'Dynamic call identity mismatch',
                            );
                        const results = options.map((option, n): ValueRepresentation => {
                            if (option.kind === 'native') {
                                if (targets[n] !== option.definition)
                                    fail('Wrong native call target');
                                if (
                                    v.kind === 'lens' &&
                                    (option.definition === NATIVE_INDEX ||
                                        option.definition === NATIVE_SLICE)
                                ) {
                                    if (i.out.type.tag !== 'flow')
                                        return fail('Native lens result type mismatch');
                                    return {
                                        kind: 'lens',
                                        shape: thinShapeKey(
                                            backingKey(
                                                layoutId(i.out.type.read),
                                                layoutId(i.out.type.write),
                                            ),
                                        ),
                                    };
                                }
                                if (v.kind === 'lens') {
                                    if (option.definition !== NATIVE_FST || !args[0])
                                        return fail('Missing native returned-lens contract');
                                    const r = projectedShape(lens(args[0]), [0]);
                                    // Re-derive the projected shape with the call's semantic endpoints.
                                    const retype = (
                                        r: LensRep,
                                        read: SemanticType,
                                        write: SemanticType,
                                    ): string => {
                                        if (r.kind === 'thin')
                                            return thinShapeKey(
                                                backingKey(layoutId(read), layoutId(write)),
                                            );
                                        if (r.kind === 'sum')
                                            return fail('A constructor lens has no projection');
                                        if (read.tag !== 'tuple' || write.tag !== 'tuple')
                                            return fail('Invalid native fst topology');
                                        return lensTupleKey(
                                            r.items.map((id, j) =>
                                                retype(shape(id), read.items[j]!, write.items[j]!),
                                            ),
                                        );
                                    };
                                    if (i.out.type.tag !== 'flow')
                                        return fail('Native lens result type mismatch');
                                    return {
                                        kind: 'lens',
                                        shape: retype(r, i.out.type.read, i.out.type.write),
                                    };
                                }
                                return v;
                            }
                            const target =
                                variants.get(targets[n]!) ??
                                fail('Call references an absent variant');
                            if (target.unit !== option.unit || target.function !== option.function)
                                fail('Call selects the wrong callable body');
                            requireEqual(
                                target.captures,
                                option.captures,
                                'Call capture contract changed',
                            );
                            requireEqual(
                                target.arguments,
                                args,
                                'Call variant argument contract changed',
                            );
                            edges.get(owner)!.add(target.id);
                            return target.result;
                        });
                        if (
                            i.out.type.tag === 'flow' &&
                            (!results.length || results.some((r) => !same(r, results[0])))
                        ) {
                            const kind = joinedKind(i.out.type, results);
                            if (lens(v).kind !== kind)
                                fail(
                                    `Dynamic lens adapter must expose a ${kind === 'thin' ? 'thin' : 'scattered'} focus`,
                                );
                        } else
                            results.forEach((r) =>
                                requireEqual(v, r, 'Call result representation changed'),
                            );
                        break;
                    }
                }
                s.values.set(i.out.id, v);
            }
            return b.diverges ? undefined : get(s, b.result);
        }
        const result = block(body, state);
        if (usedValues.size !== annotations.size || usedCalls.size !== calls.size)
            fail('Extra value or call annotations');
        return result;
    }
    if (!Array.isArray(analysis.callables)) fail('Missing callable member sets');
    requireEqual(
        analysis.callables.map((c) => c.type),
        [...new Set(analysis.callables.map((c) => c.type))].sort(),
        'Noncanonical callable member sets',
    );
    for (const c of analysis.callables) {
        if (c.signature?.tag !== 'fn' || typeKey(c.signature) !== c.type)
            fail('Callable member set signature mismatch');
        if (!Array.isArray(c.members)) fail('Missing callable members');
        const keys = c.members.map(memberKey);
        requireEqual(keys, [...new Set(keys)].sort(), 'Noncanonical callable members');
        c.members.forEach((m) => fitMember(m, c.signature));
        callableTypes.set(c.type, c.members);
    }
    for (const v of variants.values()) {
        if (!Array.isArray(v.arguments) || !Array.isArray(v.captures))
            fail('Missing variant arguments or captures');
        const unit = units.get(v.unit) ?? fail('Unknown variant unit'),
            fn = fnFor(v.unit, v.function);
        v.captures.forEach(repKey);
        v.arguments.forEach(repKey);
        const expectedKey = representationVariantKey(
            target,
            unit.id,
            fn.id,
            v.captures,
            v.arguments,
        );
        if (v.key !== expectedKey || v.id !== `rep_${stableHash(v.key)}`)
            fail('Noncanonical variant key or name');
        if (v.arguments.length !== fn.type.args.length || v.captures.length !== fn.captures.length)
            fail('Variant parameter/capture arity mismatch');
        const state = fresh();
        v.arguments.forEach((a, i) => {
            fit(a, fn.type.args[i]!);
            const p = fn.parameters[i]!;
            if (p.lensPlace) state.lenses.set(p.lensPlace, lens(a));
            else bind(p.pattern, a, state);
        });
        v.captures.forEach((c, i) => {
            const capture = fn.captures[i]!;
            fit(c, captureFlow(capture));
            if (capture.lens) state.lenses.set(capture.place, lens(c));
        });
        fit(v.result, fn.type.result);
        const returned = verifyBody(unit, fn.body, v, state, v.id);
        if (!fn.body.diverges)
            requireEqual(v.result, returned, 'Variant result differs from its body');
    }
    requireEqual(
        analysis.roots.map((r) => r.unit),
        source.roots,
        'Root coverage mismatch',
    );
    if (analysis.entries.length !== analysis.roots.length) fail('Entry coverage mismatch');
    analysis.roots.forEach((root, i) => {
        const entry = analysis.entries[i]!,
            unit = units.get(root.unit) ?? fail('Unknown analysis root');
        if (entry.unit !== root.unit) fail('Entry root mismatch');
        const exported = analysis.exports.filter((e) => e.entry === i);
        fit(root.result, irPlain(unit.signature.type));
        const rootState = fresh();
        if (!unit.entry.diverges)
            requireEqual(
                root.result,
                verifyBody(unit, unit.entry, entry, rootState, `entry:${i}`),
                'Root result differs from its entry',
            );
        else verifyBody(unit, unit.entry, entry, rootState, `entry:${i}`);
        if (!unit.entry.diverges && root.result.kind === 'callable') {
            const member = rootState.known.get(unit.entry.result);
            if (member?.kind === 'native') fail('Native entry roots require a host contract');
            if (member?.kind !== 'closure')
                return fail('Dynamic callable entry roots require a host adapter');
            if (exported.length !== 1)
                fail('Callable root requires one incoming representation contract');
            const e = exported[0]!,
                v = variants.get(e.variant) ?? fail('Missing exported variant');
            if (v.unit !== member.unit || v.function !== member.function)
                fail('Exported callable provenance mismatch');
            requireEqual(v.captures, member.captures, 'Exported capture contract mismatch');
            requireEqual(v.arguments, e.arguments, 'Exported argument contract mismatch');
            requireEqual(v.result, e.result, 'Exported result contract mismatch');
        } else if (exported.length) fail('Expression root has an invocation contract');
        if (exported[0]) edges.get(`entry:${i}`)!.add(exported[0].variant);
    });
    if (
        analysis.exports.some(
            (e) => !Number.isInteger(e.entry) || e.entry < 0 || e.entry >= analysis.roots.length,
        )
    )
        fail('Unknown export entry');
    // Every listed member is reachable from verified code through an escaping value,
    // and every escaping value's code is listed for its type.
    requireEqual(
        [...derived.keys()].sort().map((k) => [k, [...derived.get(k)!].sort()]),
        analysis.callables
            .filter((c) => c.members.length)
            .map((c) => [c.type, c.members.map(memberKey)]),
        'Callable member sets changed',
    );
    // The host calls functions of each type that crosses, whether or not the program does.
    requireEqual(
        analysis.boundary?.map((c) => c.type) ?? [],
        crossing.map((f) => typeKey(f.type)),
        'Boundary call coverage mismatch',
    );
    edges.set('boundary', new Set());
    analysis.boundary?.forEach((call, i) => {
        const { type } = crossing[i]!;
        const members = membersOf(call.type);
        if (call.arguments.length !== type.args.length) fail('Boundary call arity mismatch');
        call.arguments.forEach((a, n) => {
            fit(a, type.args[n]!);
            requireEqual(
                a,
                canonicalArgument(a, call.type, n, false),
                'Boundary call lens changed',
            );
        });
        fit(call.result, type.result);
        if (call.targets.length !== members.length) fail('Boundary call target coverage mismatch');
        requireEqual(call.target, dispatchKey(call.targets), 'Boundary call identity mismatch');
        members.forEach((member, n) => {
            const id = call.targets[n]!;
            if (member.kind === 'native') {
                if (id !== member.definition) fail('Boundary call selects the wrong native');
                return;
            }
            const target = variants.get(id) ?? fail('Boundary call references an absent variant');
            if (target.unit !== member.unit || target.function !== member.function)
                fail('Boundary call selects the wrong callable body');
            requireEqual(target.captures, member.captures, 'Boundary call captures changed');
            requireEqual(target.arguments, call.arguments, 'Boundary call arguments changed');
            requireEqual(target.result, call.result, 'Boundary call result changed');
            edges.get('boundary')!.add(id);
        });
    });
    // Nor does the program call the functions that show a Float.
    const shown = analysis.floatDisplay ?? {};
    requireEqual(
        mapFloatDisplay(shown, (id) => {
            const variant = variants.get(id) ?? fail('Float display references an absent variant');
            const unit = units.get(variant.unit)!;
            if (definedFunction(unit)?.id !== variant.function)
                fail('Float display selects the wrong callable body');
            return unit.id;
        }),
        source.floatDisplay ?? {},
        'Float display coverage mismatch',
    );
    edges.set('float-display', new Set(Object.values(shown)));
    const reached = new Set<string>();
    const visit = (id: string): void => {
        if (reached.has(id)) return;
        reached.add(id);
        edges.get(id)?.forEach(visit);
    };
    analysis.entries.forEach((_, i) => visit(`entry:${i}`));
    visit('boundary');
    visit('float-display');
    for (const id of variants.keys()) if (!reached.has(id)) fail('Unreachable function variant');
}
