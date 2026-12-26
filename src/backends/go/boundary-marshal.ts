import type {
    GoBoundaryExportPlan,
    GoBoundaryOptions,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    goUnionNames,
    goUnionTypeName,
    LM_WIRE_MAX_DEPTH,
    mapConcreteCase,
    wireDeep,
} from '@/src/backend/boundary-wire.ts';
import type { ConcreteABI, ConcreteWrapper } from '@/src/concrete-ir/concrete-ir.ts';
import { goText } from './lower/code.ts';
import { failureType, hotImports, hotName, hotTable } from './lower/hot.ts';
import { unsupported } from './lower/layouts.ts';
import type { GoLowering } from './lower/module.ts';
import { cancelled } from './lower/native-failures.ts';
import type { GoFile, GoFunction, Statement } from './syntax.ts';

/** The conversions made so far between the wire types of one platform boundary and Go values. */
export type BoundaryMarshal = {
    readonly boundary: GoBoundaryOptions;
    /** Conversions, host wrappers and entries, in the order they are printed in. */
    readonly functions: GoFunction[];
    /** The conversion of each plan, layout and direction. */
    readonly names: Map<string, string>;
    readonly taken: Set<string>;
    /** How many names `wireVar` has made. */
    variables: number;
};
type Direction = 'in' | 'out';
type Plan<Kind extends WireValuePlan['kind']> = Extract<WireValuePlan, { kind: Kind }>;
/**
 * A conversion being written, between the wire type `wire` and the type `concrete` of a layout.
 * `body` is its body so far, which returns the converted value and whether it was valid.
 */
type Conversion = {
    layoutId: string;
    direction: Direction;
    concrete: string;
    wire: string;
    body: Statement[];
};

function goWireType(plan: WireValuePlan): string {
    switch (plan.kind) {
        case 'unit':
            return 'struct{}';
        case 'bool':
            return 'bool';
        case 'u8':
            return 'uint8';
        case 'u32':
            return 'uint32';
        case 'int':
            return 'int64';
        case 'u64':
            return 'uint64';
        case 'float':
            return 'float64';
        case 'string':
            return 'string';
        case 'bytes':
            return '[]byte';
        case 'resource':
            return 'uint64';
        case 'record':
            return `Lm_${plan.fingerprint}`;
        case 'union':
            return goUnionTypeName(plan.fingerprint);
        case 'ref':
            return plan.target === 'union'
                ? goUnionTypeName(plan.fingerprint)
                : `Lm_${plan.fingerprint}`;
        case 'list':
            return `[]${goWireType(plan.element)}`;
    }
}

const goWireField = (plan: { hex: string }): string => `F_${plan.hex}`;

function goZeroWire(plan: WireValuePlan): string {
    switch (plan.kind) {
        case 'unit':
            return 'struct{}{}';
        case 'bool':
            return 'false';
        case 'string':
            return '""';
        case 'bytes':
        case 'list':
            return 'nil';
        case 'record':
        case 'union':
            return `${goWireType(plan)}{}`;
        case 'ref':
            return 'nil';
        default:
            return '0';
    }
}

const wireVar = (marshal: BoundaryMarshal, base: string): string => `${base}${marshal.variables++}`;

/** Declares what every platform boundary shares. */
export function startMarshalling(low: GoLowering, boundary: GoBoundaryOptions): BoundaryMarshal {
    const { declare } = low.registry;
    declare(
        'lmBoundaryFailure',
        failureType(
            low,
            'type lmBoundaryFailure struct { code string; message string }',
            'lmBoundaryFailure',
            ['f.code', 'f.message'],
        ),
    );
    // Platform unions 04: the deepest nesting of recursive values a conversion accepts (see
    // `LM_WIRE_MAX_DEPTH` in the generator). Only a recursive boundary has the constant.
    if (
        boundary.aggregates.some(
            (entry) => (entry.kind === 'record' || entry.kind === 'union') && entry.recursive,
        )
    )
        declare('lmWireMaxDepth', `const lmWireMaxDepth = ${LM_WIRE_MAX_DEPTH}`);
    return { boundary, functions: [], names: new Map(), taken: new Set(), variables: 0 };
}

/** The depth argument of a helper call (nothing when the plan does not involve recursion). */
const da = (plan: WireValuePlan, depth = 'depth'): string => (wireDeep(plan) ? `, ${depth}` : '');

/** The aggregate a `ref` names; its body is declared in the aggregate table. */
function refTarget(marshal: BoundaryMarshal, plan: Plan<'ref'>) {
    return (
        marshal.boundary.aggregates.find(
            (entry) => entry.kind === plan.target && entry.fingerprint === plan.fingerprint,
        ) ?? unsupported(`A reference to ${plan.fingerprint} has no declaration`)
    );
}

/**
 * A recursive reference held in a record field, union payload item or constructor slot is a
 * `*T`: never nil for a present value. Input rejects nil and converts the pointee one level
 * deeper; output converts the target one level deeper into fresh storage and returns its
 * address, so no pointer of the host's is kept and none of the program's is handed out.
 */
function refHelper(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: Plan<'ref'>,
    layoutId: string,
    direction: Direction,
): string {
    const { type, use } = low.names;
    const { zero } = low.code;
    const key = `ref:${direction}:${plan.fingerprint}:${layoutId}`;
    const cached = marshal.names.get(key);
    if (cached) return use(cached);
    let name = `lmBoundaryWireRef${direction === 'in' ? 'In' : 'Out'}_${plan.fingerprint}`;
    while (marshal.taken.has(name)) name += 'X';
    marshal.taken.add(name);
    marshal.names.set(key, name);
    const helper = name;
    low.registry.addHelper(
        helper,
        () => {
            const concrete = type(layoutId);
            const wire = goWireType(plan);
            const signature =
                direction === 'in'
                    ? `func ${helper}(value *${wire}, depth int) (${concrete}, bool)`
                    : `func ${helper}(value ${concrete}, depth int) (*${wire}, bool)`;
            const child = wireHelper(low, marshal, refTarget(marshal, plan), layoutId, direction);
            return {
                signature,
                body:
                    direction === 'in'
                        ? [
                              {
                                  head: 'if value == nil',
                                  body: [`return ${zero(layoutId)}, false`],
                              },
                              `return ${child}(*value, depth+1)`,
                          ]
                        : [
                              'node, ok := ' + `${child}(value, depth+1)`,
                              { head: 'if !ok', body: ['return nil, false'] },
                              'return &node, true',
                          ],
            };
        },
        marshal.functions,
    );
    return use(helper);
}

/** Generate (once) the wire<->concrete conversion for one plan at one concrete layout. */
function wireHelper(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: WireValuePlan,
    layoutId: string,
    direction: Direction,
): string {
    const { type, use } = low.names;
    const { zero } = low.code;
    // Platform unions 04, stage 8: a recursive reference is a pointer slot onto its target.
    if (plan.kind === 'ref') return refHelper(low, marshal, plan, layoutId, direction);
    const key = `${direction}:${plan.fingerprint}:${layoutId}`;
    const cached = marshal.names.get(key);
    if (cached) return use(cached);
    let name = `lmBoundaryWire${direction === 'in' ? 'In' : 'Out'}_${plan.fingerprint}`;
    while (marshal.taken.has(name)) name += 'X';
    marshal.taken.add(name);
    marshal.names.set(key, name);
    const helper = name;
    // What the helper's text mentions belongs to the helper, not to whoever asked for it.
    low.registry.addHelper(
        helper,
        () => {
            const concrete = type(layoutId);
            const wire = goWireType(plan);
            // A plan that involves recursion also takes the depth reached so far (a `ref` hop is one
            // level deeper); every other helper keeps its signature.
            const dp = wireDeep(plan) ? ', depth int' : '';
            const signature =
                direction === 'in'
                    ? `func ${helper}(value ${wire}${dp}) (${concrete}, bool)`
                    : `func ${helper}(value ${concrete}${dp}) (${wire}, bool)`;
            const body: Statement[] = [];
            // Every node of a type cycle is a level check: a value nested deeper than the cap (or a
            // host's cyclic pointer graph) is invalid instead of overflowing the stack.
            if ((plan.kind === 'record' || plan.kind === 'union') && plan.recursive)
                body.push({
                    head: `if depth >= ${use('lmWireMaxDepth')}`,
                    body: [
                        `return ${direction === 'in' ? zero(layoutId) : goZeroWire(plan)}, false`,
                    ],
                });
            convert(low, marshal, plan, { layoutId, direction, concrete, wire, body });
            return { signature, body };
        },
        marshal.functions,
    );
    return use(helper);
}

/** Write the body of one conversion. */
function convert(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: WireValuePlan,
    to: Conversion,
): void {
    if (plan.kind === 'resource') return convertResource(low, marshal, plan, to);
    if (plan.kind === 'list') return convertList(low, marshal, plan, to);
    if (plan.kind === 'union') return convertUnion(low, marshal, plan, to);
    if (plan.kind !== 'record') return convertScalar(low, marshal, plan, to);
    const concrete = low.layouts.layout(to.layoutId);
    const held =
        concrete.kind === 'union' && concrete.fields.length === 1 ? concrete.fields[0]! : undefined;
    if (held && held.kind !== 'code' && held.kind !== 'tag' && held.layout)
        convertWrapped(
            low,
            marshal,
            plan,
            { layout: held.layout, boxed: held.kind === 'pointer' },
            to,
        );
    else convertRecord(low, marshal, plan, to);
}

/**
 * A resource is a one-case wrapper around its handle scalar; a borrowed `~Resource`
 * is the ordinary lens struct. Both project to the wire handle before the host call.
 */
function convertResource(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: WireValuePlan,
    { body, concrete, direction, layoutId }: Conversion,
): void {
    const { tagValue } = low.names;
    const concreteLayout = low.layouts.layout(layoutId);
    if (concreteLayout.kind === 'record') {
        const read = concreteLayout.fields.find((field) => field.name === 'read');
        const readLayout =
            read && read.kind !== 'code' && read.kind !== 'tag' ? read.layout : undefined;
        if (direction === 'in' || !readLayout)
            return unsupported('A resource borrow has no wire conversion');
        const child = wireHelper(low, marshal, plan, readLayout, 'out');
        body.push(
            { head: 'if value.read == nil', body: ['return 0, false'] },
            `return ${child}(*value.read)`,
        );
        return;
    }
    if (concreteLayout.kind === 'union' && concreteLayout.fields.length === 1) {
        const tag = tagValue(layoutId, 0);
        if (direction === 'in') body.push(`return ${concrete}{tag: ${tag}, v0: value}, true`);
        else
            body.push(
                { head: `if value.tag != ${tag}`, body: ['return 0, false'] },
                'return value.v0, true',
            );
        return;
    }
    return unsupported('A resource needs a one-case concrete layout');
}

/**
 * What a list holds on the wire, the depth its conversion is given, and the locals of the loop over
 * it. A chain has no use for `item`.
 */
type WireItems = {
    plan: WireValuePlan;
    depth: string;
    out: string;
    ok: string;
    index: string;
    item: string;
};

/**
 * A host slice and a concrete vector or boxed cons chain. Both directions copy, so
 * no storage is shared with the host's slice, and neither recurses: chains are built
 * from the back and walked forward in loops, so any length converts.
 */
function convertList(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: Plan<'list'>,
    to: Conversion,
): void {
    // A `ref` element is stored in place in the slice, not behind a pointer slot, so the
    // list converts it with the target's own helper itself, one level deeper.
    const element =
        plan.element.kind === 'ref'
            ? { plan: refTarget(marshal, plan.element), depth: 'depth+1' }
            : { plan: plan.element, depth: 'depth' };
    const items = {
        ...element,
        out: wireVar(marshal, 'out'),
        ok: wireVar(marshal, 'ok'),
        index: wireVar(marshal, 'index'),
        item: wireVar(marshal, 'item'),
    };
    if (low.layouts.layout(to.layoutId).kind === 'vector') convertVector(low, marshal, items, to);
    else convertChain(low, marshal, items, to);
}

function convertVector(
    low: GoLowering,
    marshal: BoundaryMarshal,
    items: WireItems,
    { body, concrete, direction, layoutId, wire }: Conversion,
): void {
    const failure = direction === 'in' ? low.code.zero(layoutId) : 'nil';
    const { out, ok, index, item } = items;
    const helper = wireHelper(low, marshal, items.plan, low.layouts.element(layoutId), direction);
    body.push(
        {
            head: 'if len(value) == 0',
            body: [direction === 'in' ? `return ${concrete}{}, true` : 'return nil, true'],
        },
        `${out} := make(${direction === 'in' ? concrete : wire}, len(value))`,
        `var ${ok} bool`,
        {
            head: `for ${index}, ${item} := range value`,
            body: [
                `${out}[${index}], ${ok} = ${helper}(${item}${da(items.plan, items.depth)})`,
                { head: `if !${ok}`, body: [`return ${failure}, false`] },
            ],
        },
        `return ${out}, true`,
    );
}

function convertChain(
    low: GoLowering,
    marshal: BoundaryMarshal,
    items: WireItems,
    { body, concrete, direction, layoutId, wire }: Conversion,
): void {
    const { byId, layout } = low.layouts;
    const { tagValue, type } = low.names;
    const failure = direction === 'in' ? low.code.zero(layoutId) : 'nil';
    const { out, ok, index } = items;
    const cons = mapConcreteCase((id) => byId.get(id), layoutId, {
        name: 'cons',
        payload: [0, 1],
    });
    const nil = mapConcreteCase((id) => byId.get(id), layoutId, {
        name: 'nil',
        payload: [],
    });
    if (
        layout(layoutId).kind !== 'union' ||
        !cons ||
        !nil ||
        cons.storage !== 'boxed' ||
        !cons.payloadLayout ||
        !cons.items[0]
    )
        return unsupported('A wire list needs a vector or a boxed cons list layout');
    const headLayout = cons.items[0];
    const consTag = tagValue(layoutId, cons.index);
    const nilTag = tagValue(layoutId, nil.index);
    const consMember = `v${cons.index}`;
    const helper = wireHelper(low, marshal, items.plan, headLayout, direction);
    if (direction === 'in') {
        const cell = wireVar(marshal, 'cell');
        const head = wireVar(marshal, 'head');
        body.push(
            `${out} := ${concrete}{tag: ${nilTag}}`,
            `var ${ok} bool`,
            `var ${head} ${type(headLayout)}`,
            {
                head: `for ${index} := len(value) - 1; ${index} >= 0; ${index}--`,
                body: [
                    `${head}, ${ok} = ${helper}(value[${index}]${da(items.plan, items.depth)})`,
                    { head: `if !${ok}`, body: [`return ${failure}, false`] },
                    `${cell} := new(${type(cons.payloadLayout)})`,
                    `*${cell} = ${type(cons.payloadLayout)}{item0: ${head}, item1: ${out}}`,
                    `${out} = ${concrete}{tag: ${consTag}, ${consMember}: ${cell}}`,
                ],
            },
            `return ${out}, true`,
        );
    } else {
        const cursor = wireVar(marshal, 'cursor');
        const count = wireVar(marshal, 'count');
        const cell = wireVar(marshal, 'cell');
        body.push(
            `${count} := 0`,
            `${cursor} := value`,
            {
                head: `for ${cursor}.tag == ${consTag}`,
                body: [
                    {
                        head: `if ${cursor}.${consMember} == nil`,
                        body: [`return ${failure}, false`],
                    },
                    `${count}++`,
                    `${cursor} = ${cursor}.${consMember}.item1`,
                ],
            },
            {
                head: `if ${cursor}.tag != ${nilTag}`,
                body: [`return ${failure}, false`],
            },
            { head: `if ${count} == 0`, body: ['return nil, true'] },
            `${out} := make(${wire}, ${count})`,
            `var ${ok} bool`,
            `${cursor} = value`,
            {
                head: `for ${index} := 0; ${index} < ${count}; ${index}++`,
                body: [
                    `${cell} := ${cursor}.${consMember}`,
                    `${out}[${index}], ${ok} = ${helper}(${cell}.item0${da(items.plan, items.depth)})`,
                    { head: `if !${ok}`, body: [`return ${failure}, false`] },
                    `${cursor} = ${cell}.item1`,
                ],
            },
            `return ${out}, true`,
        );
    }
}

/**
 * A structural union. Public cases (one-based, canonical order) and the compiler's
 * concrete cases are matched by NAME only. Only the active case's payload is
 * validated and copied: inactive wire fields are ignored on input and left zero on
 * output, and an unknown or zero `Case` fails the conversion (an invalid-value fatal).
 */
function convertUnion(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: Plan<'union'>,
    { body, concrete, direction, layoutId, wire }: Conversion,
): void {
    const { byId, layout } = low.layouts;
    const { tagValue, type } = low.names;
    if (layout(layoutId).kind !== 'union')
        return unsupported('A wire union needs a concrete union layout');
    const names = goUnionNames(plan);
    const fail = `return ${direction === 'in' ? low.code.zero(layoutId) : goZeroWire(plan)}, false`;
    plan.cases.forEach((entry, caseIndex) => {
        const wireCase = names.cases[caseIndex]!;
        const mapped =
            mapConcreteCase((id) => byId.get(id), layoutId, entry) ??
            unsupported(`Union case ${entry.name} has no concrete storage`);
        const concreteTag = tagValue(layoutId, mapped.index);
        const member = `v${mapped.index}`;
        const itemLayout = (item: number) =>
            mapped.items[item] ?? unsupported(`Union case ${entry.name} lost a payload layout`);
        const arm: Statement[] = [];
        if (direction === 'in') {
            const construct = (contents?: string) =>
                `return ${concrete}{tag: ${concreteTag}${contents ? `, ${member}: ${contents}` : ''}}, true`;
            if (mapped.storage === 'none') {
                // A nullary case may still be boxed in the concrete layout; give it a
                // fresh empty cell so a later read never meets a nil pointer.
                const cell =
                    mapped.field.kind === 'pointer' && mapped.field.layout
                        ? `&${type(mapped.field.layout)}{}`
                        : undefined;
                arm.push(construct(cell));
            } else {
                const values = entry.payload.map((payload, item) => {
                    const value = wireVar(marshal, 'item');
                    const ok = wireVar(marshal, 'ok');
                    const helper = wireHelper(low, marshal, payload, itemLayout(item), 'in');
                    arm.push(
                        `${value}, ${ok} := ${helper}(value.${wireCase.fields[item]}${da(payload)})`,
                        {
                            head: `if !${ok}`,
                            body: [fail],
                        },
                    );
                    return value;
                });
                let contents: string;
                if (entry.payload.length === 1) contents = values[0]!;
                else {
                    const tuple = wireVar(marshal, 'tuple');
                    const tupleType = type(
                        mapped.payloadLayout ??
                            unsupported(`Union case ${entry.name} lost its payload tuple`),
                    );
                    arm.push(
                        `${tuple} := ${tupleType}{${values
                            .map((value, item) => `item${item}: ${value}`)
                            .join(', ')}}`,
                    );
                    contents = tuple;
                }
                if (mapped.storage === 'boxed') {
                    const box = wireVar(marshal, 'box');
                    arm.push(
                        `${box} := new(${type(mapped.payloadLayout!)})`,
                        `*${box} = ${contents}`,
                    );
                    contents = box;
                }
                arm.push(construct(contents));
            }
            body.push({ head: `if value.Case == ${wireCase.tag}`, body: arm });
        } else {
            const out = wireVar(marshal, 'out');
            const ok = wireVar(marshal, 'ok');
            arm.push(`var ${out} ${wire}`);
            if (mapped.storage !== 'none') {
                arm.push(`var ${ok} bool`);
                if (mapped.storage === 'boxed')
                    arm.push({ head: `if value.${member} == nil`, body: [fail] });
                entry.payload.forEach((payload, item) => {
                    const helper = wireHelper(low, marshal, payload, itemLayout(item), 'out');
                    const source =
                        entry.payload.length === 1
                            ? mapped.storage === 'boxed'
                                ? `*value.${member}`
                                : `value.${member}`
                            : `value.${member}.item${item}`;
                    arm.push(
                        `${out}.${wireCase.fields[item]}, ${ok} = ${helper}(${source}${da(payload)})`,
                        { head: `if !${ok}`, body: [fail] },
                    );
                });
            }
            arm.push(`${out}.Case = ${wireCase.tag}`, `return ${out}, true`);
            body.push({ head: `if value.tag == ${concreteTag}`, body: arm });
        }
    });
    // A zero, out-of-range or unknown tag: nothing was read from any payload.
    body.push(fail);
}

/** A record that the program declares as a type of its own, which holds the record in one case. */
function convertWrapped(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: Plan<'record'>,
    { layout: payload, boxed }: { layout: string; boxed: boolean },
    { body, concrete, direction, layoutId }: Conversion,
): void {
    const { tagValue, type } = low.names;
    const { zero } = low.code;
    const payloadType = type(payload);
    const tag = tagValue(layoutId, 0);
    const child = wireHelper(low, marshal, plan, payload, direction);
    if (direction === 'in') {
        const value0 = wireVar(marshal, 'payload');
        const ok = wireVar(marshal, 'ok');
        body.push(`${value0}, ${ok} := ${child}(value${da(plan)})`);
        body.push(`if !${ok} { return ${zero(layoutId)}, false }`);
        if (boxed) {
            body.push(
                `${value0}Box := new(${payloadType})`,
                `*${value0}Box = ${value0}`,
                `return ${concrete}{tag: ${tag}, v0: ${value0}Box}, true`,
            );
        } else {
            body.push(`return ${concrete}{tag: ${tag}, v0: ${value0}}, true`);
        }
    } else {
        const value0 = wireVar(marshal, 'payload');
        body.push(`if value.tag != ${tag} { return ${goZeroWire(plan)}, false }`);
        if (boxed) {
            body.push(
                `if value.v0 == nil { return ${goZeroWire(plan)}, false }`,
                `${value0} := *value.v0`,
            );
        } else {
            body.push(`${value0} := value.v0`);
        }
        body.push(`return ${child}(${value0}${da(plan)})`);
    }
}

function convertRecord(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: Plan<'record'>,
    { body, concrete, direction, layoutId, wire }: Conversion,
): void {
    const record = low.layouts.layout(layoutId);
    if (record.kind === 'unit' || plan.fields.length === 0) {
        // An empty record erases to the unit layout; the wire side is an empty struct.
        body.push(
            direction === 'in'
                ? `return ${low.code.zero(layoutId)}, true`
                : 'return struct{}{}, true',
        );
        return;
    }
    if (record.kind !== 'record')
        unsupported('Wire record conversion needs a concrete record layout');
    const out = wireVar(marshal, 'out');
    const ok = wireVar(marshal, 'ok');
    body.push(`var ${out} ${direction === 'in' ? concrete : wire}`, `var ${ok} bool`);
    for (const field of plan.fields) {
        const child = record.fields[field.concreteIndex];
        if (!child || child.kind !== 'value')
            return unsupported('Wire record field has no concrete value storage');
        const helper = wireHelper(low, marshal, field.plan, child.layout, direction);
        const held = `item${field.concreteIndex}`,
            sent = goWireField(field);
        body.push(
            direction === 'in'
                ? `${out}.${held}, ${ok} = ${helper}(value.${sent}${da(field.plan)})`
                : `${out}.${sent}, ${ok} = ${helper}(value.${held}${da(field.plan)})`,
            { head: `if !${ok}`, body: [`return ${out}, false`] },
        );
    }
    body.push(`return ${out}, true`);
}

function convertScalar(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: WireValuePlan,
    { body, concrete, direction, layoutId }: Conversion,
): void {
    const { zero } = low.code;
    if (plan.kind === 'unit') {
        body.push(
            direction === 'in' ? `return ${zero(layoutId)}, true` : 'return struct{}{}, true',
        );
    } else if (plan.kind === 'string') {
        low.registry.pkg('unicode/utf8');
        body.push(
            {
                head: 'if !utf8.ValidString(value)',
                body: [`return ${zero(layoutId)}, false`],
            },
            'return value, true',
        );
    } else if (plan.kind === 'bytes') {
        if (direction === 'in') {
            const out = wireVar(marshal, 'out');
            body.push(
                { head: 'if value == nil', body: [`return ${zero(layoutId)}, true`] },
                `${out} := make(${concrete}, len(value))`,
                `copy(${out}, value)`,
                `return ${out}, true`,
            );
        } else body.push('return append([]byte(nil), value...), true');
    } else {
        // Scalars and Bool use identical Go spellings on both sides.
        body.push('return value, true');
    }
}

/** The payload shape of one checked-error case in the concrete union layout. */
function errorPayload(low: GoLowering, errorLayout: string, caseName: string) {
    const union = low.layouts.layout(errorLayout);
    const index = union.fields.findIndex((field) => field.name === caseName);
    if (index < 0) return undefined;
    const variant = union.fields[index]!;
    if (variant.kind !== 'value' && variant.kind !== 'pointer') return undefined;
    if (!variant.layout) return undefined;
    return {
        index,
        layout: variant.layout,
        tag: low.names.tagValue(errorLayout, index),
        boxed: variant.kind === 'pointer',
    };
}
type ErrorPayload = NonNullable<ReturnType<typeof errorPayload>>;

/** The layout of item `item` of an error case that holds `count` items. */
function errorItem(
    low: GoLowering,
    concrete: ErrorPayload,
    count: number,
    item: number,
): string | undefined {
    if (count === 1) return concrete.layout;
    const field = low.layouts.layout(concrete.layout).fields[item];
    return field?.kind === 'value' ? field.layout : undefined;
}

const wireErrorField = (discriminator: number, item: number): string => `C${discriminator}V${item}`;

/** A host operation as a function of its ABI's arguments, which converts them and its outcome. */
export function addHostWrapper(
    low: GoLowering,
    marshal: BoundaryMarshal,
    w: Extract<ConcreteWrapper, { kind: 'host' }>,
): void {
    const { natives, returns, taskParameters, type, use } = low.names;
    const plan =
        marshal.boundary.hosts.find((entry) => entry.definition === w.definition) ??
        unsupported(`Missing host plan for ${w.definition}`);
    const abi = low.layouts.abi(w.abi);
    const interruptible = plan.waits === 'interruptible';
    const name = goText`native${natives.size}`;
    natives.set(w.id, name);
    low.registry.addHelper(
        name,
        () => {
            use('lmBoundaryFailure');
            const parameters = [
                '_ any',
                ...taskParameters(abi),
                ...abi.arguments.map((id, i) => goText`arg${i} ${type(id)}`),
            ];
            const signature = goText`func ${name}(${parameters.join(', ')}) ${returns(abi)}`;
            const body: Statement[] = [
                '// Host dispatch captures the instance in the program closure.',
                {
                    head: 'if instance == nil',
                    body: [
                        'panic(lmBoundaryFailure{code: "host-fault", message: "no current instance"})',
                    ],
                },
                // A task that is cancelled does not get to an operation that may wait, unless that
                // would lose what it was going to give it.
                ...(interruptible
                    ? [{ head: 'if task.Err() != nil', body: cancelled({ low, abi }) }]
                    : []),
            ];
            const wireArgs: string[] = !plan.waits
                ? []
                : [interruptible ? 'task' : String(low.names.noTask())];
            plan.signature.parameters.forEach((parameter, index) => {
                if (parameter.kind === 'unit') return;
                const helper = wireHelper(low, marshal, parameter, abi.arguments[index]!, 'out');
                const value = wireVar(marshal, 'wire');
                const ok = wireVar(marshal, 'ok');
                body.push(`${value}, ${ok} := ${helper}(arg${index}${da(parameter, '0')})`, {
                    head: `if !${ok}`,
                    body: [
                        'panic(lmBoundaryFailure{code: "invalid-value", message: "invalid operation argument"})',
                    ],
                });
                wireArgs.push(value);
            });
            const outcome = wireVar(marshal, 'outcome');
            body.push(
                `${outcome} := ${
                    low.hot ? `${hotName(low.hot, 'HotHost')}(instance)` : 'instance.host'
                }.${plan.symbol}(${wireArgs.join(', ')})`,
                `switch ${outcome}.Status {`,
                'case StatusOk:',
                ...hostResult(low, marshal, plan, abi, outcome),
                ...(abi.error && plan.signature.errors.cases.length
                    ? [
                          'case StatusDeclaredError:',
                          hostError(low, marshal, plan, abi, abi.error, outcome),
                      ]
                    : []),
                ...(interruptible
                    ? [
                          'case StatusCancelled:',
                          {
                              head: 'if task.Err() == nil',
                              body: [
                                  'panic(lmBoundaryFailure{code: "host-fault", message: "a host operation was interrupted, but its task is not cancelled"})',
                              ],
                          },
                          ...cancelled({ low, abi }),
                      ]
                    : []),
                'default:',
                `\tif ${outcome}.Status == StatusFatal {`,
                `\t\tif ${outcome}.Failure != nil {`,
                `\t\t\tpanic(lmBoundaryFailure{code: ${outcome}.Failure.Code, message: ${outcome}.Failure.Message})`,
                '\t\t}',
                '\t\tpanic(lmBoundaryFailure{code: "host-fault", message: "host operation failed"})',
                '\t}',
                '\tpanic(lmBoundaryFailure{code: "invalid-value", message: "invalid host outcome status"})',
                '}',
            );
            return { signature, body };
        },
        marshal.functions,
    );
}

type HostPlan = GoBoundaryOptions['hosts'][number];

/** Converts and returns what the host operation gave. */
function hostResult(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: HostPlan,
    abi: ConcreteABI,
    outcome: string,
): string[] {
    const { result } = plan.signature;
    const helper = wireHelper(low, marshal, result, abi.result, 'in');
    const value = wireVar(marshal, 'value');
    const ok = wireVar(marshal, 'ok');
    return [
        `\t${value}, ${ok} := ${helper}(${outcome}.Value${da(result, '0')})`,
        `\tif !${ok} { panic(lmBoundaryFailure{code: "invalid-value", message: "invalid host result"}) }`,
        abi.error ? `\treturn ${value}, ${low.code.zero(abi.error)}, false` : `\treturn ${value}`,
    ];
}

/** Converts and throws the declared error that the host operation gave. */
function hostError(
    low: GoLowering,
    marshal: BoundaryMarshal,
    plan: HostPlan,
    abi: ConcreteABI,
    error: string,
    outcome: string,
): string {
    const { type } = low.names;
    const { cases } = plan.signature.errors;
    const err = wireVar(marshal, 'err');
    const ok = wireVar(marshal, 'ok');
    const lines: string[] = [`var ${err} ${type(error)}`];
    // Payloadless error rows need only the discriminator, not a conversion guard.
    if (cases.some((entry) => entry.payload.length > 0)) lines.push(`var ${ok} bool`);
    lines.push(`switch ${outcome}.Error.Case {`);
    cases.forEach((entry) => {
        const concrete = errorPayload(low, error, entry.name);
        if (!concrete) return;
        lines.push(`case ${entry.discriminator}:`);
        lines.push(`\t${err}.tag = ${concrete.tag}`);
        const box = concrete.boxed ? wireVar(marshal, 'errorBox') : undefined;
        if (box) lines.push(`\t${box} := new(${type(concrete.layout)})`);
        entry.payload.forEach((payload, item) => {
            const payloadLayout = errorItem(low, concrete, entry.payload.length, item);
            if (!payloadLayout) return;
            const helper = wireHelper(low, marshal, payload, payloadLayout, 'in');
            const target = box
                ? entry.payload.length === 1
                    ? `*${box}`
                    : `${box}.item${item}`
                : entry.payload.length === 1
                  ? `${err}.v${concrete.index}`
                  : `${err}.v${concrete.index}.item${item}`;
            lines.push(
                `\t${target}, ${ok} = ${helper}(${outcome}.Error.${wireErrorField(entry.discriminator, item)}${da(payload, '0')})`,
                `\tif !${ok} { panic(lmBoundaryFailure{code: "invalid-value", message: "invalid declared error"}) }`,
            );
        });
        if (box) lines.push(`\t${err}.v${concrete.index} = ${box}`);
        lines.push(`\treturn ${low.code.zero(abi.result)}, ${err}, true`);
    });
    lines.push('default:');
    lines.push(
        '\tpanic(lmBoundaryFailure{code: "invalid-value", message: "invalid declared error tag"})',
    );
    lines.push('}');
    return '\t' + lines.join('\n\t');
}

/** The function a host calls to run an entry, which converts its arguments and its outcome. */
export function addBoundaryExport(
    low: GoLowering,
    marshal: BoundaryMarshal,
    entry: GoBoundaryExportPlan,
): void {
    const codeId =
        low.layouts.program.entries[entry.entry] ?? unsupported('Missing exported entry code');
    const abi = low.layouts.abi(low.layouts.code(codeId).abi);
    const alias = entry.outcomeAlias;
    low.registry.addHelper(
        entry.runFunction,
        () => {
            const argsParameter = entry.argsType ? `args ${entry.argsType}` : '';
            const signature = `func ${entry.runFunction}(${argsParameter}) ${alias}`;
            const body: Statement[] = [];
            const callArgs: string[] = [];
            entry.signature.parameters.forEach((parameter, index) => {
                const helper = wireHelper(low, marshal, parameter, abi.arguments[index]!, 'in');
                const value = wireVar(marshal, 'argument');
                const ok = wireVar(marshal, 'ok');
                const source = entry.argsType ? `args.A${index}` : undefined;
                if (!source) unsupported('Parameter without an argument struct');
                body.push(`${value}, ${ok} := ${helper}(${source}${da(parameter, '0')})`, {
                    head: `if !${ok}`,
                    body: [
                        `return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid entry argument"}}`,
                    ],
                });
                callArgs.push(value);
            });
            const call = String(low.code.callCode(codeId, () => 'nil', low.names.noTask, callArgs));
            const { result: plan } = entry.signature;
            const helper = wireHelper(low, marshal, plan, abi.result, 'out');
            const result = wireVar(marshal, 'result');
            if (abi.error) exportError(low, marshal, entry, abi.error, result, call, body);
            else body.push(`${result} := ${call}`);
            const value = wireVar(marshal, 'value');
            const ok = wireVar(marshal, 'ok');
            body.push(
                `${value}, ${ok} := ${helper}(${result}${da(plan, '0')})`,
                {
                    head: `if !${ok}`,
                    body: [
                        `return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid entry result"}}`,
                    ],
                },
                `return ${alias}{Status: StatusOk, Value: ${value}}`,
            );
            return { signature, body };
        },
        marshal.functions,
    );
}

/** Runs `call`, which leaves its result in `result`, and returns the error that it threw. */
function exportError(
    low: GoLowering,
    marshal: BoundaryMarshal,
    entry: GoBoundaryExportPlan,
    error: string,
    result: string,
    call: string,
    body: Statement[],
): void {
    const alias = entry.outcomeAlias;
    const { cases, fingerprint } = entry.signature.errors;
    const err = wireVar(marshal, 'error');
    const failed = wireVar(marshal, 'failed');
    body.push(`${result}, ${err}, ${failed} := ${call}`);
    const wireErr = wireVar(marshal, 'wireError');
    const ok = wireVar(marshal, 'ok');
    body.push(
        `if ${failed} {`,
        `\tvar ${wireErr} LmE_${fingerprint}`,
        ...(cases.some((casePlan) => casePlan.payload.length > 0) ? [`\tvar ${ok} bool`] : []),
        `\tswitch ${err}.tag {`,
    );
    cases.forEach((casePlan) => {
        const concrete = errorPayload(low, error, casePlan.name);
        if (!concrete) return;
        body.push(`\tcase ${concrete.tag}:`);
        body.push(`\t\t${wireErr}.Case = ${casePlan.discriminator}`);
        if (concrete.boxed)
            body.push(
                `\t\tif ${err}.v${concrete.index} == nil { return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "null declared error payload"}} }`,
            );
        casePlan.payload.forEach((payload, item) => {
            const payloadLayout = errorItem(low, concrete, casePlan.payload.length, item);
            if (!payloadLayout) return;
            const helper = wireHelper(low, marshal, payload, payloadLayout, 'out');
            const field = `${wireErr}.${wireErrorField(casePlan.discriminator, item)}`;
            const source =
                casePlan.payload.length === 1
                    ? `${concrete.boxed ? '*' : ''}${err}.v${concrete.index}`
                    : `${err}.v${concrete.index}.item${item}`;
            body.push(
                `\t\t${field}, ${ok} = ${helper}(${source}${da(payload, '0')})`,
                `\t\tif !${ok} { return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid declared error"}} }`,
            );
        });
        body.push(`\t\treturn ${alias}{Status: StatusDeclaredError, Error: ${wireErr}}`);
    });
    body.push(
        `\tdefault:`,
        `\t\treturn ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid declared error tag"}}`,
        `\t}`,
        `}`,
    );
}

/** What a panic of any version of the program says of itself. */
const hotPanicInfo: GoFunction = {
    signature: 'func lmBoundaryPanicInfo(value any) (string, string)',
    body: [
        'if failure, ok := value.(interface{ HotFailure() (string, string) }); ok {',
        '\treturn failure.HotFailure()',
        '}',
        'return "panic", "host or runtime panic"',
    ],
};

const panicInfo: GoFunction = {
    signature: 'func lmBoundaryPanicInfo(value any) (string, string)',
    uses: ['lmBoundaryFailure', 'laminarDiagnostic'],
    body: [
        'switch v := value.(type) {',
        'case lmBoundaryFailure:',
        '\treturn v.code, v.message',
        'case laminarDiagnostic:',
        '\treturn "deferred-type-error", v.message',
        'default:',
        '\treturn "panic", "host or runtime panic"',
        '}',
    ],
};

/**
 * The file of a platform application, with the functions a host calls. `functions` are those of the
 * program's code.
 */
export function boundaryProgram(
    low: GoLowering,
    marshal: BoundaryMarshal,
    functions: GoFunction[],
): GoFile {
    const { boundary } = marshal;
    for (const entry of boundary.exports) addBoundaryExport(low, marshal, entry);
    const live = low.registry.finish(
        {
            packageName: boundary.packageName,
            imports: ['context', 'fmt', 'math', 'strconv', 'strings', 'unicode/utf8'],
            functions: [
                ...functions,
                ...low.registry.helpers,
                ...marshal.functions,
                low.hot ? hotPanicInfo : panicInfo,
            ],
        },
        [...boundary.exports.map((entry) => entry.runFunction), 'lmBoundaryPanicInfo'],
    );
    return bindInstance(low, live, new Set(boundary.exports.map((entry) => entry.runFunction)));
}

/**
 * Bind the executable graph once per instance. Forward function variables support
 * recursion and first-class functions naturally capture this instance; no goroutine
 * identifier or process-global current host is needed.
 *
 * With hot reload the host also starts the instance's table with these functions, and a module
 * is a function that makes its own for an instance and gives their table.
 */
function bindInstance(low: GoLowering, live: GoFile, exported: ReadonlySet<string>): GoFile {
    const shared = (f: GoFunction) => f.signature.startsWith('func lmBoundaryPanicInfo(');
    const parts = live
        .functions!.filter((f) => !shared(f))
        .map((f) => {
            const match = /^func ([A-Za-z_]\w*)([\s\S]*)$/.exec(f.signature)!;
            return { name: match[1]!, suffix: match[2]!, body: f.body };
        });
    const entries = parts.filter((f) => exported.has(f.name));
    const bound: Statement[] = [
        ...parts.map((f) => `var ${f.name} func${f.suffix}`),
        ...parts.map((f) => ({
            head: `${f.name} = func${f.suffix}`,
            body: f.body,
        })),
    ];
    const { hot } = low;
    const table = hot && hotTable(low, new Set(parts.map((f) => f.name)));
    const imports = [...live.imports!, ...(hot ? hotImports(hot) : [])];
    if (hot?.version.module) {
        // The host has the entries, whose calls come here through the table.
        const signature = `func LmHotModule(instance *${
            hot.packageName
        }.Instance, hot *${hotName(hot, 'HotInstance')}) []unsafe.Pointer`;
        const body = [...bound, ...entries.map((f) => `_ = ${f.name}`), `return ${table}`];
        return {
            ...live,
            packageName: 'main',
            imports,
            functions: [
                { signature, body },
                { signature: 'func main()', body: [] },
            ],
        };
    }
    return {
        ...live,
        imports,
        declarations: [
            ...live.declarations!,
            `type lmBoundaryProgram struct {\n${entries.map((f) => `\t${f.name} func${f.suffix}`).join('\n')}\n}`,
        ],
        functions: [
            ...live.functions!.filter(shared),
            {
                signature: 'func lmBoundaryNewProgram(instance *Instance) *lmBoundaryProgram',
                body: [
                    ...(hot ? ['hot := hotNew(instance)'] : []),
                    ...bound,
                    ...(hot ? [`hotStart(hot, ${table})`] : []),
                    `return &lmBoundaryProgram{${entries
                        .map((f) => `${f.name}:${f.name}`)
                        .join(', ')}}`,
                ],
            },
        ],
    };
}
