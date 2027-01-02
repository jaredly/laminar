import { checkDisplayShape, displayKey, displaysFloat } from '../display-shape.ts';
import { layoutReportingDescriptor, reportingDescriptors } from '../reporting.ts';
import { mapFloatDisplay } from '../specialize/float-display.ts';
import { forwardingErrorRoutes } from '../optimized-ir/errors.ts';
import { structuralEqual } from '../structural-equal.ts';
import { erasedCases } from '../lowering/erase-unions.ts';
import { focusShape } from '../optimized-ir/focus.ts';
import { handleStorage, isScalarStorage, isScalarType, scalarTypes } from '../scalars.ts';
import { layoutDefinitionsKey, relevantDefinitions } from './layout-definitions.ts';
import { mapSemantic } from '../typed-ir/typed-ir.ts';
import { BackendDiagnostic, targetKey } from '../backend/target.ts';
import {
    abiKey,
    callableKey,
    codeKey,
    concreteName,
    contractKey,
    disposeKey,
    entryKey,
    graphKeyOf,
    memberGroupKey,
    physicalLayoutKey,
    sumLensFields,
    typeGroupKey,
    wrapperKey,
} from './concrete-layouts.ts';
import {
    backingKey,
    memberKey,
    nativeMember,
    representationKey,
    thinShapeKey,
} from '../representations/representation-key.ts';
import { verifyRepresentations } from '../representations/verify-representations.ts';
import { irCon, nestedBlocks, typeKey, type IRBlock } from '../typed-ir/typed-ir.ts';
import {
    borrowedArguments,
    borrowedParameters,
    lentArguments,
    releasingCalls,
    scalarCopyType,
} from '../typed-ir/place-semantics.ts';
import { errorTypes } from '../lowering/error-types.ts';
import type { SemanticType } from '../frontend/elaborated.ts';
import type {
    CallableMember,
    ValueRepresentation,
    RepresentationVariant,
} from '../representations/infer-representations.ts';
import { concreteBlocks } from './concrete-ir.ts';
import type {
    ConcreteProgram,
    ConcreteLayout,
    ConcreteField,
    ConcreteBlock,
    CallableLayout,
    ConcreteWrapper,
    ConcreteInstruction,
    LayoutOrigin,
    PublishedFunction,
} from './concrete-ir.ts';
import { publishedCall } from './published-calls.ts';
import { boundaryFunctions } from '../representations/boundary-functions.ts';
import { nativeDefinition } from '../definition-names.ts';

const NATIVE_FST = nativeDefinition('fst');
const NATIVE_SLICE = nativeDefinition('slice');
const NATIVE_INDEX = nativeDefinition('[]');
const NATIVE_APPEND = nativeDefinition('stringBuilderAppend');

/** Verify detached concrete records, their ABI references, and their correspondence to verified IR. */
export function verifyConcreteProgram(p: ConcreteProgram): void {
    const fail = (message: string): never => {
        throw new BackendDiagnostic('invalid-concrete-ir', message);
    };
    const eq = (a: unknown, b: unknown, message: string) => {
        if (!structuralEqual(a, b)) fail(message);
    };
    const unique = <T>(xs: readonly T[], id: (x: T) => string, label: string): Map<string, T> => {
        if (!Array.isArray(xs)) return fail(`Missing ${label} table`);
        const out = new Map<string, T>();
        for (const x of xs) {
            if (!x || typeof x !== 'object') return fail(`Malformed ${label}`);
            const k = id(x);
            if (typeof k !== 'string' || out.has(k)) fail(`Invalid or duplicate ${label}`);
            out.set(k, x);
        }
        return out;
    };
    if (p.schemaVersion !== 1) fail('Unknown concrete IR version');
    verifyRepresentations(p.semantic, p.analysis);
    if (!p.semantic.program.borrowsShared) fail('Shared arguments are not borrowed yet');
    const target = targetKey(p.target);
    if (target !== targetKey(p.semantic.target))
        fail('Concrete target differs from semantic target');
    const nominalSchemas = p.analysis.layoutDefinitions ?? [];
    const ls = unique(p.layouts, (l) => l.id, 'layout'),
        abis = unique(p.abis, (a) => a.id, 'ABI'),
        ws = unique(p.wrappers, (w) => w.id, 'wrapper'),
        cs = unique(p.callables, (c) => c.id, 'callable'),
        code = unique(p.code, (c) => c.id, 'code');
    const layout = (id: string): ConcreteLayout => ls.get(id) ?? fail('Absent concrete layout');
    const abi = (id: string) => abis.get(id) ?? fail('Absent concrete ABI');
    const wrapper = (id: string) => ws.get(id) ?? fail('Absent concrete wrapper');
    const lid = (origin: LayoutOrigin) =>
        concreteName('layout', physicalLayoutKey(target, origin, nominalSchemas));
    const aid = (args: string[], result: string, error?: string, borrowed: number[] = []) =>
        concreteName('abi', abiKey(target, args, result, error, borrowed));
    const concreteFields = (id: string, kind: ConcreteLayout['kind'], fields: ConcreteField[]) => {
        const l = layout(id);
        if (l.kind !== kind) fail('Incorrect concrete storage kind');
        eq(l.fields, fields, 'Incorrect concrete storage fields');
    };
    for (const l of ls.values()) {
        if (!l.origin || l.origin.kind === 'synthetic') fail('Physical layout without an origin');
        // The origin is the fact. Rebuilding its key also checks the target and the data type's
        // identity, since both are part of the key.
        let key: string;
        try {
            key = physicalLayoutKey(target, l.origin, nominalSchemas);
        } catch {
            return fail('Malformed physical layout origin');
        }
        if (l.key !== key || l.id !== concreteName('layout', key))
            fail('Physical layout key does not match its origin');
        if (
            !isScalarStorage(l.kind) &&
            !['unit', 'record', 'union', 'vector', 'map', 'set', 'string_builder'].includes(l.kind)
        )
            fail('Unknown concrete storage kind');
        unique(l.fields, (f) => f.name, 'layout field');
        for (const f of l.fields) {
            if (f.kind === 'value') layout(f.layout);
            else if (f.kind === 'pointer') {
                if (f.layout) layout(f.layout);
            } else if (f.kind === 'code') abi(f.abi);
            else if (f.kind === 'tag') {
                if (layout(f.layout).kind !== 'union') fail('Tag of a non-union layout');
            } else fail('Unknown concrete field kind');
        }
    }
    const active = new Set<string>(),
        done = new Set<string>(),
        order = new Map(p.layouts.map((l, i) => [l.id, i]));
    const visit = (id: string): void => {
        if (active.has(id)) fail('Infinitely sized by-value layout');
        if (done.has(id)) return;
        active.add(id);
        for (const f of layout(id).fields)
            if (f.kind === 'value') {
                visit(f.layout);
                if (order.get(f.layout)! >= order.get(id)!)
                    fail('By-value layout dependency order');
            }
        active.delete(id);
        done.add(id);
    };
    ls.forEach((l) => visit(l.id));
    for (const a of abis.values()) {
        if (a.environment !== 'opaque-pointer') fail('Unresolved environment ABI');
        a.arguments.forEach(layout);
        layout(a.result);
        if (a.error) layout(a.error);
        if (a.borrowed && (!a.borrowed.length || a.borrowed.some((n) => !(n in a.arguments))))
            fail('A call ABI borrows an argument it does not have');
        const key = abiKey(target, a.arguments, a.result, a.error, a.borrowed);
        if (a.key !== key || a.id !== concreteName('abi', key)) fail('Noncanonical call ABI');
    }
    const unitType: SemanticType = { tag: 'tuple', items: [] };
    const seenData = new Set<string>();
    function data(t: SemanticType): string {
        if (t.tag === 'fn') return typeRecord(typeKey(t)).layout;
        const containsCallable = (t: SemanticType): boolean =>
            t.tag === 'fn' || (t.tag === 'tuple' && t.items.some(containsCallable));
        if (t.tag === 'tuple' && containsCallable(t)) {
            const items = t.items.map(data),
                id = lid({ kind: 'aggregate', items });
            concreteFields(
                id,
                'record',
                items.map((layout, i) => ({ name: `item${i}`, kind: 'value', layout })),
            );
            return id;
        }
        const id = lid({ kind: 'data', type: t });
        if (seenData.has(id)) return id;
        seenData.add(id);
        if (t.tag === 'tuple')
            concreteFields(
                id,
                t.items.length ? 'record' : 'unit',
                t.items.map((x, i) => ({
                    name: `item${i}`,
                    kind: 'value',
                    layout: data(x),
                })),
            );
        else if (t.tag === 'con' && !t.args.length && isScalarType(t.name))
            concreteFields(id, scalarTypes[t.name].storage, []);
        else if (t.tag === 'con' && t.name === 'Chan') concreteFields(id, handleStorage, []);
        else if (t.tag === 'con') {
            const d = nominalSchemas.find((d) => d.name === t.name);
            if (!d || d.parameters.length !== t.args.length)
                return fail('Missing physical nominal layout schema');
            const substitution = new Map(d.parameters.map((p, i) => [p, t.args[i]!]));
            concreteFields(
                id,
                d.kind,
                d.fields.map((f) => ({
                    name: f.name,
                    kind: f.indirect ? 'pointer' : 'value',
                    layout: data(mapSemantic(f.type, (p) => substitution.get(p))),
                })),
            );
        } else return fail('Unsolved or unsupported physical data layout');
        return id;
    }
    const unitLayout = data(unitType),
        shapes = new Map(p.analysis.shapes.map((s) => [s.id, s])),
        semanticLayouts = new Map(p.analysis.layouts.map((l) => [l.id, l]));
    // Callable records: one per callable type and one per member and type, keyed exactly as
    // concrete lowering groups them.
    const groupKeyOf = (c: CallableLayout): string =>
        c.descriptor.kind === 'callable'
            ? typeGroupKey(c.type)
            : memberGroupKey(c.type, c.descriptor as CallableMember);
    const callableByGroup = unique(p.callables, groupKeyOf, 'callable descriptor');
    const typeRecord = (type: string): CallableLayout =>
        callableByGroup.get(typeGroupKey(type)) ?? fail('Missing concrete callable descriptor');
    const memberRecord = (m: CallableMember, type: string): CallableLayout =>
        callableByGroup.get(memberGroupKey(type, m)) ?? fail('Missing concrete callable member');
    const memberSets = new Map(p.analysis.callables.map((c) => [c.type, c.members]));
    const membersOf = (type: string): CallableMember[] => memberSets.get(type) ?? [];
    const fnTypeKey = (m: { unit: string; function: string }): string =>
        typeKey(
            p.semantic.program.units
                .find((u) => u.id === m.unit)!
                .functions.find((f) => f.id === m.function)!.type,
        );
    const seenShapes = new Set<string>();
    function storage(v: ValueRepresentation): string {
        if (v.kind === 'aggregate') {
            const items = v.items.map(storage);
            const id = lid({ kind: 'aggregate', items });
            concreteFields(
                id,
                'record',
                items.map((id, i) => ({ name: `item${i}`, kind: 'value', layout: id })),
            );
            return id;
        }
        if (v.kind === 'data') return data(semanticLayouts.get(v.layout)!.type);
        if (v.kind === 'callable') return typeRecord(v.type).layout;
        const id = lid({ kind: 'lens', shape: v.shape });
        if (seenShapes.has(v.shape)) return id;
        seenShapes.add(v.shape);
        const s = shapes.get(v.shape) ?? fail('Absent logical lens shape');
        const replacement = data(semanticLayouts.get(s.replacement)!.type),
            restore = aid([replacement], unitLayout);
        abi(restore);
        const fields: ConcreteField[] =
            s.kind === 'sum'
                ? sumLensFields(semanticLayouts.get(s.read)!.type, nominalSchemas, (type) =>
                      data(type),
                  )
                : s.kind === 'thin'
                  ? [
                        {
                            name: 'read',
                            kind: 'pointer',
                            layout: data(semanticLayouts.get(s.read)!.type),
                        },
                        ...(s.read === s.replacement
                            ? []
                            : [
                                  {
                                      name: 'replacement',
                                      kind: 'pointer' as const,
                                      layout: replacement,
                                  },
                              ]),
                    ]
                  : s.items.map((child, i) => ({
                        name: `item${i}`,
                        kind: 'value',
                        layout: storage({ kind: 'lens', shape: child }),
                    }));
        fields.push(
            { name: 'restore', kind: 'code', abi: restore },
            { name: 'context', kind: 'pointer' },
        );
        concreteFields(id, 'record', fields);
        return id;
    }
    type EntryContract = {
        target: string;
        targets?: string[];
        arguments: ValueRepresentation[];
        result: ValueRepresentation;
        borrowed: number[];
    };
    const contracts = new Map<string, Map<string, EntryContract>>();
    const contractOrder = new Map<string, EntryContract[]>();
    /** The contracts of a callable type in canonical key order, sorted once per type. */
    const orderedContracts = (type: string): EntryContract[] => {
        let ordered = contractOrder.get(type);
        if (!ordered) {
            ordered = [...(contracts.get(type)?.values() ?? [])].sort((a, b) => {
                const left = contractKey(a),
                    right = contractKey(b);
                return left < right ? -1 : left > right ? 1 : 0;
            });
            contractOrder.set(type, ordered);
        }
        return ordered;
    };
    /** What the code for `target` borrows of its arguments. A native owns them all. */
    const ownBorrows = (target: string): number[] => {
        const v = p.analysis.variants.find((v) => v.id === target);
        const f = v && units.get(v.unit)!.functions.find((f) => f.id === v.function);
        return f ? borrowedParameters(f) : [];
    };
    // Derived callable groups: every discovered callable type with its listed members,
    // and every member reified by code (variants and closure/global instructions).
    const typeGroups = new Set<string>(),
        descriptors = new Set<string>();
    const discoverMember = (m: CallableMember, type: string): void => {
        const key = memberGroupKey(type, m);
        if (descriptors.has(key)) return;
        descriptors.add(key);
        if (m.kind === 'closure') m.captures.forEach(discover);
    };
    function discover(v: ValueRepresentation): void {
        if (v.kind === 'aggregate') v.items.forEach(discover);
        if (v.kind === 'callable' && !typeGroups.has(v.type)) {
            typeGroups.add(v.type);
            descriptors.add(typeGroupKey(v.type));
            membersOf(v.type).forEach((m) => discoverMember(m, v.type));
        }
    }
    function rawResult(
        descriptor: ValueRepresentation | CallableMember,
        contract: {
            target: string;
            arguments: ValueRepresentation[];
            result: ValueRepresentation;
        },
    ): ValueRepresentation | undefined {
        const variant = p.analysis.variants.find((v) => v.id === contract.target);
        if (variant) return variant.result;
        if (
            descriptor.kind === 'native' &&
            descriptor.definition === NATIVE_INDEX &&
            contract.result.kind === 'lens'
        ) {
            const arg = contract.arguments[1];
            if (arg?.kind !== 'lens') return undefined;
            const parent = shapes.get(arg.shape)!;
            if (parent.kind !== 'thin') return fail('Invalid native index argument');
            const vector = semanticLayouts.get(parent.read)!.type;
            if (vector.tag !== 'con' || vector.name !== 'Vector')
                return fail('Invalid native index endpoints');
            const e = p.analysis.layouts.find(
                (l) => typeKey(l.type) === typeKey(vector.args[0]!),
            )!.id;
            return {
                kind: 'lens',
                shape: thinShapeKey(backingKey(e, e)),
            };
        }
        if (
            descriptor.kind === 'native' &&
            descriptor.definition === NATIVE_SLICE &&
            contract.result.kind === 'lens'
        ) {
            const arg = contract.arguments[0];
            if (arg?.kind !== 'lens') return undefined;
            const parent = shapes.get(arg.shape)!;
            if (parent.kind !== 'thin') return fail('Invalid native slice argument');
            return {
                kind: 'lens',
                shape: thinShapeKey(backingKey(parent.read, parent.read)),
            };
        }
        if (
            descriptor.kind !== 'native' ||
            descriptor.definition !== NATIVE_FST ||
            contract.result.kind !== 'lens'
        )
            return undefined;
        const arg = contract.arguments[0]!;
        if (arg.kind !== 'lens') return undefined;
        const parent = shapes.get(arg.shape)!;
        if (parent.kind === 'tuple') return { kind: 'lens', shape: parent.items[0]! };
        const read = semanticLayouts.get(parent.read)!.type,
            write = semanticLayouts.get(parent.replacement)!.type;
        if (read.tag !== 'tuple' || write.tag !== 'tuple')
            return fail('Invalid native fst endpoints');
        const r = p.analysis.layouts.find((l) => typeKey(l.type) === typeKey(read.items[0]!))!.id;
        const w = p.analysis.layouts.find((l) => typeKey(l.type) === typeKey(write.items[0]!))!.id;
        return { kind: 'lens', shape: thinShapeKey(backingKey(r, w)) };
    }
    function addContract(type: string, c: EntryContract): void {
        if (!contracts.has(type)) contracts.set(type, new Map());
        contracts.get(type)!.set(contractKey(c), c);
    }
    const units = new Map(p.semantic.program.units.map((u) => [u.id, u]));
    const index = (b: IRBlock, r: Pick<RepresentationVariant, 'values' | 'calls'>): void => {
        const values = new Map(r.values.map((v) => [v.value, v.representation])),
            calls = new Map(r.calls.map((c) => [c.value, c])),
            lent = lentArguments(b);
        r.values.forEach((v) => discover(v.representation));
        for (const c of r.calls) if (c.callback) addContract(c.callback, { ...c, borrowed: [] });
        const walk = (body: IRBlock): void => {
            for (const i of body.instructions) {
                if (i.op === 'native') {
                    discover({ kind: 'callable', type: typeKey(i.instance.type) });
                    discoverMember(nativeMember(i.instance), typeKey(i.instance.type));
                } else if (i.op === 'call') {
                    const callee = values.get(i.callee)!,
                        call = calls.get(i.out.id)!;
                    if (callee.kind !== 'callable') return fail('Call operand is not callable');
                    // Indirect calls are entries of the callee type's record.
                    if (!call.callee)
                        addContract(callee.type, {
                            ...call,
                            borrowed: lent.get(i.out.id)!,
                        });
                } else nestedBlocks(i).forEach(walk);
            }
        };
        walk(b);
    };
    p.analysis.variants.forEach((v) => {
        v.arguments.forEach(discover);
        v.captures.forEach(discover);
        discover(v.result);
        index(units.get(v.unit)!.functions.find((f) => f.id === v.function)!.body, v);
    });
    p.analysis.entries.forEach((e) => index(units.get(e.unit)!.entry, e));
    const discoverType = (t: SemanticType): void => {
        if (t.tag === 'fn') discover({ kind: 'callable', type: typeKey(t) });
        else if (t.tag === 'tuple') t.items.forEach(discoverType);
    };
    p.analysis.layouts.forEach((l) => discoverType(l.type));
    const functions = boundaryFunctions(p.semantic, p.analysis.layoutDefinitions);
    functions.forEach(({ type }) => discoverType(type));
    const hostCalls = new Map(
        functions
            .filter((f) => f.crosses)
            .map(({ type }, n) => {
                const { type: _, ...call } = p.analysis.boundary![n]!;
                [...call.arguments, call.result].forEach(discover);
                const contract = { ...call, borrowed: borrowedArguments(type) };
                addContract(typeKey(type), contract);
                return [type, contract] as const;
            }),
    );
    const graphKey = graphKeyOf(
        layoutDefinitionsKey(
            relevantDefinitions(
                p.analysis.layoutDefinitions,
                p.analysis.layouts.map((l) => l.type),
            ),
        ),
        p.analysis.variants.map((v) => v.key).sort(),
        [...typeGroups]
            .map(
                (t) =>
                    [typeGroupKey(t), [...(contracts.get(t)?.keys() ?? [])].sort()] as readonly [
                        string,
                        readonly string[],
                    ],
            )
            .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    );
    if (p.graphKey !== graphKey) fail('Concrete graph cache identity mismatch');
    const codeName = (variant: string) => concreteName('code', codeKey(target, graphKey, variant));
    const usedWrappers = new Set<string>();
    const thrown = errorTypes(p.semantic.program);
    const errorLayout = (type: string): string | undefined => {
        const t = thrown.get(type);
        return t && data(t);
    };
    /** Checks one wrapper of record `c` for `contract`, including its sources. */
    /** `assertEqual` alone has a display shape, its member's, which must fit its operands. */
    function checkDisplay(
        c: CallableLayout,
        w: Extract<ConcreteWrapper, { kind: 'native' }>,
        contract: EntryContract,
    ): void {
        const shape = c.descriptor.kind === 'native' ? c.descriptor.display : undefined;
        if (
            (w.definition === nativeDefinition('assertEqual')) !== !!w.display ||
            (w.display && displayKey(w.display)) !== (shape && displayKey(shape))
        )
            fail('Native display shape mismatch');
        if (w.display)
            for (const argument of contract.arguments)
                checkDisplayShape((id) => ls.get(id)!, w.display, storage(argument));
    }
    function checkEntry(c: CallableLayout, w: ConcreteWrapper, contract: EntryContract): void {
        const k = groupKeyOf(c);
        const expectedABI = aid(
            contract.arguments.map(storage),
            storage(contract.result),
            errorLayout(c.type),
            contract.borrowed,
        );
        const wk = wrapperKey(
            target,
            graphKey,
            k,
            contractKey(contract),
            expectedABI,
            c.environment,
        );
        if (
            w.abi !== expectedABI ||
            w.environment !== c.environment ||
            w.key !== wk ||
            w.id !== concreteName('wrapper', wk)
        )
            fail('Invalid concrete wrapper contract');
        if (c.descriptor.kind === 'callable') return fail('Type entries cannot name code wrappers');
        const own = ownBorrows(contract.target);
        if (!structuralEqual(own, contract.borrowed)) {
            if (w.kind !== 'adapt-borrows')
                return fail('A caller and what it calls disagree about a borrowed argument');
            const sourceContract = { ...contract, borrowed: own };
            const sourceABI = aid(
                contract.arguments.map(storage),
                storage(contract.result),
                errorLayout(c.type),
                own,
            );
            const sourceKey = wrapperKey(
                target,
                graphKey,
                k,
                contractKey(sourceContract),
                sourceABI,
                c.environment,
            );
            const source = wrapper(concreteName('wrapper', sourceKey));
            if (w.source !== source.id || w.ownership !== 'share-before-and-drop-after')
                fail('Invalid borrow adapter');
            eq(
                [w.shared, w.dropped],
                [
                    contract.borrowed.filter((n) => !own.includes(n)),
                    own.filter((n) => !contract.borrowed.includes(n)),
                ],
                'A borrow adapter shares or drops the wrong arguments',
            );
            usedWrappers.add(source.id);
            checkEntry(c, source, sourceContract);
        } else if (w.kind === 'adapt-lens-result') {
            const raw = rawResult(c.descriptor, contract);
            if (raw?.kind !== 'lens' || contract.result.kind !== 'lens')
                return fail('Missing lens result contract');
            const from = shapes.get(raw.shape)!,
                to = shapes.get(contract.result.shape)!;
            if (
                to.kind !== 'thin' ||
                from.read !== to.read ||
                from.replacement !== to.replacement ||
                from.id === to.id
            )
                fail('Invalid lens result normalization');
            const rawABI = aid(
                contract.arguments.map(storage),
                storage(raw),
                errorLayout(c.type),
                contract.borrowed,
            );
            const rawContract = { ...contract, result: raw };
            const rawKey = wrapperKey(
                target,
                graphKey,
                k,
                contractKey(rawContract),
                rawABI,
                c.environment,
            );
            const source = wrapper(concreteName('wrapper', rawKey));
            if (
                !['invoke', 'native', 'host'].includes(source.kind) ||
                w.source !== source.id ||
                w.from !== from.id ||
                w.to !== to.id ||
                w.ownership !== 'restore-source-and-release'
            )
                fail('Invalid lens result restoration adapter');
            eq(w.order, ['restore-source', 'release'], 'Lens result restoration order changed');
            usedWrappers.add(source.id);
            checkEntry(c, source, rawContract);
        } else if (w.kind === 'invoke') {
            const callee = code.get(w.code) ?? fail('Wrapper references absent code');
            const exact = p.analysis.variants.find((v) => v.id === contract.target);
            // Exact variants receive exactly their analyzed argument representations.
            if (
                exact &&
                exact.arguments.some(
                    (a, n) => representationKey(a) !== representationKey(contract.arguments[n]!),
                )
            )
                fail('Invoke wrapper argument contract mismatch');
            if (
                w.code !== codeName(contract.target) ||
                callee.abi !== w.abi ||
                callee.environment !== w.environment ||
                w.ownership !== 'transfer-captures-and-free'
            )
                fail('Invoke wrapper/code ABI mismatch');
        } else if (w.kind === 'native' || w.kind === 'host') {
            // Hosted operations reach the same wrapper contract as runtime natives, but name a
            // hosted definition instead of a runtime import and are marked `host`.
            const hosted = !!p.hostOperations?.includes(contract.target);
            if (
                w.kind !== (hosted ? 'host' : 'native') ||
                w.definition !== contract.target ||
                (!hosted &&
                    !p.semantic.program.imports.some((x) => x.definition === w.definition)) ||
                w.ownership !== 'no-environment'
            )
                fail('Native/host wrapper contract mismatch');
            if (w.kind === 'native') checkDisplay(c, w, contract);
        } else fail('Invocation uses a disposer');
    }
    for (const c of cs.values()) {
        const k = groupKeyOf(c),
            caps = c.descriptor.kind === 'closure' ? c.descriptor.captures : [];
        if (c.id !== concreteName('callable', callableKey(k))) fail('Noncanonical callable ID');
        if (c.environment !== lid({ kind: 'environment', captures: caps.map(storage) }))
            fail('Incorrect environment identity');
        concreteFields(
            c.environment,
            'record',
            caps.map((v, i) => ({
                name: `capture${i}`,
                kind: 'value',
                layout: storage(v),
            })),
        );
        const dispose = wrapper(c.dispose);
        usedWrappers.add(dispose.id);
        if (
            dispose.kind !== 'dispose' ||
            dispose.environment !== c.environment ||
            dispose.abi !== aid([], unitLayout) ||
            dispose.ownership !== 'drop-captures-and-free'
        )
            return fail('Invalid disposer contract');
        eq(dispose.captures, caps.map(storage), 'Disposer capture layout mismatch');
        const dk = disposeKey(target, k, c.environment, caps.map(storage));
        if (dispose.key !== dk || dispose.id !== concreteName('wrapper', dk))
            fail('Invalid disposer name');
        if (c.descriptor.kind === 'callable') {
            // A callable type's record declares one ABI per indirect-call contract.
            if (c.type !== c.descriptor.type) fail('Callable record type mismatch');
            const expectedContracts = orderedContracts(c.type);
            if (c.entries.length !== expectedContracts.length)
                fail('Callable entry coverage mismatch');
            eq(
                c.entries,
                expectedContracts.map((contract, i) => ({
                    abi: aid(
                        contract.arguments.map(storage),
                        storage(contract.result),
                        errorLayout(c.type),
                        contract.borrowed,
                    ),
                    field: `invoke${i}`,
                })),
                'Callable entry coverage or ABI changed',
            );
            const expectedLayout = lid({
                kind: 'callable',
                abis: c.entries.map((e) => e.abi),
            });
            if (c.layout !== expectedLayout) fail('Callable layout identity mismatch');
            concreteFields(c.layout, 'record', [
                { name: 'environment', kind: 'pointer' },
                { name: 'dispose', kind: 'code', abi: dispose.abi },
                ...c.entries.map((e) => ({
                    name: e.field,
                    kind: 'code' as const,
                    abi: e.abi,
                })),
            ]);
        } else {
            // A member's record is its type's record; a listed member fills each entry
            // with its own wrapper, an unlisted (direct-only) one with none.
            const owner = typeRecord(c.type);
            if (c.layout !== owner.layout) fail('Member callable layout mismatch');
            if (c.descriptor.kind === 'closure' && fnTypeKey(c.descriptor) !== c.type)
                fail('Member callable type mismatch');
            const listed = membersOf(c.type).findIndex(
                (m) => memberKey(m) === memberKey(c.descriptor as CallableMember),
            );
            eq(
                c.entries,
                listed < 0
                    ? []
                    : owner.entries.map((entry, index) => {
                          const contract = orderedContracts(c.type)[index]!;
                          const memberContract = {
                              target: contract.targets![listed]!,
                              arguments: contract.arguments,
                              result: contract.result,
                              borrowed: contract.borrowed,
                          };
                          const key = wrapperKey(
                              target,
                              graphKey,
                              k,
                              contractKey(memberContract),
                              entry.abi,
                              c.environment,
                          );
                          const w = wrapper(concreteName('wrapper', key));
                          usedWrappers.add(w.id);
                          checkEntry(c, w, memberContract);
                          return { wrapper: w.id, abi: entry.abi, field: entry.field };
                      }),
                'Member callable entries changed',
            );
        }
    }
    const verifyBody = (
        unitId: string,
        original: IRBlock,
        body: ConcreteBlock,
        r: Pick<RepresentationVariant, 'values' | 'calls'>,
        divergentResult: ValueRepresentation,
    ): void => {
        const reps = new Map(r.values.map((v) => [v.value, v.representation])),
            lent = lentArguments(original),
            released = releasingCalls(original),
            calls = new Map(
                r.calls.map((c) => [c.value, { ...c, borrowed: lent.get(c.value) ?? [] }]),
            );
        // Storage class: a value is shared when its type says so (a plain read, or an aggregate of one).
        const shared = new Set<string>();
        // A scalar is all there is to it, so a shared one may be written into owned storage. The
        // checker makes it an owned copy instead where it knows the type at the read.
        const scalars = new Set<string>();
        const collect = (b: IRBlock): void => {
            for (const i of b.instructions) {
                if ('out' in i && i.out.type.tag === 'plain' && i.out.type.mode === 'shared') {
                    shared.add(i.out.id);
                    if (scalarCopyType(i.out.type.value)) scalars.add(i.out.id);
                }
                nestedBlocks(i).forEach(collect);
            }
        };
        collect(original);
        const walk = (src: IRBlock, dst: ConcreteBlock, divergentLayout: string): void => {
            eq(
                {
                    origin: dst.origin,
                    result: dst.result,
                    layout: dst.layout,
                    cleanup: dst.cleanup,
                    diverges: dst.diverges,
                },
                {
                    origin: src.origin,
                    result: src.result,
                    layout: src.diverges ? divergentLayout : storage(reps.get(src.result)!),
                    cleanup: src.cleanup,
                    diverges: src.diverges,
                },
                'Concrete block contract mismatch',
            );
            if (dst.instructions.length !== src.instructions.length)
                fail('Concrete instruction coverage mismatch');
            src.instructions.forEach((i, n) => {
                const o = dst.instructions[n]!;
                if (i.op === 'bind' || i.op === 'borrow' || i.op === 'trap') {
                    eq(o, i, 'Changed logical binding, borrow, or fatal trap');
                    return;
                }
                if (!('out' in o)) return fail('Missing concrete output');
                // Shared memory is read-only: nothing writes it or aliases it from owned storage.
                if (i.op === 'call' && i.share && !shared.has(i.out.id))
                    fail('A shared read must produce a shared value');
                if (i.op === 'swap' && shared.has(i.value) && !scalars.has(i.value))
                    fail('A shared value cannot be written into owned storage');
                if (
                    (i.op === 'tuple' || i.op === 'construct') &&
                    !shared.has(i.out.id) &&
                    i.items.some((item) => shared.has(item))
                )
                    fail('An aggregate holding a shared value must be shared');
                eq(
                    o.out,
                    { ...i.out, layout: storage(reps.get(i.out.id)!) },
                    'Concrete output layout/type mismatch',
                );
                if (i.op === 'aslens') {
                    if (o.op !== 'aslens') return fail('Temporary lens operation changed');
                    eq(
                        { ...o, out: undefined, cleanup: undefined },
                        { ...i, out: undefined, cleanup: undefined },
                        'Temporary lens contract changed',
                    );
                    walk(i.cleanup, o.cleanup, divergentLayout);
                } else if (i.op === 'scope') {
                    if (o.op !== 'scope') return fail('Scope operation changed');
                    eq(o.origin, i.origin, 'Scope origin changed');
                    if ('retainedStorage' in o) fail('Unexpected retained storage contract');
                    walk(i.body, o.body, storage(reps.get(i.out.id)!));
                } else if (i.op === 'loop') {
                    if (o.op !== 'loop') return fail('Loop operation changed');
                    eq(
                        { ...o, out: undefined, body: undefined },
                        {
                            ...i,
                            out: undefined,
                            body: undefined,
                            ...(i.each
                                ? {
                                      each: {
                                          list: i.each.list,
                                          element: {
                                              ...i.each.element,
                                              layout: storage(reps.get(i.each.element.id)!),
                                          },
                                      },
                                  }
                                : {}),
                        },
                        'Loop contract changed',
                    );
                    walk(i.body, o.body, storage(reps.get(i.out.id)!));
                } else if (i.op === 'try') {
                    if (o.op !== 'try') return fail('`try` operation changed');
                    eq(
                        { origin: o.origin, masked: o.masked, caught: o.caught },
                        {
                            origin: i.origin,
                            masked: i.masked,
                            caught: {
                                id: i.caught.id,
                                layout: storage(reps.get(i.caught.id)!),
                            },
                        },
                        '`try` contract changed',
                    );
                    eq(
                        o.forwarding,
                        forwardingErrorRoutes(
                            i.handler,
                            i.caught.id,
                            i.caught.type.tag === 'plain'
                                ? [...(erasedCases(i.caught.type.value) ?? [])].map(
                                      ([name, items]) => ({ name, arity: items.length }),
                                  )
                                : [],
                        ),
                        'Forged error forwarding permission',
                    );
                    walk(i.body, o.body, storage(reps.get(i.out.id)!));
                    walk(i.handler, o.handler, storage(reps.get(i.out.id)!));
                } else if (i.op === 'case' || i.op === 'case-focus') {
                    if (o.op !== i.op) return fail('Case operation changed');
                    const arms = (o as Extract<ConcreteInstruction, { op: 'case' }>).cases;
                    if (
                        o.origin !== i.origin ||
                        o.value !== i.value ||
                        o.cases.length !== i.cases.length
                    )
                        fail('Case contract changed');
                    const join =
                        i.out.type.tag === 'flow'
                            ? {
                                  kind: 'selected',
                                  arms: i.cases.map(
                                      (c) =>
                                          (
                                              reps.get(c.body.result)! as {
                                                  kind: 'lens';
                                                  shape: string;
                                              }
                                          ).shape,
                                  ),
                                  result: (reps.get(i.out.id)! as { kind: 'lens'; shape: string })
                                      .shape,
                              }
                            : undefined;
                    if ('cleanupJoins' in o || 'storageJoins' in o)
                        fail('Unexpected storage adapter');
                    eq(o.lensJoin, join, 'Selected-branch restoration adapter changed');
                    if ('aggregateJoin' in o) fail('Obsolete aggregate join adapter');
                    // Callable values share their type's record: joins are moves.
                    if ('callableJoin' in o) fail('Obsolete callable join adapter');
                    i.cases.forEach((c, j) => {
                        eq(arms[j]!.setup, c.setup, 'Case setup normalization changed');
                        eq(arms[j]!.restored, c.restored, 'Case restoration normalization changed');
                        eq(arms[j]!.pattern, c.pattern, 'Case pattern changed');
                        if (i.op === 'case-focus') {
                            const focus = i.cases[j]!;
                            const made = (o as Extract<ConcreteInstruction, { op: 'case-focus' }>)
                                .cases[j]!;
                            eq(
                                [made.written, made.place, made.loan],
                                [focus.written, focus.place, focus.loan],
                                'Focus contract changed',
                            );
                            // The owner's own storage can only be the view if nothing in it
                            // changes layout. Copying is always sound.
                            if (
                                made.form !== 'rebuild' &&
                                (made.form !== 'in-place' || !focusShape(focus).identityShaped)
                            )
                                fail('Invalid focus form');
                            walk(c.body, made.body, storage(reps.get(i.out.id)!));
                            return;
                        }
                        walk(c.body, arms[j]!.body, storage(reps.get(i.out.id)!));
                    });
                } else if (i.op === 'global' || i.op === 'closure') {
                    if (i.out.type.tag !== 'plain') return fail('Callable produced a lens');
                    let member: CallableMember;
                    if (i.op === 'closure')
                        member = {
                            kind: 'closure',
                            unit: unitId,
                            function: i.function,
                            captures: i.captures.map((c) => reps.get(c.value)!),
                        };
                    else {
                        const target = p.semantic.program.units.find(
                            (u) => u.definition === i.instance.definition,
                        );
                        const entry = target?.entry.instructions[0];
                        member =
                            target && entry?.op === 'closure'
                                ? {
                                      kind: 'closure',
                                      unit: target.id,
                                      function: entry.function,
                                      captures: [],
                                  }
                                : nativeMember(i.instance);
                    }
                    const type = typeKey(i.out.type.value);
                    discoverMember(member, type);
                    const c = memberRecord(member, type);
                    eq(
                        o,
                        {
                            op: 'make-callable',
                            origin: i.origin,
                            out: o.out,
                            callable: c.id,
                            captures: i.op === 'closure' ? i.captures : [],
                        },
                        'Reified callable construction changed',
                    );
                } else if (i.op === 'native') {
                    if (o.op !== 'native') return fail('Native was not concretized');
                    const contract = calls.get(i.out.id)!;
                    const member = memberRecord(nativeMember(i.instance), typeKey(i.instance.type));
                    const expectedABI = aid(
                        contract.arguments.map(storage),
                        storage(contract.result),
                        errorLayout(typeKey(i.instance.type)),
                    );
                    const key = wrapperKey(
                        target,
                        graphKey,
                        groupKeyOf(member),
                        contractKey(contract),
                        expectedABI,
                        member.environment,
                    );
                    const w = wrapper(concreteName('wrapper', key));
                    usedWrappers.add(w.id);
                    checkEntry(member, w, contract);
                    eq(
                        o,
                        { ...i, out: o.out, wrapper: w.id, abi: expectedABI },
                        'Concrete native target/ABI changed',
                    );
                } else if (i.op === 'call') {
                    if (o.op !== 'invoke') return fail('Call was not concretized');
                    const callee = reps.get(i.callee)!,
                        contract = calls.get(i.out.id)!;
                    if (callee.kind !== 'callable') return fail('Call operand is not callable');
                    const releases = released.get(i.out.id);
                    const expectedABI = aid(
                        contract.arguments.map(storage),
                        storage(contract.result),
                        errorLayout(callee.type),
                        contract.borrowed,
                    );
                    if (contract.callee) {
                        // A direct call invokes its known member's exact wrapper.
                        const member = memberRecord(contract.callee, callee.type);
                        const key = wrapperKey(
                            target,
                            graphKey,
                            groupKeyOf(member),
                            contractKey(contract),
                            expectedABI,
                            member.environment,
                        );
                        const w = wrapper(concreteName('wrapper', key));
                        usedWrappers.add(w.id);
                        checkEntry(member, w, contract);
                        eq(
                            o,
                            {
                                op: 'invoke',
                                origin: i.origin,
                                out: o.out,
                                callee: i.callee,
                                args: i.args,
                                ...(i.share ? { share: true } : {}),
                                ...(releases ? { released: releases } : {}),
                                ...(i.unwind ? { unwind: i.unwind } : {}),
                                ...(i.uncaught ? { uncaught: true } : {}),
                                wrapper: w.id,
                                abi: w.abi,
                            },
                            'Concrete invocation target/ABI changed',
                        );
                        return;
                    }
                    // An indirect call invokes its type record's entry for this contract.
                    const c = typeRecord(callee.type);
                    const entries = [...(contracts.get(callee.type)?.values() ?? [])].sort(
                        (a, b) => (contractKey(a) < contractKey(b) ? -1 : 1),
                    );
                    const index = entries.findIndex(
                        (e) => contractKey(e) === contractKey(contract),
                    );
                    const entry = c.entries[index] ?? fail('Missing invocation slot');
                    eq(
                        o,
                        {
                            op: 'invoke',
                            origin: i.origin,
                            out: o.out,
                            callee: i.callee,
                            args: i.args,
                            ...(i.share ? { share: true } : {}),
                            ...(releases ? { released: releases } : {}),
                            ...(i.unwind ? { unwind: i.unwind } : {}),
                            ...(i.uncaught ? { uncaught: true } : {}),
                            abi: entry.abi,
                            field: entry.field,
                        },
                        'Concrete invocation target/ABI changed',
                    );
                } else eq(o, { ...i, out: o.out }, 'Concrete operation changed');
            });
        };
        walk(original, body, storage(divergentResult));
    };
    const expectedCode = new Set<string>();
    for (const v of p.analysis.variants) {
        const c = code.get(codeName(v.id)) ?? fail('Missing representation-specialized code');
        expectedCode.add(c.id);
        const fn = units.get(v.unit)!.functions.find((f) => f.id === v.function)!,
            member: CallableMember = {
                kind: 'closure',
                unit: v.unit,
                function: v.function,
                captures: v.captures,
            };
        discoverMember(member, fnTypeKey(v));
        const callable = memberRecord(member, fnTypeKey(v));
        eq(
            {
                unit: c.unit,
                function: c.function,
                abi: c.abi,
                environment: c.environment,
                captures: c.captures,
                parameters: c.parameters,
            },
            {
                unit: v.unit,
                function: v.function,
                abi: aid(
                    v.arguments.map(storage),
                    storage(v.result),
                    errorLayout(typeKey(fn.type)),
                    borrowedParameters(fn),
                ),
                environment: callable.environment,
                captures: fn.captures.map((x, i) => ({
                    place: x.place,
                    layout: storage(v.captures[i]!),
                })),
                parameters: fn.parameters.map((x, i) => ({
                    ...x,
                    layout: storage(v.arguments[i]!),
                })),
            },
            'Concrete function ABI/storage contract mismatch',
        );
        verifyBody(v.unit, fn.body, c.body, v, v.result);
    }
    const expectedEntries: string[] = [];
    p.analysis.entries.forEach((e, i) => {
        const exported = p.analysis.exports.find((x) => x.entry === i);
        if (exported) {
            expectedEntries.push(codeName(exported.variant));
            return;
        }
        const id = concreteName('entry', entryKey(target, graphKey, e.unit, i)),
            c = code.get(id) ?? fail('Missing concrete entry');
        expectedCode.add(id);
        expectedEntries.push(id);
        eq(
            {
                unit: c.unit,
                function: c.function,
                abi: c.abi,
                environment: c.environment,
                captures: c.captures,
                parameters: c.parameters,
            },
            {
                unit: e.unit,
                function: undefined,
                abi: aid([], storage(p.analysis.roots[i]!.result)),
                environment: unitLayout,
                captures: [],
                parameters: [],
            },
            'Concrete entry ABI mismatch',
        );
        verifyBody(e.unit, units.get(e.unit)!.entry, c.body, e, p.analysis.roots[i]!.result);
    });
    eq(p.entries, expectedEntries, 'Entry code coverage mismatch');
    eq(p.published, p.semantic.published?.map(data), 'Published layout mismatch');
    eq(
        p.floatDisplay,
        p.analysis.floatDisplay && mapFloatDisplay(p.analysis.floatDisplay, codeName),
        'Float display code mismatch',
    );
    for (const id of Object.values(p.floatDisplay ?? {})) {
        const c = code.get(id) ?? fail('Float display names absent code');
        const fn = units.get(c.unit)!.functions.find((f) => f.id === c.function)!;
        if (c.abi !== aid([data(irCon('Float'))], data(irCon('String'))))
            fail('Float display does not take a Float and give a String');
        if (c.captures.length || c.parameters[0]!.lensPlace || fn.type.throws || fn.type.needs)
            fail('Float display cannot be called from outside the program');
    }
    const opaque = reportingDescriptors(p.semantic.generic.nominalTypes);
    /** Whether a value of the layout can hold a Float where its text, or `print`, shows one. */
    const showsFloat = (id: string, seen = new Set<string>()): boolean => {
        const l = layout(id);
        if (seen.has(id) || layoutReportingDescriptor(l, opaque)) return false;
        seen.add(id);
        return (
            l.kind === 'f64' ||
            l.fields.some(
                (f) =>
                    (f.kind === 'value' || f.kind === 'pointer') &&
                    !!f.layout &&
                    showsFloat(f.layout, seen),
            )
        );
    };
    const interpolates = (b: ConcreteBlock, outs: Map<string, string>): boolean =>
        b.instructions.some((i) => {
            if (i.op === 'try') outs.set(i.caught.id, i.caught.layout);
            const inside = concreteBlocks(i).map((nested) => interpolates(nested, outs));
            if (i.op === 'string' && i.parts.some((x) => showsFloat(outs.get(x.value)!)))
                return true;
            if ('out' in i && i.out.layout) outs.set(i.out.id, i.out.layout);
            return inside.includes(true);
        });
    const prints = (id: string): boolean => {
        const c = code.get(id)!;
        return c.function === undefined && showsFloat(c.body.layout);
    };
    const appends = (w: ConcreteWrapper): boolean =>
        w.kind === 'native' &&
        w.definition === NATIVE_APPEND &&
        showsFloat(p.abis.find((a) => a.id === w.abi)!.arguments[1]!);
    if (
        !p.floatDisplay?.display &&
        (p.wrappers.some(appends) ||
            (p.target.abi !== 'wasm' && p.entries.some(prints)) ||
            p.code.some((c) => interpolates(c.body, new Map())))
    )
        fail('The program shows a Float and has no code to display it');
    if (
        !p.floatDisplay?.literal &&
        p.wrappers.some((w) => w.kind === 'native' && w.display && displaysFloat(w.display))
    )
        fail('An assertion shows a Float and has no code to display it');
    eq(
        p.publishedFunctions ?? [],
        functions.map(({ type }): PublishedFunction => {
            const k = typeKey(type);
            const { layout, entries } = typeRecord(k);
            const contract = hostCalls.get(type);
            if (!contract) return { type, layout };
            const key = contractKey(contract);
            const { abi, field } =
                entries[orderedContracts(k).findIndex((c) => contractKey(c) === key)]!;
            return { type, layout, call: publishedCall(type, abi, field, data) };
        }),
        'Published function mismatch',
    );
    eq(
        [...callableByGroup.keys()].sort(),
        [...descriptors].sort(),
        'Concrete callable coverage mismatch',
    );
    if (usedWrappers.size !== ws.size) fail('Unreferenced concrete wrapper');
    if (expectedCode.size !== code.size) fail('Unreferenced concrete code');
    eq(
        p.forward,
        {
            layouts: [...ls.keys()].sort(),
            abis: [...abis.keys()].sort(),
            code: [...code.keys()].sort(),
        },
        'Incomplete forward declarations',
    );
}
