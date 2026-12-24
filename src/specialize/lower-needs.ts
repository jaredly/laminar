/**
 * Writes dependencies out of a specialized program, where every row is known. A function that
 * needs anything takes a record of the entries it can read as a hidden first parameter; calls
 * pass it, and `#name` and `inject` become reads and constructions of such records. The result
 * is ordinary IR, with records, so no later stage knows about dependencies.
 */
import { oncePerType } from '../core/intern.ts';
import { semanticRecord, type SemanticFlow, type SemanticType } from '../frontend/elaborated.ts';
import { BackendDiagnostic } from '../backend/target.ts';
import {
    irPlain,
    irUnit,
    mapSemantic,
    nestedBlocks,
    typeKey,
    type Cleanup,
    type Instruction,
    type IRBlock,
    type IRFunction,
    type IRPattern,
    type IRScheme,
    type IRUnit,
    type SlotRef,
    type TypedProgram,
    type UnwindStep,
    type ValueId,
} from '../typed-ir/typed-ir.ts';
import { alsoDropping } from '../ir-unwind.ts';
import { nativeDefinition } from '../definition-names.ts';

const NATIVE_DUP = nativeDefinition('dup');

type Entry = { name: string; type: SemanticType };
type FunctionType = SemanticType & { tag: 'fn' };
/** The record a block's code can read: where it is stored, and its entries. */
type Ambient = { place?: string; entries: Entry[] };

const fail = (code: string, message: string, origin?: string): never => {
    throw new BackendDiagnostic(code, message, origin);
};

/** The entries a row lets code read: the first of each name. */
const readable = (row: SemanticType | undefined): Entry[] => {
    if (!row || row.tag !== 'needs') return [];
    const seen = new Set<string>();
    return row.entries.filter((e) => !seen.has(e.name) && !!seen.add(e.name));
};
const recordOf = (entries: Entry[]): SemanticType => semanticRecord(entries);
const shared = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value, mode: 'shared' });

/** A function type with its needs written as a first parameter. Open rows are left alone. */
function lowerType(t: SemanticType): SemanticType {
    const flow = (f: SemanticFlow): SemanticFlow =>
        f.tag === 'plain'
            ? { ...f, value: lowerType(f.value) }
            : { ...f, read: lowerType(f.read), write: lowerType(f.write) };
    switch (t.tag) {
        case 'variable':
            return t;
        case 'con':
            return { ...t, args: t.args.map(lowerType) };
        case 'tuple':
            return { ...t, items: t.items.map(lowerType) };
        case 'union':
            return { ...t, row: lowerType(t.row) };
        case 'record':
            return {
                ...t,
                fields: t.fields.map((f) => ({ name: f.name, type: lowerType(f.type) })),
            };
        case 'needs':
            // A union's row argument. Its layouts are derived before specialization.
            return readable(t).length
                ? fail(
                      'unsupported-needs-in-union',
                      'A union holding a function that needs dependencies cannot be compiled yet',
                  )
                : irUnit();
        case 'fn': {
            const lowered: FunctionType = {
                ...t,
                args: t.args.map(flow),
                result: flow(t.result),
                ...(t.throws ? { throws: lowerType(t.throws) } : {}),
            };
            if (t.needs?.tag === 'variable') return lowered;
            const entries = readable(t.needs);
            delete lowered.needs;
            if (entries.length)
                lowered.args = [shared(lowerType(recordOf(entries))), ...lowered.args];
            return lowered;
        }
    }
}

/** Every type in a structure, whatever holds it. */
function lowerTypes<T>(value: T): T {
    const visit = (child: unknown): unknown =>
        Array.isArray(child)
            ? child.map(visit)
            : child && typeof child === 'object'
              ? lower(child)
              : child;
    const lower = oncePerType((child) => {
        const node = child as Record<string, unknown>;
        return ['variable', 'con', 'tuple', 'record', 'needs', 'fn'].includes(String(node.tag))
            ? lowerType(child as SemanticType)
            : Object.fromEntries(Object.entries(node).map(([k, v]) => [k, visit(v)]));
    });
    return visit(value) as T;
}

/** Import signatures as the lowered program uses them: constructors may state needs. */
export const lowerImportNeeds = (imports: IRScheme[]): IRScheme[] =>
    imports.map((i) => ({ ...i, type: lowerType(i.type) }));

const throwsKey = (t: FunctionType): string => (t.throws ? typeKey(t.throws) : '');

export function lowerNeeds(program: TypedProgram, imports: readonly IRScheme[]): TypedProgram {
    const dup = imports.find((i) => i.definition === NATIVE_DUP);
    let usedDup = false;

    const lowerUnit = (unit: IRUnit): IRUnit => {
        let next = 0;
        const fresh = (kind: string) => `${unit.id}/needs-${kind}${next++}`;
        const types = new Map<ValueId, SemanticType>();
        const index = (b: IRBlock): void =>
            b.instructions.forEach((i) => {
                if ('out' in i && i.out.type.tag === 'plain') types.set(i.out.id, i.out.type.value);
                if (i.op === 'try' && i.caught.type.tag === 'plain')
                    types.set(i.caught.id, i.caught.type.value);
                nestedBlocks(i).forEach(index);
            });
        index(unit.entry);
        unit.functions.forEach((f) => index(f.body));
        const typeOf = (id: ValueId, origin: string) =>
            types.get(id) ?? fail('needs-lowering', 'A value has no type', origin);
        const functionType = (t: SemanticType, origin: string): FunctionType =>
            t.tag === 'fn' ? t : fail('needs-lowering', 'Expected a function', origin);
        /** Values that turned out to need no instruction of their own. */
        const renamed = new Map<ValueId, ValueId>();
        const wrappers: IRFunction[] = [];

        const emit = (
            into: Instruction[],
            origin: string,
            operation: object,
            type: SemanticFlow,
            id: ValueId = fresh('value'),
        ): ValueId => {
            into.push({ ...operation, origin, out: { id, type } } as Instruction);
            return id;
        };
        const move = (
            into: Instruction[],
            origin: string,
            place: string,
            type: SemanticType,
        ): ValueId => emit(into, origin, { op: 'move', slot: { place, path: [] } }, irPlain(type));
        const drop = (place: string): Cleanup => ({
            kind: 'drop-place',
            slot: { place, path: [] },
        });
        const bind = (place: string, type: SemanticType): IRPattern => ({
            kind: 'bind',
            type,
            slot: { place, path: [] },
        });
        /** A copy of stored data: shared, which nothing writes, unless it must be its own. */
        const read = (
            into: Instruction[],
            origin: string,
            slot: SlotRef,
            type: SemanticType,
            result: SemanticFlow,
            id?: ValueId,
        ): ValueId => {
            const scheme = dup ?? fail('needs-lowering', 'The program has no `dup`', origin);
            usedDup = true;
            const generic = functionType(scheme.type, origin);
            const argument = generic.args[0];
            if (argument?.tag !== 'flow' || argument.read.tag !== 'variable')
                return fail('needs-lowering', 'Unexpected `dup` signature', origin);
            const parameters = new Map<string, SemanticType>([[argument.read.id, type]]);
            if (argument.replaceability?.tag === 'variable')
                parameters.set(argument.replaceability.id, {
                    tag: 'con',
                    name: '$replaceable',
                    args: [],
                });
            const signature = mapSemantic(scheme.type, (v) => parameters.get(v));
            const focus = emit(
                into,
                origin,
                { op: 'acquire', slot },
                { tag: 'flow', read: type, write: type },
            );
            const callee = emit(
                into,
                origin,
                {
                    op: 'global',
                    instance: {
                        definition: scheme.definition,
                        arguments: scheme.quantified.map((parameter) => ({
                            parameter,
                            type:
                                parameters.get(parameter) ??
                                fail('needs-lowering', 'Unexpected `dup` parameter', origin),
                        })),
                        type: signature,
                    },
                },
                irPlain(signature),
            );
            const share = result.tag === 'plain' && result.mode === 'shared';
            return emit(
                into,
                origin,
                { op: 'call', callee, args: [focus], ...(share ? { share: true } : {}) },
                result,
                id,
            );
        };
        const entrySlot = (ambient: Ambient, name: string, origin: string): SlotRef => ({
            place: ambient.place ?? fail('needs-lowering', `Nothing provides ${name} here`, origin),
            path: [name],
        });
        /** Reads of `names` from the ambient record. */
        const reads = (
            into: Instruction[],
            origin: string,
            ambient: Ambient,
            wanted: Entry[],
            copies: boolean,
        ): Map<string, ValueId> =>
            new Map(
                wanted.map((e) => [
                    e.name,
                    read(
                        into,
                        origin,
                        entrySlot(ambient, e.name, origin),
                        e.type,
                        copies ? irPlain(e.type) : shared(e.type),
                    ),
                ]),
            );
        const record = (
            into: Instruction[],
            origin: string,
            entries: Entry[],
            values: Map<string, ValueId>,
        ): ValueId => {
            const type = recordOf(entries);
            const items = type.tag === 'record' ? type.fields.map((f) => values.get(f.name)!) : [];
            return emit(into, origin, { op: 'tuple', items }, shared(type));
        };
        /** The record to hand a callee that reads `wanted`. */
        const supplyRecord = (
            into: Instruction[],
            origin: string,
            ambient: Ambient,
            wanted: Entry[],
            copies: boolean,
        ): ValueId => {
            const type = recordOf(wanted);
            if (ambient.place && typeKey(type) === typeKey(recordOf(ambient.entries)))
                return read(
                    into,
                    origin,
                    { place: ambient.place, path: [] },
                    type,
                    copies ? irPlain(type) : shared(type),
                );
            return record(into, origin, wanted, reads(into, origin, ambient, wanted, copies));
        };

        /**
         * A closure around the function value `inner` that either ignores the dependencies it
         * is given (`widen`), or passes on the ones it was built with (`supply`).
         */
        const adapter = (
            into: Instruction[],
            origin: string,
            out: { id: ValueId; type: SemanticFlow },
            inner: ValueId,
            captured?: { value: ValueId; type: SemanticType },
        ): void => {
            const id = `${out.id}/adapter`;
            const type = functionType(
                out.type.tag === 'plain'
                    ? out.type.value
                    : fail('needs-lowering', 'An adapter is not a function', origin),
                origin,
            );
            const held = typeOf(inner, origin);
            const innerPlace = `${id}/inner`,
                recordPlace = `${id}/record`;
            const ignored = readable(type.needs);
            const parameters = type.args.map((arg, n) => ({
                place: `${id}/a${n}`,
                type:
                    arg.tag === 'plain'
                        ? arg.value
                        : fail(
                              'unsupported-dependency',
                              'A function with lens parameters cannot be adapted',
                              origin,
                          ),
            }));
            const instructions: Instruction[] = [];
            const callee = move(instructions, origin, innerPlace, held);
            const args = [
                ...(captured ? [move(instructions, origin, recordPlace, captured.type)] : []),
                ...parameters.map((p) => move(instructions, origin, p.place, p.type)),
            ];
            // Everything it holds has gone to the call, so a throw has nothing left to do.
            const throws = held.tag === 'fn' && !!held.throws;
            const result = emit(
                instructions,
                origin,
                { op: 'call', callee, args, ...(throws ? { unwind: [] } : {}) },
                type.result,
            );
            const ignoredPlace = `${id}/ignored`;
            wrappers.push({
                id,
                origin,
                // Written lowered, apart from the types, which are lowered with the rest.
                type,
                captures: [
                    { place: innerPlace, type: held },
                    ...(captured ? [{ place: recordPlace, type: captured.type }] : []),
                ],
                parameters: [
                    ...(ignored.length ? [{ pattern: bind(ignoredPlace, recordOf(ignored)) }] : []),
                    ...parameters.map((p) => ({ pattern: bind(p.place, p.type) })),
                ],
                body: {
                    origin,
                    instructions,
                    result,
                    cleanup: [
                        ...(ignored.length ? [drop(ignoredPlace)] : []),
                        ...parameters.map((p) => drop(p.place)),
                        drop(innerPlace),
                        ...(captured ? [drop(recordPlace)] : []),
                    ],
                },
            });
            into.push({
                op: 'closure',
                origin,
                function: id,
                captures: [
                    { place: innerPlace, value: inner },
                    ...(captured ? [{ place: recordPlace, value: captured.value }] : []),
                ],
                out,
            });
        };

        const block = (b: IRBlock, ambient: Ambient): IRBlock => {
            const out: Instruction[] = [];
            const name = (id: ValueId) => renamed.get(id) ?? id;
            /** `i` with its operands renamed. Places and types are not operands. */
            const operands = (i: any): any => ({
                ...i,
                ...(i.value !== undefined && typeof i.value === 'string'
                    ? { value: name(i.value) }
                    : {}),
                ...(i.items ? { items: i.items.map(name) } : {}),
                ...(i.callee ? { callee: name(i.callee) } : {}),
                ...(i.args ? { args: i.args.map(name) } : {}),
                ...(i.lens ? { lens: name(i.lens) } : {}),
                ...(i.initial ? { initial: name(i.initial) } : {}),
                ...(i.unwind
                    ? {
                          unwind: i.unwind.map((s: UnwindStep) =>
                              s.kind === 'discard' ? { ...s, value: name(s.value) } : s,
                          ),
                      }
                    : {}),
                ...(i.captures
                    ? {
                          captures: i.captures.map((c: any) => ({ ...c, value: name(c.value) })),
                      }
                    : {}),
                ...(i.parts
                    ? {
                          parts: i.parts.map((p: any) => ({
                              ...p,
                              ...(typeof p.value === 'string' ? { value: name(p.value) } : {}),
                              ...(p.source?.value
                                  ? { source: { value: name(p.source.value) } }
                                  : {}),
                          })),
                      }
                    : {}),
            });
            for (const original of b.instructions) {
                // A `constant`'s value is data, not an operand.
                const i: Instruction = original.op === 'constant' ? original : operands(original);
                if (i.op === 'need') {
                    const type =
                        i.out.type.tag === 'plain'
                            ? i.out.type.value
                            : fail('needs-lowering', 'A dependency is not data', i.origin);
                    read(
                        out,
                        i.origin,
                        entrySlot(ambient, i.name, i.origin),
                        type,
                        i.out.type,
                        i.out.id,
                    );
                } else if (i.op === 'inject') {
                    const entry = { name: i.name, type: typeOf(i.value, i.origin) };
                    const kept = ambient.entries.filter((e) => e.name !== i.name);
                    const entries = [entry, ...kept];
                    const place = fresh('record');
                    const setup: Instruction[] = [];
                    const values = reads(setup, i.origin, ambient, kept, false);
                    values.set(i.name, i.value);
                    const value = record(setup, i.origin, entries, values);
                    setup.push({
                        op: 'bind',
                        origin: i.origin,
                        value,
                        pattern: bind(place, recordOf(entries)),
                    });
                    const body = alsoDropping(block(i.body, { place, entries }), [drop(place)]);
                    out.push({
                        op: 'scope',
                        origin: i.origin,
                        out: i.out,
                        body: {
                            ...body,
                            instructions: [...setup, ...body.instructions],
                            cleanup: body.diverges ? [] : [...body.cleanup, drop(place)],
                        },
                    });
                } else if (i.op === 'supply' || i.op === 'widen') {
                    const held = functionType(typeOf(i.value, i.origin), i.origin);
                    const target = functionType(typeOf(i.out.id, i.origin), i.origin);
                    // A widening that only lets it throw more leaves its needs as they were.
                    const wanted = readable(
                        i.op === 'supply'
                            ? held.needs
                            : readable(held.needs).length
                              ? undefined
                              : target.needs,
                    );
                    // One that may now be said to throw more needs code that says so too.
                    const wider = i.op === 'widen' && throwsKey(held) !== throwsKey(target);
                    if (!wanted.length && !wider) renamed.set(i.out.id, i.value);
                    else if (i.op === 'widen') adapter(out, i.origin, i.out, i.value);
                    else {
                        const value = supplyRecord(out, i.origin, ambient, wanted, false);
                        adapter(out, i.origin, i.out, i.value, {
                            value,
                            type: recordOf(wanted),
                        });
                    }
                } else if (i.op === 'call') {
                    const callee = functionType(typeOf(i.callee, i.origin), i.origin);
                    const wanted = readable(callee.needs);
                    if (!wanted.length) out.push(i);
                    else {
                        // A spawned task shares nothing that its spawner could change.
                        const value = supplyRecord(out, i.origin, ambient, wanted, !!i.detached);
                        out.push({ ...i, args: [value, ...i.args] });
                    }
                } else if (i.op === 'scope') out.push({ ...i, body: block(i.body, ambient) });
                else if (i.op === 'try')
                    out.push({
                        ...i,
                        body: block(i.body, ambient),
                        handler: block(i.handler, ambient),
                    });
                else if (i.op === 'aslens')
                    out.push({ ...i, cleanup: block(i.cleanup, { entries: [] }) });
                else if (i.op === 'case')
                    out.push({
                        ...i,
                        cases: i.cases.map((c) => ({ ...c, body: block(c.body, ambient) })),
                    });
                else if (i.op === 'case-focus')
                    out.push({
                        ...i,
                        cases: i.cases.map((c) => ({ ...c, body: block(c.body, ambient) })),
                    });
                else out.push(i);
            }
            return { ...b, instructions: out, result: name(b.result) };
        };

        const functions = unit.functions.map((f): IRFunction => {
            const entries = readable(f.type.needs);
            if (!entries.length) return { ...f, body: block(f.body, { entries }) };
            const place = `${f.id}/needs`;
            const body = alsoDropping(block(f.body, { place, entries }), [drop(place)]);
            return {
                ...f,
                parameters: [{ pattern: bind(place, recordOf(entries)) }, ...f.parameters],
                body: { ...body, cleanup: body.diverges ? [] : [...body.cleanup, drop(place)] },
            };
        });
        const entry = block(unit.entry, { entries: [] });
        const signature = { ...unit.signature };
        // The hidden parameter comes first, so the others move along.
        if (
            signature.callsOnce &&
            signature.type.tag === 'fn' &&
            readable(signature.type.needs).length
        )
            signature.callsOnce = signature.callsOnce.map((n) => n + 1);
        return lowerTypes({ ...unit, signature, functions: [...functions, ...wrappers], entry });
    };

    const units = program.units.map(lowerUnit);
    const present = new Set(program.imports.map((i) => i.definition));
    return {
        ...program,
        imports: lowerImportNeeds([
            ...program.imports,
            ...(usedDup && !present.has(NATIVE_DUP) ? [dup!] : []),
        ]),
        units,
    };
}
