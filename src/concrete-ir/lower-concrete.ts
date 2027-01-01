import { verifyIR } from '../verification.ts';
import { structuralEqual } from '../structural-equal.ts';
import { forwardingErrorRoutes } from '../optimized-ir/errors.ts';
import { erasedCases } from '../lowering/erase-unions.ts';
import { focusShape } from '../optimized-ir/focus.ts';
import { prepareProgram } from '../optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from '../optimized-ir/verify.ts';
import type { OptimizedProgram, OptimizationOptions } from '../optimized-ir/optimized-ir.ts';
import type { OptimizationMemo } from '../cache-types.ts';
import { freezeTree, type SemanticType } from '../frontend/elaborated.ts';
import { BackendDiagnostic, targetKey } from '../backend/target.ts';
import {
    inferRepresentations,
    type RepresentationAnalysis,
    type RepresentationVariant,
    type ValueRepresentation,
    type CallableMember,
} from '../representations/infer-representations.ts';
import { verifyRepresentations } from '../representations/verify-representations.ts';
import {
    backingKey,
    memberKey,
    nativeMember,
    representationKey,
    thinShapeKey,
} from '../representations/representation-key.ts';
import {
    callableKey,
    codeKey,
    ConcreteLayoutTable,
    concreteName,
    contractKey,
    disposeKey,
    entryKey,
    graphKeyOf,
    memberGroupKey,
    sumLensFields,
    typeGroupKey,
    wrapperKey,
} from './concrete-layouts.ts';
import {
    specializeOptimizedProgram,
    type SpecializedProgram,
    type SpecializationRoot,
} from '../specialize/specialize.ts';
import type { TargetConfig } from '../backend/target.ts';
import { onePattern } from '../typed-ir/expand-arms.ts';
import { nestedBlocks, typeKey, type TypedProgram } from '../typed-ir/typed-ir.ts';
import {
    borrowedArguments,
    borrowedParameters,
    lentArguments,
    releasingCalls,
} from '../typed-ir/place-semantics.ts';
import { errorTypes } from '../lowering/error-types.ts';
import { boundaryFunctions } from '../representations/boundary-functions.ts';
import {
    layoutDefinitionsKey,
    relevantDefinitions,
    type NominalLayoutDefinition,
} from './layout-definitions.ts';
import type { EntryRepresentationArgument } from '../representations/infer-representations.ts';
import type { IRBlock } from '../typed-ir/typed-ir.ts';
import type {
    ConcreteProgram,
    ConcreteWrapper,
    CallableLayout,
    ConcreteBlock,
    ConcreteInstruction,
    ConcreteCode,
    ConcreteField,
    PublishedFunction,
} from './concrete-ir.ts';
import { publishedCall } from './published-calls.ts';
import { verifyConcreteProgram } from './verify-concrete.ts';
import { nativeDefinition } from '../definition-names.ts';

const NATIVE_FST = nativeDefinition('fst');
const NATIVE_SLICE = nativeDefinition('slice');
const NATIVE_INDEX = nativeDefinition('[]');

type Contract = {
    target: string;
    targets?: string[];
    arguments: ValueRepresentation[];
    result: ValueRepresentation;
    /** The arguments that the caller lends: see `ConcreteABI`. */
    borrowed: number[];
};
type Group = {
    descriptor: CallableLayout['descriptor'];
    /** The semantic function type key of every value of this record. */
    type: string;
    key: string;
    contracts: Map<string, Contract>;
    building?: boolean;
    record?: CallableLayout;
};

/**
 * Stable identities of hosted operations. Their wrappers are `kind: 'host'` so backends
 * generate host-call glue instead of looking for a runtime import.
 */
export type HostOperationSet = ReadonlySet<string>;

/** Materialize representation variants as independently verifiable code and explicit typed callables. */
export function lowerConcreteProgram(
    input: SpecializedProgram,
    provided?: RepresentationAnalysis,
    hostOperations: HostOperationSet = new Set(),
): ConcreteProgram {
    const semantic = freezeTree(structuredClone(input));
    const analysis = freezeTree(structuredClone(provided ?? inferRepresentations(semantic)));
    if (verifyIR) verifyRepresentations(semantic, analysis);
    const table = new ConcreteLayoutTable(semantic.target, analysis.layoutDefinitions, 512, (t) =>
            typeLayout(typeGroup(typeKey(t))),
        ),
        unitType = { tag: 'tuple' as const, items: [] };
    const unitLayout = table.data(unitType),
        groups = new Map<string, Group>(),
        wrappers = new Map<string, ConcreteWrapper>();
    const units = new Map(semantic.program.units.map((u) => [u.id, u]));
    const variants = new Map(analysis.variants.map((v) => [v.id, v]));
    const dataLayouts = new Map(analysis.layouts.map((l) => [l.id, l]));
    const shapes = new Map(analysis.shapes.map((s) => [s.id, s]));
    const fail = (message: string): never => {
        throw new BackendDiagnostic('unsolved-concrete-abi', message);
    };
    // Callable records: one ABI table per callable type and one per member,
    // sharing the type's record layout and entry
    // order, so a member's value already is a value of its type.
    const members = new Map(analysis.callables.map((c) => [c.type, c.members]));
    const typeGroup = (type: string): Group => {
        const key = typeGroupKey(type);
        let g = groups.get(key);
        if (!g) {
            g = {
                descriptor: { kind: 'callable', type },
                type,
                key,
                contracts: new Map(),
            };
            groups.set(key, g);
            (members.get(type) ?? []).forEach((m) => memberGroup(m, type));
        }
        return g;
    };
    const memberGroup = (m: CallableMember, type: string): Group => {
        const key = memberGroupKey(type, m);
        let g = groups.get(key);
        if (!g) {
            g = { descriptor: m, type, key, contracts: new Map() };
            groups.set(key, g);
            if (m.kind === 'closure') m.captures.forEach(discover);
        }
        return g;
    };
    const memberOf = (code: { unit: string; function: string }, captures: ValueRepresentation[]) =>
        ({
            kind: 'closure',
            unit: code.unit,
            function: code.function,
            captures,
        }) as const;
    function discover(v: ValueRepresentation): void {
        if (v.kind === 'aggregate') v.items.forEach(discover);
        if (v.kind === 'callable') typeGroup(v.type);
    }
    /** What the code for `target` borrows of its arguments, whoever calls it. */
    const ownBorrows = (target: string): number[] => {
        const v = variants.get(target);
        return v ? borrowedParameters(codeOf(v)) : [];
    };
    const codeOf = (v: RepresentationVariant) =>
        units.get(v.unit)!.functions.find((f) => f.id === v.function)!;
    function rawResult(g: Group, c: Contract): ValueRepresentation | undefined {
        const variant = variants.get(c.target);
        if (variant) return variant.result;
        if (
            g.descriptor.kind === 'native' &&
            c.target === NATIVE_INDEX &&
            c.result.kind === 'lens'
        ) {
            const argument = c.arguments[1];
            if (argument?.kind !== 'lens') return undefined;
            const shape = shapes.get(argument.shape)!;
            if (shape.kind !== 'thin') return fail('Invalid native index argument');
            const vector = dataLayouts.get(shape.read)!.type;
            if (vector.tag !== 'con' || vector.name !== 'Vector')
                return fail('Invalid native index endpoints');
            const e = analysis.layouts.find(
                (l) => typeKey(l.type) === typeKey(vector.args[0]!),
            )!.id;
            return {
                kind: 'lens',
                shape: thinShapeKey(backingKey(e, e)),
            };
        }
        if (
            g.descriptor.kind === 'native' &&
            c.target === NATIVE_SLICE &&
            c.result.kind === 'lens'
        ) {
            const argument = c.arguments[2];
            if (argument?.kind !== 'lens') return undefined;
            const shape = shapes.get(argument.shape)!;
            if (shape.kind !== 'thin') return fail('Invalid native slice argument');
            return {
                kind: 'lens',
                shape: thinShapeKey(backingKey(shape.read, shape.read)),
            };
        }
        if (g.descriptor.kind !== 'native' || c.target !== NATIVE_FST || c.result.kind !== 'lens')
            return undefined;
        const argument = c.arguments[0]!;
        if (argument.kind !== 'lens') return undefined;
        const shape = shapes.get(argument.shape)!;
        if (shape.kind === 'tuple') return { kind: 'lens', shape: shape.items[0]! };
        const read = dataLayouts.get(shape.read)!.type,
            write = dataLayouts.get(shape.replacement)!.type;
        if (read.tag !== 'tuple' || write.tag !== 'tuple') return fail('Invalid native projection');
        const r = analysis.layouts.find((l) => typeKey(l.type) === typeKey(read.items[0]!))!.id;
        const w = analysis.layouts.find((l) => typeKey(l.type) === typeKey(write.items[0]!))!.id;
        return { kind: 'lens', shape: thinShapeKey(backingKey(r, w)) };
    }
    function addContract(g: Group, call: Contract): void {
        g.contracts.set(contractKey(call), call);
    }
    function index(body: IRBlock, record: Pick<RepresentationVariant, 'values' | 'calls'>): void {
        const values = new Map(record.values.map((v) => [v.value, v.representation]));
        const calls = new Map(record.calls.map((c) => [c.value, c]));
        const lent = lentArguments(body);
        record.values.forEach((v) => discover(v.representation));
        // What a native calls itself goes through the record's entries too.
        for (const c of record.calls)
            if (c.callback) addContract(typeGroup(c.callback), { ...c, borrowed: [] });
        const walk = (b: IRBlock) => {
            for (const i of b.instructions) {
                if (i.op === 'native') {
                    typeGroup(typeKey(i.instance.type));
                    memberGroup(nativeMember(i.instance), typeKey(i.instance.type));
                } else if (i.op === 'call') {
                    const callee = values.get(i.callee) ?? fail('Missing callable annotation'),
                        call = calls.get(i.out.id)!;
                    if (callee.kind !== 'callable') return fail('Call operand is not callable');
                    // Indirect calls are entries of the callee type's record; direct
                    // calls use their member's exact wrapper.
                    if (!call.callee)
                        addContract(typeGroup(callee.type), {
                            ...call,
                            borrowed: lent.get(i.out.id)!,
                        });
                } else nestedBlocks(i).forEach(walk);
            }
        };
        walk(body);
    }
    for (const v of analysis.variants) {
        v.arguments.forEach(discover);
        v.captures.forEach(discover);
        discover(v.result);
        const fn = units.get(v.unit)!.functions.find((f) => f.id === v.function)!;
        index(fn.body, v);
    }
    analysis.entries.forEach((e) => index(units.get(e.unit)!.entry, e));
    const discoverType = (t: SemanticType): void => {
        if (t.tag === 'fn') typeGroup(typeKey(t));
        else if (t.tag === 'tuple') t.items.forEach(discoverType);
    };
    analysis.layouts.forEach((l) => discoverType(l.type));
    const functions = boundaryFunctions(semantic, analysis.layoutDefinitions);
    functions.forEach(({ type }) => discoverType(type));
    /** The host's call of each function type that crosses. */
    const hostCalls = new Map<SemanticType, Contract>();
    functions
        .filter((f) => f.crosses)
        .forEach(({ type }, n) => {
            const { type: _, ...call } = analysis.boundary![n]!;
            const contract = { ...call, borrowed: borrowedArguments(type) };
            [...call.arguments, call.result].forEach(discover);
            addContract(typeGroup(typeKey(type)), contract);
            hostCalls.set(type, contract);
        });
    // Names the whole program. Every code and wrapper key holds it, so it is hashed: with the full
    // description in each key, lowering would cost references times program size.
    const graphKey = graphKeyOf(
        layoutDefinitionsKey(
            relevantDefinitions(
                analysis.layoutDefinitions,
                analysis.layouts.map((l) => l.type),
            ),
        ),
        analysis.variants.map((v) => v.key).sort(),
        [...groups.values()]
            .filter((g) => g.descriptor.kind === 'callable')
            .map(
                (g) =>
                    [g.key, [...g.contracts.keys()].sort()] as readonly [string, readonly string[]],
            )
            .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    );
    const codeName = (variant: string) =>
        concreteName('code', codeKey(targetKey(semantic.target), graphKey, variant));
    // Each discovered invocation belongs to the same concrete environment group wherever reified.
    const shapeLayouts = new Map<string, string>();
    const layout = (v: ValueRepresentation): string => {
        if (v.kind === 'aggregate') {
            const items = v.items.map(layout);
            return table.record(
                { kind: 'aggregate', items },
                'record',
                items.map((id, i) => ({ name: `item${i}`, kind: 'value', layout: id })),
            );
        }
        if (v.kind === 'data') return table.data(dataLayouts.get(v.layout)!.type);
        if (v.kind === 'callable') return typeLayout(typeGroup(v.type));
        const prior = shapeLayouts.get(v.shape);
        if (prior) return prior;
        const s = shapes.get(v.shape)!;
        const replacement = table.data(dataLayouts.get(s.replacement)!.type);
        const restore = table.abi([replacement], unitLayout);
        const fields: ConcreteField[] =
            s.kind === 'sum'
                ? sumLensFields(dataLayouts.get(s.read)!.type, analysis.layoutDefinitions, (type) =>
                      table.data(type),
                  )
                : s.kind === 'thin'
                  ? [
                        {
                            name: 'read',
                            kind: 'pointer',
                            layout: table.data(dataLayouts.get(s.read)!.type),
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
                  : s.items.map((id, i) => ({
                        name: `item${i}`,
                        kind: 'value',
                        layout: layout({ kind: 'lens', shape: id }),
                    }));
        fields.push(
            { name: 'restore', kind: 'code', abi: restore },
            { name: 'context', kind: 'pointer' },
        );
        const id = table.record({ kind: 'lens', shape: v.shape }, 'record', fields);
        shapeLayouts.set(v.shape, id);
        return id;
    };
    const thrown = errorTypes(semantic.program);
    /** The layout of what calls of the function type `type` may throw. */
    const errorLayout = (type: string): string | undefined => {
        const t = thrown.get(type);
        return t && table.data(t);
    };
    /** The ABI of one contract of the function type `g` holds values of. */
    const contractAbi = (g: Group, c: Contract): string =>
        table.abi(c.arguments.map(layout), layout(c.result), errorLayout(g.type), c.borrowed);
    function wrapper(g: Group, c: Contract, environment: string): ConcreteWrapper {
        const abi = contractAbi(g, c);
        const key = wrapperKey(
            targetKey(semantic.target),
            graphKey,
            g.key,
            contractKey(c),
            abi,
            environment,
        );
        const id = concreteName('wrapper', key);
        const prior = wrappers.get(id);
        if (prior) return prior;
        if (g.descriptor.kind === 'callable') return fail('Type entries have no code wrapper');
        const borrows = ownBorrows(c.target);
        if (!structuralEqual(borrows, c.borrowed)) {
            const source = wrapper(g, { ...c, borrowed: borrows }, environment);
            const w: ConcreteWrapper = {
                id,
                key,
                kind: 'adapt-borrows',
                abi,
                environment,
                source: source.id,
                shared: c.borrowed.filter((n) => !borrows.includes(n)),
                dropped: borrows.filter((n) => !c.borrowed.includes(n)),
                ownership: 'share-before-and-drop-after',
            };
            wrappers.set(id, w);
            return w;
        }
        const raw = rawResult(g, c);
        if (raw && representationKey(raw) !== representationKey(c.result)) {
            if (raw.kind === 'lens' && c.result.kind === 'lens') {
                const source = wrapper(g, { ...c, result: raw }, environment);
                const w: ConcreteWrapper = {
                    id,
                    key,
                    kind: 'adapt-lens-result',
                    abi,
                    environment,
                    source: source.id,
                    from: raw.shape,
                    to: c.result.shape,
                    ownership: 'restore-source-and-release',
                    order: ['restore-source', 'release'],
                };
                wrappers.set(id, w);
                return w;
            }
            return fail('Unsupported result adapter');
        }
        const w: ConcreteWrapper = variants.has(c.target)
            ? {
                  id,
                  key,
                  kind: 'invoke',
                  abi,
                  environment,
                  code: codeName(c.target),
                  ownership: 'transfer-captures-and-free',
              }
            : hostOperations.has(c.target)
              ? {
                    id,
                    key,
                    kind: 'host',
                    abi,
                    environment,
                    definition: c.target,
                    ownership: 'no-environment',
                }
              : {
                    id,
                    key,
                    kind: 'native',
                    abi,
                    environment,
                    definition: c.target,
                    ...(g.descriptor.kind === 'native' && g.descriptor.display
                        ? { display: g.descriptor.display }
                        : {}),
                    ownership: 'no-environment',
                };
        wrappers.set(id, w);
        return w;
    }
    // Build environments independently of entries so member captures may refer
    // to their own callable type.
    const environments = new Map<string, { environment: string; dispose: string }>();
    function memberEnvironment(g: Group): {
        environment: string;
        dispose: string;
    } {
        const prior = environments.get(g.key);
        if (prior) return prior;
        const captures = g.descriptor.kind === 'closure' ? g.descriptor.captures : [];
        const environment = table.record(
            // Environments are keyed by capture layouts, like callable storage.
            { kind: 'environment', captures: captures.map(layout) },
            'record',
            captures.map((v, i) => ({
                name: `capture${i}`,
                kind: 'value',
                layout: layout(v),
            })),
        );
        const disposeKeyValue = disposeKey(
            targetKey(semantic.target),
            g.key,
            environment,
            captures.map(layout),
        );
        const dispose = concreteName('wrapper', disposeKeyValue);
        wrappers.set(dispose, {
            id: dispose,
            key: disposeKeyValue,
            kind: 'dispose',
            abi: table.abi([], unitLayout),
            environment,
            captures: captures.map(layout),
            ownership: 'drop-captures-and-free',
        });
        const result = { environment, dispose };
        environments.set(g.key, result);
        return result;
    }
    // A callable type's physical record follows from its entry ABIs alone, so member
    // environments (which may capture values of the same type) can name it while the
    // type's member entries are still being built.
    const typeLayouts = new Map<string, string>();
    const sortedContracts = (g: Group): Contract[] =>
        [...g.contracts.values()].sort((a, b) => (contractKey(a) < contractKey(b) ? -1 : 1));
    function typeLayout(g: Group): string {
        const prior = typeLayouts.get(g.key);
        if (prior) return prior;
        const abis = sortedContracts(g).map((c) => contractAbi(g, c));
        const physical = table.record({ kind: 'callable', abis }, 'record', [
            { name: 'environment', kind: 'pointer' },
            { name: 'dispose', kind: 'code', abi: table.abi([], unitLayout) },
            ...abis.map((abi, n) => ({
                name: `invoke${n}`,
                kind: 'code' as const,
                abi,
            })),
        ]);
        typeLayouts.set(g.key, physical);
        return physical;
    }
    // Group keys are unique, so record identities need not wait for layouts.
    const callableId = (g: Group): string => concreteName('callable', callableKey(g.key));
    function callable(g: Group): CallableLayout {
        if (g.record) return g.record;
        if (g.building) return fail('Recursive callable ABI needs an explicit recursive signature');
        g.building = true;
        const { environment, dispose } = memberEnvironment(g);
        let entries: CallableLayout['entries'];
        let physical: string;
        if (g.descriptor.kind === 'callable') {
            // The type record declares its indirect-call ABIs without naming code.
            physical = typeLayout(g);
            entries = sortedContracts(g).map((c, index) => ({
                abi: contractAbi(g, c),
                field: `invoke${index}`,
            }));
        } else {
            // A member's record is its type's record. Members that may reach indirect
            // calls fill every entry with their own wrapper for that contract; a value
            // used only as a direct callee carries no entries.
            physical = typeLayout(typeGroup(g.type));
            const owner = callable(typeGroup(g.type));
            const listed = (members.get(g.type) ?? []).findIndex(
                (m) => memberKey(m) === memberKey(g.descriptor as CallableMember),
            );
            entries =
                listed < 0
                    ? []
                    : owner.entries.map((entry, index) => {
                          const contract = sortedContracts(typeGroup(g.type))[index]!;
                          const w = wrapper(
                              g,
                              {
                                  target: contract.targets![listed]!,
                                  arguments: contract.arguments,
                                  result: contract.result,
                                  borrowed: contract.borrowed,
                              },
                              environment,
                          );
                          if (w.abi !== entry.abi) return fail('Callable member ABI mismatch');
                          return { wrapper: w.id, abi: entry.abi, field: entry.field };
                      });
        }
        g.record = {
            id: callableId(g),
            descriptor: g.descriptor,
            type: g.type,
            layout: physical,
            environment,
            dispose,
            entries,
        };
        g.building = false;
        return g.record;
    }
    const sorted = <T extends { id: string }>(xs: T[]): T[] =>
        xs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const lowerBody = (
        currentUnit: string,
        body: IRBlock,
        record: Pick<RepresentationVariant, 'values' | 'calls'>,
        divergentResult: ValueRepresentation,
    ): ConcreteBlock => {
        const values = new Map(record.values.map((v) => [v.value, v.representation]));
        const lent = lentArguments(body);
        const released = releasingCalls(body);
        const calls = new Map(
            record.calls.map((c) => [
                c.value,
                { ...c, borrowed: lent.get(c.value) ?? [] } as Contract & typeof c,
            ]),
        );
        /** How a lens-valued branch joins the lenses of its arms. */
        const selected = (
            i: Extract<IRBlock['instructions'][number], { op: 'case' | 'case-focus' }>,
        ) =>
            i.out.type.tag === 'flow'
                ? {
                      lensJoin: {
                          kind: 'selected' as const,
                          arms: i.cases.map(
                              (c) =>
                                  (
                                      values.get(c.body.result)! as {
                                          kind: 'lens';
                                          shape: string;
                                      }
                                  ).shape,
                          ),
                          result: (values.get(i.out.id)! as { kind: 'lens'; shape: string }).shape,
                      },
                  }
                : {};
        const lower = (b: IRBlock, fallback = divergentResult): ConcreteBlock => ({
            origin: b.origin,
            result: b.result,
            layout: layout(b.diverges ? fallback : values.get(b.result)!),
            cleanup: structuredClone(b.cleanup),
            ...(b.diverges ? { diverges: true as const } : {}),
            instructions: b.instructions.map((i): ConcreteInstruction => {
                if (i.op === 'borrow' || i.op === 'bind' || i.op === 'trap')
                    return structuredClone(i);
                const out = { ...i.out, layout: layout(values.get(i.out.id)!) };
                if (i.op === 'aslens') return { ...i, out, cleanup: lower(i.cleanup) };
                if (i.op === 'scope')
                    return {
                        ...i,
                        out,
                        body: lower(i.body, values.get(i.out.id) ?? divergentResult),
                    };
                if (i.op === 'loop') {
                    const { each, ...loop } = i;
                    return {
                        ...loop,
                        out,
                        body: lower(i.body, values.get(i.out.id) ?? divergentResult),
                        ...(each
                            ? {
                                  each:
                                      each.kind === 'table'
                                          ? fail('A loop over a table was not refused')
                                          : {
                                                list: each.list,
                                                element: {
                                                    ...each.element,
                                                    layout: layout(values.get(each.element.id)!),
                                                },
                                            },
                              }
                            : {}),
                    };
                }
                if (i.op === 'try')
                    return {
                        op: 'try',
                        origin: i.origin,
                        out,
                        ...(i.masked ? { masked: i.masked } : {}),
                        body: lower(i.body, values.get(i.out.id) ?? divergentResult),
                        caught: {
                            id: i.caught.id,
                            layout: layout(values.get(i.caught.id)!),
                        },
                        handler: lower(i.handler, values.get(i.out.id) ?? divergentResult),
                        forwarding: forwardingErrorRoutes(
                            i.handler,
                            i.caught.id,
                            i.caught.type.tag === 'plain'
                                ? [...(erasedCases(i.caught.type.value) ?? [])].map(
                                      ([name, items]) => ({ name, arity: items.length }),
                                  )
                                : [],
                        ),
                    };
                if (i.op === 'case-focus')
                    return {
                        ...i,
                        out,
                        cases: i.cases.map((c) => ({
                            ...c,
                            pattern: onePattern(c.pattern, i.origin),
                            written: onePattern(c.written, i.origin),
                            body: lower(c.body, values.get(i.out.id) ?? divergentResult),
                            // With every field keeping its type, the owner keeps its layout.
                            form:
                                focusShape(c).identityShaped &&
                                table.data(c.pattern.type) === table.data(c.written.type)
                                    ? ('in-place' as const)
                                    : ('rebuild' as const),
                        })),
                        ...selected(i),
                    };
                if (i.op === 'case')
                    return {
                        ...i,
                        out,
                        cases: i.cases.map((c) => ({
                            ...c,
                            body: lower(c.body, values.get(i.out.id) ?? divergentResult),
                        })),
                        ...selected(i),
                    };
                if (i.op === 'global' || i.op === 'closure') {
                    if (i.out.type.tag !== 'plain') return fail('Callable produced a lens');
                    const type = typeKey(i.out.type.value);
                    let member: CallableMember;
                    if (i.op === 'closure')
                        member = memberOf(
                            { unit: currentUnit, function: i.function },
                            i.captures.map((c) => values.get(c.value)!),
                        );
                    else {
                        const target = semantic.program.units.find(
                            (u) => u.definition === i.instance.definition,
                        );
                        const entry = target?.entry.instructions[0];
                        member =
                            target && entry?.op === 'closure'
                                ? memberOf({ unit: target.id, function: entry.function }, [])
                                : nativeMember(i.instance);
                    }
                    const c = callable(memberGroup(member, type));
                    return {
                        op: 'make-callable',
                        origin: i.origin,
                        out,
                        callable: c.id,
                        captures: i.op === 'closure' ? i.captures : [],
                    };
                }
                if (i.op === 'native') {
                    const g = memberGroup(nativeMember(i.instance), typeKey(i.instance.type));
                    const w = wrapper(g, calls.get(i.out.id)!, memberEnvironment(g).environment);
                    return { ...i, out, wrapper: w.id, abi: w.abi };
                }
                if (i.op === 'call') {
                    const contract = calls.get(i.out.id)!;
                    const calleeValue = values.get(i.callee)!;
                    if (calleeValue.kind !== 'callable')
                        return fail('Call operand is not callable');
                    const releases = released.get(i.out.id);
                    if (contract.callee) {
                        // A direct call: the member's exact wrapper, not a record entry.
                        const g = memberGroup(contract.callee, calleeValue.type);
                        const w = wrapper(g, contract, memberEnvironment(g).environment);
                        return {
                            op: 'invoke',
                            origin: i.origin,
                            out,
                            callee: i.callee,
                            args: i.args,
                            ...(i.share ? { share: true as const } : {}),
                            ...(releases ? { released: releases } : {}),
                            ...(i.unwind ? { unwind: structuredClone(i.unwind) } : {}),
                            ...(i.uncaught ? { uncaught: true as const } : {}),
                            wrapper: w.id,
                            abi: w.abi,
                        };
                    }
                    const g = typeGroup(calleeValue.type),
                        c = callable(g);
                    const index = sortedContracts(g).findIndex(
                        (candidate) => contractKey(candidate) === contractKey(contract),
                    );
                    const entry = c.entries[index] ?? fail('Missing invocation slot');
                    return {
                        op: 'invoke',
                        origin: i.origin,
                        out,
                        callee: i.callee,
                        args: i.args,
                        ...(i.share ? { share: true as const } : {}),
                        ...(releases ? { released: releases } : {}),
                        ...(i.unwind ? { unwind: structuredClone(i.unwind) } : {}),
                        ...(i.uncaught ? { uncaught: true as const } : {}),
                        abi: entry.abi,
                        field: entry.field,
                    };
                }
                return { ...i, out };
            }),
        });
        return lower(body);
    };
    const code: ConcreteCode[] = analysis.variants.map((v) => {
        const u = units.get(v.unit)!,
            fn = u.functions.find((f) => f.id === v.function)!;
        const c = memberEnvironment(
            memberGroup(memberOf({ unit: u.id, function: fn.id }, v.captures), typeKey(fn.type)),
        );
        return {
            id: codeName(v.id),
            unit: u.id,
            function: fn.id,
            abi: table.abi(
                v.arguments.map(layout),
                layout(v.result),
                errorLayout(typeKey(fn.type)),
                borrowedParameters(fn),
            ),
            environment: c.environment,
            captures: fn.captures.map((c, i) => ({
                place: c.place,
                layout: layout(v.captures[i]!),
            })),
            parameters: fn.parameters.map((p, i) => ({
                ...p,
                layout: layout(v.arguments[i]!),
            })),
            body: lowerBody(u.id, fn.body, v, v.result),
        };
    });
    const entries: string[] = [];
    analysis.entries.forEach((e, i) => {
        const exported = analysis.exports.find((x) => x.entry === i);
        if (exported) {
            entries.push(codeName(exported.variant));
            return;
        }
        const id = concreteName('entry', entryKey(targetKey(semantic.target), graphKey, e.unit, i));
        entries.push(id);
        code.push({
            id,
            unit: e.unit,
            abi: table.abi([], layout(analysis.roots[i]!.result)),
            environment: unitLayout,
            captures: [],
            parameters: [],
            body: lowerBody(e.unit, units.get(e.unit)!.entry, e, analysis.roots[i]!.result),
        });
    });
    groups.forEach(callable);
    const published = semantic.published?.map((type) => table.data(type));
    const publishedFunctions = functions.map(({ type }): PublishedFunction => {
        const g = typeGroup(typeKey(type));
        const contract = hostCalls.get(type);
        const called = { type, layout: callable(g).layout };
        if (!contract) return called;
        const key = contractKey(contract);
        const { abi, field } =
            callable(g).entries[sortedContracts(g).findIndex((c) => contractKey(c) === key)]!;
        return {
            ...called,
            call: publishedCall(type, abi, field, (t) => table.data(t)),
        };
    });
    const finished = table.finish();
    const output: ConcreteProgram = {
        schemaVersion: 1,
        target: semantic.target,
        graphKey,
        semantic,
        analysis,
        layouts: finished.layouts,
        abis: finished.abis,
        wrappers: sorted([...wrappers.values()]),
        callables: sorted([...groups.values()].map((g) => g.record!)),
        code: sorted(code),
        entries,
        forward: {
            layouts: finished.forward,
            abis: finished.abis.map((a) => a.id).sort(),
            code: code.map((c) => c.id).sort(),
        },
        ...(published ? { published } : {}),
        ...(publishedFunctions.length ? { publishedFunctions } : {}),
        ...(hostOperations.size ? { hostOperations: [...hostOperations].sort() } : {}),
    };
    if (verifyIR) verifyConcreteProgram(output);
    return freezeTree(output);
}

export type ConcreteCompileOptions = {
    optimization?: OptimizationOptions;
    optimizationMemo?: OptimizationMemo;
    specializeLenses?: readonly string[];
    maxInstances?: number;
    /** See `specializeOptimizedProgram`. */
    lendsAlways?: boolean;
    /** See `inferRepresentations`. */
    replaceable?: boolean;
    /** See `specializeOptimizedProgram`. Their layouts are `ConcreteProgram.published`. */
    published?: readonly SemanticType[];
    maxVariants?: number;
    maxWorkItems?: number;
    layoutDefinitions?: readonly NominalLayoutDefinition[];
    /** Stable identities of hosted operations, whose wrappers become `kind: 'host'`. */
    hostOperations?: readonly string[];
};

/** Compatibility facade for generic typed callers. */
export function compileConcreteProgram(
    generic: TypedProgram,
    target: TargetConfig,
    roots: readonly (SpecializationRoot & {
        parameters?: EntryRepresentationArgument[];
    })[],
    options: ConcreteCompileOptions = {},
): ConcreteProgram {
    return compileOptimizedConcreteProgram(
        prepareProgram(generic, options.optimization, options.optimizationMemo),
        target,
        roots,
        options,
    );
}

/** Specialization receives the verified generic boundary exactly once. */
export function compileOptimizedConcreteProgram(
    optimized: OptimizedProgram,
    target: TargetConfig,
    roots: readonly (SpecializationRoot & {
        parameters?: EntryRepresentationArgument[];
    })[],
    options: ConcreteCompileOptions = {},
): ConcreteProgram {
    if (verifyIR) verifyOptimizedProgram(optimized);
    const semantic = specializeOptimizedProgram(optimized, target, roots, {
        maxInstances: options.maxInstances,
        lendsAlways: options.lendsAlways,
        published: options.published,
    });
    const analysis = inferRepresentations(semantic, {
        specializeLenses: options.specializeLenses,
        maxVariants: options.maxVariants,
        maxWorkItems: options.maxWorkItems,
        layoutDefinitions: options.layoutDefinitions,
        replaceable: options.replaceable,
        entryArguments: roots.flatMap((r, i) =>
            r.parameters ? [{ unit: semantic.roots[i]!, entry: i, arguments: r.parameters }] : [],
        ),
    });
    return lowerConcreteProgram(semantic, analysis, new Set(options.hostOperations ?? []));
}
