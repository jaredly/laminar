import type { Expr } from '@/src/backend/imperative/code.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { GoBoundaryExportPlan, WireValuePlan } from '@/src/backend/boundary-plan.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import {
    goUnionNames,
    goUnionTypeName,
    LM_WIRE_MAX_DEPTH,
    mapConcreteCase,
    wireDeep,
} from '@/src/backend/boundary-wire.ts';
import type { LowerContext } from './lower/context.ts';
import type { GoFunction, Statement } from './syntax.ts';

/**
 * Boundary marshalling for the Go target: the wire conversions, host wrappers and run
 * functions. Moved verbatim out of `lowerGo`; `ctx` carries what these bodies read.
 */
export function boundaryMarshalFamily(ctx: LowerContext) {
    const {
        program,
        use,
        pkg,
        addHelper,
        goText,
        field,
        layout,
        variant,
        payload,
        tagValue,
        type,
        element,
        zero,
        unsupported,
        refs,
        declarations,
        codeById,
        callCode,
        layouts,
        returns,
        boundary,
    } = ctx;
    const boundaryHelpers: GoFunction[] = [];
    const boundaryHelperNames = new Map<string, string>();
    const boundaryHelperTaken = new Set<string>();
    let boundaryVariables = 0;
    const boundaryVar = (base: string) => `${base}${boundaryVariables++}`;
    const goWireType = (plan: WireValuePlan): string => {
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
    };
    const goWireField = (plan: { hex: string }): string => `F_${plan.hex}`;
    const goZeroWire = (plan: WireValuePlan): string => {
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
    };
    if (boundary)
        declarations.push(
            new Declaration(
                'lmBoundaryFailure',
                'type lmBoundaryFailure struct { code string; message string }',
            ),
        );
    // Platform unions 04: the deepest nesting of recursive values a conversion accepts (see
    // `LM_WIRE_MAX_DEPTH` in the generator). Only a recursive boundary has the constant.
    if (
        boundary?.aggregates.some(
            (entry) => (entry.kind === 'record' || entry.kind === 'union') && entry.recursive,
        )
    )
        declarations.push(
            new Declaration('lmWireMaxDepth', `const lmWireMaxDepth = ${LM_WIRE_MAX_DEPTH}`),
        );
    /** The depth argument of a helper call (nothing when the plan does not involve recursion). */
    const da = (plan: WireValuePlan, depth = 'depth'): string =>
        wireDeep(plan) ? `, ${depth}` : '';
    /** The aggregate a `ref` names; its body is declared in the aggregate table. */
    const refTarget = (plan: Extract<WireValuePlan, { kind: 'ref' }>) =>
        boundary?.aggregates.find(
            (entry) => entry.kind === plan.target && entry.fingerprint === plan.fingerprint,
        ) ?? unsupported(`A reference to ${plan.fingerprint} has no declaration`);
    /**
     * A recursive reference held in a record field, union payload item or constructor slot is a
     * `*T`: never nil for a present value. Input rejects nil and converts the pointee one level
     * deeper; output converts the target one level deeper into fresh storage and returns its
     * address, so no pointer of the host's is kept and none of the program's is handed out.
     */
    const refHelper = (
        plan: Extract<WireValuePlan, { kind: 'ref' }>,
        layoutId: string,
        direction: 'in' | 'out',
    ): string => {
        const key = `ref:${direction}:${plan.fingerprint}:${layoutId}`;
        const cached = boundaryHelperNames.get(key);
        if (cached) return use(cached);
        let name = `lmBoundaryWireRef${direction === 'in' ? 'In' : 'Out'}_${plan.fingerprint}`;
        while (boundaryHelperTaken.has(name)) name += 'X';
        boundaryHelperTaken.add(name);
        boundaryHelperNames.set(key, name);
        const helper = name;
        addHelper(
            helper,
            () => {
                const concrete = type(layoutId);
                const wire = goWireType(plan);
                const signature =
                    direction === 'in'
                        ? `func ${helper}(value *${wire}, depth int) (${concrete}, bool)`
                        : `func ${helper}(value ${concrete}, depth int) (*${wire}, bool)`;
                const child = wireHelper(refTarget(plan), layoutId, direction);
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
            boundaryHelpers,
        );
        return use(helper);
    };
    const wireHelper = (plan: WireValuePlan, layoutId: string, direction: 'in' | 'out'): string => {
        // Platform unions 04, stage 8: a recursive reference is a pointer slot onto its target.
        if (plan.kind === 'ref') return refHelper(plan, layoutId, direction);
        const key = `${direction}:${plan.fingerprint}:${layoutId}`;
        const cached = boundaryHelperNames.get(key);
        if (cached) return use(cached);
        let name = `lmBoundaryWire${direction === 'in' ? 'In' : 'Out'}_${plan.fingerprint}`;
        while (boundaryHelperTaken.has(name)) name += 'X';
        boundaryHelperTaken.add(name);
        boundaryHelperNames.set(key, name);
        const helperName = name;
        // What the helper's text mentions belongs to the helper, not to whoever asked for it.
        addHelper(
            helperName,
            () => {
                const concrete = type(layoutId);
                const wire = goWireType(plan);
                // A plan that involves recursion also takes the depth reached so far (a `ref` hop is one
                // level deeper); every other helper keeps its signature.
                const deepPlan = wireDeep(plan);
                const dp = deepPlan ? ', depth int' : '';
                const signature =
                    direction === 'in'
                        ? `func ${name}(value ${wire}${dp}) (${concrete}, bool)`
                        : `func ${name}(value ${concrete}${dp}) (${wire}, bool)`;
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
                const concreteLayout = layout(layoutId);
                // A resource is a one-case wrapper around its handle scalar; a borrowed `~Resource`
                // is the ordinary lens struct. Both project to the wire handle before the host call.
                if (plan.kind === 'resource') {
                    if (concreteLayout.kind === 'record') {
                        const read = concreteLayout.fields.find((field) => field.name === 'read');
                        const readLayout =
                            read && read.kind !== 'code' && read.kind !== 'tag'
                                ? read.layout
                                : undefined;
                        if (direction === 'in' || !readLayout)
                            unsupported('A resource borrow has no wire conversion');
                        else {
                            const child = wireHelper(plan, readLayout, 'out');
                            body.push(
                                { head: 'if value.read == nil', body: ['return 0, false'] },
                                `return ${child}(*value.read)`,
                            );
                        }
                    } else if (
                        concreteLayout.kind === 'union' &&
                        concreteLayout.fields.length === 1
                    ) {
                        const tag = tagValue(layoutId, 0);
                        if (direction === 'in')
                            body.push(`return ${concrete}{tag: ${tag}, v0: value}, true`);
                        else
                            body.push(
                                { head: `if value.tag != ${tag}`, body: ['return 0, false'] },
                                'return value.v0, true',
                            );
                    } else unsupported('A resource needs a one-case concrete layout');
                } else if (plan.kind === 'list') {
                    // A host slice and a concrete vector or boxed cons chain. Both directions copy, so
                    // no storage is shared with the host's slice, and neither recurses: chains are built
                    // from the back and walked forward in loops, so any length converts.
                    const failure = direction === 'in' ? zero(layoutId) : 'nil';
                    const out = boundaryVar('out');
                    const ok = boundaryVar('ok');
                    const index = boundaryVar('index');
                    const item = boundaryVar('item');
                    // A `ref` element is stored in place in the slice, not behind a pointer slot, so the
                    // list converts it with the target's own helper itself, one level deeper.
                    const elementPlan =
                        plan.element.kind === 'ref' ? refTarget(plan.element) : plan.element;
                    const elementDepth = plan.element.kind === 'ref' ? 'depth+1' : 'depth';
                    if (concreteLayout.kind === 'vector') {
                        const elementLayout = element(layoutId);
                        const helper = wireHelper(elementPlan, elementLayout, direction);
                        if (direction === 'in') {
                            body.push(
                                {
                                    head: 'if len(value) == 0',
                                    body: [`return ${concrete}{}, true`],
                                },
                                `${out} := make(${concrete}, len(value))`,
                                `var ${ok} bool`,
                                {
                                    head: `for ${index}, ${item} := range value`,
                                    body: [
                                        `${out}[${index}], ${ok} = ${helper}(${item}${da(elementPlan, elementDepth)})`,
                                        { head: `if !${ok}`, body: [`return ${failure}, false`] },
                                    ],
                                },
                                `return ${out}, true`,
                            );
                        } else {
                            body.push(
                                { head: 'if len(value) == 0', body: ['return nil, true'] },
                                `${out} := make(${wire}, len(value))`,
                                `var ${ok} bool`,
                                {
                                    head: `for ${index}, ${item} := range value`,
                                    body: [
                                        `${out}[${index}], ${ok} = ${helper}(${item}${da(elementPlan, elementDepth)})`,
                                        { head: `if !${ok}`, body: [`return ${failure}, false`] },
                                    ],
                                },
                                `return ${out}, true`,
                            );
                        }
                    } else {
                        const cons = mapConcreteCase((id) => layouts.get(id), layoutId, {
                            name: 'cons',
                            payload: [0, 1],
                        });
                        const nil = mapConcreteCase((id) => layouts.get(id), layoutId, {
                            name: 'nil',
                            payload: [],
                        });
                        if (
                            concreteLayout.kind !== 'union' ||
                            !cons ||
                            !nil ||
                            cons.storage !== 'boxed' ||
                            !cons.payloadLayout ||
                            !cons.items[0]
                        )
                            return unsupported(
                                'A wire list needs a vector or a boxed cons list layout',
                            );
                        const headLayout = cons.items[0];
                        const consTag = tagValue(layoutId, cons.index);
                        const nilTag = tagValue(layoutId, nil.index);
                        const consMember = `v${cons.index}`;
                        const helper = wireHelper(elementPlan, headLayout, direction);
                        if (direction === 'in') {
                            const cell = boundaryVar('cell');
                            const head = boundaryVar('head');
                            body.push(
                                `${out} := ${concrete}{tag: ${nilTag}}`,
                                `var ${ok} bool`,
                                `var ${head} ${type(headLayout)}`,
                                {
                                    head: `for ${index} := len(value) - 1; ${index} >= 0; ${index}--`,
                                    body: [
                                        `${head}, ${ok} = ${helper}(value[${index}]${da(elementPlan, elementDepth)})`,
                                        { head: `if !${ok}`, body: [`return ${failure}, false`] },
                                        `${cell} := new(${type(cons.payloadLayout)})`,
                                        `*${cell} = ${type(
                                            cons.payloadLayout,
                                        )}{item0: ${head}, item1: ${out}}`,
                                        `${out} = ${concrete}{tag: ${consTag}, ${consMember}: ${cell}}`,
                                    ],
                                },
                                `return ${out}, true`,
                            );
                        } else {
                            const cursor = boundaryVar('cursor');
                            const count = boundaryVar('count');
                            const cell = boundaryVar('cell');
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
                                        `${out}[${index}], ${ok} = ${helper}(${cell}.item0${da(elementPlan, elementDepth)})`,
                                        { head: `if !${ok}`, body: [`return ${failure}, false`] },
                                        `${cursor} = ${cell}.item1`,
                                    ],
                                },
                                `return ${out}, true`,
                            );
                        }
                    }
                } else if (plan.kind === 'union') {
                    // A structural union. Public cases (one-based, canonical order) and the compiler's
                    // concrete cases are matched by NAME only. Only the active case's payload is
                    // validated and copied: inactive wire fields are ignored on input and left zero on
                    // output, and an unknown or zero `Case` fails the conversion (an invalid-value fatal).
                    if (concreteLayout.kind !== 'union')
                        return unsupported('A wire union needs a concrete union layout');
                    const names = goUnionNames(plan);
                    const fail = `return ${direction === 'in' ? zero(layoutId) : goZeroWire(plan)}, false`;
                    plan.cases.forEach((entry, caseIndex) => {
                        const wireCase = names.cases[caseIndex]!;
                        const mapped =
                            mapConcreteCase((id) => layouts.get(id), layoutId, entry) ??
                            unsupported(`Union case ${entry.name} has no concrete storage`);
                        const concreteTag = tagValue(layoutId, mapped.index);
                        const member = `v${mapped.index}`;
                        const itemLayout = (item: number) =>
                            mapped.items[item] ??
                            unsupported(`Union case ${entry.name} lost a payload layout`);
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
                                    const value = boundaryVar('item');
                                    const ok = boundaryVar('ok');
                                    const helper = wireHelper(payload, itemLayout(item), 'in');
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
                                    const tuple = boundaryVar('tuple');
                                    const tupleType = type(
                                        mapped.payloadLayout ??
                                            unsupported(
                                                `Union case ${entry.name} lost its payload tuple`,
                                            ),
                                    );
                                    arm.push(
                                        `${tuple} := ${tupleType}{${values
                                            .map((value, item) => `item${item}: ${value}`)
                                            .join(', ')}}`,
                                    );
                                    contents = tuple;
                                }
                                if (mapped.storage === 'boxed') {
                                    const box = boundaryVar('box');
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
                            const out = boundaryVar('out');
                            const ok = boundaryVar('ok');
                            arm.push(`var ${out} ${wire}`);
                            if (mapped.storage !== 'none') {
                                arm.push(`var ${ok} bool`);
                                if (mapped.storage === 'boxed')
                                    arm.push({ head: `if value.${member} == nil`, body: [fail] });
                                entry.payload.forEach((payload, item) => {
                                    const helper = wireHelper(payload, itemLayout(item), 'out');
                                    const source =
                                        entry.payload.length === 1
                                            ? mapped.storage === 'boxed'
                                                ? `*value.${member}`
                                                : `value.${member}`
                                            : mapped.storage === 'boxed'
                                              ? `value.${member}.item${item}`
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
                } else if (
                    plan.kind === 'record' &&
                    concreteLayout.kind === 'union' &&
                    concreteLayout.fields.length === 1 &&
                    concreteLayout.fields[0]!.kind !== 'code' &&
                    concreteLayout.fields[0]!.kind !== 'tag' &&
                    concreteLayout.fields[0]!.layout
                ) {
                    const variant = concreteLayout.fields[0]!;
                    const boxed = variant.kind === 'pointer';
                    const payload = variant.layout!;
                    const payloadType = type(payload);
                    const tag = tagValue(layoutId, 0);
                    const child = wireHelper(plan, payload, direction);
                    if (direction === 'in') {
                        const value0 = boundaryVar('payload');
                        const ok = boundaryVar('ok');
                        body.push(`${value0}, ${ok} := ${child}(value${da(plan)})`);
                        body.push(`if !${ok} { return ${zero(layoutId)}, false }`);
                        if (boxed) {
                            body.push(
                                `${value0}Box := new(${payloadType})`,
                                `*${value0}Box = ${value0}`,
                                `return ${type(layoutId)}{tag: ${tag}, v0: ${value0}Box}, true`,
                            );
                        } else {
                            body.push(`return ${type(layoutId)}{tag: ${tag}, v0: ${value0}}, true`);
                        }
                    } else {
                        const value0 = boundaryVar('payload');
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
                } else if (plan.kind === 'record') {
                    const record = layout(layoutId);
                    if (record.kind === 'unit' || plan.fields.length === 0) {
                        // An empty record erases to the unit layout; the wire side is an empty struct.
                        body.push(
                            direction === 'in'
                                ? `return ${zero(layoutId)}, true`
                                : 'return struct{}{}, true',
                        );
                    } else {
                        if (record.kind !== 'record')
                            unsupported('Wire record conversion needs a concrete record layout');
                        if (direction === 'in') {
                            const out = boundaryVar('out');
                            const ok = boundaryVar('ok');
                            body.push(`var ${out} ${concrete}`, `var ${ok} bool`);
                            for (const field of plan.fields) {
                                const child = record.fields[field.concreteIndex];
                                if (!child || child.kind !== 'value')
                                    return unsupported(
                                        'Wire record field has no concrete value storage',
                                    );
                                const helper = wireHelper(field.plan, child.layout, 'in');
                                body.push(
                                    `${out}.item${field.concreteIndex}, ${ok} = ${helper}(value.${goWireField(field)}${da(field.plan)})`,
                                    { head: `if !${ok}`, body: [`return ${out}, false`] },
                                );
                            }
                            body.push(`return ${out}, true`);
                        } else {
                            const out = boundaryVar('out');
                            const ok = boundaryVar('ok');
                            body.push(`var ${out} ${wire}`, `var ${ok} bool`);
                            for (const field of plan.fields) {
                                const child = record.fields[field.concreteIndex];
                                if (!child || child.kind !== 'value')
                                    return unsupported(
                                        'Wire record field has no concrete value storage',
                                    );
                                const helper = wireHelper(field.plan, child.layout, 'out');
                                body.push(
                                    `${out}.${goWireField(field)}, ${ok} = ${helper}(value.item${field.concreteIndex}${da(field.plan)})`,
                                    { head: `if !${ok}`, body: [`return ${out}, false`] },
                                );
                            }
                            body.push(`return ${out}, true`);
                        }
                    }
                } else if (plan.kind === 'unit') {
                    body.push(
                        direction === 'in'
                            ? `return ${zero(layoutId)}, true`
                            : 'return struct{}{}, true',
                    );
                } else if (plan.kind === 'string') {
                    pkg('unicode/utf8');
                    body.push(
                        {
                            head: 'if !utf8.ValidString(value)',
                            body: [`return ${zero(layoutId)}, false`],
                        },
                        'return value, true',
                    );
                } else if (plan.kind === 'bytes') {
                    if (direction === 'in') {
                        const out = boundaryVar('out');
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
                return { signature, body };
            },
            boundaryHelpers,
        );
        return use(helperName);
    };
    /** The concrete union variant index and payload layout of one checked-error case. */
    const goErrorPayload = (errorLayout: string, caseName: string) => {
        const union = layout(errorLayout);
        const index = union.fields.findIndex((field) => field.name === caseName);
        if (index < 0) return undefined;
        const variant = union.fields[index]!;
        if (variant.kind !== 'value' && variant.kind !== 'pointer') return undefined;
        if (!variant.layout) return undefined;
        return {
            index,
            layout: variant.layout,
            tag: tagValue(errorLayout, index),
            boxed: variant.kind === 'pointer',
        };
    };
    const emitGoHostWrapper = (
        w: Extract<ConcreteProgram['wrappers'][number], { kind: 'host' }>,
    ) => {
        if (!boundary) return;
        const plan =
            boundary.hosts.find((entry) => entry.definition === w.definition) ??
            unsupported(`Missing host plan for ${w.definition}`);
        const abi = program.abis.find((entry) => entry.id === w.abi)!;
        const name = goText`native${nativeCodes.size}`;
        nativeCodes.set(w.id, name);
        refs.within(name, () => {
            use('lmBoundaryFailure');
            const parameters = abi.arguments.map((id, i) => goText`arg${i} ${type(id)}`).join(', ');
            const signature = goText`func ${name}(_ any${parameters ? goText`, ${parameters}` : ''}) ${returns(abi)}`;
            const body: Statement[] = [
                '// Host dispatch captures the instance in the program closure.',
                {
                    head: 'if instance == nil',
                    body: [
                        'panic(lmBoundaryFailure{code: "host-fault", message: "no current instance"})',
                    ],
                },
            ];
            const wireArgs: string[] = [];
            plan.signature.parameters.forEach((parameter, index) => {
                if (parameter.kind === 'unit') return;
                const helper = wireHelper(parameter, abi.arguments[index]!, 'out');
                const value = boundaryVar('wire');
                const ok = boundaryVar('ok');
                body.push(`${value}, ${ok} := ${helper}(arg${index}${da(parameter, '0')})`, {
                    head: `if !${ok}`,
                    body: [
                        'panic(lmBoundaryFailure{code: "invalid-value", message: "invalid operation argument"})',
                    ],
                });
                wireArgs.push(value);
            });
            const outcome = boundaryVar('outcome');
            body.push(
                `${outcome} := instance.host.${plan.symbol}(${wireArgs.join(', ')})`,
                `switch ${outcome}.Status {`,
                'case StatusOk:',
                ...(() => {
                    const helper = wireHelper(plan.signature.result, abi.result, 'in');
                    const value = boundaryVar('value');
                    const ok = boundaryVar('ok');
                    return [
                        `\t${value}, ${ok} := ${helper}(${outcome}.Value${da(plan.signature.result, '0')})`,
                        `\tif !${ok} { panic(lmBoundaryFailure{code: "invalid-value", message: "invalid host result"}) }`,
                        abi.error
                            ? `\treturn ${value}, ${zero(abi.error)}, false`
                            : `\treturn ${value}`,
                    ];
                })(),
            );
            if (abi.error) {
                body.push('case StatusDeclaredError:');
                const errorType = type(abi.error);
                const err = boundaryVar('err');
                const ok = boundaryVar('ok');
                const lines: string[] = [`var ${err} ${errorType}`];
                // Payloadless error rows need only the discriminator, not a conversion guard.
                if (plan.signature.errors.cases.some((entry) => entry.payload.length > 0))
                    lines.push(`var ${ok} bool`);
                lines.push(`switch ${outcome}.Error.Case {`);
                plan.signature.errors.cases.forEach((entry) => {
                    const concrete = goErrorPayload(abi.error!, entry.name);
                    if (!concrete) return;
                    lines.push(`case ${entry.discriminator}:`);
                    lines.push(`\t${err}.tag = ${concrete.tag}`);
                    const box = concrete.boxed ? boundaryVar('errorBox') : undefined;
                    if (box) lines.push(`\t${box} := new(${type(concrete.layout)})`);
                    entry.payload.forEach((payload, item) => {
                        const payloadLayout =
                            entry.payload.length === 1
                                ? concrete.layout
                                : (() => {
                                      const field = layout(concrete.layout).fields[item];
                                      return field && field.kind === 'value'
                                          ? field.layout
                                          : undefined;
                                  })();
                        if (!payloadLayout) return;
                        const helper = wireHelper(payload, payloadLayout, 'in');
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
                    lines.push(`\treturn ${zero(abi.result)}, ${err}, true`);
                });
                lines.push('default:');
                lines.push(
                    '\tpanic(lmBoundaryFailure{code: "invalid-value", message: "invalid declared error tag"})',
                );
                lines.push('}');
                body.push('\t' + lines.join('\n\t'));
            }
            body.push(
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
            boundaryHelpers.push({ signature, body });
        });
    };
    const emitGoRun = (entry: GoBoundaryExportPlan) => {
        if (!boundary) return;
        const codeId = program.entries[entry.entry];
        if (!codeId) unsupported('Missing exported entry code');
        const abi = program.abis.find((candidate) => candidate.id === codeById.get(codeId)!.abi)!;
        const alias = entry.outcomeAlias;
        refs.within(entry.runFunction, () => {
            const argsParameter = entry.argsType ? `args ${entry.argsType}` : '';
            const signature = `func ${entry.runFunction}(${argsParameter}) ${alias}`;
            const body: Statement[] = [];
            const callArgs: string[] = [];
            entry.signature.parameters.forEach((parameter, index) => {
                const helper = wireHelper(parameter, abi.arguments[index]!, 'in');
                const value = boundaryVar('argument');
                const ok = boundaryVar('ok');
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
            const call = String(callCode(codeId, () => 'nil', callArgs));
            const resultHelper = wireHelper(entry.signature.result, abi.result, 'out');
            if (abi.error) {
                const result = boundaryVar('result');
                const err = boundaryVar('error');
                const failed = boundaryVar('failed');
                body.push(`${result}, ${err}, ${failed} := ${call}`);
                const errorType = `LmE_${entry.signature.errors.fingerprint}`;
                const wireErr = boundaryVar('wireError');
                const ok = boundaryVar('ok');
                body.push(
                    `if ${failed} {`,
                    `\tvar ${wireErr} ${errorType}`,
                    ...(entry.signature.errors.cases.some((casePlan) => casePlan.payload.length > 0)
                        ? [`\tvar ${ok} bool`]
                        : []),
                    `\tswitch ${err}.tag {`,
                );
                entry.signature.errors.cases.forEach((casePlan) => {
                    const concrete = goErrorPayload(abi.error!, casePlan.name);
                    if (!concrete) return;
                    body.push(`\tcase ${concrete.tag}:`);
                    body.push(`\t\t${wireErr}.Case = ${casePlan.discriminator}`);
                    if (concrete.boxed)
                        body.push(
                            `\t\tif ${err}.v${concrete.index} == nil { return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "null declared error payload"}} }`,
                        );
                    casePlan.payload.forEach((payload, item) => {
                        const payloadLayout =
                            casePlan.payload.length === 1
                                ? concrete.layout
                                : (() => {
                                      const field = layout(concrete.layout).fields[item];
                                      return field && field.kind === 'value'
                                          ? field.layout
                                          : undefined;
                                  })();
                        if (!payloadLayout) return;
                        const helper = wireHelper(payload, payloadLayout, 'out');
                        const field = `${wireErr}.${wireErrorField(casePlan.discriminator, item)}`;
                        const source = concrete.boxed
                            ? casePlan.payload.length === 1
                                ? `*${err}.v${concrete.index}`
                                : `${err}.v${concrete.index}.item${item}`
                            : casePlan.payload.length === 1
                              ? `${err}.v${concrete.index}`
                              : `${err}.v${concrete.index}.item${item}`;
                        body.push(
                            `\t\t${field}, ${ok} = ${helper}(${source}${da(payload, '0')})`,
                            `\t\tif !${ok} { return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid declared error"}} }`,
                        );
                    });
                    body.push(
                        `\t\treturn ${alias}{Status: StatusDeclaredError, Error: ${wireErr}}`,
                    );
                });
                body.push(
                    `\tdefault:`,
                    `\t\treturn ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid declared error tag"}}`,
                    `\t}`,
                    `}`,
                );
                const value = boundaryVar('value');
                const ok2 = boundaryVar('ok');
                body.push(
                    `${value}, ${ok2} := ${resultHelper}(${result}${da(entry.signature.result, '0')})`,
                    {
                        head: `if !${ok2}`,
                        body: [
                            `return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid entry result"}}`,
                        ],
                    },
                    `return ${alias}{Status: StatusOk, Value: ${value}}`,
                );
            } else {
                const result = boundaryVar('result');
                body.push(`${result} := ${call}`);
                const value = boundaryVar('value');
                const ok = boundaryVar('ok');
                body.push(
                    `${value}, ${ok} := ${resultHelper}(${result}${da(entry.signature.result, '0')})`,
                    {
                        head: `if !${ok}`,
                        body: [
                            `return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid entry result"}}`,
                        ],
                    },
                    `return ${alias}{Status: StatusOk, Value: ${value}}`,
                );
            }
            boundaryHelpers.push({ signature, body });
        });
    };
    const wireErrorField = (discriminator: number, item: number): string =>
        `C${discriminator}V${item}`;
    const nativeCodes = new Map<string, string>();
    return { wireHelper, emitGoHostWrapper, emitGoRun, boundaryHelpers, nativeCodes };
}
