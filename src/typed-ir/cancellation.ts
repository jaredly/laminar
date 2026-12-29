/**
 * The reserved case in the typed IR (docs/done/async-plan.md, "Cancellation is a reserved
 * throw"). It is an ordinary case of what a function throws, so calls unwind for it and ABIs
 * carry it as they do any other. Two things are its own: a `catch` lets it by, and code that is
 * never cancelled discharges it.
 * Cancellation at a wait in a loop unwinds the pass and its enclosing loans through that channel.
 */
import {
    CANCELLED,
    namedCases,
    semanticRecord,
    semanticUnion,
    throwsProperty,
    type DefinitionId,
    type SemanticFlow,
    type SemanticType,
} from '../core/semantic.ts';
import { insertUnwind } from '../ir-unwind.ts';
import { erasedCases } from '../lowering/erase-unions.ts';
import {
    irPlain,
    type IRArmPattern,
    type IRBlock,
    type IRFunction,
    type IRPattern,
    type IRUnit,
    type IRValue,
    type Instruction,
    type TypedProgram,
} from './typed-ir.ts';

/** `row` with the reserved case, which is there if `presence` turns out to say so. */
export const withCancelled = (presence: SemanticType, row?: SemanticType): SemanticType => {
    const own = { name: CANCELLED, type: { tag: 'tuple' as const, items: [presence] } };
    return row?.tag === 'record'
        ? semanticRecord([own, ...row.fields], row.rest)
        : semanticRecord([own], row);
};
/** The argument of the reserved case in `row`, if it lists one. */
export const cancelledIn = (row: SemanticType | undefined): SemanticType | undefined => {
    const found = row?.tag === 'record' && row.fields.find((f) => f.name === CANCELLED);
    return found && found.type.tag === 'tuple' ? found.type.items[0] : undefined;
};
/** Whether a function that throws `row` throws nothing that a source can name. */
export function onlyCancelled(row: SemanticType | undefined): boolean {
    const names = row && (erasedCases(row)?.keys() ?? listed(row));
    return !names || [...names].every((name) => name === CANCELLED);
}
/** The cases of a row, where one that is open may have any. */
const listed = (row: SemanticType): string[] =>
    row.tag === 'record' && !row.rest ? row.fields.map((f) => f.name) : [''];

const isEmpty = (row: SemanticType & { tag: 'record' }) => !row.fields.length && !row.rest;

/**
 * With every row known, `cases` without what a `try` turns out not to need: the arm that throws
 * the reserved case on, if nothing in its body may be cancelled after all, or else the arm
 * beside it, if being cancelled is all that may happen.
 */
export function reachableArms<A extends { pattern: IRArmPattern }>(cases: A[]): A[] {
    const passes = ({ pattern: p }: A) => p.kind === 'variant' && p.name === CANCELLED;
    if (!cases.some(passes)) return cases;
    const absent = (arm: A) =>
        passes(arm) && !(arm.pattern.type.tag === 'union' && cancelledIn(arm.pattern.type.row));
    if (!cases.some(absent))
        return cases.filter(({ pattern: p }) => {
            const left = p.kind === 'others' && p.inner.type;
            return !left || left.tag !== 'union' || left.row.tag !== 'record' || !isEmpty(left.row);
        });
    // The arm beside it, which takes all the other cases, then takes the value as it is.
    return cases
        .filter((arm) => !absent(arm))
        .map((arm) =>
            arm.pattern.kind === 'others' ? { ...arm, pattern: arm.pattern.inner } : arm,
        );
}

/**
 * Run `body`, which throws nothing but the reserved case, where nothing cancels it: in the
 * cleanup of a lens and at the entry. That it does not happen is the runtime's to
 * see to, so `handler` only says what went wrong.
 */
export function discharging(
    body: IRBlock,
    presence: SemanticType,
    result: SemanticFlow,
    fresh: () => string,
): Instruction & { op: 'try'; caught: IRValue } {
    const { origin } = body;
    const trapped = fresh();
    return {
        op: 'try',
        origin,
        body,
        caught: { id: fresh(), type: irPlain(semanticUnion(withCancelled(presence))) },
        handler: {
            origin,
            instructions: [
                {
                    op: 'trap',
                    origin,
                    diagnostic: {
                        code: 'internal/cancelled',
                        message: 'Code that is never cancelled was cancelled',
                    },
                    out: { id: trapped, type: result },
                },
            ],
            result: trapped,
            cleanup: [],
            diverges: true,
        },
        out: { id: fresh(), type: result },
    };
}

/**
 * Give each of `entries` that may be cancelled a wrapper that discharges the reserved case: the
 * program's main task never is. The host calls the wrapper by the definition's name, and the
 * definition goes by another, which the program uses wherever it names it.
 */
export function dischargeEntries(program: TypedProgram, entries: readonly DefinitionId[]): void {
    for (const entry of new Set(entries)) {
        const original = program.units.find((u) => u.definition === entry);
        const type = original?.signature.type;
        if (type?.tag !== 'fn') continue;
        const presence = cancelledIn(type.throws);
        // What else is wrong with an entry is the boundary's to say.
        if (!presence || type.needs || original!.signature.quantified.length) continue;
        const inner = `${entry}/cancellable`;
        program.units = program.units.flatMap((unit) => {
            const used = renamed(unit, entry, inner);
            return unit === original
                ? [{ ...used, id: inner, definition: inner }, wrapper(original, type, presence)]
                : [used];
        });
    }
}
/** `value` with every use of the definition `from` made one of `to`. */
function renamed<T>(value: T, from: DefinitionId, to: DefinitionId): T {
    if (Array.isArray(value)) {
        const items = value.map((v) => renamed(v, from, to));
        return items.some((v, i) => v !== value[i]) ? (items as T) : value;
    }
    if (!value || typeof value !== 'object') return value;
    let changed: Record<string, unknown> | undefined;
    for (const [key, child] of Object.entries(value)) {
        const next =
            child === from && (key === 'definition' || key === 'constant')
                ? to
                : renamed(child, from, to);
        if (next !== child) (changed ??= { ...value } as Record<string, unknown>)[key] = next;
    }
    return (changed as T) ?? value;
}
/** What the host calls: the definition, run where nothing cancels it. */
function wrapper(
    { definition, origins, signature }: IRUnit,
    type: SemanticType & { tag: 'fn' },
    presence: SemanticType,
): IRUnit {
    const id = definition!,
        inner = `${id}/cancellable`,
        origin = origins[0]!.id;
    let next = 0;
    const fresh = () => `${id}/entry${next++}`;
    const types = new Map<string, SemanticFlow>();
    const { throws, ...silent } = type;
    const row = throws as SemanticType & { tag: 'record' };
    /** What else it throws, which the host is given. */
    const others = semanticRecord(namedCases(row.fields), row.rest);
    const outer = { ...silent, ...throwsProperty(others) };
    const block = (): IRBlock => ({ origin, instructions: [], result: '', cleanup: [] });
    const emit = (into: IRBlock, operation: object, result: SemanticFlow): string => {
        into.result = fresh();
        types.set(into.result, result);
        into.instructions.push({
            ...operation,
            origin,
            out: { id: into.result, type: result },
        } as Instruction);
        return into.result;
    };
    const body = block(),
        called = block();
    const parameters: IRFunction['parameters'] = [];
    const callee = emit(
        called,
        { op: 'global', instance: { definition: inner, arguments: [], type } },
        irPlain(type),
    );
    const args = type.args.map((argument) => {
        const place = fresh();
        if (argument.tag === 'plain') {
            const slot = { place, path: [] };
            parameters.push({ pattern: { kind: 'bind', type: argument.value, slot } });
            body.cleanup.push({ kind: 'drop-place', slot });
            return emit(called, { op: 'move', slot }, irPlain(argument.value));
        }
        parameters.push({ pattern: { kind: 'drop', type: argument.read }, lensPlace: place });
        return emit(
            called,
            argument.lensMode === 'own'
                ? { op: 'give', from: { place } }
                : { op: 'acquire', slot: { place, path: [] } },
            argument,
        );
    });
    emit(called, { op: 'call', callee, args }, type.result);
    const done = discharging(called, presence, type.result, fresh);
    if (throwsProperty(others).throws) {
        const whole = semanticUnion(row),
            left = semanticUnion(others);
        done.caught.type = irPlain(whole);
        const slot = { place: fresh(), path: [] };
        const passed = block();
        const value = emit(passed, { op: 'move', slot }, irPlain(left));
        emit(passed, { op: 'throw', value, unwind: [] }, type.result);
        passed.diverges = true;
        const cases: { pattern: IRPattern; body: IRBlock }[] = [
            {
                pattern: {
                    kind: 'variant',
                    type: whole,
                    name: CANCELLED,
                    items: [{ kind: 'drop', type: presence }],
                },
                body: done.handler,
            },
            {
                pattern: {
                    kind: 'others',
                    type: whole,
                    excluded: [CANCELLED],
                    inner: { kind: 'bind', type: left, slot },
                },
                body: passed,
            },
        ];
        done.handler = { ...block(), diverges: true };
        emit(done.handler, { op: 'case', value: done.caught.id, cases }, type.result);
    }
    types.set(done.caught.id, done.caught.type);
    types.set(done.out.id, done.out.type);
    body.instructions.push(done);
    body.result = done.out.id;
    const run = `${id}/entry`;
    const entry = block();
    emit(entry, { op: 'closure', function: run, captures: [] }, irPlain(outer));
    const functions = [{ id: run, origin, type: outer, captures: [], parameters, body }];
    insertUnwind(entry, functions, types, new Map());
    return {
        id,
        definition: id,
        signature: { ...signature, type: outer },
        origins: [{ ...origins[0]! }],
        bindings: [],
        loans: [],
        functions,
        entry,
    };
}
