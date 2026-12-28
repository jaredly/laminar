import { signed, unsigned } from '../encode.ts';
import { drop, global, globalSet } from '../runtime.ts';
import { child, key } from '@/src/keys.ts';
import {
    call,
    func,
    get,
    i32,
    set,
    type Instruction as I,
    type WasmFunction,
    type WasmModule,
} from '../syntax.ts';
import { Builder } from './builder.ts';

/**
 * Phase 6 cold failure cleanup sharing.
 *
 * A failure path clears the pending error while user-cleanup code runs, then restores it before
 * trapping or branching to the handler. Cleanup that consists only of pointer operations (lens
 * finishes, disposer calls and drop-place pairs) can be moved into one helper keyed by the
 * operation shape, the handler kind and the ordered live pointer arguments. The caller keeps its
 * own handler branch or trap, so checked throws, uncaught throws and traps stay distinct, and the
 * helper saves/restores the global error payload itself. Outlining happens after reachability
 * pruning so only surviving sites are counted, and only when the estimated bytes of one helper
 * plus the call sites (including argument pushes) are smaller than the inline spans.
 */

export type CleanupArgSpec =
    | { readonly kind: 'param'; readonly index: number }
    | { readonly kind: 'const'; readonly instruction: I };
export type CleanupOp =
    | { readonly kind: 'callDrop'; readonly name: string; readonly args: readonly CleanupArgSpec[] }
    | {
          readonly kind: 'dropPlace';
          readonly pointer: CleanupArgSpec;
          readonly table: CleanupArgSpec;
      };
export type FailureCleanupOps = {
    readonly ops: readonly CleanupOp[];
    /** Live pointer expressions in helper parameter order. */
    readonly args: readonly I[];
    readonly key: string;
};
export type FailureSite = {
    readonly cleanup: FailureCleanupOps;
    readonly branchKey: string;
    readonly spanLength: number;
    readonly branch: readonly I[];
};

const failureSites = new WeakMap<I, FailureSite>();

export const registerFailureSite = (start: I, site: FailureSite): void => {
    failureSites.set(start, site);
};

const sameInstruction = (a: I, b: I): boolean =>
    a.op === b.op &&
    a.immediate === b.immediate &&
    a.tableTarget === b.tableTarget &&
    a.args.length === b.args.length &&
    a.args.every((arg, n) => sameInstruction(arg, b.args[n]!)) &&
    (a.then?.length ?? 0) === (b.then?.length ?? 0) &&
    (a.else?.length ?? 0) === (b.else?.length ?? 0);

const innerCall = (i: I): I | undefined =>
    i.op === 'drop' && i.args.length === 1 && i.args[0]!.op === 'call' ? i.args[0] : undefined;

// Live pointers are frame locals: evaluating them in any order is safe, and callees cannot
// change them. Constants are embedded; a global.get could change during earlier cleanup code.
const pointerArg = (i: I): boolean => i.op === 'local.get';

const constArg = (i: I): boolean => i.op === 'i32.const';

/**
 * Recognizes the flat cleanup sequence emitted by failure.ts. A null result keeps the sequence
 * inline (for example a discarded scalar that materializes a fresh box, or a computed place).
 */
export function extractFailureCleanup(cleanup: readonly I[]): FailureCleanupOps | undefined {
    const ops: CleanupOp[] = [];
    const args: I[] = [];
    const param = (expression: I): CleanupArgSpec => {
        const index = args.length;
        args.push(expression);
        return { kind: 'param', index };
    };
    const constant = (instruction: I): CleanupArgSpec => ({ kind: 'const', instruction });
    for (let n = 0; n < cleanup.length; n++) {
        const inner = innerCall(cleanup[n]!);
        if (!inner || typeof inner.immediate !== 'string') return undefined;
        if (
            inner.immediate === 'drop_value' &&
            inner.args.length === 2 &&
            inner.args[0]!.op === 'call' &&
            inner.args[0]!.immediate === 'lens_get' &&
            inner.args[0]!.args.length === 1
        ) {
            const pointer = inner.args[0]!.args[0]!,
                table = inner.args[1]!;
            if (!pointerArg(pointer) || !constArg(table)) return undefined;
            const next = cleanup[n + 1],
                setLens = next ? innerCall(next) : undefined;
            if (
                !setLens ||
                setLens.immediate !== 'lens_set' ||
                setLens.args.length !== 2 ||
                !sameInstruction(pointer, setLens.args[0]!) ||
                setLens.args[1]!.op !== 'i32.const' ||
                Number(setLens.args[1]!.immediate) !== 8 ||
                setLens.args[1]!.tableTarget !== undefined
            )
                return undefined;
            ops.push({ kind: 'dropPlace', pointer: param(pointer), table: constant(table) });
            n++;
            continue;
        }
        if (inner.immediate === 'lens_set') return undefined;
        const specs: CleanupArgSpec[] = [];
        for (const arg of inner.args) {
            if (pointerArg(arg)) specs.push(param(arg));
            else if (constArg(arg)) specs.push(constant(arg));
            else return undefined;
        }
        ops.push({ kind: 'callDrop', name: inner.immediate, args: specs });
    }
    if (!ops.length) return undefined;
    const specKey = (spec: CleanupArgSpec): string =>
        spec.kind === 'param'
            ? key('param', spec.index)
            : spec.instruction.tableTarget !== undefined
              ? key('table', spec.instruction.tableTarget)
              : key('const', typeof spec.instruction.immediate, String(spec.instruction.immediate));
    const cleanupKey = key(
        'failure-cleanup',
        ...ops.map((op) =>
            child(
                op.kind === 'dropPlace'
                    ? key('drop-place', child(specKey(op.pointer)), child(specKey(op.table)))
                    : key(
                          'call-drop',
                          op.name,
                          child(key('args', ...op.args.map((arg) => child(specKey(arg))))),
                      ),
            ),
        ),
    );
    return { ops, args, key: cleanupKey };
}

// ---- Outlining pass -----------------------------------------------------------------------

const cloneInstruction = (instruction: I): I => structuredClone(instruction);

const emitCleanupOps = (b: Builder, cleanup: FailureCleanupOps): void => {
    const expression = (spec: CleanupArgSpec): I =>
        spec.kind === 'param' ? get(`p${spec.index}`) : cloneInstruction(spec.instruction);
    for (const one of cleanup.ops) {
        if (one.kind === 'dropPlace') {
            const pointer = expression(one.pointer);
            b.emit(drop(call('drop_value', call('lens_get', pointer), expression(one.table))));
            b.emit(drop(call('lens_set', pointer, i32(8))));
        } else {
            b.emit(drop(call(one.name, ...one.args.map(expression))));
        }
    }
};

type EstimateContext = {
    readonly functions: ReadonlyMap<string, number>;
    readonly globals: ReadonlyMap<string, number>;
    readonly locals: ReadonlyMap<string, number>;
    readonly extraFunction?: { readonly name: string; readonly index: number };
};

const memoryOps = new Set([
    'i32.load',
    'i64.load',
    'f64.load',
    'i32.load8_u',
    'i32.store',
    'i64.store',
    'f64.store',
    'i32.store8',
]);

/** Approximate encoded bytes for the small instruction subset used in failure spans and helpers. */
function estimateInstruction(i: I, ctx: EstimateContext, labels: number): number {
    if (i.op === 'i32.const' || i.op === 'i64.const') {
        const value = BigInt(i.immediate!);
        return (
            i.args.reduce((n, a) => n + estimateInstruction(a, ctx, labels), 0) +
            1 +
            signed(i.op === 'i32.const' ? BigInt.asIntN(32, value) : BigInt.asIntN(64, value))
                .length
        );
    }
    if (i.op === 'f64.const')
        return i.args.reduce((n, a) => n + estimateInstruction(a, ctx, labels), 0) + 9;
    if (i.op === 'local.get' || i.op === 'local.set' || i.op === 'local.tee') {
        const index = ctx.locals.get(String(i.immediate)) ?? 0;
        return (
            i.args.reduce((n, a) => n + estimateInstruction(a, ctx, labels), 0) +
            1 +
            unsigned(index).length
        );
    }
    if (i.op === 'global.get' || i.op === 'global.set') {
        const index = ctx.globals.get(String(i.immediate)) ?? 0;
        return (
            i.args.reduce((n, a) => n + estimateInstruction(a, ctx, labels), 0) +
            1 +
            unsigned(index).length
        );
    }
    if (i.op === 'call') {
        const name = String(i.immediate);
        const index =
            ctx.functions.get(name) ??
            (ctx.extraFunction?.name === name ? ctx.extraFunction.index : 0);
        return (
            i.args.reduce((n, a) => n + estimateInstruction(a, ctx, labels), 0) +
            1 +
            unsigned(index).length
        );
    }
    if (i.op === 'call_indirect')
        return (
            i.args.reduce((n, a) => n + estimateInstruction(a, ctx, labels), 0) +
            1 +
            unsigned(0).length +
            1
        );
    if (i.op === 'block' || i.op === 'loop' || i.op === 'if') {
        const args = i.args.reduce((n, a) => n + estimateInstruction(a, ctx, labels), 0);
        const thenBytes = (i.then ?? []).reduce(
            (n, a) => n + estimateInstruction(a, ctx, labels + 1),
            0,
        );
        const elseBytes =
            i.op === 'if' && i.else?.length
                ? 1 + i.else.reduce((n, a) => n + estimateInstruction(a, ctx, labels + 1), 0)
                : 0;
        return args + 2 + thenBytes + elseBytes + 1;
    }
    if (i.op === 'br' || i.op === 'br_if')
        return i.args.reduce((n, a) => n + estimateInstruction(a, ctx, labels), 0) + 2;
    if (memoryOps.has(i.op))
        return (
            i.args.reduce((n, a) => n + estimateInstruction(a, ctx, labels), 0) +
            1 +
            1 +
            unsigned(Number(i.immediate ?? 0)).length
        );
    if (i.op === 'memory.copy') return 4;
    if (i.op === 'memory.size' || i.op === 'memory.grow') return 2;
    return i.args.reduce((n, a) => n + estimateInstruction(a, ctx, labels), 0) + 1;
}

const estimateBody = (body: readonly I[], ctx: EstimateContext): number =>
    body.reduce((n, i) => n + estimateInstruction(i, ctx, 0), 0);

const localsOf = (fn: WasmFunction): Map<string, number> =>
    new Map([...fn.params, ...fn.locals].map((local, index) => [local.name, index]));

type SiteEntry = {
    readonly fn: WasmFunction;
    readonly array: I[];
    readonly start: I;
    readonly span: readonly I[];
    readonly site: FailureSite;
};

type SiteGroup = {
    readonly cleanup: FailureCleanupOps;
    readonly branchKey: string;
    readonly sites: SiteEntry[];
};

/** Builds a helper body from cleanup ops. Parameters are p0.. and the pending error is local v0. */
function helperFunction(name: string, cleanup: FailureCleanupOps): WasmFunction {
    const fn = func(name, cleanup.args.length, []),
        b = new Builder(fn);
    const pending = b.local();
    b.emit(set(pending, global('error')));
    b.emit(globalSet('error', i32(0)));
    emitCleanupOps(b, cleanup);
    b.emit(globalSet('error', get(pending)));
    return fn;
}

function replacementInstructions(helper: string, entry: SiteEntry): I[] {
    const args = entry.site.cleanup.args.map(cloneInstruction);
    return [call(helper, ...args), ...entry.site.branch.map(cloneInstruction)];
}

function collectGroups(module: WasmModule): SiteGroup[] {
    const groups = new Map<string, SiteGroup>();
    const walk = (fn: WasmFunction, array: I[]): void => {
        for (let index = 0; index < array.length; index++) {
            const instruction = array[index]!;
            const site = failureSites.get(instruction);
            if (site) {
                const entry: SiteEntry = {
                    fn,
                    array,
                    start: instruction,
                    span: array.slice(index, index + site.spanLength),
                    site,
                };
                const groupKey = key('failure-group', child(site.cleanup.key), site.branchKey);
                const group = groups.get(groupKey);
                if (group) group.sites.push(entry);
                else
                    groups.set(groupKey, {
                        cleanup: site.cleanup,
                        branchKey: site.branchKey,
                        sites: [entry],
                    });
                index += site.spanLength - 1;
                continue;
            }
            if (instruction.then) walk(fn, instruction.then);
            if (instruction.else) walk(fn, instruction.else);
        }
    };
    for (const fn of module.functions) walk(fn, fn.body);
    return [...groups.values()];
}

/**
 * Replaces repeated cold cleanup spans with shared helpers when the total estimated bytes
 * (helper body, its function overhead, and every call site including argument pushes and the
 * retained branch/trap) are smaller than the inline spans. Others stay inline unchanged.
 */
export function outlineFailures(module: WasmModule): { readonly helpers: number } {
    const groups = collectGroups(module);
    const baseFunctions = new Map(
        [...module.imports.map((i) => i.name), ...module.functions.map((f) => f.name)].map(
            (name, index) => [name, index],
        ),
    );
    const globals = new Map(module.globals.map((g, index) => [g.name, index]));
    let helpers = 0;
    for (const group of groups) {
        const name = `failcleanup${helpers}`;
        const helper = helperFunction(name, group.cleanup);
        const helperIndex = module.imports.length + module.functions.length + helpers;
        const helperLocals = localsOf(helper);
        const helperCtx: EstimateContext = {
            functions: baseFunctions,
            globals,
            locals: helperLocals,
        };
        const helperBytes = estimateBody(helper.body, helperCtx);
        const overhead = new TextEncoder().encode(name).length + 14;
        let inlineTotal = 0,
            outlinedTotal =
                helperBytes + unsigned(helperBytes + helperLocals.size).length + overhead;
        for (const entry of group.sites) {
            const locals = localsOf(entry.fn);
            const inlineCtx: EstimateContext = { functions: baseFunctions, globals, locals };
            inlineTotal += estimateBody(entry.span, inlineCtx);
            const outlinedCtx: EstimateContext = {
                functions: baseFunctions,
                globals,
                locals,
                extraFunction: { name, index: helperIndex },
            };
            outlinedTotal += estimateBody(replacementInstructions(name, entry), outlinedCtx);
        }
        if (outlinedTotal >= inlineTotal) continue;
        module.functions.push(helper);
        helpers++;
        for (const entry of group.sites) {
            const at = entry.array.indexOf(entry.start);
            if (at < 0) throw Error('Failure cleanup span disappeared during outlining');
            entry.array.splice(at, entry.site.spanLength, ...replacementInstructions(name, entry));
        }
    }
    return { helpers };
}
