import { cleanupPermissions, type CleanupPermission } from './permissions.ts';
import type { InstructionFacts } from './optimized-ir.ts';
import type { Obligations } from './focus.ts';
import { erasedCases } from '../lowering/erase-unions.ts';
import type { SemanticFlow, SemanticType } from '../frontend/elaborated.ts';
import { structuralEqual } from '../structural-equal.ts';
import {
    armPatterns,
    eachElements,
    nestedBlocks,
    type Instruction,
    type IRBlock,
    type TypedProgram,
    type UnwindStep,
} from '../typed-ir/typed-ir.ts';

/** Semantic row identities, independent of concrete union numbering. An open tail
 * includes unknown/recursive/callback effects; it never proves an edge impossible. */
export type CheckedErrors = { readonly cases: readonly string[]; readonly open: boolean };
export type ErrorRowMapping = {
    readonly kind: 'identity' | 'injection' | 'residual' | 'unknown';
    readonly source: readonly string[];
    readonly target: readonly string[];
    readonly cases: readonly {
        readonly name: string;
        readonly from: number;
        readonly to: number;
    }[];
};
export function errorRowMapping(
    from: readonly string[],
    to: readonly string[],
    residual = false,
): ErrorRowMapping {
    const all = from.map((name, at) => ({ name, from: at, to: to.indexOf(name) }));
    const cases = residual ? all.filter((c) => c.to >= 0) : all;
    return {
        source: from,
        target: to,
        kind: cases.some((c) => c.to < 0)
            ? 'unknown'
            : residual
              ? 'residual'
              : from.length === to.length && cases.every((c) => c.from === c.to)
                ? 'identity'
                : 'injection',
        cases,
    };
}
/** Compose by semantic case identity, never by assuming equal physical tag numbers. */
export function composeErrorMappings(a: ErrorRowMapping, b: ErrorRowMapping): ErrorRowMapping {
    const cases = a.cases.flatMap((c) => {
        const next = b.cases.find((d) => d.name === c.name && d.from === c.to);
        return next ? [{ ...c, to: next.to }] : [];
    });
    const connected =
        a.target.length === b.source.length && a.target.every((name, n) => name === b.source[n]);
    const kind =
        !connected || a.kind === 'unknown' || b.kind === 'unknown'
            ? 'unknown'
            : cases.length === a.source.length &&
                a.source.length === b.target.length &&
                cases.every((c) => c.from === c.to)
              ? 'identity'
              : cases.length < a.source.length
                ? 'residual'
                : 'injection';
    return { kind, source: a.source, target: b.target, cases };
}
export function checkedErrors(type?: SemanticType): CheckedErrors {
    if (!type) return { cases: [], open: false };
    if (type.tag === 'union') return checkedErrors(type.row);
    const erased = erasedCases(type);
    if (erased) return { cases: [...erased.keys()], open: false };
    return type.tag === 'record'
        ? { cases: type.fields.map((f) => f.name), open: !!type.rest }
        : { cases: [], open: true };
}
const join = (rows: readonly CheckedErrors[]): CheckedErrors => ({
    cases: [...new Set(rows.flatMap((r) => r.cases))].sort(),
    open: rows.some((r) => r.open),
});
export type CheckedEdge = {
    readonly instruction: Instruction;
    readonly possible: CheckedErrors;
    readonly destination: CheckedErrors;
    readonly handler?: IRBlock;
    readonly mapping: ErrorRowMapping;
    readonly cleanup: readonly CleanupPermission[];
    readonly release: readonly UnwindStep[];
    readonly liveValues: readonly string[];
    readonly livePlaces: readonly string[];
    readonly liveLoans: readonly string[];
    readonly argumentCompletion: Obligations;
    readonly debug: 'retain-original-observations';
    readonly cleanupErrors: 'unknown' | 'none';
    readonly trap: 'bypass-cleanup';
};
export type CheckedSummary = { readonly root: IRBlock; readonly possible: CheckedErrors };
export type HandlerSummary = {
    readonly instruction: Instruction & { op: 'try' };
    readonly caught: CheckedErrors;
    readonly residual: CheckedErrors;
    readonly forwarding: readonly ErrorRoute[];
    readonly mapping: ErrorRowMapping;
};
export type CheckedAnalysis = {
    readonly handlers: readonly HandlerSummary[];
    readonly edges: readonly CheckedEdge[];
    readonly summaries: readonly CheckedSummary[];
};

/** Function signatures remain the conservative contract at recursive/import/callback
 * calls. Bodies describe narrower internal edges without rewriting any public type. */
export function analyzeCheckedErrors(
    program: TypedProgram,
    facts: readonly InstructionFacts[] = [],
): CheckedAnalysis {
    const byInstruction = new Map(facts.map((f) => [f.instruction, f]));
    const edges: CheckedEdge[] = [],
        summaries: CheckedSummary[] = [];
    const handlers: HandlerSummary[] = [];
    for (const unit of program.units) {
        const root = (body: IRBlock, declared?: SemanticType) => {
            const types = new Map<string, SemanticFlow>();
            const index = (b: IRBlock) => {
                for (const i of b.instructions) {
                    if ('out' in i) types.set(i.out.id, i.out.type);
                    if (i.op === 'try') types.set(i.caught.id, i.caught.type);
                    if (i.op === 'loop' && i.each)
                        eachElements(i.each).forEach((e) => types.set(e.id, e.type));
                    nestedBlocks(i).forEach(index);
                }
            };
            index(body);
            const walk = (
                b: IRBlock,
                destination: CheckedErrors,
                handler?: IRBlock,
            ): CheckedErrors => {
                const rows: CheckedErrors[] = [];
                for (const i of b.instructions) {
                    if (i.op === 'try') {
                        const caught = checkedErrors(
                            i.caught.type.tag === 'plain' ? i.caught.type.value : undefined,
                        );
                        walk(i.body, caught, i.handler);
                        const residual = walk(i.handler, destination, handler);
                        const t = i.caught.type.tag === 'plain' ? i.caught.type.value : undefined;
                        const row = t?.tag === 'union' ? t.row : t;
                        const cases =
                            row?.tag === 'record'
                                ? row.fields.map((f) => ({
                                      name: f.name,
                                      arity: f.type.tag === 'tuple' ? f.type.items.length : -1,
                                  }))
                                : [...(t ? (erasedCases(t) ?? []) : [])].map(([name, items]) => ({
                                      name,
                                      arity: items.length,
                                  }));
                        handlers.push({
                            instruction: i,
                            caught,
                            residual,
                            forwarding: forwardingErrorRoutes(
                                i.handler,
                                i.caught.id,
                                cases.filter((c) => c.arity >= 0),
                            ),
                            mapping:
                                residual.open || destination.open
                                    ? { kind: 'unknown', source: [], target: [], cases: [] }
                                    : errorRowMapping(residual.cases, destination.cases, true),
                        });
                        rows.push(residual);
                        continue;
                    }
                    if (i.op === 'aslens') {
                        // Deferred restoration is a separate execution root. It is not
                        // an effect of constructing a lens or of the producer's handler.
                        summaries.push({
                            root: i.cleanup,
                            possible: walk(i.cleanup, { cases: [], open: true }),
                        });
                        continue;
                    }
                    nestedBlocks(i).forEach((child) =>
                        rows.push(walk(child, destination, handler)),
                    );
                    if (i.op !== 'throw' && i.op !== 'call' && i.op !== 'native') continue;
                    const flow =
                        i.op === 'throw'
                            ? types.get(i.value)
                            : i.op === 'call'
                              ? types.get(i.callee)
                              : undefined;
                    const type =
                        i.op === 'native'
                            ? i.instance.type
                            : flow?.tag === 'plain'
                              ? flow.value
                              : undefined;
                    const possible =
                        i.op === 'throw'
                            ? checkedErrors(type)
                            : type?.tag === 'fn'
                              ? checkedErrors(type.throws)
                              : { cases: [], open: true };
                    rows.push(possible);
                    if (!possible.cases.length && !possible.open) continue;
                    const cleanup = cleanupPermissions(i.unwind ?? [], types);
                    const release = cleanup
                        .filter((c) => c.release === 'retain')
                        .map((c) => c.step);
                    const argumentCompletion: Obligations =
                        i.op === 'throw'
                            ? []
                            : (byInstruction.get(i)?.completionEdges?.checkedThrow ?? 'unknown');
                    edges.push({
                        instruction: i,
                        possible,
                        destination,
                        ...(handler ? { handler } : {}),
                        mapping:
                            possible.open || destination.open
                                ? { kind: 'unknown', source: [], target: [], cases: [] }
                                : errorRowMapping(possible.cases, destination.cases),
                        cleanup,
                        release,
                        livePlaces: release.flatMap((s) => ('slot' in s ? [s.slot.place] : [])),
                        liveLoans: release.flatMap((s) => (s.kind === 'release' ? [s.loan] : [])),
                        liveValues: release.flatMap((s) => (s.kind === 'discard' ? [s.value] : [])),
                        argumentCompletion,
                        debug: 'retain-original-observations',
                        cleanupErrors:
                            argumentCompletion === 'unknown' ||
                            argumentCompletion.some(
                                (o) =>
                                    o.kind === 'user' ||
                                    o.kind === 'incoming' ||
                                    o.kind === 'unknown',
                            ) ||
                            release.some(
                                (s) =>
                                    s.kind === 'release' ||
                                    s.kind === 'end' ||
                                    s.kind === 'discard',
                            )
                                ? 'unknown'
                                : 'none',
                        trap: 'bypass-cleanup',
                    });
                }
                // Opaque ending/restoration can fail; a local debug-only disposal cannot.
                if (b.cleanup.some((s) => s.kind === 'end' || s.kind === 'release'))
                    rows.push({ cases: [], open: true });
                return join(rows);
            };
            summaries.push({ root: body, possible: walk(body, checkedErrors(declared)) });
        };
        root(unit.entry);
        unit.functions.forEach((f) => root(f.body, f.type.throws));
    }
    return { edges, summaries, handlers };
}

export type ErrorRoute = {
    readonly name: string;
    readonly unwind: readonly UnwindStep[];
    readonly mapping: ErrorRowMapping;
};
type SymbolicError = { name: string; items: SymbolicError[] } | { payload: string };
/** Prove individual handler cases only move/repackage the original error, then
 * rethrow it. This also recognizes union erasure's residual-row conversion. No
 * calls, copies, reads, user cleanup or source handling are skipped. */
export function forwardingErrorRoutes(
    handler: IRBlock,
    caught: string,
    cases: readonly { name: string; arity: number }[],
): readonly ErrorRoute[] {
    const routes: ErrorRoute[] = [];
    for (const c of cases) {
        const original: SymbolicError = {
            name: c.name,
            items: Array.from({ length: c.arity }, (_, n) => ({ payload: `${c.name}/${n}` })),
        };
        const values = new Map<string, SymbolicError>([[caught, original]]);
        const places = new Map<string, SymbolicError | undefined>();
        let failed = false,
            route: readonly UnwindStep[] | undefined;
        let mapping: ErrorRowMapping | undefined;
        const types = new Map<string, SemanticFlow>();
        const bind = (
            p: import('../typed-ir/typed-ir.ts').IRPattern,
            value: SymbolicError,
        ): boolean => {
            if (p.kind === 'bind' && !p.slot.path.length) {
                places.set(p.slot.place, value);
                return true;
            }
            if (p.kind === 'others')
                return 'name' in value && !p.excluded.includes(value.name) && bind(p.inner, value);
            if (
                (p.kind === 'constructor' || p.kind === 'variant') &&
                'name' in value &&
                value.name === p.name &&
                value.items.length === p.items.length
            )
                return p.items.every((part, n) => bind(part, value.items[n]!));
            // Empty tuple is the only discard this proof may erase.
            return (
                p.kind === 'tuple' && !p.items.length && 'name' in value && value.name === '$unit'
            );
        };
        const walk = (block: IRBlock): SymbolicError | undefined => {
            for (const i of block.instructions) {
                if ('out' in i) types.set(i.out.id, i.out.type);
                if (failed || route) break;
                if (i.op === 'move' && !i.slot.path.length && places.has(i.slot.place)) {
                    const v = places.get(i.slot.place);
                    if (!v) {
                        failed = true;
                        break;
                    }
                    values.set(i.out.id, v);
                    places.set(i.slot.place, undefined);
                } else if (i.op === 'bind') {
                    const v = values.get(i.value);
                    if (!v || !bind(i.pattern, v)) failed = true;
                } else if (i.op === 'construct' || i.op === 'variant') {
                    const items = i.items.map((v) => values.get(v));
                    if (items.some((v) => !v)) failed = true;
                    else values.set(i.out.id, { name: i.name, items: items as SymbolicError[] });
                } else if (i.op === 'case') {
                    const v = values.get(i.value);
                    const patterns = i.cases.flatMap((arm) =>
                        armPatterns(arm.pattern).map((p) => ({ arm, p })),
                    );
                    const found =
                        v &&
                        patterns.find(
                            ({ p }) =>
                                p.kind === 'bind' ||
                                (p.kind === 'others' &&
                                    'name' in v &&
                                    !p.excluded.includes(v.name)) ||
                                ((p.kind === 'constructor' || p.kind === 'variant') &&
                                    'name' in v &&
                                    p.name === v.name),
                        );
                    if (
                        !v ||
                        !found ||
                        found.arm.setup?.length ||
                        found.arm.restored?.length ||
                        !bind(found.p, v)
                    ) {
                        failed = true;
                        break;
                    }
                    const result = walk(found.arm.body);
                    if (result) values.set(i.out.id, result);
                } else if (i.op === 'scope') {
                    const v = walk(i.body);
                    if (v) values.set(i.out.id, v);
                } else if (i.op === 'throw') {
                    // An uncaught throw leaves for the boundary. It is not the caught error
                    // forwarded to an enclosing handler, even if it rebuilds the same case.
                    if (i.uncaught) {
                        failed = true;
                        break;
                    }
                    if (!structuralEqual(values.get(i.value), original)) {
                        failed = true;
                        break;
                    }
                    const steps: UnwindStep[] = [];
                    for (const s of i.unwind) {
                        if (
                            s.kind === 'drop-place' &&
                            places.has(s.slot.place) &&
                            !s.slot.path.length
                        ) {
                            if (places.get(s.slot.place) !== undefined) {
                                failed = true;
                                break;
                            }
                        } else if (s.kind === 'discard' || s.kind === 'restored') {
                            failed = true;
                            break;
                        } else steps.push(s);
                    }
                    const thrown = types.get(i.value);
                    const row =
                        i.value === caught
                            ? { cases: cases.map((c) => c.name), open: false }
                            : checkedErrors(thrown?.tag === 'plain' ? thrown.value : undefined);
                    if (row.open) {
                        failed = true;
                        break;
                    }
                    const names = cases.map((c) => c.name);
                    mapping = composeErrorMappings(
                        errorRowMapping([c.name], names),
                        errorRowMapping(names, row.cases, true),
                    );
                    if (mapping.kind === 'unknown' || mapping.cases.length !== 1) {
                        failed = true;
                        break;
                    }
                    route = steps;
                } else failed = true;
            }
            // Normal cleanup on a conversion is empty after its fields are moved.
            if (
                !route &&
                block.cleanup.some(
                    (s) =>
                        s.kind !== 'drop-place' ||
                        s.slot.path.length ||
                        !places.has(s.slot.place) ||
                        places.get(s.slot.place) !== undefined,
                )
            )
                failed = true;
            return values.get(block.result);
        };
        walk(handler);
        if (!failed && route && mapping) routes.push({ name: c.name, unwind: route, mapping });
    }
    return routes;
}

/** A source row can bypass a handler only if every possible case forwards and
 * owes the same ordered cleanup. Otherwise retain the source handler's routing. */
export function forwardedErrorCleanup(
    routes: readonly ErrorRoute[],
    source: readonly string[],
): readonly UnwindStep[] | undefined {
    const selected = source.map((name) => routes.find((r) => r.name === name));
    return selected.length &&
        selected.every((r) => r && structuralEqual(r.unwind, selected[0]!.unwind))
        ? selected[0]!.unwind
        : undefined;
}
