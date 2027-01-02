/**
 * How a failed `assertEqual` spells its operands, for targets whose layouts keep no names.
 *
 * The specializer derives a shape from each instance's operand type while records still have
 * their field names (`displayShape`), and it travels with the instance to the backends. A backend
 * pairs it with the operand's layout (`displayPlan`) to generate its render helpers. The text is
 * that of the reference evaluator's `describe`. A shape is reporting metadata only: it changes no
 * layout, type or comparison. The TypeScript backend, which is not specialized, reads shapes at run
 * time; there a type variable is a `scalar`, and a row may be open.
 */
import type { ConcreteLayout } from './concrete-ir/concrete-ir.ts';
import { BackendDiagnostic } from './core/errors.ts';
import { child, key } from './keys.ts';
import type { SemanticType } from './core/semantic.ts';
import { OPENED } from './core/semantic.ts';
import { reportingDescriptor, reportingName, type ReportingDescriptor } from './reporting.ts';
import { isScalarType } from './scalars.ts';
import { constructorsOfType, nominalCase, typeKey, type IRScheme } from './typed-ir/typed-ir.ts';

export type DisplayNode =
    /**
     * Spelled as its layout says: a number, Bool, Char, String or unit. `float` is for a
     * target whose values have no layouts.
     */
    | { kind: 'scalar'; float?: true }
    | { kind: 'tuple'; items: number[] }
    | { kind: 'record'; fields: { name: string; value: number }[] }
    /** `name` is the case's name in the layout, and `text` is how it is written. */
    | { kind: 'variant'; cases: { name: string; text: string; args: number[] }[] }
    /** A `nil | cons(head, tail)` union, written `[a, b]`. */
    | { kind: 'list'; element: number }
    | { kind: 'vector'; element: number }
    | { kind: 'table'; key: number; value?: number }
    | { kind: 'opaque'; text: string };

/** A graph, since types recur; its first node is the operand. */
export type DisplayShape = readonly DisplayNode[];

/** Only a type that instantiates itself at ever larger arguments reaches this. */
const maxNodes = 1024;

const fail = (message: string): never => {
    throw new BackendDiagnostic('invalid-display-shape', message);
};

/** The shape of `type`, whose records and unions have not been erased. */
export function displayShape(
    type: SemanticType,
    imports: readonly IRScheme[],
    descriptors: ReadonlyMap<string, ReportingDescriptor>,
): DisplayShape {
    const nodes: DisplayNode[] = [];
    const seen = new Map<string, number>();
    const visit = (t: SemanticType): number => {
        const k = typeKey(t);
        const prior = seen.get(k);
        if (prior !== undefined) return prior;
        const at = nodes.length;
        if (at >= maxNodes) return fail('The type of an asserted value does not stop growing');
        nodes.push({ kind: 'scalar' });
        seen.set(k, at);
        nodes[at] = node(t);
        return at;
    };
    const variant = (name: string, args: readonly SemanticType[]) =>
        // The evaluator makes every `nil` the empty list.
        name === 'nil'
            ? { name, text: '[]', args: [] }
            : { name, text: reportingName(name), args: args.map(visit) };
    const node = (t: SemanticType): DisplayNode => {
        const opaque = reportingDescriptor(t, descriptors);
        if (opaque) return { kind: 'opaque', text: opaque.opaque };
        switch (t.tag) {
            case 'tuple':
                return { kind: 'tuple', items: t.items.map(visit) };
            case 'record':
                return {
                    kind: 'record',
                    fields: t.fields.map((f) => ({ name: f.name, value: visit(f.type) })),
                };
            case 'union': {
                let row = t.row;
                while (row.tag === 'union') row = row.row;
                if (row.tag === 'tuple' && !row.items.length) return { kind: 'variant', cases: [] };
                if (row.tag !== 'record') return { kind: 'scalar' };
                return {
                    kind: 'variant',
                    cases: row.fields.map((f) => {
                        if (f.type.tag !== 'tuple') return fail('A union case lacks its arguments');
                        return variant(f.name, f.type.items);
                    }),
                };
            }
            case 'con': {
                if (t.name === OPENED) return node(t.args[0]!);
                if (t.name === 'Vector') return { kind: 'vector', element: visit(t.args[0]!) };
                if (t.name === 'Set') return { kind: 'table', key: visit(t.args[0]!) };
                if (t.name === 'Map')
                    return { kind: 'table', key: visit(t.args[0]!), value: visit(t.args[1]!) };
                if (t.name === 'Float') return { kind: 'scalar', float: true };
                if (isScalarType(t.name)) return { kind: 'scalar' };
                const cases = constructorsOfType(imports, t.name).map((name) => ({
                    name,
                    args: nominalCase(imports, t, name)!,
                }));
                if (!cases.length) return { kind: 'scalar' };
                const cons = cases.find((c) => c.name === 'cons');
                if (
                    cases.length === 2 &&
                    cons?.args.length === 2 &&
                    typeKey(cons.args[1]!) === typeKey(t) &&
                    cases.some((c) => c.name === 'nil' && !c.args.length)
                )
                    return { kind: 'list', element: visit(cons.args[0]!) };
                return { kind: 'variant', cases: cases.map((c) => variant(c.name, c.args)) };
            }
            default:
                return { kind: 'scalar' };
        }
    };
    visit(type);
    return nodes;
}

/** Whether the shape has a first node, and each node names only nodes it has. */
export function closedShape(shape: DisplayShape): boolean {
    const children = (node: DisplayNode): number[] => {
        switch (node.kind) {
            case 'tuple':
                return node.items;
            case 'record':
                return node.fields.map((f) => f.value);
            case 'variant':
                return node.cases.flatMap((c) => c.args);
            case 'list':
            case 'vector':
                return [node.element];
            case 'table':
                return node.value === undefined ? [node.key] : [node.key, node.value];
            case 'scalar':
            case 'opaque':
                return [];
            default:
                return [-1];
        }
    };
    return shape.length > 0 && shape.every((n) => children(n).every((c) => !!shape[c]));
}

/** Whether a value of the shape can hold a Float that its text shows. */
export const displaysFloat = (shape: DisplayShape): boolean =>
    shape.some((node) => node.kind === 'scalar' && !!node.float);

/** Identity of a shape: natives that differ in it must not be merged. */
export const displayKey = (shape: DisplayShape): string =>
    key('display-shape', ...shape.map((node) => child(nodeKey(node))));

function nodeKey(node: DisplayNode): string {
    switch (node.kind) {
        case 'scalar':
            return key(node.kind, !!node.float);
        case 'tuple':
            return key(node.kind, ...node.items);
        case 'record':
            return key(node.kind, ...node.fields.flatMap((f) => [f.name, f.value]));
        case 'variant':
            return key(
                node.kind,
                ...node.cases.map((c) => child(key('case', c.name, c.text, ...c.args))),
            );
        case 'list':
        case 'vector':
            return key(node.kind, node.element);
        case 'table':
            return key(node.kind, node.key, node.value ?? null);
        case 'opaque':
            return key(node.kind, node.text);
    }
}

export type DisplayScalar = 'bool' | 'i64' | 'f64' | 'u8' | 'u32' | 'u64' | 'char' | 'string';

/** A value held by the one being rendered: its field `field`, or all of it. */
export type DisplayChild = { field?: number; layout: string; node: number };
export type DisplayPart = string | DisplayChild;

/** How to render a value of one layout as one node of a shape says. */
export type DisplayPlan =
    | { kind: 'scalar'; scalar: DisplayScalar }
    /** The same text for every value. */
    | { kind: 'text'; text: string }
    /** The fields are those of the value. */
    | { kind: 'record'; parts: DisplayPart[] }
    /** By tag; the fields are those of the case's payload. */
    | { kind: 'union'; cases: DisplayPart[][] }
    | { kind: 'vector'; element: DisplayChild }
    | { kind: 'table'; key: DisplayChild; value?: DisplayChild }
    /**
     * A loop, so a list's length is not bounded by the stack. `cons` is the tag of that case,
     * whose payload, of layout `pair`, holds the head and then the rest of the list.
     */
    | { kind: 'list'; cons: number; pair: string; head: DisplayChild };

const scalars: ReadonlySet<string> = new Set<DisplayScalar>([
    'bool',
    'i64',
    'f64',
    'u8',
    'u32',
    'u64',
    'char',
    'string',
]);

/** Comma-separated values between `open` and `close`, each after its own prefix. */
const group = (
    open: string,
    close: string,
    items: { prefix: string; value: DisplayChild }[],
): DisplayPart[] => [
    open,
    ...items.flatMap((item, n) => [(n ? ', ' : '') + item.prefix, item.value]),
    close,
];

export function displayPlan(
    layoutOf: (id: string) => ConcreteLayout,
    shape: DisplayShape,
    id: string,
    at: number,
): DisplayPlan {
    const node = shape[at] ?? fail(`The shape has no node ${at}`);
    if (node.kind === 'opaque') return { kind: 'text', text: node.text };
    const layout = layoutOf(id);
    const mismatch = () => fail(`A ${node.kind} shape does not fit a ${layout.kind} layout`);
    const held = (holder: ConcreteLayout, n: number, value: number): DisplayChild => {
        const field = holder.fields[n];
        if (!field || field.kind === 'code' || !field.layout) return mismatch();
        return { field: n, layout: field.layout, node: value };
    };
    /** A record's fields, or none for unit, which holds nothing. */
    const items = (holder: ConcreteLayout, names: string[], values: number[]) => {
        if (holder.kind !== (values.length ? 'record' : 'unit') && holder.kind !== 'record')
            return mismatch();
        if (holder.fields.length !== values.length) return mismatch();
        return values.map((value, n) => ({
            prefix: names[n] ?? '',
            value: held(holder, n, value),
        }));
    };
    switch (node.kind) {
        case 'scalar':
            if (layout.kind === 'unit') return { kind: 'text', text: '()' };
            return scalars.has(layout.kind)
                ? { kind: 'scalar', scalar: layout.kind as DisplayScalar }
                : mismatch();
        case 'tuple':
            if (!node.items.length) return { kind: 'text', text: '()' };
            return { kind: 'record', parts: group('(', ')', items(layout, [], node.items)) };
        case 'record': {
            if (!node.fields.length) return { kind: 'text', text: '{}' };
            const names = node.fields.map((f) => `${f.name}: `);
            const values = node.fields.map((f) => f.value);
            return { kind: 'record', parts: group('{', '}', items(layout, names, values)) };
        }
        case 'vector': {
            const element = layout.fields[0];
            if (layout.kind !== 'vector' || element?.kind !== 'pointer' || !element.layout)
                return mismatch();
            return { kind: 'vector', element: { layout: element.layout, node: node.element } };
        }
        case 'table':
            if (node.value === undefined)
                return layout.kind === 'set'
                    ? { kind: 'table', key: held(layout, 0, node.key) }
                    : mismatch();
            return layout.kind === 'map'
                ? {
                      kind: 'table',
                      key: held(layout, 0, node.key),
                      value: held(layout, 1, node.value),
                  }
                : mismatch();
        case 'list': {
            const cons = layout.fields.findIndex((f) => f.name === 'cons');
            const field = layout.fields[cons];
            if (layout.kind !== 'union' || !field || field.kind === 'code' || !field.layout)
                return mismatch();
            const pair = layoutOf(field.layout);
            const tail = pair.fields[1];
            if (pair.fields.length !== 2 || tail?.kind === 'code' || tail?.layout !== id)
                return mismatch();
            return { kind: 'list', cons, pair: field.layout, head: held(pair, 0, node.element) };
        }
        case 'variant': {
            // A union with no cases has no values.
            if (!node.cases.length) return { kind: 'text', text: '' };
            if (layout.kind !== 'union' || layout.fields.length !== node.cases.length)
                return mismatch();
            return {
                kind: 'union',
                cases: layout.fields.map((field) => {
                    const found = node.cases.find((c) => c.name === field.name);
                    if (!found || field.kind === 'code' || !field.layout) return mismatch();
                    const { text, args } = found;
                    if (!args.length) return [text];
                    if (args.length === 1)
                        return [`${text}(`, { layout: field.layout, node: args[0]! }, ')'];
                    return group(`${text}(`, ')', items(layoutOf(field.layout), [], args));
                }),
            };
        }
    }
}

/** Throws unless every value of layout `id` can be rendered as `shape` says. */
export function checkDisplayShape(
    layoutOf: (id: string) => ConcreteLayout,
    shape: DisplayShape,
    id: string,
): void {
    const seen = new Set<string>();
    const visit = (layout: string, node: number): void => {
        const k = `${layout}:${node}`;
        if (seen.has(k)) return;
        seen.add(k);
        const plan = displayPlan(layoutOf, shape, layout, node);
        const parts = (all: DisplayPart[]) =>
            all.forEach((p) => typeof p !== 'string' && visit(p.layout, p.node));
        if (plan.kind === 'record') parts(plan.parts);
        else if (plan.kind === 'union') plan.cases.forEach(parts);
        else if (plan.kind === 'vector') visit(plan.element.layout, plan.element.node);
        else if (plan.kind === 'table') {
            visit(plan.key.layout, plan.key.node);
            if (plan.value) visit(plan.value.layout, plan.value.node);
        } else if (plan.kind === 'list') visit(plan.head.layout, plan.head.node);
    };
    visit(id, 0);
}

/** The message of a failed `assertEqual`, around its two rendered operands. */
export const assertEqualText = {
    actual: 'assertEqual failed\n  actual:   ',
    expected: '\n  expected: ',
} as const;
