// The program module's half of the TypeScript reference interface (ABI 3): `values`, the helpers
// that need the program's own runtime. Constructing a `Vector`, copying bytes and the explicit
// `toHost` / `fromHost` materializers live here because they use the runtime's `Vector`, and the
// public bindings module must stay importable without the program (no initialization cycle).
//
// Nothing here runs when the program is entered: `values` is built once per program instance (by
// `createProgram`), as thin closures over the instance's runtime, and the layout shape table (see
// `referenceShape`) is built once per module. The materializers walk a value only when a host
// asks, guided by the shape table, so a recursive type is described once and never expanded.
// Validation in `fromHost` reuses the wire adapters' helpers (`WIRE_HELPERS`), which are emitted
// beside it; the structural spellings of ABI 1/2 conversions are unchanged.
import type { ReferenceBoundaryPlan } from '@/src/backend/boundary-plan.ts';
import {
    referenceNames,
    referenceShapeTable,
    referenceType,
    referenceValueType,
} from '@/src/backend/boundary-reference.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import { WIRE_HELPERS } from './wire.ts';

const q = JSON.stringify;

/**
 * The interpreter. `d` is a `ReferenceShape`; `v` an internal value (`toHost`) or a host value
 * (`fromHost`). `depth` counts nominal hops, the same unit as the structural ABI's cap.
 */
const INTERPRETER = `const LM_REF_MAX_DEPTH = ${LM_WIRE_MAX_DEPTH};
function __lm_ref_deep(depth: number, path: string): void { if (depth >= LM_REF_MAX_DEPTH) __lm_fail(path, 'nesting is deeper than ' + LM_REF_MAX_DEPTH + ' levels'); }
function __lm_hosted_error(error: unknown, declared: readonly string[], label: string): unknown { if (!(error instanceof LaminarThrow)) return error; const value: any = error.value; const tag = typeof value === 'object' && value !== null ? value.tag : undefined; if (typeof tag === 'string' && declared.includes(tag)) return error; return new LaminarTrap('invalid-value', label + ' threw ' + (typeof tag === 'string' ? 'the undeclared error case ' + JSON.stringify(tag) : 'a value that is not an error case') + (declared.length ? '; declared: ' + declared.join(', ') : '; it declares no checked errors')); }
function __lm_ref_has(object: object, key: string): boolean { return Object.prototype.hasOwnProperty.call(object, key); }
function __lm_ref_to(d: any, v: any, depth: number): any {
    if (typeof d === 'string') return v;
    switch (d.t) {
        case 'named': __lm_ref_deep(depth, 'internal value'); return __lm_ref_to(__lm_ref_shapes[d.n], v, depth + 1);
        case 'box': return __lm_ref_to(d.r, v.items[0], depth);
        case 'rec': { const out: any = {}; for (const [key, shape] of d.f) out[key] = __lm_ref_to(shape, v[key], depth); return out; }
        case 'sum': {
            const payload = __lm_ref_has(d.c, v.tag) ? d.c[v.tag] : undefined;
            if (payload === undefined) return __lm_fail('internal union', 'unknown case ' + String(v.tag));
            return payload.length ? { tag: v.tag, items: payload.map((shape: any, i: number) => __lm_ref_to(shape, v.items[i], depth)) } : { tag: v.tag };
        }
        case 'tuple': return d.i.map((shape: any, i: number) => __lm_ref_to(shape, v[i], depth));
        case 'list': { const out: any[] = []; let cell = v; while (cell.tag === 'cons') { out.push(__lm_ref_to(d.e, cell.items[0], depth)); cell = cell.items[1]; } return out; }
        case 'vector': return v.items.map((item: any) => __lm_ref_to(d.e, item, depth));
        case 'bytes': return Uint8Array.from(v.items as number[]);
    }
}
/**
 * Debug builds: freezes a shared value before it is handed to a host, so a host write to it fails at
 * once. Driven by the declared shape, so opaque parts (resources, functions, channels) are never
 * touched. Iterative along lists: the tail is a loop, and the stack holds only pending children.
 */
function __lm_ref_freeze(d0: any, v0: any): any {
    const pending: [any, any][] = [[d0, v0]];
    while (pending.length) {
        const [d, v] = pending.pop()!;
        if (typeof d === 'string' || v === null || typeof v !== 'object') continue;
        switch (d.t) {
            case 'named': pending.push([__lm_ref_shapes[d.n], v]); break;
            case 'box': Object.freeze(v); Object.freeze(v.items); pending.push([d.r, v.items[0]]); break;
            case 'rec': Object.freeze(v); for (const [key, shape] of d.f) pending.push([shape, v[key]]); break;
            case 'sum': {
                Object.freeze(v); Object.freeze(v.items);
                const payload = __lm_ref_has(d.c, v.tag) ? d.c[v.tag] : undefined;
                if (payload) payload.forEach((shape: any, i: number) => pending.push([shape, v.items[i]]));
                break;
            }
            case 'tuple': Object.freeze(v); d.i.forEach((shape: any, i: number) => pending.push([shape, v[i]])); break;
            case 'list': {
                for (let cell = v; ; cell = cell.items[1]) {
                    Object.freeze(cell); Object.freeze(cell.items);
                    if (cell.tag !== 'cons') break;
                    pending.push([d.e, cell.items[0]]);
                }
                break;
            }
            case 'vector': case 'bytes': {
                Object.freeze(v); Object.freeze(v.items);
                if (d.t === 'vector') for (const item of v.items) pending.push([d.e, item]);
                break;
            }
        }
    }
    return v0;
}
function __lm_ref_from(d: any, h: unknown, path: string, depth: number): any {
    if (typeof d === 'string') {
        switch (d) {
            case 'unit': return __lm_unit(h, path);
            case 'bool': return __lm_bool(h, path);
            case 'u8': return __lm_word(h, path, 255, 'U8');
            case 'u32': return __lm_word(h, path, 4294967295, 'U32');
            case 'int': return LM_REF_EXACT ? __lm_ref_exact(h, path) : __lm_int(h, path);
            case 'u64': return __lm_u64(h, path);
            case 'float': return __lm_float(h, path);
            case 'string': return __lm_string(h, path);
            default: return h;
        }
    }
    switch (d.t) {
        case 'named': __lm_ref_deep(depth, path); return __lm_ref_from(__lm_ref_shapes[d.n], h, path, depth + 1);
        case 'box': return { tag: d.tag, items: [__lm_ref_from(d.r, h, path, depth)] };
        case 'rec': { __lm_object(h, path); const out: any = {}; for (const [key, shape] of d.f) out[key] = __lm_ref_from(shape, __lm_prop(h, key, path), path + '.' + key, depth); return out; }
        case 'sum': {
            const tag = __lm_tag(h, path);
            const payload = __lm_ref_has(d.c, tag) ? d.c[tag] : undefined;
            if (payload === undefined) return __lm_fail(path, 'unknown case ' + JSON.stringify(tag));
            const where = path + '.' + tag;
            if (!payload.length) { __lm_bare(h, where); return { tag, items: [] }; }
            const items = __lm_items(h, payload.length, where);
            return { tag, items: payload.map((shape: any, i: number) => __lm_ref_from(shape, items[i], where + '.items[' + i + ']', depth)) };
        }
        case 'tuple': {
            if (!Array.isArray(h) || h.length !== d.i.length) return __lm_fail(path, 'expected an array of ' + d.i.length);
            return d.i.map((shape: any, i: number) => __lm_ref_from(shape, h[i], path + '[' + i + ']', depth));
        }
        case 'list': case 'vector': return __lm_list(h, path, (x: unknown, p: string): any => __lm_ref_from(d.e, x, p, depth), d.t === 'vector');
        case 'bytes': return __lm_bytes(h, path);
    }
}
`;

/**
 * The ABI 3 program module's two pieces of reference-interface source. `module` is appended to the
 * module: the layout shape table and the materializer interpreter, which are pure, so one copy
 * serves every program instance. `values` is an object expression the program factory evaluates
 * once per instance, so the helpers that need the runtime (`borrow`, `finish`, `move`) close over
 * that instance's runtime and a place stays with the instance that made it. `qualifier` is the
 * namespace the program imports the bindings module under (`import type * as <qualifier>`).
 */
export function referenceValuesSource(
    plan: ReferenceBoundaryPlan,
    exact: boolean,
): { module: string; values: string } {
    const names = referenceNames(plan.declarations);
    const shapes = referenceShapeTable(plan);
    const convert = plan.declarations
        .filter((entry) => entry.kind !== 'opaque')
        .map((entry) => {
            const name = names.get(entry.fingerprint)!.name;
            return `        ${q(name)}: { toHost: (value: any) => __lm_ref_to({ t: 'named', n: ${q(name)} }, value, 0), fromHost: (host: any) => __lm_ref_from({ t: 'named', n: ${q(name)} }, host, ${q(name)}, 0) },`;
        });
    return {
        module: `
${WIRE_HELPERS}const LM_REF_EXACT = ${exact};
function __lm_ref_exact(v: unknown, path: string): bigint { if (typeof v !== 'bigint' || BigInt.asIntN(64, v) !== v) return __lm_fail(path, 'expected an Int bigint'); return v; }
const __lm_ref_shapes: Record<string, any> = ${q(shapes)};
${INTERPRETER}`,
        values: `{
    vector: <T>(items: T[]): any => new Vector<T>(items),
    borrow: <T>(value: T): any => rt.cell<unknown, unknown>(value),
    finish: (place: any): any => { const value = rt.read(place); place.finish(); return value; },
    move: (place: any): any => rt.move(place),
    copyFromUint8Array: (bytes: Uint8Array): any => new Vector<number>(Array.from(bytes)),
    copyToUint8Array: (bytes: any): Uint8Array => Uint8Array.from(bytes.items as number[]),
    host: {
${convert.join('\n')}
    },
}`,
    };
}

/**
 * The printed, `qualifier`-prefixed public type of every exported wrapper's parameters and result,
 * keyed by foreign symbol: what `lowerTs` annotates the wrappers with.
 */
export function referenceExportTypes(
    plan: ReferenceBoundaryPlan,
    exact: boolean,
    qualifier: string,
): ReadonlyMap<string, { readonly parameters: readonly string[]; readonly result: string }> {
    const options = {
        exact,
        mode: 'runtime' as const,
        names: referenceNames(plan.declarations),
        qualifier: `${qualifier}.`,
    };
    return new Map(
        plan.exports.map((entry) => [
            entry.symbol,
            {
                parameters: entry.signature.parameters.map((parameter) =>
                    referenceValueType(parameter, options),
                ),
                result: referenceType(entry.signature.result.plan, options),
            },
        ]),
    );
}
