// Boundary-only adapters between the TypeScript profile's internal values and the public wire
// values hosts see (platform unions, stage 5). Internally a union is `{tag, items: [...]}` for
// every case (`items` is empty for a nullary case) and a byte vector is the runtime `Vector`.
// Publicly a union is a discriminated object whose nullary cases omit `items`, and bytes are a
// `Uint8Array`. A value whose wire type contains a union uses the public representation in full;
// every other boundary value keeps its existing representation, so ordinary modules are unchanged.
//
// Everything here is pure string generation. The generated functions are appended to the program
// module, where the runtime (`Vector`, `LaminarTrap`, `LaminarThrow`) is already in scope, so the
// separate public bindings module never imports the program (no operations/program cycle).
import type { WireAggregatePlan, WireValuePlan } from '../../backend/boundary-plan.ts';

const q = JSON.stringify;

/** Does a wire value contain a union anywhere (and so cross the boundary in public form)? */
export function containsUnion(plan: WireValuePlan): boolean {
    switch (plan.kind) {
        case 'union':
            return true;
        case 'record':
            return plan.fields.some((field) => containsUnion(field.plan));
        case 'list':
            return containsUnion(plan.element);
        default:
            return false;
    }
}

/** Fingerprints of every union a plan mentions, in first-use order. */
export function unionsIn(plan: WireValuePlan, out = new Set<string>()): Set<string> {
    if (plan.kind === 'union') {
        out.add(plan.fingerprint);
        for (const entry of plan.cases) entry.payload.forEach((item) => unionsIn(item, out));
    } else if (plan.kind === 'record') plan.fields.forEach((field) => unionsIn(field.plan, out));
    else if (plan.kind === 'list') unionsIn(plan.element, out);
    return out;
}

const publicName = (fingerprint: string): string => `__lm_pub_${fingerprint}`;
const internalName = (fingerprint: string): string => `__lm_int_${fingerprint}`;

/** Internal value -> public value. `expression` must be cheap to repeat or a plain name. */
export function toPublic(plan: WireValuePlan, expression: string): string {
    switch (plan.kind) {
        case 'bytes':
            return `Uint8Array.from((${expression} as any).items as number[])`;
        case 'record': {
            if (!plan.fields.length) return expression;
            const fields = plan.fields
                .map(
                    (field) => `[${q(field.name)}]: ${toPublic(field.plan, `o[${q(field.name)}]`)}`,
                )
                .join(', ');
            return `((o: any): any => ({ ${fields} }))(${expression})`;
        }
        case 'union':
            return `${publicName(plan.fingerprint)}(${expression})`;
        case 'list':
            return listsNotImplemented();
        default:
            return expression;
    }
}

/** Public value -> internal value, validating as it goes. `path` is a JS expression (a string). */
export function fromPublic(plan: WireValuePlan, expression: string, path: string): string {
    switch (plan.kind) {
        case 'unit':
            return `__lm_unit(${expression}, ${path})`;
        case 'bool':
            return `__lm_bool(${expression}, ${path})`;
        case 'u8':
            return `__lm_word(${expression}, ${path}, 255, "U8")`;
        case 'u32':
            return `__lm_word(${expression}, ${path}, 4294967295, "U32")`;
        case 'int':
            return `__lm_int(${expression}, ${path})`;
        case 'u64':
            return `__lm_u64(${expression}, ${path})`;
        case 'float':
            return `__lm_float(${expression}, ${path})`;
        case 'string':
            return `__lm_string(${expression}, ${path})`;
        case 'bytes':
            return `__lm_bytes(${expression}, ${path})`;
        case 'resource':
            return expression;
        case 'record': {
            const fields = plan.fields
                .map(
                    (field) =>
                        `[${q(field.name)}]: ${fromPublic(
                            field.plan,
                            `__lm_prop(o, ${q(field.name)}, p)`,
                            `p + ${q(`.${field.name}`)}`,
                        )}`,
                )
                .join(', ');
            return `((o: unknown, p: string): any => (__lm_object(o, p), { ${fields} }))(${expression}, ${path})`;
        }
        case 'union':
            return `${internalName(plan.fingerprint)}(${expression}, ${path})`;
        case 'list':
            return listsNotImplemented();
    }
}

// Platform unions 03 stage 5 adds the TypeScript list adapters; until then fail loudly.
function listsNotImplemented(): never {
    throw new Error('List and Vector wire adapters are not implemented for TypeScript yet');
}

/** The shared validation helpers, emitted once into any module that converts a union. */
export const WIRE_HELPERS = `function __lm_fail(path: string, why: string): never { throw new LaminarTrap('invalid-value', path + ': ' + why); }
function __lm_object(v: unknown, path: string): object { if (typeof v !== 'object' || v === null) return __lm_fail(path, 'expected an object'); return v; }
function __lm_prop(v: unknown, key: string | number, path: string): unknown { const d = Object.getOwnPropertyDescriptor(__lm_object(v, path), key); if (d === undefined) return __lm_fail(path, 'missing property ' + String(key)); if (!('value' in d)) return __lm_fail(path, 'property ' + String(key) + ' is an accessor'); return d.value; }
function __lm_tag(v: unknown, path: string): string { const tag = __lm_prop(v, 'tag', path); if (typeof tag !== 'string') return __lm_fail(path, 'tag must be a string'); return tag; }
function __lm_items(v: unknown, arity: number, path: string): unknown[] { const items = __lm_prop(v, 'items', path); if (!Array.isArray(items)) return __lm_fail(path, 'items must be an array'); if (items.length !== arity) return __lm_fail(path, 'expected ' + arity + ' payload item(s), got ' + items.length); return items; }
function __lm_bare(v: unknown, path: string): void { const d = Object.getOwnPropertyDescriptor(__lm_object(v, path), 'items'); if (d !== undefined && (!('value' in d) || d.value !== undefined)) __lm_fail(path, 'a case without a payload must omit items'); }
function __lm_unit(v: unknown, path: string): null { if (v !== null) return __lm_fail(path, 'expected null'); return null; }
function __lm_bool(v: unknown, path: string): boolean { if (typeof v !== 'boolean') return __lm_fail(path, 'expected a boolean'); return v; }
function __lm_word(v: unknown, path: string, max: number, name: string): number { if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max) return __lm_fail(path, 'expected a ' + name); return v === 0 ? 0 : v; }
function __lm_int(v: unknown, path: string): number { if (typeof v !== 'number' || !Number.isSafeInteger(v)) return __lm_fail(path, 'expected a safe integer'); return v === 0 ? 0 : v; }
function __lm_u64(v: unknown, path: string): bigint { if (typeof v !== 'bigint' || v < 0n || v > 0xffffffffffffffffn) return __lm_fail(path, 'expected a U64 bigint'); return v; }
function __lm_float(v: unknown, path: string): number { if (typeof v !== 'number') return __lm_fail(path, 'expected a number'); return v; }
function __lm_string(v: unknown, path: string): string { if (typeof v !== 'string') return __lm_fail(path, 'expected a string'); return v; }
function __lm_bytes(v: unknown, path: string): Vector<number> { if (!(v instanceof Uint8Array)) return __lm_fail(path, 'expected a Uint8Array'); return new Vector<number>(Array.from(v)); }
function __lm_thrown(error: unknown, converters: ReadonlyMap<string, readonly [number, (items: any[], path: string) => unknown[]]>, path: string): unknown { if (!(error instanceof LaminarThrow)) return error; const value: any = error.value; if (typeof value !== 'object' || value === null) return error; const entry = converters.get(value.tag); if (entry === undefined) return error; const where = path + '.' + value.tag; return new LaminarThrow({ tag: value.tag, items: entry[1](__lm_items(value, entry[0], where), where) }); }
`;

/** The per-union conversion functions, in dependency order (payload unions first). */
export function unionAdapters(aggregates: readonly WireAggregatePlan[]): string {
    const out: string[] = [];
    for (const aggregate of aggregates) {
        if (aggregate.kind !== 'union') continue;
        const toCases = aggregate.cases
            .map((entry) => {
                const items = entry.payload
                    .map((item, index) => toPublic(item, `v.items[${index}]`))
                    .join(', ');
                const value = entry.payload.length
                    ? `{ tag: ${q(entry.name)}, items: [${items}] }`
                    : `{ tag: ${q(entry.name)} }`;
                return `        case ${q(entry.name)}: return ${value};`;
            })
            .join('\n');
        out.push(`function ${publicName(aggregate.fingerprint)}(v: any): any {
    switch (v.tag) {
${toCases}
    }
    return __lm_fail('internal union', 'unknown case ' + String(v.tag));
}`);
        const fromCases = aggregate.cases
            .map((entry) => {
                const where = `path + ${q(`.${entry.name}`)}`;
                if (!entry.payload.length)
                    return `        case ${q(entry.name)}: __lm_bare(v, ${where}); return { tag: ${q(entry.name)}, items: [] };`;
                const items = entry.payload
                    .map((item, index) =>
                        fromPublic(
                            item,
                            `__lm_prop(items, ${index}, ${where})`,
                            `${where} + ${q(`.items[${index}]`)}`,
                        ),
                    )
                    .join(', ');
                return `        case ${q(entry.name)}: { const items = __lm_items(v, ${entry.payload.length}, ${where}); return { tag: ${q(entry.name)}, items: [${items}] }; }`;
            })
            .join('\n');
        out.push(`function ${internalName(aggregate.fingerprint)}(v: unknown, path: string): any {
    const tag = __lm_tag(v, path);
    switch (tag) {
${fromCases}
    }
    return __lm_fail(path, 'unknown case ' + JSON.stringify(tag));
}`);
    }
    return out.join('\n');
}
