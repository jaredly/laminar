// A browser-safe REPL cell runner. It owns no session: each call takes the declaration fragments
// accepted so far plus one new cell, checks and (when the cell has an expression) runs them
// together on the reference evaluator, and reports an outcome and the fragment to retain. A caller
// keeps the ledger, so nothing here depends on checker state or an evaluator heap surviving.
import { locate, spanAt, type CompileStage, type Diagnostic, type Span } from './diagnostics.ts';
import { BackendDiagnostic } from './backend/target.ts';
import { CompileError, checkSourceWithItems } from './frontend.ts';
import { builtinSourceBindings } from './frontend/builtin-modules.ts';
import { preludeConstructors, preludeTypes } from './frontend/builtins.ts';
import { displayChar, sourceEscapes } from './frontend/display.ts';
import type { TopItem } from './frontend/ast.ts';
import type { SemanticType } from './frontend/elaborated.ts';
import { tagOf, typeOf } from './frontend/identity.ts';
import { builtinTypeArity } from './frontend/type-names.ts';
import { printSchemeSpans } from './frontend/types.ts';
import { parseSource, type ParsedItem } from './parse.ts';
import { report } from './runtime-values.ts';
import { startTypedProgram } from './eval-typed.ts';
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
 * (`print`, `spawn`, …) are absent: they belong to a selected platform, and the REPL selects
 * none. `List` is built with `[x, ...xs]` literals, so `nil` and `cons` are not bare terms.
 */
export function describeReplPrelude(): ReplPrelude {
    if (cachedPrelude) return cachedPrelude;
    const types: ReplPreludeEntry[] = [
        ...Object.entries(builtinTypeArity).map(([name, arity]) => ({
            name,
            type: arity > 0 ? `${name}(a)` : name,
        })),
        ...[...preludeTypes().keys()].map((name) => ({ name, type: `${name}(a)` })),
    ];
    const terms: ReplPreludeEntry[] = [
        ...[...builtinSourceBindings()].map(([name, { scheme }]) => ({
            name,
            type: printSchemeSpans(scheme).type,
        })),
        ...[...preludeConstructors()]
            .filter(([key]) => typeOf(key) === 'Option')
            .map(([key, scheme]) => ({
                name: tagOf(key),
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

export type ReplOptions = {
    limits?: Partial<ReplLimits>;
    /** Called with each program about to run, for tests that audit what the REPL builds. */
    onProgram?: (program: TypedProgram, source: string) => void;
};

/** A position in one cell, as a diagnostic points at it. */
export type ReplSpan = {
    cell: string;
    span: Span;
    /** 1-based, within the cell. */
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

/** Segments of the joined program: where each fragment's text starts. */
type Segment = { id: string; text: string; start: number; end: number };

const endLine = (text: string) => (text.endsWith('\n') ? text : `${text}\n`);

function join(fragments: readonly ReplFragment[]): { source: string; segments: Segment[] } {
    const segments: Segment[] = [];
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
function place(segments: readonly Segment[], span: Span): ReplSpan | undefined {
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
    segments: readonly Segment[],
    diagnostics: readonly Diagnostic[],
    active?: ReplCell,
): ReplDiagnostic[] {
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

const unsupported = (item: TopItem): string | undefined => {
    switch (item.type) {
        case 'import':
            return 'imports are not supported in the REPL';
        case 'app-header':
        case 'platform-header':
        case 'requires-header':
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
const isDeclaration = (item: TopItem) =>
    item.type === 'decl' ||
    item.type === 'type-alias' ||
    item.type === 'nominal' ||
    item.type === 'const' ||
    (item.type === 'fn' && !!item.name);

/** A `// laminar:` line is a pragma, and its position in a session would change its meaning. */
const pragma = /^[ \t]*\/\/[ \t]*laminar:/m;

type Classified = {
    /** Source retained when the cell succeeds: up to the end of its last declaration. */
    retained: string;
    declarations: ParsedItem[];
    expression?: ParsedItem & { kind: 'valid' };
};

/** Classify a parsed cell, or explain why it cannot be a cell. */
function classify(cell: ReplCell, items: readonly ParsedItem[]): Classified | ReplDiagnostic[] {
    const problems: ReplDiagnostic[] = [];
    const declarations: ParsedItem[] = [];
    let expression: (ParsedItem & { kind: 'valid' }) | undefined;
    for (const [index, item] of items.entries()) {
        if (item.kind !== 'valid') continue;
        const value = item.value;
        const reason = unsupported(value);
        if (reason) {
            problems.push(inCell(cell, item.span, 'usage', 'repl-unsupported', reason));
            continue;
        }
        if (isDeclaration(value)) {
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
            return value.toString();
        case 'number':
            return name === 'Float' || (name === undefined && !Number.isInteger(value))
                ? floatText(value)
                : String(value);
        case 'boolean':
            return String(value);
        case 'string':
            if (name === 'Char') return displayChar(value);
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

/** Drive a program to its result. A platformless program has no host to answer a request. */
function evaluate(program: TypedProgram, maxSteps: number) {
    const execution = startTypedProgram(program, { maxSteps });
    const step = execution.next();
    if (!step.done)
        throw new BackendDiagnostic(
            'reference-runtime',
            `The program asked the host for \`${step.value.op}\`, and the REPL has no platform`,
        );
    return step.value;
}

/** A fault while running, placed in a cell when the evaluator says where it happened. */
function runtimeFault(
    error: unknown,
    program: TypedProgram,
    segments: readonly Segment[],
    source: string,
    maxSteps: number,
): ReplDiagnostic {
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof BackendDiagnostic)) return plain('backend', 'runtime-fault', message);
    const origin = error.node
        ? program.units.flatMap((u) => u.origins).find((o) => o.id === error.node)
        : undefined;
    const span = origin?.loc === undefined ? undefined : spanAt(source, origin.loc);
    const primary = span && place(segments, span);
    return {
        stage: 'backend',
        code: error.code,
        message,
        ...(primary ? { primary } : {}),
        related: [],
        help:
            error.code === 'reference-step-limit'
                ? [`the cell ran past its budget of ${maxSteps} steps and was stopped`]
                : [],
    };
}

/**
 * Check, and if the cell ends in an expression run, one cell on top of the accepted fragments.
 * It never throws, and it keeps no state: the caller retains `fragment` only from a success, so
 * a parse or type error, a trap, a step-limit failure or a stopped worker leaves the session as
 * it was. The program that runs is always the accepted declarations plus this cell, so its one
 * expression is the only thing evaluated.
 */
export function runReplCell(
    accepted: readonly ReplFragment[],
    cell: ReplCell,
    options: ReplOptions = {},
): ReplOutcome {
    const limits = { ...defaultReplLimits, ...options.limits };
    try {
        return runCell(accepted, cell, limits, options);
    } catch (error) {
        // Nothing the checker or evaluator throws should reach the UI as an exception.
        return failure('internal', [
            plain(
                'backend',
                'repl-internal',
                error instanceof Error ? error.message : String(error),
            ),
        ]);
    }
}

function runCell(
    accepted: readonly ReplFragment[],
    cell: ReplCell,
    limits: ReplLimits,
    options: ReplOptions,
): ReplOutcome {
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
                'mode and integer pragmas are not supported in the REPL',
                ['the REPL runs in the standard `pure` mode with default integers'],
            ),
        ]);
    }

    const classified = classify(cell, parsed.items);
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
    let checked;
    try {
        checked = checkSourceWithItems(source);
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
    if (checked.diagnostics.length)
        return failure('check', remap(segments, checked.diagnostics, cell));

    const fragment = retained ? { id: cell.id, text: retained } : undefined;
    const declared = declaredBy(declarations, checked.items, offset);
    if (!expression) return fragment ? { kind: 'declared', declared, fragment } : { kind: 'noop' };

    // Earlier cells hold only declarations, so the new expression is the one executable root.
    const roots = checked.program.units.filter((u) => !u.definition).length;
    const entries = checked.items.filter((i) => i.kind === 'entry');
    if (roots !== 1 || entries.length !== 1)
        return failure('internal', [
            plain(
                'backend',
                'repl-roots',
                `expected one expression to run, found ${roots}; the session was not changed`,
            ),
        ]);
    options.onProgram?.(checked.program, source);
    const root = checked.program.units.find((u) => !u.definition)!;
    let result;
    try {
        result = evaluate(checked.program, limits.maxSteps);
    } catch (error) {
        return failure('runtime', [
            runtimeFault(error, checked.program, segments, source, limits.maxSteps),
        ]);
    }
    const shown = formatReplValue(result, root.signature.type, limits);
    return {
        kind: 'value',
        value: shown.text,
        truncated: shown.truncated,
        type: entries[0]!.type,
        declared,
        ...(fragment ? { fragment } : {}),
    };
}
