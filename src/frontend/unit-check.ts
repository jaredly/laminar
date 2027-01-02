// Checking one source unit: the shared analysis behind `checkSource`, `analyzeUnit` and the
// module checker. It imports no front-end API module, so `frontend.ts`, `modules.ts` and
// `module-check.ts` can all depend on it without importing one another.
import { BackendDiagnostic, CompileError } from '../core/errors.ts';
import type { DocIndex } from './doc-comments.ts';
import {
    excerpt,
    locate,
    spanAt,
    type CompileStage,
    type Diagnostic,
    type SourceLocation,
    type Span,
} from '../diagnostics.ts';
import type { SourceRegistry, SourceUnit } from '../sources.ts';
import { Failed } from './recovery.ts';
import { helpFor } from './help.ts';
import {
    isTypeDecl,
    type Decl,
    type FlatTopItem,
    type HeaderItem,
    type ImportItem,
    type Linear,
    type RejectsItem,
    type TopItem,
} from './ast.ts';
import {
    Checker,
    type CheckedExpression,
    type CheckedInterface,
    type GroupDelta,
} from './check.ts';
import { buildItemGraph, type ItemChecking } from './item-graph.ts';
import { structureKey } from '../keys.ts';
import type { GroupMemo } from '../cache-types.ts';
import { UnitItems } from '../item-cache.ts';
import type { CheckOptions, PlatformAuthority } from '../check-options.ts';
import { PoisonedUse } from './infer.ts';
import type { StructuralCompare } from './infer/context.ts';
import { checkingOrder, hiddenFrom, outerScope, prepareFile, type Unit } from './dependencies.ts';
import { resolveType, type Names, type Scope, type Expansion } from './impls.ts';
import { canonicalElaboration } from './canonical-elaboration.ts';
import {
    isElaboration,
    type AnalysisDefinition,
    type Elaboration,
    type RecoveredDefinition,
    type TrappedExpression,
} from './elaborated.ts';
import { decodeDeclarationIdentity, unitIdentity } from './identity.ts';
import type { TypedProgram } from '../typed-ir/typed-ir.ts';
import { TypeDiagnostic, type Scheme } from './types.ts';
import { parseSource, type Parse } from '../parse.ts';
import { isUnrecoverable } from './policy.ts';

/** A thrown value, as text and, when it is an `Error`, its stack. Anything may be thrown. */
function thrown(error: unknown): { message: string; stack?: string } {
    if (typeof error === 'object' && error !== null && 'message' in error) {
        const { message, stack } = error as { message: unknown; stack?: unknown };
        return {
            message: typeof message === 'string' ? message : String(message),
            ...(typeof stack === 'string' ? { stack } : {}),
        };
    }
    try {
        return { message: String(error) };
    } catch {
        return { message: 'a value that has no text' };
    }
}

/**
 * A fault in the compiler, which is a bug in it, met `where` (for example "while checking this
 * item"). Its stack is the help under `LAMINAR_DEBUG`; otherwise the help says how to see it.
 */
export function internalFault(
    stage: CompileStage,
    where: string,
    error: unknown,
    span?: Span,
): Diagnostic {
    const { message, stack } = thrown(error);
    const environment = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
    const debug = !!environment?.LAMINAR_DEBUG;
    return {
        stage,
        code: 'internal',
        message: `the compiler failed ${where}. This is a bug in the compiler: ${message}`,
        ...(span ? { primary: { span } } : {}),
        related: [],
        help: [
            debug
                ? (stack ?? 'no stack was recorded for the thrown value')
                : 'set `LAMINAR_DEBUG=1` to see where the compiler failed',
        ],
    };
}

/** What the checker found wrong, as it is reported. */
export function typeDiagnostic(source: string, error: TypeDiagnostic): Diagnostic {
    const span = spanAt(source, error.loc, error.end);
    // An item is better pointed at by what it is called than by its keyword alone.
    const named = /(fn|type|test|impl|const|derive)(\s+linear)?(\s+opaque)?\s+("[^"\n]*"|[\w']+)/y;
    named.lastIndex = span?.start ?? source.length;
    const item =
        span && /^(fn|type|test|impl|const|derive)$/.test(source.slice(span.start, span.end));
    const found = item ? named.exec(source) : null;
    if (span && found) span.end = span.start + found[0].length;
    return {
        stage: 'type',
        code: error.code,
        message: error.message,
        ...(span ? { primary: { span, ...(error.label ? { label: error.label } : {}) } } : {}),
        related: error.related.flatMap(({ loc, end, label, sourceId, hideSource }) => {
            const at = sourceId ? { start: loc, end: end ?? loc + 1 } : spanAt(source, loc, end);
            return at
                ? [
                      {
                          span: at,
                          label,
                          ...(sourceId ? { sourceId } : {}),
                          ...(hideSource ? { hideSource } : {}),
                      },
                  ]
                : [];
        }),
        help: error.help.length ? error.help : helpFor(error.code),
        ...(error.fixes?.length && {
            fixes: error.fixes.map((fix) => ({
                ...fix,
                edits: fix.edits.map((edit) => ({ ...edit, span: { ...edit.span } })),
            })),
        }),
    };
}

/** A test that checked, with the program that runs it alone. */
export type CheckedTest = {
    name: string;
    location: SourceLocation;
    source?: SourceUnit;
    sources?: SourceRegistry;
    /** The file's definitions, then the test's body as the entry. */
    program: TypedProgram;
};

/** Why a test or a `rejects` block failed. */
export type TestFailure = {
    source?: SourceUnit;
    code: string;
    message: string;
    /** Where it failed, when that is known. */
    location?: SourceLocation;
    /** The lines of source it is about, marked. */
    excerpt?: string[];
};
/** A `rejects` block, which is settled by checking it. */
export type CheckedRejection = {
    source?: SourceUnit;
    name: string;
    location: SourceLocation;
    failure?: TestFailure;
};

/** Check a block's items on a copy of the checker that has the file's definitions. */
export function settleRejection(
    source: string,
    block: RejectsItem,
    checker: Checker,
    outer: Names,
    scope?: Scope,
    transform?: (expanded: Expansion) => Expansion,
): CheckedRejection {
    const location = locate(source, block.loc),
        name = `rejects ${block.code} (line ${location.line})`;
    const fail = (
        code: string,
        message: string,
        at = location,
        marked?: Diagnostic,
    ): CheckedRejection => ({
        name,
        location,
        failure: {
            code,
            message,
            location: at,
            ...(marked ? { excerpt: excerpt(source, marked) } : {}),
        },
    });
    const spellings = new Map<string, string>();
    for (const [name, identity] of [...(scope?.types ?? []), ...(scope?.values ?? [])])
        if (!spellings.has(identity)) spellings.set(identity, name);
    const show = (message: string) =>
        message.replace(
            /@[^@\s]+@[A-Za-z0-9_%'.-]+/g,
            (identity) =>
                spellings.get(identity) ??
                decodeDeclarationIdentity(identity)?.path.join('.') ??
                identity,
        );
    /** Do `work`, and say what it was refused for, if it was. */
    const refusal = (work: () => void): TypeDiagnostic | CheckedRejection | undefined => {
        try {
            work();
        } catch (error) {
            // Anything else is a fault in the compiler, which no block expects.
            if (!(error instanceof TypeDiagnostic))
                return fail('internal', (error as Error).message);
            return error;
        }
        return undefined;
    };
    const said = (error: TypeDiagnostic) => {
        error.message = show(error.message);
        error.related.forEach((mark) => {
            mark.label = show(mark.label);
        });
        error.help = error.help.map(show);
        return {
            at: error.loc < 0 ? location : locate(source, error.loc),
            diagnostic: typeDiagnostic(source, error),
            found: `${error.code}: ${error.message}`,
        };
    };
    const early = (error: TypeDiagnostic): CheckedRejection => {
        const { at, diagnostic, found } = said(error);
        return fail(
            'early-rejection',
            `Only the last item may be refused, but an earlier one was\n${found}`,
            at,
            diagnostic,
        );
    };
    const expected = (error: TypeDiagnostic): CheckedRejection => {
        const { at, diagnostic, found } = said(error);
        if (error.code !== block.code)
            return fail(
                'wrong-code',
                `Expected ${block.code}, but the checker said\n${found}`,
                at,
                diagnostic,
            );
        if (block.message !== undefined && !error.message.includes(block.message))
            return fail(
                'wrong-message',
                `Expected a message with "${block.message}", but the checker said\n${found}`,
                at,
                diagnostic,
            );
        return { name, location };
    };

    // The block has a graph of its own. A signature is one item with the function after it,
    // so the last logical item is the last one, whatever it is. An `impl` is one item as
    // written, however many it expands to, so any of those may be what is refused.
    const { names, imported } = writtenView(outer, scope);
    const prepared = prepareFile(
        block.items,
        names,
        imported,
        transform,
        undefined,
        true,
        undefined,
        checker.methodClauses,
    );
    checker.noteNames(prepared.names);
    const last = block.items.length - 1;
    const earlier = prepared.errors.find((e) => e.source < last);
    if (earlier) return early(earlier.error);
    // A signature that nothing implements is found at what interrupts it, or at the end.
    const interrupting = prepared.items.find(
        ({ item, pending }) => pending && (item.type === 'decl' || isTypeDecl(item)),
    );
    const orphan = interrupting?.pending ?? prepared.orphan;
    if (orphan) {
        const at = interrupting ? prepared.sources[interrupting.index]! : last;
        if (at < last) return early(orphaned(orphan));
    }
    /** What the rules of an `impl` refuse in the last item, before anything is checked. */
    const broken =
        prepared.errors[0]?.error ?? (orphan === undefined ? undefined : orphaned(orphan));

    const units = checkingOrder(prepared);
    const isFinal = (unit: Unit) => unit.indices.some((index) => prepared.sources[index] === last);
    /** What cannot be checked unless the last item's groups have been. */
    const after = new Set<number>(units.filter(isFinal).flatMap((unit) => unit.indices));
    const dependents = new Set<Unit>();
    // What uses something that a refusal left out depends on the last item too.
    const failed = new Failed();
    prepared.errors.forEach((e) => failed.lose(e.lost));
    for (const unit of units) {
        if (isFinal(unit)) continue;
        const members = unitItems(unit);
        const lost = members.some((m) => failed.usedBy(m.item, m.signature));
        if (lost) members.forEach((m) => failed.add(m.item));
        if (lost || unit.needs.some((index) => after.has(index))) {
            dependents.add(unit);
            unit.indices.forEach((index) => after.add(index));
        }
    }
    // Everything else has to check, what the last item needs first among it.
    for (const unit of units) {
        if (isFinal(unit) || dependents.has(unit)) continue;
        const refused = refusal(() => checkUnit(checker, unit));
        if (refused) return refused instanceof TypeDiagnostic ? early(refused) : refused;
    }
    if (broken) return expected(broken);
    // An `impl` can have a group that needs a dependent of another of its groups.
    const required = new Set<number>(units.filter(isFinal).flatMap((unit) => unit.needs));
    for (const unit of [...units].reverse())
        if (dependents.has(unit) && unit.indices.some((index) => required.has(index)))
            unit.needs.forEach((index) => required.add(index));
    const needed = (unit: Unit) =>
        isFinal(unit) || unit.indices.some((index) => required.has(index));
    for (const unit of [...units.filter(needed), ...units.filter((u) => !needed(u))]) {
        if (!isFinal(unit) && !dependents.has(unit)) continue;
        const refused = refusal(() => checkUnit(checker, unit));
        if (refused)
            return refused instanceof TypeDiagnostic
                ? isFinal(unit)
                    ? expected(refused)
                    : early(refused)
                : refused;
    }
    return fail('accepted', `Every item was accepted; expected the last to be ${block.code}`);
}

/**
 * What a `rejects` block sees of its file, spelled as the block writes it. A unit of a module
 * graph names its own declarations by identity (`@source@T`) in `outer`, and maps what is written
 * to those identities in `scope`; the rules of an `impl` look names up as they are written. So
 * each of the file's own names is also entered under its written spelling, and `imported` leaves
 * the file's own names out, since a type of the file is not an imported one.
 */
function writtenView(outer: Names, scope: Scope | undefined): { names: Names; imported?: Scope } {
    if (!scope) return { names: outer };
    const spelled = new Map<string, string[]>();
    for (const table of [scope.types, scope.values])
        for (const [name, identity] of table)
            if (!spelled.has(identity)) spelled.set(identity, [name]);
            else spelled.get(identity)!.push(name);
    const own = (identity: string) =>
        outer.types.has(identity) || outer.values.has(identity) || outer.members.has(identity);
    const alias = <T>(table: ReadonlyMap<string, T>) =>
        new Map([
            ...table,
            ...[...table].flatMap(([k, v]) => (spelled.get(k) ?? []).map((n) => [n, v] as const)),
        ]);
    const without = (table: ReadonlyMap<string, string>) =>
        new Map([...table].filter(([, identity]) => !own(identity)));
    return {
        names: {
            types: alias(outer.types),
            values: alias(outer.values),
            members: alias(outer.members),
            constants: new Set([
                ...outer.constants,
                ...[...outer.constants].flatMap((identity) => spelled.get(identity) ?? []),
            ]),
        },
        imported: {
            ...scope,
            types: without(scope.types),
            values: without(scope.values),
            ...(scope.methods ? { methods: without(scope.methods) } : {}),
        },
    };
}

/** The items a step checks, each with its signature if it has one. */
const unitItems = (unit: Unit): { item: FlatTopItem; signature?: Decl }[] =>
    unit.kind === 'types'
        ? unit.types.map((t) => ({ item: t.item }))
        : unit.kind === 'functions'
          ? unit.functions.map((f) => ({ item: f.item, signature: f.declaration }))
          : [{ item: unit.entry.item, signature: unit.entry.pending }];

const orphaned = (declaration: Decl) =>
    new TypeDiagnostic('orphan-declaration', declaration.loc, 'Declaration has no implementation');

/**
 * Check one step of a program, and make what it declares visible to the steps after it.
 * Returns the elaboration of each of its items that has one. `keep` is given what the step
 * changed in the checker, once it has checked, if it changed anything a cache could restore.
 */
function checkUnit(
    checker: Checker,
    unit: Unit,
    keep?: (delta: GroupDelta) => void,
): [number, Elaboration][] {
    if (unit.kind === 'types') {
        const delta = checker.addTypes(unit.types.map((t) => t.item));
        // What was declared is published, so the delta shares it.
        keep?.(delta);
        return [];
    }
    if (unit.kind === 'functions') {
        if (unit.functions.some((f) => f.item.hosted)) {
            if (!unit.functions.every((f) => f.item.hosted && f.declaration))
                throw new TypeDiagnostic(
                    'platform/hosted-group',
                    unit.functions[0]!.item.loc,
                    'Hosted declarations cannot have recursive bodies',
                );
            for (const f of unit.functions) checker.declareHosted(f.item, f.declaration!);
            return [];
        }
        const members = checker.checkGroup(
            unit.functions.map((f) => ({ ast: f.item, declaration: f.declaration })),
        );
        checker.publishGroup(members);
        keep?.(checker.functionsDelta(members));
        return members.map((member, i) => [unit.indices[i]!, member.elaboration]);
    }
    const item = unit.entry.item as Linear;
    const checked = checker.check(item, unit.entry.pending);
    keep?.(checker.expressionDelta(checked));
    return [[unit.entry.index, checked.elaboration]];
}

/**
 * What `analyze` and `analyzeUnit` check one unit with: the check's options, the platform
 * authority, and the per-unit context that its imports and scope provide.
 */
export type UnitCheckOptions = CheckOptions &
    PlatformAuthority & {
        unitId?: string;
        /** The host's memo of `parseSource`, for the signatures it elaborates; absent when there is none. */
        parse?: Parse;
        /** Retain successful groups and recovered signatures even when compilation fails. */
        editor?: true;
        interruptedSignatures?: () => readonly Decl[];
        interfaces?: readonly CheckedInterface[];
        /** Supplies `compare` for tuples, records and unions, which have no `impl`. */
        structuralCompare?: StructuralCompare;
        outer?: Names;
        scope?: Scope;
        transform?: (expanded: Expansion) => Expansion;
        /**
         * What a `rejects` block sees of the file, and how its items are rewritten. It depends on
         * what the file declares, so it is called only once the file is prepared.
         */
        rejection?: () => { scope: Scope; transform: (expanded: Expansion) => Expansion };
        /** The unit's authored items, without its imports and header: the loader's job. */
        items: readonly Exclude<TopItem, ImportItem | HeaderItem>[];
        /** Imported names that could not be defined, with why. */
        poisoned?: ReadonlyMap<string, Diagnostic>;
        /** Imported type identities that publish a schema, with their `schema` member identity. */
        schemaImports?: ReadonlyMap<string, string>;
        /** The unit's documentation index, for descriptions in generated schemas. */
        docs?: DocIndex;
        /** The unit's keying context: the salt of its keys and what its imports publish. */
        itemChecking?: ItemChecking;
        /** Check the unit group by group against a cache of earlier checks. */
        groupMemo?: GroupMemo;
        /** Allow top-level `impl` on a prelude type, for the compiler's bundled library source. */
        preludeImpl?: boolean;
    };

/** Explicit, synchronous boundary for a future coordinator. It never resolves or loads a file.
 * Interfaces contain already-resolved bindings; choosing public paths belongs to the module layer.
 */
export function analyzeUnit(
    source: SourceUnit,
    options: UnitCheckOptions & { sources: SourceRegistry },
) {
    options.sources.add(source);
    try {
        const result = analyze(source.text, {
            ...options,
            unitId: options.unitId ?? unitIdentity(source.id),
        });
        const groupMemo = options.groupMemo;
        const qualify = (e: Elaboration): Elaboration => {
            const result: Elaboration = {
                ...e,
                sourceId: source.id,
                ...(e.traps
                    ? {
                          traps: e.traps.map((t) => ({
                              ...t,
                              trapPath: source.path,
                              diagnostic: place(t.diagnostic),
                          })),
                      }
                    : {}),
            };
            // The same definition, said to be in this file: the unit cache's key stands for both.
            groupMemo?.derive(e, result);
            return result;
        };
        // A cause that came with an import already says which file it is in.
        const place = (d: Diagnostic): Diagnostic => ({
            ...d,
            ...(d.primary
                ? {
                      primary: {
                          ...d.primary,
                          sourceId: d.primary.sourceId ?? source.id,
                      },
                  }
                : {}),
            related: d.related.map((r) => ({
                ...r,
                sourceId: r.sourceId ?? source.id,
            })),
            ...(d.fixes && {
                fixes: d.fixes.map((fix) => ({
                    ...fix,
                    edits: fix.edits.map((edit) => ({
                        ...edit,
                        sourceId: edit.sourceId ?? source.id,
                    })),
                })),
            }),
        });
        const qualifyRecovery = <R extends RecoveredDefinition | TrappedExpression>(
            recovered: R,
        ): R => ({
            ...recovered,
            sourceId: source.id,
            sourcePath: source.path,
            diagnostic: place(recovered.diagnostic),
        });
        // A definition that several tests use is qualified once, so they all hold the same copy.
        const qualified = new WeakMap<AnalysisDefinition, AnalysisDefinition>();
        const qualifyDefinition = (definition: AnalysisDefinition): AnalysisDefinition => {
            let result = qualified.get(definition);
            if (!result) {
                result = isElaboration(definition)
                    ? qualify(definition)
                    : qualifyRecovery(definition);
                qualified.set(definition, result);
            }
            return result;
        };
        return {
            ...result,
            executable: result.executable.map(qualifyDefinition),
            recoveries: result.recoveries.map(qualifyRecovery),
            diagnostics: result.diagnostics.map(place),
            poisoned: new Map([...result.poisoned].map(([name, d]) => [name, place(d)])),
            elaborations: result.elaborations.map(qualify),
            tests: result.tests.map((test) =>
                'rejects' in test
                    ? test
                    : { ...test, elaborations: test.elaborations.map(qualifyDefinition) },
            ),
        };
    } catch (error) {
        if (error instanceof TypeDiagnostic)
            error = CompileError.of(source.text, [typeDiagnostic(source.text, error)]);
        if (!(error instanceof CompileError)) throw error;
        throw CompileError.inSources(
            options.sources,
            error.diagnostics.map((d) => ({
                ...d,
                ...(d.primary ? { primary: { ...d.primary, sourceId: source.id } } : {}),
                related: d.related.map((r) => ({
                    ...r,
                    sourceId: r.sourceId ?? source.id,
                })),
                ...(d.fixes && {
                    fixes: d.fixes.map((fix) => ({
                        ...fix,
                        edits: fix.edits.map((edit) => ({
                            ...edit,
                            sourceId: edit.sourceId ?? source.id,
                        })),
                    })),
                }),
            })),
            error.omitted,
        );
    }
}

export function analyze(source: string, options: UnitCheckOptions) {
    const { items, docs } = options;
    const defer = options.typeErrors === 'defer';
    const checker = new Checker(
        undefined,
        options.unitId,
        options.serviceBindings,
        options.selection,
        defer,
        options.effectAliases,
        options.selected,
    );
    checker.structuralCompare = options.structuralCompare;
    for (const checked of options.interfaces ?? []) checker.importInterface(checked);
    const prepared = prepareFile(
        items,
        options.outer,
        options.scope,
        options.transform,
        options.schemaImports,
        options.schemaImports !== undefined,
        docs,
        checker.methodClauses,
        options.preludeImpl === true,
    );
    // A mistake in one item is no reason to say nothing about the others.
    const problems: Diagnostic[] = [],
        failed = new Failed();
    const unitId = options.unitId ?? 'unit';
    /** Set by a failure that has no executable recovery. */
    let blocking = false;
    checker.noteNames(prepared.names);
    for (const [name, cause] of options.poisoned ?? [])
        failed.lose({ values: [name], types: [name] }, cause);
    /** Report `error`; the result is what recoveries carry, unless this was no type error. */
    const reportProblem = (error: unknown, loc: number): Diagnostic => {
        if (
            !(error instanceof TypeDiagnostic) ||
            (error instanceof TypeDiagnostic && isUnrecoverable(error.code))
        )
            blocking = true;
        const diagnostic =
            error instanceof TypeDiagnostic
                ? typeDiagnostic(source, error)
                : internalFault('type', 'while checking this item', error, spanAt(source, loc));
        problems.push(diagnostic);
        return diagnostic;
    };
    /** Expressions that were left out before checking, each with where it belongs. */
    const dropped: { order: number; item: FlatTopItem; cause: Diagnostic }[] = [];
    for (const { error, lost, source: written, dropped: item } of prepared.errors) {
        const cause = reportProblem(error, error.loc);
        failed.lose(lost, cause);
        if (!item) continue;
        const next = prepared.sources.findIndex((at) => at > written);
        dropped.push({
            order: (next < 0 ? prepared.sources.length : next) - 0.5,
            item,
            cause,
        });
    }
    // An expression, test or function reports the signature before it when it is checked. Here are
    // those that another signature or the end of the file leaves with nothing.
    for (const { item, pending } of prepared.items)
        if (pending && item.type === 'decl') reportProblem(orphaned(pending), pending.loc);
    if (prepared.orphan) reportProblem(orphaned(prepared.orphan), prepared.orphan.loc);
    /** By the position of the item, whatever order they are checked in. */
    const checked = new Map<number, AnalysisDefinition>();
    /**
     * Go on without what `item` defines, though not without its signature if that holds: a
     * signed definition becomes one that traps with `cause`, and any other is poisoned.
     */
    const abandon = (
        index: number,
        item: FlatTopItem,
        signature: Decl | undefined,
        cause: Diagnostic,
    ) => {
        if (
            item.type === 'fn' &&
            item.name !== undefined &&
            signature?.name.text === item.name &&
            !failed.usedBy({ ...item, body: unitBody(item.loc) }, signature)
        )
            try {
                const recovered = checker.recoverSignature(item, signature);
                checked.set(index, {
                    kind: 'recovery',
                    id: recovered.id,
                    source: recovered.item,
                    declaration: recovered.declaration,
                    scheme: recovered.scheme,
                    diagnostic: cause,
                });
                return;
            } catch (error) {
                if (!(error instanceof TypeDiagnostic)) throw error;
            }
        failed.add(item, cause);
    };
    const poisonedNames = () =>
        new Map(
            [...failed.values].flatMap(([name, { cause }]) =>
                cause ? [[name, cause] as const] : [],
            ),
        );
    /** What stops `attempt` first, unless that is a use of a poisoned value. */
    const ownMistake = (attempt: () => unknown) => {
        try {
            checker.recovering({ regions: new Map(), poisoned: poisonedNames() }, attempt);
        } catch (error) {
            if (error instanceof TypeDiagnostic && !(error instanceof PoisonedUse)) return error;
        }
        return undefined;
    };
    /**
     * Check again with the expression that failed replaced by a trap, and so on for what
     * fails next, until `attempt` succeeds. Nothing a failed attempt did survives it. A new
     * failure around an expression already replaced widens it, keeping the first cause; one
     * elsewhere is a mistake of its own. Undefined, with nothing reported, if no expression
     * can be replaced to give a result that `accept` takes.
     */
    const salvage = <T>(
        first: TypeDiagnostic,
        attempt: () => T,
        accept: (result: T) => boolean = () => true,
    ): T | undefined => {
        const regions = new Map<string, Diagnostic>(),
            /** What each region is inside of, to tell a wider one from a separate one. */
            enclosing = new Map<string, readonly string[]>(),
            found: Diagnostic[] = [];
        const poisoned = poisonedNames();
        const run = () => checker.recovering({ regions, poisoned }, attempt);
        let error = first;
        // A retry holds results to their signature as it goes, which can find the mistake at
        // the arm that has it instead of at one that disagrees with it.
        try {
            run();
            return undefined;
        } catch (again) {
            if (!(again instanceof TypeDiagnostic)) throw again;
            if (again.site) error = again;
        }
        /** A mistake found away from any expression says more as it was first reported. */
        let original: TypeDiagnostic | undefined = first.site ? undefined : first;
        for (;;) {
            const chain = error.regions ?? [];
            const at = chain.findIndex((id) => !regions.has(id));
            if (at < 0) return undefined;
            const target = chain[at]!;
            const inside = [...enclosing].filter(([, around]) => around.includes(target));
            let cause: Diagnostic;
            if (error instanceof PoisonedUse) cause = error.origin;
            else if (inside.length) cause = regions.get(inside[0]![0])!;
            else if (error.dead && regions.size) cause = [...regions.values()][0]!;
            else {
                cause = typeDiagnostic(source, original ?? error);
                found.push(cause);
            }
            original = undefined;
            for (const [id] of inside) {
                regions.delete(id);
                enclosing.delete(id);
            }
            regions.set(target, cause);
            enclosing.set(target, chain.slice(at + 1));
            try {
                const result = run();
                if (!accept(result)) return undefined;
                problems.push(...found);
                return result;
            } catch (next) {
                if (!(next instanceof TypeDiagnostic)) throw next;
                error = next;
            }
        }
    };
    /**
     * Whether a definition without a signature has an interface that its valid code gave
     * it. One with traps must not return what nothing says the type of: a caller could
     * take that for anything.
     */
    const sound = ({ elaboration }: CheckedExpression, signed: boolean): boolean => {
        if (signed || !elaboration.traps) return true;
        const type = elaboration.signature.type;
        if (type.tag !== 'fn') return false;
        /** The variables of types in `value`; without `rows`, none that stands for a row. */
        const variables = (value: unknown, rows: boolean, into = new Set<string>()) => {
            if (!value || typeof value !== 'object') return into;
            const node = value as { tag?: string; id?: string };
            if (node.tag === 'variable') into.add(node.id!);
            for (const [key, child] of Object.entries(value))
                if (rows || !['row', 'rest', 'needs', 'throws', 'replaceability'].includes(key))
                    variables(child, rows, into);
            return into;
        };
        const given = variables(type.args, true);
        return [...variables(type.result, false)].every((v) => given.has(v));
    };
    const units = checkingOrder(prepared);
    /**
     * A name defined twice means neither definition. The later ones are reported here and
     * never checked; the first is checked for its errors alone.
     */
    const ambiguous = new Map<number, Diagnostic>(),
        repeated = new Set<number>();
    if (defer || options.editor) {
        const first = new Map<string, { index: number; loc: number }>();
        for (const node of [...prepared.functions.values()].sort((a, b) => a.index - b.index)) {
            const loc = (node.item as { loc: number }).loc;
            const earlier = first.get(node.name);
            if (!earlier) {
                first.set(node.name, { index: node.index, loc });
                continue;
            }
            const error = new TypeDiagnostic(
                'duplicate-definition',
                loc,
                `Definition ${node.name} already exists`,
            );
            error.related.push({
                loc: earlier.loc,
                label: 'it is first defined here',
            });
            ambiguous.set(earlier.index, reportProblem(error, loc));
            repeated.add(node.index);
        }
    }
    /** Replace a group that failed to check with signed implementations, where it has them. */
    const recoverUnit = (unit: Unit & { kind: 'functions' }, error: TypeDiagnostic) => {
        let results: ReturnType<Checker['recoverGroup']> | undefined;
        if (unit.functions.every((member) => member.declaration))
            try {
                results = checker.recoverGroup(
                    unit.functions.map((member) => ({
                        ast: member.item,
                        declaration: member.declaration,
                    })),
                    error,
                );
            } catch (invalid) {
                // An invalid interface leaves its member to be poisoned below.
                if (!(invalid instanceof TypeDiagnostic)) {
                    reportProblem(invalid, unit.functions[0]!.item.loc);
                    return;
                }
            }
        if (!results) {
            const cause = reportProblem(error, unit.functions[0]!.item.loc);
            unit.functions.forEach((member, i) =>
                abandon(unit.indices[i]!, member.item, member.declaration, cause),
            );
            return;
        }
        // One report for each distinct mistake, the one that stopped the group among them.
        const reported = new Map<string, Diagnostic>();
        const report = (found: TypeDiagnostic) => {
            const diagnostic = typeDiagnostic(source, found);
            const reportKey = structureKey([diagnostic.code, diagnostic.primary?.span]);
            if (!reported.has(reportKey)) reported.set(reportKey, diagnostic);
            return reported.get(reportKey)!;
        };
        report(error);
        results.forEach((result, i) => {
            const index = unit.indices[i]!;
            if ('checked' in result) checked.set(index, result.checked.elaboration);
            else
                checked.set(index, {
                    kind: 'recovery',
                    id: result.recovered.id,
                    source: result.recovered.item,
                    declaration: result.recovered.declaration,
                    scheme: result.recovered.scheme,
                    diagnostic: report(result.error),
                });
        });
        problems.push(...reported.values());
    };
    /**
     * A type that holds a poisoned one is poisoned too, even if it checked: an ambiguous
     * name can fail after the types that mention it have been published.
     */
    const poisonHolders = () => {
        for (let size = -1; size !== failed.types.size;) {
            size = failed.types.size;
            for (const unit of units) {
                if (unit.kind !== 'types') continue;
                const found = unit.types
                    .map((t) => failed.usedBy(t.item))
                    .find((poison) => poison !== undefined);
                if (found) unit.types.forEach((t) => failed.add(t.item, found.cause));
            }
        }
    };
    let typesDone = false;
    // A file with a mistake in an `impl` is not checked item by item: its items are not what
    // they were written as.
    const cached =
        options.itemChecking && options.groupMemo && !prepared.errors.length
            ? new UnitItems(options.itemChecking, options.groupMemo, buildItemGraph(prepared))
            : undefined;
    if (cached && cached.graph.groups.length !== units.length)
        throw new Error('The item graph and the checking order disagree');
    // Types and functions first, so that everything after may use any of them.
    for (const [position, unit] of units.entries()) {
        if (unit.kind === 'use') continue;
        cached?.begin(position);
        if (unit.kind === 'functions' && !typesDone) {
            typesDone = true;
            if (defer || options.editor) poisonHolders();
        }
        if (unit.indices.some((index) => repeated.has(index))) continue;
        const members: { item: FlatTopItem; signature?: Decl }[] =
            unit.kind === 'types'
                ? unit.types.map((t) => ({ item: t.item }))
                : unit.functions.map((f) => ({
                      item: f.item,
                      signature: f.declaration,
                  }));
        const abandonAll = (cause: Diagnostic) =>
            members.forEach((m, i) => abandon(unit.indices[i]!, m.item, m.signature, cause));
        // A group that fails defines none of its members.
        const poisoned = members
            .map((m) => failed.usedBy(m.item, m.signature))
            .find((found) => found !== undefined);
        const twice = unit.indices.map((index) => ambiguous.get(index)).find((d) => d);
        if (twice && !poisoned && unit.kind === 'functions')
            try {
                checker.fork(unitId).checkGroup(
                    unit.functions.map((f) => ({
                        ast: f.item,
                        declaration: f.declaration,
                    })),
                );
            } catch (error) {
                reportProblem(error, (members[0]!.item as { loc: number }).loc);
            }
        if (twice)
            unit.indices.forEach((index, i) => {
                if (ambiguous.has(index)) failed.add(members[i]!.item, ambiguous.get(index));
            });
        // Deferring, a use of a poisoned value is found inside the body, and only it traps.
        // A type has no values to replace, so what mentions one is left out whole.
        const unusable =
            poisoned &&
            (!defer ||
                unit.kind !== 'functions' ||
                members.some((m) => failed.typeUsedBy(m.item, m.signature)));
        // Only strict checking of a `rejects` block records no cause.
        if (unusable || twice) {
            abandonAll(poisoned?.cause ?? twice!);
            continue;
        }
        try {
            // A group that something it uses could not define is not looked up: it is not
            // checked as it is written. A hosted declaration has no body to save checking.
            const cacheable =
                !poisoned &&
                !(unit.kind === 'functions' && unit.functions.some((f) => f.item.hosted));
            const restored = cacheable ? cached?.restore(position, checker) : undefined;
            if (restored)
                for (const [index, definition] of restored) checked.set(index, definition);
            else {
                let delta: GroupDelta | undefined;
                const leniencies = checker.leniencies;
                const made = checkUnit(checker, unit, (changed) => (delta = changed));
                // Checked for a cache, an elaboration says only what its definition does.
                const results = cached
                    ? made.map(([index, elaboration]): [number, Elaboration] => [
                          index,
                          canonicalElaboration(elaboration),
                      ])
                    : made;
                for (const [index, elaboration] of results) checked.set(index, elaboration);
                // Getting here means no diagnostic: a group that has one throws, or is recovered.
                // Nor is one that only deferring accepts: strict mode reads the same key.
                if (delta && cacheable && checker.leniencies === leniencies)
                    cached?.store(position, delta, results);
            }
        } catch (error) {
            // Only a failed group is recovered, so a valid one checks exactly as in strict mode.
            if (
                defer &&
                unit.kind === 'functions' &&
                error instanceof TypeDiagnostic &&
                !isUnrecoverable(error.code)
            ) {
                let salvaged: CheckedExpression[] | undefined;
                try {
                    salvaged = salvage(
                        error,
                        () =>
                            checker.checkGroup(
                                unit.functions.map((f) => ({
                                    ast: f.item,
                                    declaration: f.declaration,
                                })),
                            ),
                        (group) => group.every((m, i) => sound(m, !!members[i]!.signature)),
                    );
                } catch (internal) {
                    reportProblem(internal, (members[0]!.item as { loc: number }).loc);
                    continue;
                }
                if (salvaged) {
                    checker.publishGroup(salvaged);
                    salvaged.forEach((m, i) => checked.set(unit.indices[i]!, m.elaboration));
                } else if (poisoned) {
                    // Valid members cannot be checked against a name that has no value.
                    const own = ownMistake(() => checkUnit(checker, unit));
                    abandonAll(
                        own
                            ? reportProblem(own, (members[0]!.item as { loc: number }).loc)
                            : poisoned.cause!,
                    );
                } else recoverUnit(unit, error);
            } else abandonAll(reportProblem(error, (members[0]!.item as { loc: number }).loc));
        }
    }
    if (!typesDone && (defer || options.editor)) poisonHolders();
    const inOrder = () =>
        [...checked].sort(([a], [b]) => a - b).map(([, elaboration]) => elaboration);
    const definitions = inOrder();
    const tests: (
        | (Omit<CheckedTest, 'program'> & {
              elaborations: AnalysisDefinition[];
              imports: Checker['imports'];
              nominalTypes: Checker['nominalTypes'];
          })
        | {
              rejects: RejectsItem;
              checker: Checker;
              outer: Names;
              scope?: Scope;
              transform?: (expanded: Expansion) => Expansion;
          }
    )[] = [];
    const names = new Map<string, number>();
    /**
     * What every test reports: the imports and nominal types of the file's own checker. Each test
     * checks on a fork and changes neither, and all definitions are checked before any test, so they
     * are made once, the first time a test needs them.
     */
    let shared: { imports: Checker['imports']; nominalTypes: Checker['nominalTypes'] } | undefined;
    const sharedByTests = () =>
        (shared ??= { imports: checker.imports, nominalTypes: checker.nominalTypes });
    /** The whole of an expression or test is the recovery region of what is wrong in it. */
    const trap = (order: number, item: FlatTopItem, cause: Diagnostic) => {
        const loc = (item as { loc: number }).loc;
        const trapped: TrappedExpression = {
            kind: 'trapped',
            id: `${unitId}/trapped/${loc}`,
            source: { type: 'tuple', items: [], loc },
            diagnostic: cause,
        };
        if (item.type === 'test')
            tests.push({
                name: item.name,
                location: locate(source, loc),
                elaborations: [...definitions, trapped],
                ...sharedByTests(),
            });
        else checked.set(order, trapped);
    };
    if (defer) for (const { order, item, cause } of dropped) trap(order, item, cause);
    for (const { item, pending, index } of prepared.items) {
        if (item.type === 'rejects') {
            const rejection = options.rejection?.();
            const hidden = hiddenFrom(
                prepared,
                index,
                prepareFile(item.items, options.outer, rejection?.scope, rejection?.transform),
            );
            tests.push({
                rejects: item,
                checker: checker.fork(`${options.unitId ?? 'unit'}/rejects/${item.loc}`, hidden, {
                    allowEntryThrows: false,
                }),
                outer: outerScope(
                    {
                        types: new Map([...(options.outer?.types ?? []), ...prepared.names.types]),
                        values: new Map([
                            ...(options.outer?.values ?? []),
                            ...prepared.names.values,
                        ]),
                        members: new Map([
                            ...(options.outer?.members ?? []),
                            ...prepared.names.members,
                        ]),
                        constants: new Set([
                            ...(options.outer?.constants ?? []),
                            ...prepared.names.constants,
                        ]),
                    },
                    hidden,
                ),
                scope: rejection?.scope,
                transform: rejection?.transform,
            });
            continue;
        }
        if (!prepared.uses.has(index)) continue;
        const poisoned = failed.usedBy(item, pending);
        const position = units.findIndex((u) => u.kind === 'use' && u.entry.index === index);
        if (!poisoned) cached?.begin(position);
        const reusable = !!cached && !poisoned;
        if (poisoned && (!defer || failed.typeUsedBy(item, pending))) {
            if (defer) trap(index, item, poisoned.cause!);
            continue;
        }
        try {
            if (item.type === 'test') {
                if (pending) throw orphaned(pending);
                const first = names.get(item.name);
                if (first !== undefined) {
                    const error = new TypeDiagnostic(
                        'duplicate-test',
                        item.loc,
                        `There is already a test named "${item.name}"`,
                    );
                    error.related.push({ loc: first, label: 'the first one is here' });
                    throw error;
                }
                names.set(item.name, item.loc);
                const restored = reusable
                    ? cached?.restore(position, checker, { kind: 'test', loc: item.loc })
                    : undefined;
                if (restored) {
                    tests.push({
                        name: item.name,
                        location: locate(source, item.loc),
                        elaborations: [...definitions, restored[0]![1]],
                        ...sharedByTests(),
                    });
                    continue;
                }
                let result: ReturnType<Checker['checkTest']> | undefined;
                let clean = true;
                try {
                    result = checker.checkTest(item);
                } catch (error) {
                    if (!defer || !(error instanceof TypeDiagnostic)) throw error;
                    clean = false;
                    result = salvage(error, () => checker.checkTest(item));
                    if (!result) throw error;
                }
                const { checked: test } = result;
                const elaboration = cached
                    ? canonicalElaboration(test.elaboration)
                    : test.elaboration;
                if (clean && reusable)
                    cached?.store(position, { kind: 'test' }, [[index, elaboration]]);
                tests.push({
                    name: item.name,
                    location: locate(source, item.loc),
                    elaborations: [...definitions, elaboration],
                    ...sharedByTests(),
                });
                continue;
            }
            const unit = units[position]!;
            const restored = reusable
                ? cached?.restore(position, checker, { kind: 'expression', loc: item.loc })
                : undefined;
            if (restored) {
                for (const [at, definition] of restored) checked.set(at, definition);
                continue;
            }
            let results: [number, Elaboration][] | undefined;
            let delta: GroupDelta | undefined;
            let clean = true;
            const leniencies = checker.leniencies;
            try {
                results = checkUnit(checker, unit, (changed) => (delta = changed));
            } catch (error) {
                if (!defer || !(error instanceof TypeDiagnostic)) throw error;
                clean = false;
                results = salvage(error, () => checkUnit(checker, unit));
                if (!results) throw error;
            }
            if (cached)
                results = results.map(([at, elaboration]) => [
                    at,
                    canonicalElaboration(elaboration),
                ]);
            for (const [at, elaboration] of results) checked.set(at, elaboration);
            if (clean && reusable && delta && checker.leniencies === leniencies)
                cached?.store(position, delta, results);
        } catch (error) {
            if (error instanceof PoisonedUse) {
                trap(index, item, error.origin);
                continue;
            }
            const cause = reportProblem(error, (item as { loc: number }).loc);
            if (defer && error instanceof TypeDiagnostic) trap(index, item, cause);
        }
    }
    // Items are not checked in the order they are written.
    const at = (d: Diagnostic) => d.primary?.span.start ?? 0;
    const diagnostics = problems.sort((a, b) => at(a) - at(b));
    if (diagnostics.some((d) => isUnrecoverable(d.code))) blocking = true;
    if (!options.editor && diagnostics.length && (!defer || blocking))
        throw CompileError.of(source, diagnostics);
    // A test that was left out before checking was trapped first, out of order.
    if (dropped.length) {
        const line = (test: (typeof tests)[number]) =>
            'rejects' in test ? locate(source, test.rejects.loc).line : test.location.line;
        tests.sort((a, b) => line(a) - line(b));
    }
    // Checked for a cache, every elaboration of the unit says only what its definition does,
    // whether it was restored or not.
    const settle = (definition: AnalysisDefinition): AnalysisDefinition =>
        cached && isElaboration(definition) ? canonicalElaboration(definition) : definition;
    const executable = inOrder().map(settle);
    if (cached)
        for (const test of tests)
            if (!('rejects' in test)) test.elaborations = test.elaborations.map(settle);
    /**
     * The scheme of a parameter that is declared to be of the function type `signature`, as a
     * definition's own signature would write it: `fn f(value) { () }` with `f :: (signature) => ()`.
     * The signature is read in this unit's scope, so its types, effects and imports (including
     * those a coordinator injects) mean what they would in a declaration here, and nothing is
     * defined. Its variables are the scheme's, and what it does not say, such as the errors an
     * arrow throws, stays open as in any parameter. Fails as a bad declaration would, with a
     * diagnostic whose `loc` counts from the start of `signature`.
     *
     * A signature written in another scope, such as a platform contract's, may qualify names with
     * a module's own name. `qualifiers` says what each such name is called here (`Clock` is
     * `PlatformContract0`), and only the first segment of a qualified name is taken for one.
     */
    const elaborateSignature = (
        signature: string,
        qualifiers: ReadonlyMap<string, string> = new Map(),
    ): Scheme => {
        let name = 'signatureOf';
        while (source.includes(name)) name += 'Internal';
        const prefix = `${name} :: (`;
        const parsed = (options.parse ?? parseSource)(
            `${prefix}${signature}) => ()\nfn ${name}(value) { () }\n`,
        );
        const written = parsed.items.flatMap((i) => (i.kind === 'valid' ? [i.value] : []));
        const [decl, definition] = written;
        if (parsed.diagnostics.length || written.length !== 2 || decl?.type !== 'decl') {
            const diagnostic = parsed.diagnostics[0];
            throw new TypeDiagnostic(
                'invalid-signature',
                Math.max((diagnostic?.primary?.span.start ?? prefix.length) - prefix.length, 0),
                diagnostic?.message ?? 'Expected a signature',
            );
        }
        const appended = prepareFile(
            [
                ...items,
                qualifiers.size ? { ...decl, ann: resolveType(decl.ann, qualifiers) } : decl,
                definition!,
            ] as typeof items,
            options.outer,
            options.scope,
            options.transform,
            options.schemaImports,
            options.schemaImports !== undefined,
            docs,
        );
        // Items a derivation adds follow ours, so ours is found by name, as the unit spells it.
        const signed = appended.items.find(
            ({ item }) =>
                item.type === 'fn' &&
                !!item.name &&
                (decodeDeclarationIdentity(item.name)?.path.join('.') ?? item.name) === name,
        )?.pending;
        if (!signed) throw new TypeDiagnostic('invalid-signature', 0, 'Expected a signature');
        try {
            const scheme = checker.signatureScheme(signed);
            const parameter = scheme.body.tag === 'fn' ? scheme.body.args[0] : undefined;
            if (parameter?.tag !== 'plain')
                throw new TypeDiagnostic('invalid-signature', 0, 'Expected a function type');
            return { ...scheme, body: parameter.value };
        } catch (error) {
            if (error instanceof TypeDiagnostic) {
                // Count from the signature itself, not from what was written around it.
                error.loc = Math.max(error.loc - prefix.length, 0);
                if (error.end !== undefined) error.end = Math.max(error.end - prefix.length, 0);
            }
            throw error;
        }
    };
    const interruptedSignatures = (options.interruptedSignatures?.() ?? []).flatMap(
        (declaration) => {
            if (failed.typeUsedBy(declaration)) return [];
            try {
                return [{ declaration, scheme: checker.signatureScheme(declaration) }];
            } catch (error) {
                if (!(error instanceof TypeDiagnostic)) throw error;
                return [];
            }
        },
    );
    return {
        executable,
        elaborateSignature,
        interruptedSignatures,
        runtimeAuthority: checker.platformSelection?.authority,
        elaborations: executable.filter(isElaboration),
        recoveries: executable.filter(
            (definition): definition is RecoveredDefinition | TrappedExpression =>
                !isElaboration(definition),
        ),
        poisoned: new Map(
            [...failed.types, ...failed.values].flatMap(([name, { cause }]) =>
                cause ? [[name, cause] as const] : [],
            ),
        ),
        diagnostics,
        /** Whether the file has something that only a deferred check accepts. */
        lenient: checker.leniencies > 0,
        tests,
        imports: checker.imports,
        hostedDeclarations: checker.hostedImports,
        nominalTypes: checker.nominalTypes,
        interface: checker.checkedInterface,
        throwSightings: checker.throwSightingsSnapshot,
        effectSightings: checker.effectSightingsSnapshot,
        names: prepared.names,
        docs,
        ...(prepared.schemaShapes ? { schemaShapes: prepared.schemaShapes } : {}),
        /** What each definition publishes, by `refId`, when the file was checked group by group. */
        published: cached?.publishedInterfaces(),
    };
}

const unitBody = (loc: number): Linear => ({ type: 'tuple', items: [], loc });

/** Map a backend diagnostic to its source position through the typed IR origin table. */
export function backendError(
    error: unknown,
    source: string | SourceRegistry,
    program?: TypedProgram,
): CompileError {
    if (error instanceof CompileError) return error;
    if (!(error instanceof BackendDiagnostic)) {
        const fault = internalFault('backend', 'while compiling this program', error);
        return typeof source === 'string'
            ? CompileError.of(source, [fault], error)
            : CompileError.inSources(source, [fault], 0, error);
    }
    const origin = error.node
        ? program?.units.flatMap((u) => u.origins).find((o) => o.id === error.node)
        : undefined;
    const text =
        typeof source === 'string'
            ? source
            : origin?.sourceId === undefined
              ? undefined
              : source.get(origin.sourceId).text;
    const span =
        origin?.loc === undefined || text === undefined ? undefined : spanAt(text, origin.loc);
    const origins = error.related?.length
        ? new Map(program?.units.flatMap((u) => u.origins).map((o) => [o.id, o]))
        : undefined;
    const related = (error.related ?? []).flatMap(({ node, label }) => {
        const at = origins?.get(node);
        const text =
            typeof source === 'string'
                ? source
                : at?.sourceId === undefined
                  ? undefined
                  : source.get(at.sourceId).text;
        const where =
            at?.loc === undefined || text === undefined ? undefined : spanAt(text, at.loc);
        return where
            ? [{ span: where, label, ...(at?.sourceId ? { sourceId: at.sourceId } : {}) }]
            : [];
    });
    const diagnostics: Diagnostic[] = [
        {
            stage: 'backend',
            code: error.code,
            message: error.message,
            ...(span
                ? {
                      primary: {
                          span,
                          ...(origin?.sourceId ? { sourceId: origin.sourceId } : {}),
                      },
                  }
                : {}),
            related,
            help: [],
        },
    ];
    return typeof source === 'string'
        ? CompileError.of(source, diagnostics, error)
        : CompileError.inSources(source, diagnostics, 0, error);
}
