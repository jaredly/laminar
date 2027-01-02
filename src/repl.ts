// A browser-safe REPL cell runner. It owns no session: each call takes the declaration fragments
// accepted so far plus one new cell, checks and (when the cell has an expression) runs them
// together on the reference evaluator, and reports an outcome and the fragment to retain. A caller
// keeps the ledger, so nothing here depends on checker state or an evaluator heap surviving.
import { locate, spanAt, type CompileStage, type Diagnostic, type Span } from './diagnostics.ts';
import { BackendDiagnostic } from './backend/target.ts';
import { CompileError, checkSourceWithItems } from './frontend.ts';
import { defaultPlatformSelection } from './default-platform.ts';
import type { ReferenceOptions } from './eval-typed.ts';
import { builtinSourceBindings } from './frontend/builtin-modules.ts';
import { bundledMembers } from './bundled-members.ts';
import { preludeConstructors, preludeTypes } from './frontend/builtins.ts';
import { displayChar, sourceEscapes } from './frontend/display.ts';
import type { TopItem } from './frontend/ast.ts';
import type { SemanticType } from './frontend/elaborated.ts';
import { tagOf, typeOf } from './frontend/identity.ts';
import { builtinTypeArity } from './frontend/type-names.ts';
import { printSchemeSpans } from './frontend/types.ts';
import { parseSource, type ParsedItem } from './parse.ts';
import { report, UnsupportedReplValue } from './runtime-values.ts';
import { startTypedProgram, type Execution } from './eval-typed.ts';
import type { SourceRegistry } from './sources.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';

/** One definition every REPL session starts with, as the session header lists it. */
export type ReplPreludeEntry = {
    name: string;
    /** A term's inferred type, or a type's own shape such as `Vector(a)`. */
    type?: string;
};

/** Everything in scope before a session declares anything. */
export type ReplPrelude = {
    types: ReplPreludeEntry[];
    terms: ReplPreludeEntry[];
};

let cachedPrelude: ReplPrelude | undefined;

/**
 * The definitions a REPL session starts with, read from the same inventories the checker seeds:
 * the builtin and prelude types, then every term the source prelude binds — intrinsic operators,
 * retained globals, qualified builtin members and the `Option` constructors. Host services
 * (`print`, `sleep`, …) are absent: they belong to a selected platform, and the REPL selects
 * none. `List` is built with `[x, ...xs]` literals, so `nil` and `cons` are not bare terms.
 */
export function describeReplPrelude(): ReplPrelude {
    if (cachedPrelude) return cachedPrelude;
    const types: ReplPreludeEntry[] = [
        ...Object.entries(builtinTypeArity).map(([name, arity]) => ({
            name,
            type: arity > 0 ? `${name}(a)` : name,
        })),
        ...[...preludeTypes()].map(([name, { params }]) => ({
            name,
            type: params.length
                ? `${name}(${params.map((_, index) => String.fromCharCode(97 + index)).join(', ')})`
                : name,
        })),
    ];
    const terms: ReplPreludeEntry[] = [
        ...[...builtinSourceBindings()].map(([name, { scheme }]) => ({
            name,
            type: printSchemeSpans(scheme).type,
        })),
        ...[...bundledMembers().bindings].map(([name, { scheme }]) => ({
            name,
            type: printSchemeSpans(scheme).type,
        })),
        ...[...preludeConstructors()]
            .filter(
                ([key]) =>
                    typeOf(key) === 'Option' ||
                    typeOf(key) === 'Result' ||
                    typeOf(key) === 'Ordering',
            )
            .map(([key, scheme]) => ({
                name: typeOf(key) === 'Option' ? tagOf(key) : key.replace('/', '.'),
                type: printSchemeSpans(scheme).type,
            })),
    ];
    cachedPrelude = { types, terms };
    return cachedPrelude;
}

/** A piece of accepted session source, tagged with the ID of the cell it came from. */
export type ReplFragment = { id: string; text: string };
/** A submission: the ID is stable for the life of the session and names it in diagnostics. */
export type ReplCell = { id: string; text: string };

export type ReplLimits = {
    /** Longest cell, in UTF-16 units. */
    maxCellChars: number;
    /** Most retained source, summed over every accepted fragment and the new one. */
    maxSessionChars: number;
    /** Evaluator instructions one cell may run; the evaluator fails deterministically past it. */
    maxSteps: number;
    /** Longest displayed value, in UTF-16 units. */
    maxDisplayChars: number;
    /** Most elements shown from one collection. */
    maxDisplayItems: number;
    /** Deepest nesting shown. */
    maxDisplayDepth: number;
    /** Most values visited while formatting, whatever their shape. */
    maxDisplayNodes: number;
};
export const defaultReplLimits: ReplLimits = {
    maxCellChars: 20_000,
    maxSessionChars: 200_000,
    maxSteps: 1_000_000,
    maxDisplayChars: 2_000,
    maxDisplayItems: 100,
    maxDisplayDepth: 8,
    maxDisplayNodes: 10_000,
};

/**
 * Host services a checked program may use while it runs. A standalone cell has no platform, so
 * it supplies none; a prompt checked against a playground document supplies the document's host
 * bindings, so a prompt expression can use the same console, files and input the document does.
 */
export type ReplRuntimeOptions = Omit<ReferenceOptions, 'stdin' | 'key' | 'maxSteps'>;

export type ReplOptions = {
    limits?: Partial<ReplLimits>;
    /** Called with each program about to run, for tests that audit what the REPL builds. */
    onProgram?: (program: TypedProgram, source: string) => void;
    /** Host bindings used while evaluating a prompt expression. */
    runtime?: ReplRuntimeOptions;
    /**
     * Check the session with a host-provided checker instead of the standalone single-file one.
     * A playground document supplies this so the prompt inherits its module resolver, mode,
     * integer policy, platform link and hosted operations.
     */
    check?: ReplChecker;
    /** Whether cells may contain imports. Defaults to whether a host checker is supplied. */
    allowImports?: boolean;
};

/**
 * Where a diagnostic points: a prompt cell, the editor document, or an imported module. A cell
 * position carries `cell`; the other two carry `source` so a client can name the file.
 */
export type ReplSpan = {
    /** Set when the position is in prompt source; names the cell that wrote it. */
    cell?: string;
    /** Set when the position is in the editor document or an imported module. */
    source?: { kind: 'document' | 'module'; id: string; path: string; text?: string };
    span: Span;
    /** 1-based, within its source. */
    line: number;
    column: number;
};
export type ReplDiagnostic = {
    stage: CompileStage;
    code: string;
    message: string;
    /** Absent when the problem has no place in any cell (the caller shows it on the active one). */
    primary?: ReplSpan & { label?: string };
    related: (ReplSpan & { label: string })[];
    help: string[];
};

/** What a cell added to the session. */
export type ReplDeclared = {
    name: string;
    kind: 'function' | 'constant' | 'type';
    /** The inferred type of a function or constant. */
    type?: string;
};

/** One retained cell that no longer checks against a candidate document. */
export type ReplReplayDrop = {
    /** The cell whose whole retained fragment is removed. */
    cell: string;
    /** Every name that fragment declared, including signatures and recursive groups. */
    names: string[];
    /** Why the fragment no longer checks, placed in its own cell. */
    diagnostics: ReplDiagnostic[];
};

/**
 * What replaying a session against a new document found. The survivors keep their original
 * fragments; their declared types are refreshed from the new check. A dropped fragment is the
 * whole cell: its definitions, signatures and recursive group leave together, and every name it
 * declared is reported, even those that would have been individually compatible.
 */
export type ReplReplayResult =
    | {
          kind: 'replayed';
          survivors: ReplFragment[];
          declared: ReplDeclared[];
          drops: ReplReplayDrop[];
      }
    /** A check failed for a reason that is not about the fragment (an internal error). */
    | { kind: 'aborted'; message: string };

export type ReplErrorPhase = 'limit' | 'parse' | 'unsupported' | 'check' | 'runtime' | 'internal';
export type ReplOutcome =
    /** Blank or comment-only: nothing to run and nothing to retain. */
    | { kind: 'noop' }
    /** Declarations only. Nothing ran. */
    | { kind: 'declared'; declared: ReplDeclared[]; fragment: ReplFragment }
    /** An expression finished. Retain `fragment` (its declarations), when present. */
    | {
          kind: 'value';
          value: string;
          /** The display was cut at a limit. */
          truncated: boolean;
          type: string;
          declared: ReplDeclared[];
          fragment?: ReplFragment;
      }
    /** Nothing is retained. */
    | { kind: 'error'; phase: ReplErrorPhase; diagnostics: ReplDiagnostic[] };

/** Segments of the joined prompt: where each fragment's text starts. */
export type ReplSegment = { id: string; text: string; start: number; end: number };

/**
 * What a host checker is given: the accepted ledger and the new cell, already classified. The
 * `source` is the standalone join, which a document checker may rearrange; `segments` maps its
 * offsets back to the cells that wrote them.
 */
export type ReplCheckRequest = {
    accepted: readonly ReplFragment[];
    cell: ReplCell;
    /** Source retained from the new cell: up to the end of its last declaration. */
    retained: string;
    /** The new cell's valid, supported declaration items. */
    declarations: readonly ParsedItem[];
    /** The new cell's one expression, when it has one. */
    expression?: ParsedItem & { kind: 'valid' };
    /** Accepted declarations and the new cell (or its retained declarations) joined in order. */
    source: string;
    /** Where the new cell's text starts in `source`. */
    offset: number;
    segments: readonly ReplSegment[];
};

/** A top-level item a checker reports, with `loc` in the joined prompt source. */
export type ReplCheckedItem = {
    name: string;
    kind: 'function' | 'constant' | 'type' | 'entry';
    type: string;
    loc: number;
};

/** A diagnostic resolved to its cell, the editor document, or an imported module. */
export type ReplCheckedResult = {
    /** Runs only the prompt expression root(s), with every definition still available. */
    program: TypedProgram;
    /** Top-level prompt items, with `loc` in the joined prompt source. */
    items: readonly ReplCheckedItem[];
    /** Problems, placed in their own origins. */
    diagnostics: readonly ReplDiagnostic[];
    /**
     * Places a runtime fault from the program's origin table. A document checker supplies this
     * because program offsets are in its prepared source, not the joined prompt source.
     */
    placeRuntime?: (origin: { loc?: number; sourceId?: string }) => ReplSpan | undefined;
    /**
     * The source text or registry that locates the program's origins, for a backend that reports
     * positions of its own. A standalone check uses the joined prompt; a document checker supplies
     * its prepared registry, because the joined prompt alone cannot locate linked definitions.
     */
    sources?: string | SourceRegistry;
    /** Present when the program links a platform whose hosted operations a host must bind. */
    hosted?: ReplHosted;
};

/** The hosted platform a checked prompt runs against, for engines that must bind its operations. */
export type ReplHosted = {
    platform: string;
    /**
     * Each hosted operation's identity and checked function type. The type carries the
     * parameters' modes, the result and the `throws` row, so an adapter can convert values by
     * the declared signature rather than by guessing from JavaScript types.
     */
    operations: readonly { id: string; signature: SemanticType }[];
    /**
     * Canonical identities of the platform's resource types (`type resource`). A `con` in an
     * operation signature with one of these names is an opaque host handle.
     */
    resources?: readonly string[];
    /** Hosted definition IDs to adapter symbols, for compiled engines. */
    hostOperations?: ReadonlyMap<string, string>;
};

/** Checks a classified prompt against a host's settings without running anything. */
export type ReplChecker = (request: ReplCheckRequest) => ReplCheckedResult;

/** The result of checking one cell. `checked` may still be declaration-only. */
export type ReplCheckOutcome =
    | { kind: 'noop' }
    | {
          kind: 'checked';
          declared: ReplDeclared[];
          /** Present when the cell declared anything to retain. */
          fragment?: ReplFragment;
          /** Present when the cell ends in an expression, with its printed inferred type. */
          expression?: { type: string };
          /** The program that would run; only the expression root is executable. */
          program: TypedProgram;
          /** The joined source that was checked. */
          source: string;
          /** Where each accepted fragment and the new cell sit in `source`. */
          segments: readonly ReplSegment[];
          placeRuntime?: ReplCheckedResult['placeRuntime'];
          /** What locates the program's origins: the joined source or a document's registry. */
          sources: string | SourceRegistry;
          hosted?: ReplHosted;
      }
    | { kind: 'error'; phase: ReplErrorPhase; diagnostics: ReplDiagnostic[] };

const endLine = (text: string) => (text.endsWith('\n') ? text : `${text}\n`);

function join(fragments: readonly ReplFragment[]): {
    source: string;
    segments: ReplSegment[];
} {
    const segments: ReplSegment[] = [];
    let source = '';
    for (const { id, text } of fragments) {
        const start = source.length;
        source += endLine(text);
        segments.push({ id, text, start, end: source.length });
    }
    return { source, segments };
}

const failure = (
    phase: ReplErrorPhase,
    diagnostics: ReplDiagnostic[],
): Extract<ReplOutcome, { kind: 'error' }> => ({ kind: 'error', phase, diagnostics });

/** A diagnostic with no source position, shown against the active cell. */
const plain = (stage: CompileStage, code: string, message: string, help: string[] = []) =>
    ({ stage, code, message, related: [], help }) satisfies ReplDiagnostic;

/** The cell and local span containing a span of the joined source. */
export function placeReplSpan(segments: readonly ReplSegment[], span: Span): ReplSpan | undefined {
    const segment = segments.find((s) => span.start >= s.start && span.start < s.end);
    if (!segment) return undefined;
    const start = span.start - segment.start;
    // A span running into the next fragment ends where this one does.
    const end = Math.max(start, Math.min(span.end - segment.start, segment.text.length));
    return {
        cell: segment.id,
        span: { start, end },
        ...locate(segment.text, start),
    };
}

/** Diagnostics about the joined source, remapped to the cells that wrote the text. */
function remap(
    segments: readonly ReplSegment[],
    diagnostics: readonly Diagnostic[],
    active?: ReplCell,
): ReplDiagnostic[] {
    const place = placeReplSpan;
    return diagnostics.map((d) => {
        const primary = d.primary && place(segments, d.primary.span);
        const related = d.related.flatMap((r) => {
            const where = place(segments, r.span);
            return where ? [{ ...where, label: r.label }] : [];
        });
        const help = [...d.help];
        if (d.primary && !primary && active) help.push(`reported for cell ${active.id}`);
        return {
            stage: d.stage,
            code: d.code,
            message: d.message,
            ...(primary ? { primary: { ...primary, label: d.primary?.label } } : {}),
            related,
            help,
        };
    });
}

/** A diagnostic located in the new cell by its own text, before anything is joined. */
function inCell(
    cell: ReplCell,
    span: Span,
    stage: CompileStage,
    code: string,
    message: string,
    help: string[] = [],
): ReplDiagnostic {
    const [where] = remap(
        [{ id: cell.id, text: cell.text, start: 0, end: cell.text.length + 1 }],
        [{ stage, code, message, primary: { span }, related: [], help }],
    );
    return where!;
}

const unsupported = (item: TopItem, allowImports: boolean): string | undefined => {
    switch (item.type) {
        case 'import':
            return allowImports ? undefined : 'imports are not supported in the REPL';
        case 'app-header':
        case 'platform-header':
        case 'requires-header':
        case 'uses-header':
        case 'exposes-header':
            return 'platform headers are not supported in the REPL';
        case 'impl':
            return '`impl` blocks are not supported in the REPL';
        case 'derive':
            return '`derive` is not supported in the REPL';
        case 'test':
            return '`test` declarations are not supported in the REPL';
        case 'rejects':
            return '`rejects` blocks are not supported in the REPL';
        case 'decl':
            return item.hosted ? 'hosted declarations are not supported in the REPL' : undefined;
        case 'type-alias':
            return item.effectDeclaration
                ? 'effect declarations are not supported in the REPL'
                : undefined;
        case 'nominal':
            return item.resource
                ? 'platform resource declarations are not supported in the REPL'
                : undefined;
        default:
            return undefined;
    }
};

/** Whether an item is retained session state, rather than something to evaluate. */
const isDeclaration = (item: TopItem, allowImports: boolean) =>
    (allowImports && item.type === 'import') ||
    item.type === 'decl' ||
    item.type === 'type-alias' ||
    item.type === 'nominal' ||
    item.type === 'const' ||
    (item.type === 'fn' && !!item.name);

/** An integer pragma would have a different meaning at different positions in a session. */
const pragma = /^[ \t]*\/\/[ \t]*laminar:[ \t]*ints\b/m;

type Classified = {
    /** Source retained when the cell succeeds: up to the end of its last declaration. */
    retained: string;
    declarations: ParsedItem[];
    expression?: ParsedItem & { kind: 'valid' };
};

/** Classify a parsed cell, or explain why it cannot be a cell. */
function classify(
    cell: ReplCell,
    items: readonly ParsedItem[],
    allowImports: boolean,
): Classified | ReplDiagnostic[] {
    const problems: ReplDiagnostic[] = [];
    const declarations: ParsedItem[] = [];
    let expression: (ParsedItem & { kind: 'valid' }) | undefined;
    for (const [index, item] of items.entries()) {
        if (item.kind !== 'valid') continue;
        const value = item.value;
        const reason = unsupported(value, allowImports);
        if (reason) {
            problems.push(inCell(cell, item.span, 'usage', 'repl-unsupported', reason));
            continue;
        }
        if (isDeclaration(value, allowImports)) {
            if (expression)
                problems.push(
                    inCell(
                        cell,
                        item.span,
                        'usage',
                        'repl-declaration-after-expression',
                        'a cell has its declarations first and at most one expression last',
                        [
                            'submit this declaration in a separate cell, or move it above the expression',
                        ],
                    ),
                );
            else declarations.push(item);
            if (value.type === 'decl') {
                const next = items[index + 1];
                const body = next?.kind === 'valid' && next.value;
                if (!body || body.type !== 'fn' || body.name !== value.name.text)
                    problems.push(
                        inCell(
                            cell,
                            item.span,
                            'usage',
                            'repl-orphan-signature',
                            `the signature of \`${value.name.text}\` must be followed by its definition in the same cell`,
                        ),
                    );
            }
        } else if (expression)
            problems.push(
                inCell(
                    cell,
                    item.span,
                    'usage',
                    'repl-second-expression',
                    'a cell has at most one expression',
                    ['submit each expression in its own cell'],
                ),
            );
        else expression = item as ParsedItem & { kind: 'valid' };
    }
    if (problems.length) return problems;
    const last = declarations.at(-1);
    return {
        // The retained text stops at the last declaration, so a comment that introduced the
        // expression cannot attach itself to the next cell's declaration when joined.
        retained: last ? cell.text.slice(0, last.span.end) : '',
        declarations,
        expression,
    };
}

/** What a set of declaration items adds, with function and constant types from the checker. */
function declaredBy(
    declarations: readonly ParsedItem[],
    items: readonly { name: string; kind: string; type: string; loc: number }[],
    offset: number,
): ReplDeclared[] {
    const declared: ReplDeclared[] = [];
    for (const item of declarations) {
        if (item.kind !== 'valid') continue;
        const value = item.value;
        if (value.type === 'type-alias' || value.type === 'nominal')
            declared.push({ name: value.name.text, kind: 'type' });
        else if (value.type === 'const' || (value.type === 'fn' && value.name)) {
            const name = value.type === 'const' ? value.name.text : value.name!;
            const found = items.find(
                (i) => i.kind !== 'entry' && i.name === name && i.loc >= offset + item.span.start,
            );
            declared.push({
                name,
                kind: value.type === 'const' ? 'constant' : 'function',
                ...(found ? { type: found.type } : {}),
            });
        }
    }
    return declared;
}

/**
 * Every name a retained fragment declares, in source order and without duplicates. A signature
 * and the definition it introduces share one name; a recursive group lists each of its names.
 */
function declaredNames(text: string): string[] {
    const names: string[] = [];
    for (const item of parseSource(text).items) {
        if (item.kind !== 'valid') continue;
        const value = item.value;
        switch (value.type) {
            case 'fn':
                if (value.name) names.push(value.name);
                break;
            case 'const':
                names.push(value.name.text);
                break;
            case 'type-alias':
            case 'nominal':
                names.push(value.name.text);
                break;
            case 'decl':
                names.push(value.name.text);
                break;
            case 'import':
                names.push(value.alias?.text ?? value.path.split('.').at(-1) ?? value.path);
                break;
        }
    }
    return [...new Set(names)];
}

/** Floats keep a point, so `1.0` is not mistaken for an `Int`; the rest round-trips as is. */
const floatText = (n: number) =>
    Object.is(n, -0) ? '-0.0' : Number.isInteger(n) && !/e/.test(String(n)) ? `${n}.0` : String(n);

const quote = (text: string, limit: number) => {
    const cut = text.length > limit;
    const escaped = (cut ? text.slice(0, limit) : text).replace(
        /\\|"|\$\{|\n|\t|\r|\x08|\x1b/g,
        (part) => sourceEscapes.find(([key]) => key === part)![1],
    );
    return `"${escaped}${cut ? '…' : ''}"`;
};

type Display = { limits: ReplLimits; nodes: number; truncated: boolean };

const conName = (type: SemanticType | undefined) => (type?.tag === 'con' ? type.name : undefined);

/** The types of a union case's payload, from the row of its type. */
function caseTypes(type: SemanticType | undefined, name: string): SemanticType[] | undefined {
    if (type?.tag === 'union' && type.row.tag === 'record') {
        const field = type.row.fields.find((f) => f.name === name);
        if (field?.type.tag === 'tuple') return field.type.items;
    }
    if (type?.tag === 'con' && type.name === 'Option' && name === 'Some')
        return type.args.slice(0, 1);
    return undefined;
}

/**
 * A result as source would write it, guided by its inferred type: the reporting protocol has
 * already flattened tuples, records and lists to arrays and chars to strings, so only the type
 * tells them apart. Where the type has no more to say (a type variable, a nominal wrapper), the
 * value's own shape is shown. Callables are a placeholder; nothing here walks evaluator state.
 */
function show(value: unknown, type: SemanticType | undefined, depth: number, d: Display): string {
    if (depth > d.limits.maxDisplayDepth || --d.nodes < 0) {
        d.truncated = true;
        return '…';
    }
    if (value === null) return '()';
    const name = conName(type);
    switch (typeof value) {
        case 'bigint':
            // A compiled engine reports a large whole `Float` as its digits.
            return name === 'Float' ? floatText(Number(value)) : value.toString();
        case 'number':
            return name === 'Float' || (name === undefined && !Number.isInteger(value))
                ? floatText(value)
                : String(value);
        case 'boolean':
            return String(value);
        case 'string':
            if (name === 'Char') return displayChar(value);
            if (name === 'StringBuilder')
                return `StringBuilder(${quote(value, d.limits.maxDisplayChars)})`;
            // An opaque type reports as its name in angle brackets, not a string.
            return name === undefined || name === 'String'
                ? quote(value, d.limits.maxDisplayChars)
                : value;
    }
    const many = (
        items: unknown[],
        label: (i: number) => string,
        types: (i: number) => SemanticType | undefined,
    ) => {
        const shown = items.slice(0, d.limits.maxDisplayItems);
        const parts = shown.map((item, i) => label(i) + show(item, types(i), depth + 1, d));
        if (items.length > shown.length) {
            d.truncated = true;
            parts.push(`… ${items.length - shown.length} more`);
        }
        return parts.join(', ');
    };
    const bare = () => '';
    if (Array.isArray(value)) {
        if (type?.tag === 'record')
            return `{${many(
                value,
                (i) => `${type.fields[i]?.name ?? i}: `,
                (i) => type.fields[i]?.type,
            )}}`;
        if (type?.tag === 'con' && (type.name === 'List' || type.name === 'Vector')) {
            const item = () => type.args[0];
            return type.name === 'List'
                ? `[${many(value, bare, item)}]`
                : `[:${many(value, bare, item)}:]`;
        }
        if (type?.tag === 'con' && type.name === 'Map')
            return `Map([${many(value, bare, () => ({ tag: 'tuple', items: type.args }))}])`;
        if (type?.tag === 'con' && type.name === 'Set')
            return `Set([${many(value, bare, () => type.args[0])}])`;
        return `(${many(value, bare, (i) => (type?.tag === 'tuple' ? type.items[i] : undefined))})`;
    }
    const v = value as { kind?: string; name?: string; items?: unknown[] };
    if (v.kind === 'variant' && typeof v.name === 'string' && Array.isArray(v.items)) {
        const types = caseTypes(type, v.name);
        return v.items.length ? `${v.name}(${many(v.items, bare, (i) => types?.[i])})` : v.name;
    }
    if (v.kind === 'function' || v.kind === 'native') return '<function>';
    return `<${typeof value}>`;
}

/** A value and its type, bounded by the display limits; never the raw evaluator object. */
export function formatReplValue(
    value: unknown,
    type: SemanticType | undefined,
    limits: Partial<ReplLimits> = {},
): { text: string; truncated: boolean } {
    const all = { ...defaultReplLimits, ...limits };
    const display: Display = { limits: all, nodes: all.maxDisplayNodes, truncated: false };
    let text = show(report(value), type, 0, display);
    if (text.length > all.maxDisplayChars) {
        text = `${text.slice(0, all.maxDisplayChars)}…`;
        display.truncated = true;
    }
    return { text, truncated: display.truncated };
}

/** What places a fault: the checked cell's source map and, for a document, its own placement. */
type FaultContext = {
    program: TypedProgram;
    segments: readonly ReplSegment[];
    source: string;
    maxSteps: number;
    placeRuntime?: ReplCheckedResult['placeRuntime'];
};

/** A position the backend reported, in a source file, as a cell, document or module span. */
function placeBackendSpan(
    context: FaultContext,
    at: { loc: number; sourceId?: string; end?: number },
): ReplSpan | undefined {
    if (context.placeRuntime) return context.placeRuntime({ loc: at.loc, sourceId: at.sourceId });
    const span = spanAt(context.source, at.loc, at.end);
    return span && placeReplSpan(context.segments, span);
}

/**
 * A fault while running, placed in a cell when the backend says where it happened. The reference
 * evaluator names a node, whose origin gives the position; a Wasm trap names a source file and
 * span itself. Both go through the same placement, so a document's imports and editor text map as
 * they do for the reference engine. A position that cannot be placed is left out, never guessed.
 */
function runtimeFault(error: unknown, context: FaultContext): ReplDiagnostic {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof CompileError) return compileFault(error, context);
    if (!(error instanceof BackendDiagnostic)) return plain('backend', 'runtime-fault', message);
    const origin = error.node
        ? context.program.units.flatMap((u) => u.origins).find((o) => o.id === error.node)
        : undefined;
    const primary = error.source
        ? placeBackendSpan(context, {
              loc: error.source.span.start,
              end: error.source.span.end,
              sourceId: error.source.file,
          })
        : origin?.loc === undefined
          ? undefined
          : context.placeRuntime
            ? context.placeRuntime(origin)
            : placeBackendSpan(context, { loc: origin.loc });
    return {
        stage: 'backend',
        code: error.code,
        message,
        ...(primary ? { primary } : {}),
        related: [],
        help:
            error.code === 'reference-step-limit'
                ? [`the cell ran past its budget of ${context.maxSteps} steps and was stopped`]
                : [],
    };
}

/** A backend refusing to compile the cell keeps its own code and places what it can. */
function compileFault(error: CompileError, context: FaultContext): ReplDiagnostic {
    const [first] = error.diagnostics;
    if (!first) return plain(error.stage, error.code, error.message);
    const place = (mark: { span: Span; sourceId?: string }) =>
        placeBackendSpan(context, {
            loc: mark.span.start,
            end: mark.span.end,
            sourceId: mark.sourceId,
        });
    const primary = first.primary && place(first.primary);
    return {
        stage: first.stage,
        code: first.code,
        message: first.message,
        ...(primary ? { primary: { ...primary, label: first.primary?.label } } : {}),
        related: first.related.flatMap((related) => {
            const where = place(related);
            return where ? [{ ...where, label: related.label }] : [];
        }),
        help: [...first.help],
    };
}

/**
 * Check one cell on top of the accepted fragments, without running anything. The standalone
 * checker is a single file; a document host supplies `options.check` to use its own resolver and
 * return a program whose only executable root is the new expression.
 *
 * It never throws, and it keeps no state: the caller retains `fragment` only from a success, so
 * a parse or type error leaves the session as it was.
 */
export function checkReplCell(
    accepted: readonly ReplFragment[],
    cell: ReplCell,
    options: ReplOptions = {},
): ReplCheckOutcome {
    const limits = { ...defaultReplLimits, ...options.limits };
    try {
        return checkCell(accepted, cell, limits, options);
    } catch (error) {
        return failure('internal', [
            plain(
                'backend',
                'repl-internal',
                error instanceof Error ? error.message : String(error),
            ),
        ]);
    }
}

/**
 * Recheck a session's retained fragments against a candidate document, without running anything.
 * Each fragment is checked whole, in submission order, on top of the earlier survivors: a cell
 * that no longer checks is dropped and later cells are checked without it, so an unavailable
 * dependency fails while an independent later cell can still survive. Types come from each
 * survivor's new check; printed signature strings are never compared.
 *
 * A fragment's own type, parse or limit error is a drop. An `internal` error means the replay
 * itself is unreliable, so the caller aborts the whole proposal rather than dropping one cell.
 */
export function replayReplLedger(
    ledger: readonly ReplFragment[],
    check: ReplChecker,
    limits?: Partial<ReplLimits>,
): ReplReplayResult {
    const survivors: ReplFragment[] = [];
    const declared: ReplDeclared[] = [];
    const drops: ReplReplayDrop[] = [];
    for (const fragment of ledger) {
        const outcome = checkReplCell(
            survivors,
            { id: fragment.id, text: fragment.text },
            { check, ...(limits ? { limits } : {}) },
        );
        if (outcome.kind === 'error' && outcome.phase === 'internal')
            return {
                kind: 'aborted',
                message: outcome.diagnostics.map((one) => `${one.code}: ${one.message}`).join('\n'),
            };
        if (outcome.kind === 'error') {
            drops.push({
                cell: fragment.id,
                names: declaredNames(fragment.text),
                diagnostics: outcome.diagnostics,
            });
            continue;
        }
        // The cached program is not used: replay is check-only, and running stays the caller's
        // job. Keeping the survivor lets the next fragment check on top of it.
        survivors.push(fragment);
        if (outcome.kind === 'checked') declared.push(...outcome.declared);
    }
    return { kind: 'replayed', survivors, declared, drops };
}

function checkCell(
    accepted: readonly ReplFragment[],
    cell: ReplCell,
    limits: ReplLimits,
    options: ReplOptions,
): ReplCheckOutcome {
    if (cell.text.length > limits.maxCellChars)
        return failure('limit', [
            plain(
                'usage',
                'repl-cell-too-large',
                `this cell has ${cell.text.length} characters; the limit is ${limits.maxCellChars}`,
            ),
        ]);

    const parsed = parseSource(cell.text);
    const syntax = parsed.diagnostics.map(
        (d) =>
            remap([{ id: cell.id, text: cell.text, start: 0, end: cell.text.length + 1 }], [d])[0]!,
    );
    if (!parsed.complete && !syntax.length)
        syntax.push(
            plain('parse', 'parse-incomplete', 'parsing stopped before the end of the cell'),
        );
    if (syntax.length || parsed.items.some((i) => i.kind === 'invalid'))
        return failure(
            'parse',
            syntax.length
                ? syntax
                : [plain('parse', 'syntax', 'this cell is not valid Laminar syntax')],
        );
    if (!parsed.items.length) return { kind: 'noop' };
    if (pragma.test(cell.text)) {
        const at = cell.text.search(pragma);
        return failure('unsupported', [
            inCell(
                cell,
                { start: at, end: at + cell.text.slice(at).search(/\n|$/) },
                'usage',
                'repl-pragma',
                'integer pragmas are not supported in the REPL',
                ['the REPL runs in the standard `pure` mode with default integers'],
            ),
        ]);
    }

    const allowImports = options.allowImports ?? options.check !== undefined;
    const classified = classify(cell, parsed.items, allowImports);
    if (Array.isArray(classified)) return failure('unsupported', classified);
    const { retained, declarations, expression } = classified;

    const retainedSize = accepted.reduce((n, f) => n + f.text.length + 1, 0) + retained.length;
    if (retainedSize > limits.maxSessionChars)
        return failure('limit', [
            plain(
                'usage',
                'repl-session-too-large',
                `the session would retain ${retainedSize} characters; the limit is ${limits.maxSessionChars}`,
                ['use Reset to start a new session'],
            ),
        ]);

    // A declaration-only cell is checked as it will be retained; with an expression, as written.
    const program = join([...accepted, { id: cell.id, text: expression ? cell.text : retained }]);
    const { source, segments } = program;
    const offset = segments.at(-1)!.start;
    const request: ReplCheckRequest = {
        accepted,
        cell,
        retained,
        declarations,
        expression,
        source,
        offset,
        segments,
    };
    let result: ReplCheckedResult;
    try {
        if (options.check) {
            result = options.check(request);
        } else {
            const checked = checkSourceWithItems(source, { platform: defaultPlatformSelection() });
            result = {
                program: checked.program,
                items: checked.items,
                diagnostics: remap(segments, checked.diagnostics, cell),
            };
        }
    } catch (error) {
        if (error instanceof CompileError)
            return failure('check', remap(segments, error.diagnostics, cell));
        return failure('check', [
            plain(
                'type',
                'repl-check-failed',
                error instanceof Error ? error.message : String(error),
            ),
        ]);
    }
    if (result.diagnostics.length) return failure('check', [...result.diagnostics]);

    const fragment = retained ? { id: cell.id, text: retained } : undefined;
    const declared = declaredBy(declarations, result.items, offset);
    if (!expression)
        return {
            kind: 'checked',
            declared,
            ...(fragment ? { fragment } : {}),
            program: result.program,
            source,
            segments,
            sources: result.sources ?? source,
            ...(result.hosted ? { hosted: result.hosted } : {}),
            ...(result.placeRuntime ? { placeRuntime: result.placeRuntime } : {}),
        };

    // The accepted cells hold only declarations, so the new expression is the one executable root.
    const roots = result.program.units.filter((u) => !u.definition).length;
    const entries = result.items.filter((i) => i.kind === 'entry');
    if (roots !== 1 || entries.length !== 1)
        return failure('internal', [
            plain(
                'backend',
                'repl-roots',
                `expected one expression to run, found ${roots}; the session was not changed`,
            ),
        ]);
    return {
        kind: 'checked',
        declared,
        expression: { type: entries[0]!.type },
        ...(fragment ? { fragment } : {}),
        program: result.program,
        source,
        segments,
        sources: result.sources ?? source,
        ...(result.hosted ? { hosted: result.hosted } : {}),
        ...(result.placeRuntime ? { placeRuntime: result.placeRuntime } : {}),
    };
}

/** A checked expression, ready for an engine to run: the program and how to report its fate. */
export type ReplPreparedExpression = {
    kind: 'expression';
    /** Every definition, with the cell's expression as the one executable root. */
    program: TypedProgram;
    /** The names this cell declared, for a session that registers them in its own table. */
    declared: ReplDeclared[];
    /** The source this cell retains, when it declared anything. */
    fragment?: ReplFragment;
    /** What locates the program's origins for a backend that reports positions. */
    sources: string | SourceRegistry;
    /** The platform whose hosted operations the program may link, when it has one. */
    hosted?: ReplHosted;
    /** Format the program's final value as this cell's outcome. */
    finish: (value: unknown) => ReplOutcome;
    /** Format a fault, trap or refusal to compile as this cell's outcome. */
    fault: (error: unknown) => ReplOutcome;
};

/** A cell that needs no engine, or a checked expression for the caller to run. */
export type ReplPreparedCell = { kind: 'done'; outcome: ReplOutcome } | ReplPreparedExpression;

/**
 * The engine-independent half of running a checked cell. A declarations-only or failed cell ends
 * here. An expression cell exposes its program, sources and the shared finish/fault functions, so
 * the reference evaluator and a compiled backend report the same outcomes. Nothing runs yet.
 */
function prepareCheckedCell(
    checked: ReplCheckOutcome,
    limits: ReplLimits,
    options: ReplOptions,
): ReplPreparedCell {
    if (checked.kind === 'noop' || checked.kind === 'error')
        return { kind: 'done', outcome: checked };
    const { declared, fragment, expression } = checked;
    if (!expression)
        return {
            kind: 'done',
            outcome: fragment ? { kind: 'declared', declared, fragment } : { kind: 'noop' },
        };
    try {
        options.onProgram?.(checked.program, checked.source);
    } catch (error) {
        return {
            kind: 'done',
            outcome: failure('internal', [
                plain(
                    'backend',
                    'repl-internal',
                    error instanceof Error ? error.message : String(error),
                ),
            ]),
        };
    }
    const root = checked.program.units.find((u) => !u.definition)!;
    const fault = (error: unknown): ReplOutcome =>
        // A backend refusal (to compile or to display a result) leaves the session unchanged.
        failure(
            error instanceof CompileError || error instanceof UnsupportedReplValue
                ? 'unsupported'
                : 'runtime',
            [
                runtimeFault(error, {
                    program: checked.program,
                    segments: checked.segments,
                    source: checked.source,
                    maxSteps: limits.maxSteps,
                    placeRuntime: checked.placeRuntime,
                }),
            ],
        );
    return {
        kind: 'expression',
        program: checked.program,
        declared,
        ...(fragment ? { fragment } : {}),
        sources: checked.sources,
        ...(checked.hosted ? { hosted: checked.hosted } : {}),
        fault,
        finish: (result) => {
            try {
                const shown = formatReplValue(result, root.signature.type, limits);
                return {
                    kind: 'value',
                    value: shown.text,
                    truncated: shown.truncated,
                    type: expression.type,
                    declared,
                    ...(fragment ? { fragment } : {}),
                };
            } catch (error) {
                return fault(error);
            }
        },
    };
}

/**
 * Check a cell once and prepare it for an engine of the caller's choosing. This is the entry for a
 * backend other than the reference evaluator: it never builds an evaluator program.
 */
export function prepareReplCell(
    accepted: readonly ReplFragment[],
    cell: ReplCell,
    options: ReplOptions = {},
): ReplPreparedCell {
    return prepareCheckedCell(
        checkReplCell(accepted, cell, options),
        { ...defaultReplLimits, ...options.limits },
        options,
    );
}

/** A checked cell that has nothing to run, or a paused program ready to run to completion. */
export type ReplCellStart =
    | { kind: 'done'; outcome: ReplOutcome }
    | {
          kind: 'run';
          /** The program, paused before its first step; drive it with `next`. */
          execution: Execution;
          /** Format the program's final value as this cell's outcome. */
          finish: (value: unknown) => ReplOutcome;
          /** Format a fault raised while running as this cell's outcome. */
          fault: (error: unknown) => ReplOutcome;
      };

/**
 * The reference execution wrapper. A declarations-only or failed cell ends here; an expression
 * cell returns a paused execution, so a host can stream output and answer `input`/`key` requests
 * before it finishes. Only the cell's own expression root is executable.
 */
function startCheckedCell(
    checked: ReplCheckOutcome,
    limits: ReplLimits,
    options: ReplOptions,
): ReplCellStart {
    const prepared = prepareCheckedCell(checked, limits, options);
    if (prepared.kind === 'done') return prepared;
    return {
        kind: 'run',
        execution: startTypedProgram(prepared.program, {
            ...options.runtime,
            maxSteps: limits.maxSteps,
        }),
        finish: prepared.finish,
        fault: prepared.fault,
    };
}

/**
 * Check a cell and, when it ends in an expression, start it. Unlike {@link runReplCell} the
 * program is returned paused, so a worker can stream output and answer host requests before it
 * finishes. A host supplies `runtime` for platform operations and `check` for document scope.
 */
export function startReplCell(
    accepted: readonly ReplFragment[],
    cell: ReplCell,
    options: ReplOptions = {},
): ReplCellStart {
    const checked = checkReplCell(accepted, cell, options);
    if (checked.kind !== 'checked') return { kind: 'done', outcome: checked };
    return startCheckedCell(checked, { ...defaultReplLimits, ...options.limits }, options);
}

/** Run the expression of a checked cell, if it has one. */
export function evaluateReplCell(
    checked: ReplCheckOutcome,
    options: ReplOptions = {},
): ReplOutcome {
    if (checked.kind === 'noop' || checked.kind === 'error') return checked;
    const start = startCheckedCell(checked, { ...defaultReplLimits, ...options.limits }, options);
    if (start.kind === 'done') return start.outcome;
    let step;
    try {
        step = start.execution.next();
    } catch (error) {
        return start.fault(error);
    }
    if (!step.done)
        return start.fault(
            new BackendDiagnostic(
                'reference-runtime',
                `The program asked the host for \`${step.value.op}\`, and the REPL has no platform`,
            ),
        );
    return start.finish(step.value);
}

/**
 * Check, and if the cell ends in an expression run, one cell on top of the accepted fragments.
 * The program that runs is always the accepted declarations plus this cell, so its one
 * expression is the only thing evaluated.
 */
export function runReplCell(
    accepted: readonly ReplFragment[],
    cell: ReplCell,
    options: ReplOptions = {},
): ReplOutcome {
    return evaluateReplCell(checkReplCell(accepted, cell, options), options);
}
