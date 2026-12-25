// Version-1 binding files: exact JSON shape, resolved identities, foreign symbol rules. Parsing
// keeps byte offsets so diagnostics point into the file; no signature may appear in a binding.
import type { Span } from '../diagnostics.ts';
import type { SourceId, SourceUnit } from '../sources.ts';
import type {
    BindingFileInput,
    BindingFileV1,
    BindingLocation,
    BoundaryDiagnostic,
    BoundaryProfile,
    ExportBindingV1,
    HostedBindingV1,
    ResolvedBinding,
    ResolvedBindings,
    Validation,
} from './types.ts';
import {
    BINDING_SCHEMA_VERSION,
    invalid,
    isCProfile,
    isDirectWasmProfile,
    valid,
} from './types.ts';

export type BindingBackend = 'c' | 'go' | 'ts' | 'js';

export const backendForProfile = (profile: BoundaryProfile): BindingBackend =>
    isCProfile(profile)
        ? 'c'
        : profile === 'go-native'
          ? 'go'
          : isDirectWasmProfile(profile)
            ? 'js'
            : 'ts';

export const backendLabel = (backend: BindingBackend): string =>
    backend === 'c'
        ? 'C'
        : backend === 'go'
          ? 'Go'
          : backend === 'js'
            ? 'JavaScript'
            : 'TypeScript';

// ES reserved words cannot name an exported function, in TypeScript or in a JavaScript loader.
const JS_KEYWORDS = new Set(
    'await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield'.split(
        ' ',
    ),
);
const TS_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
// Names the generated module already declares or imports.
const TS_RESERVED = new Set([
    'rt',
    'program',
    'main',
    'startProgram',
    'disposalCount',
    'setHost',
    '__laminar_host',
]);
// Names the generated wasm-direct loader binds. The public API and the private bridge
// plumbing live in one module, so a foreign symbol may not shadow any of them.
const JS_RESERVED = new Set([
    'createProgram',
    'program',
    'main',
    'exports',
    'operations',
    'reset',
    'bridgeVersion',
    'instance',
    'memory',
]);

// C11 keywords (6.4.1) cannot name a foreign function.
const C11_KEYWORDS = new Set([
    'auto',
    'break',
    'case',
    'char',
    'const',
    'continue',
    'default',
    'do',
    'double',
    'else',
    'enum',
    'extern',
    'float',
    'for',
    'goto',
    'if',
    'inline',
    'int',
    'long',
    'register',
    'restrict',
    'return',
    'short',
    'signed',
    'sizeof',
    'static',
    'struct',
    'switch',
    'typedef',
    'union',
    'unsigned',
    'void',
    'volatile',
    'while',
    '_Alignas',
    '_Alignof',
    '_Atomic',
    '_Bool',
    '_Complex',
    '_Generic',
    '_Imaginary',
    '_Noreturn',
    '_Static_assert',
    '_Thread_local',
]);

// Names the generated Go API already uses. Generated readable aliases additionally use the
// `Lm` prefix (e.g. `LmLineOutcome`); C generated names use `lm_`. Rejecting those exact names
// and prefixes reserves every generated alias, because a generated alias always begins with
// one of the prefixes and no user symbol may.
const GO_GENERATED_NAMES = new Set([
    'Host',
    'Instance',
    'New',
    'Destroy',
    'Outcome',
    'Status',
    'Fatal',
    'EntryArgs',
]);

const C_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;
const GO_EXPORTED_IDENTIFIER = /^[A-Z][A-Za-z0-9_]*$/;

export type SymbolProblem = 'invalid' | 'reserved';

export function symbolProblem(symbol: string, backend: BindingBackend): SymbolProblem | undefined {
    if (backend === 'c') {
        if (!C_IDENTIFIER.test(symbol)) return 'invalid';
        // The host of an executable defines `main` itself.
        if (C11_KEYWORDS.has(symbol) || symbol === 'main') return 'reserved';
        if (symbol.startsWith('lm_')) return 'reserved';
        return undefined;
    }
    if (backend === 'ts') {
        if (!TS_IDENTIFIER.test(symbol)) return 'invalid';
        if (JS_KEYWORDS.has(symbol) || TS_RESERVED.has(symbol)) return 'reserved';
        return undefined;
    }
    if (backend === 'js') {
        if (!TS_IDENTIFIER.test(symbol)) return 'invalid';
        if (JS_KEYWORDS.has(symbol) || JS_RESERVED.has(symbol)) return 'reserved';
        return undefined;
    }
    if (!GO_EXPORTED_IDENTIFIER.test(symbol)) return 'invalid';
    if (GO_GENERATED_NAMES.has(symbol)) return 'reserved';
    if (symbol.startsWith('Lm')) return 'reserved';
    return undefined;
}

class LocatedJsonError extends Error {
    constructor(
        message: string,
        readonly offset: number,
    ) {
        super(message);
    }
}

type LocatedNode =
    | { kind: 'object'; start: number; end: number; entries: LocatedEntry[] }
    | { kind: 'array'; start: number; end: number; items: LocatedNode[] }
    | { kind: 'string'; start: number; end: number; value: string }
    | { kind: 'number'; start: number; end: number; raw: string }
    | { kind: 'boolean'; start: number; end: number; value: boolean }
    | { kind: 'null'; start: number; end: number };

type LocatedEntry = { key: string; keyStart: number; value: LocatedNode };

/** A small JSON parser that records offsets; JSON.parse alone cannot locate a bad field. */
function parseLocatedJson(text: string): LocatedNode {
    let at = 0;
    const skip = () => {
        while (at < text.length && /\s/.test(text[at]!)) at++;
    };
    const string = (): Extract<LocatedNode, { kind: 'string' }> => {
        const start = at;
        if (text[at] !== '"') throw new LocatedJsonError('Expected a string', at);
        at++;
        let escaped = false;
        while (at < text.length) {
            const ch = text[at]!;
            at++;
            if (escaped) {
                escaped = false;
                continue;
            }
            if (ch === '\\') {
                escaped = true;
                continue;
            }
            if (ch === '"') break;
        }
        if (text[at - 1] !== '"') throw new LocatedJsonError('Unterminated string', start);
        let value: string;
        try {
            value = JSON.parse(text.slice(start, at));
        } catch {
            throw new LocatedJsonError('Invalid string escape', start);
        }
        return { kind: 'string', start, end: at, value };
    };
    const value = (): LocatedNode => {
        skip();
        const start = at;
        const ch = text[at];
        if (ch === '{') {
            at++;
            const entries: LocatedEntry[] = [];
            skip();
            if (text[at] === '}') {
                at++;
                return { kind: 'object', start, end: at, entries };
            }
            for (;;) {
                skip();
                const keyStart = at;
                const key = string();
                skip();
                if (text[at] !== ':') throw new LocatedJsonError('Expected `:`', at);
                at++;
                const item = value();
                entries.push({ key: key.value, keyStart, value: item });
                skip();
                if (text[at] === ',') {
                    at++;
                    continue;
                }
                if (text[at] === '}') {
                    at++;
                    return { kind: 'object', start, end: at, entries };
                }
                throw new LocatedJsonError('Expected `,` or `}`', at);
            }
        }
        if (ch === '[') {
            at++;
            const items: LocatedNode[] = [];
            skip();
            if (text[at] === ']') {
                at++;
                return { kind: 'array', start, end: at, items };
            }
            for (;;) {
                items.push(value());
                skip();
                if (text[at] === ',') {
                    at++;
                    continue;
                }
                if (text[at] === ']') {
                    at++;
                    return { kind: 'array', start, end: at, items };
                }
                throw new LocatedJsonError('Expected `,` or `]`', at);
            }
        }
        if (ch === '"') return string();
        if (text.startsWith('true', at)) {
            at += 4;
            return { kind: 'boolean', start, end: at, value: true };
        }
        if (text.startsWith('false', at)) {
            at += 5;
            return { kind: 'boolean', start, end: at, value: false };
        }
        if (text.startsWith('null', at)) {
            at += 4;
            return { kind: 'null', start, end: at };
        }
        const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at));
        if (!match) throw new LocatedJsonError('Expected a JSON value', at);
        at += match[0].length;
        return { kind: 'number', start, end: at, raw: match[0] };
    };
    const root = value();
    skip();
    if (at !== text.length) throw new LocatedJsonError('Unexpected trailing content', at);
    return root;
}

const diagnostic = (
    code: string,
    message: string,
    span: Span | undefined,
    sourceId?: SourceId,
    related: BoundaryDiagnostic['related'] = [],
    help: string[] = [],
): BoundaryDiagnostic => ({
    stage: 'backend',
    code,
    message,
    ...(span ? { primary: { span, ...(sourceId ? { sourceId } : {}), label: message } } : {}),
    related,
    help,
});

const spanOf = (node: LocatedNode | undefined): Span | undefined =>
    node ? { start: node.start, end: node.end } : undefined;

const locationOf = (node: LocatedNode, sourceId?: SourceId): BindingLocation => ({
    ...(sourceId ? { sourceId } : {}),
    span: spanOf(node)!,
});

function entriesOf(
    node: LocatedNode,
    expected: readonly string[],
    codePrefix: string,
    sourceId: SourceId | undefined,
    diagnostics: BoundaryDiagnostic[],
): Map<string, LocatedEntry> {
    const found = new Map<string, LocatedEntry>();
    if (node.kind !== 'object') {
        diagnostics.push(
            diagnostic(`${codePrefix}/invalid-field`, 'Expected an object', spanOf(node), sourceId),
        );
        return found;
    }
    for (const entry of node.entries) {
        if (!expected.includes(entry.key)) {
            diagnostics.push(
                diagnostic(
                    `${codePrefix}/unknown-field`,
                    `Unknown field ${JSON.stringify(entry.key)}`,
                    { start: entry.keyStart, end: entry.value.end },
                    sourceId,
                    [],
                    [`Allowed fields: ${expected.join(', ')}`],
                ),
            );
            continue;
        }
        if (found.has(entry.key)) {
            diagnostics.push(
                diagnostic(
                    `${codePrefix}/duplicate-field`,
                    `Duplicate field ${JSON.stringify(entry.key)}`,
                    { start: entry.keyStart, end: entry.value.end },
                    sourceId,
                ),
            );
            continue;
        }
        found.set(entry.key, entry);
    }
    return found;
}

function stringField(
    entries: Map<string, LocatedEntry>,
    name: string,
    codePrefix: string,
    sourceId: SourceId | undefined,
    diagnostics: BoundaryDiagnostic[],
): string | undefined {
    const entry = entries.get(name);
    if (!entry) {
        diagnostics.push(
            diagnostic(
                `${codePrefix}/missing-field`,
                `Missing field ${JSON.stringify(name)}`,
                undefined,
                sourceId,
            ),
        );
        return undefined;
    }
    if (entry.value.kind !== 'string') {
        diagnostics.push(
            diagnostic(
                `${codePrefix}/invalid-field`,
                `Field ${JSON.stringify(name)} must be a string`,
                spanOf(entry.value),
                sourceId,
            ),
        );
        return undefined;
    }
    return entry.value.value;
}

function integerField(
    entries: Map<string, LocatedEntry>,
    name: string,
    codePrefix: string,
    sourceId: SourceId | undefined,
    diagnostics: BoundaryDiagnostic[],
): number | undefined {
    const entry = entries.get(name);
    if (!entry) {
        diagnostics.push(
            diagnostic(
                `${codePrefix}/missing-field`,
                `Missing field ${JSON.stringify(name)}`,
                undefined,
                sourceId,
            ),
        );
        return undefined;
    }
    if (entry.value.kind !== 'number' || !/^-?(?:0|[1-9]\d*)$/.test(entry.value.raw)) {
        diagnostics.push(
            diagnostic(
                `${codePrefix}/invalid-field`,
                `Field ${JSON.stringify(name)} must be an integer`,
                spanOf(entry.value),
                sourceId,
            ),
        );
        return undefined;
    }
    return Number(entry.value.raw);
}

function parseHostedEntries(
    node: LocatedNode,
    sourceId: SourceId | undefined,
    diagnostics: BoundaryDiagnostic[],
): HostedBindingV1[] {
    if (node.kind !== 'array') {
        diagnostics.push(
            diagnostic(
                'binding/invalid-field',
                'Field "hosted" must be an array (an empty array is required when unused)',
                spanOf(node),
                sourceId,
            ),
        );
        return [];
    }
    const seen = new Set<string>();
    const entries: HostedBindingV1[] = [];
    for (const item of node.items) {
        const fields = entriesOf(item, ['operation', 'symbol'], 'binding', sourceId, diagnostics);
        const operation = stringField(fields, 'operation', 'binding', sourceId, diagnostics);
        const symbol = stringField(fields, 'symbol', 'binding', sourceId, diagnostics);
        if (operation === undefined || symbol === undefined) continue;
        const loc = locationOf(item, sourceId);
        if (seen.has(operation)) {
            const first = entries.find((entry) => entry.operation === operation)?.loc;
            diagnostics.push(
                diagnostic(
                    'binding/duplicate-identity',
                    `Duplicate hosted operation ${JSON.stringify(operation)}`,
                    loc.span,
                    sourceId,
                    first ? [{ ...first, label: 'the first entry is here' }] : [],
                ),
            );
            continue;
        }
        seen.add(operation);
        entries.push({ operation, symbol, loc });
    }
    return entries;
}

function parseExportEntries(
    node: LocatedNode,
    sourceId: SourceId | undefined,
    diagnostics: BoundaryDiagnostic[],
): ExportBindingV1[] {
    if (node.kind !== 'array') {
        diagnostics.push(
            diagnostic(
                'binding/invalid-field',
                'Field "exports" must be an array (an empty array is required when unused)',
                spanOf(node),
                sourceId,
            ),
        );
        return [];
    }
    const seen = new Set<string>();
    const entries: ExportBindingV1[] = [];
    for (const item of node.items) {
        const fields = entriesOf(item, ['definition', 'symbol'], 'binding', sourceId, diagnostics);
        const definition = stringField(fields, 'definition', 'binding', sourceId, diagnostics);
        const symbol = stringField(fields, 'symbol', 'binding', sourceId, diagnostics);
        if (definition === undefined || symbol === undefined) continue;
        const loc = locationOf(item, sourceId);
        if (seen.has(definition)) {
            const first = entries.find((entry) => entry.definition === definition)?.loc;
            diagnostics.push(
                diagnostic(
                    'binding/duplicate-identity',
                    `Duplicate exported definition ${JSON.stringify(definition)}`,
                    loc.span,
                    sourceId,
                    first ? [{ ...first, label: 'the first entry is here' }] : [],
                ),
            );
            continue;
        }
        seen.add(definition);
        entries.push({ definition, symbol, loc });
    }
    return entries;
}

/**
 * Parse and structurally validate the exact version-1 binding JSON shape. Unknown fields
 * (including attempted signatures), unsupported versions, duplicate identities and duplicate
 * foreign names are refused. `hosted` and `exports` are required arrays even when empty.
 */
export function parseBindingFile(
    text: string,
    source?: Pick<SourceUnit, 'id'>,
): Validation<BindingFileV1> {
    const sourceId = source?.id;
    let root: LocatedNode;
    try {
        root = parseLocatedJson(text);
    } catch (error) {
        if (!(error instanceof LocatedJsonError)) throw error;
        return invalid(
            diagnostic(
                'binding/invalid-json',
                error.message,
                { start: error.offset, end: error.offset + 1 },
                sourceId,
            ),
        );
    }
    const diagnostics: BoundaryDiagnostic[] = [];
    const entries = entriesOf(
        root,
        ['schemaVersion', 'abiVersion', 'hosted', 'exports'],
        'binding',
        sourceId,
        diagnostics,
    );
    const schemaVersion = integerField(entries, 'schemaVersion', 'binding', sourceId, diagnostics);
    const abiVersion = integerField(entries, 'abiVersion', 'binding', sourceId, diagnostics);
    if (schemaVersion !== undefined && schemaVersion !== BINDING_SCHEMA_VERSION)
        diagnostics.push(
            diagnostic(
                'binding/unsupported-schema',
                `Unsupported binding schema version ${schemaVersion}; expected ${BINDING_SCHEMA_VERSION}`,
                spanOf(entries.get('schemaVersion')?.value),
                sourceId,
            ),
        );
    const hostedNode = entries.get('hosted')?.value;
    const exportsNode = entries.get('exports')?.value;
    if (!hostedNode)
        diagnostics.push(
            diagnostic(
                'binding/missing-field',
                'Missing field "hosted" (an empty array is required when unused)',
                undefined,
                sourceId,
            ),
        );
    if (!exportsNode)
        diagnostics.push(
            diagnostic(
                'binding/missing-field',
                'Missing field "exports" (an empty array is required when unused)',
                undefined,
                sourceId,
            ),
        );
    const hosted = hostedNode ? parseHostedEntries(hostedNode, sourceId, diagnostics) : [];
    const exports = exportsNode ? parseExportEntries(exportsNode, sourceId, diagnostics) : [];

    const symbols = new Map<string, BindingLocation | undefined>();
    for (const entry of hosted) {
        const previous = symbols.get(entry.symbol);
        if (previous) {
            diagnostics.push(
                diagnostic(
                    'binding/duplicate-symbol',
                    `Duplicate foreign symbol ${JSON.stringify(entry.symbol)}`,
                    entry.loc?.span,
                    sourceId,
                    [{ ...previous, label: 'the first use is here' }],
                ),
            );
            continue;
        }
        symbols.set(entry.symbol, entry.loc);
    }
    for (const entry of exports) {
        const previous = symbols.get(entry.symbol);
        if (previous) {
            diagnostics.push(
                diagnostic(
                    'binding/duplicate-symbol',
                    `Duplicate foreign symbol ${JSON.stringify(entry.symbol)}`,
                    entry.loc?.span,
                    sourceId,
                    [{ ...previous, label: 'the first use is here' }],
                ),
            );
            continue;
        }
        symbols.set(entry.symbol, entry.loc);
    }

    if (diagnostics.length) return invalid(...diagnostics);
    return valid({
        schemaVersion: BINDING_SCHEMA_VERSION,
        abiVersion: abiVersion!,
        hosted,
        exports,
    });
}

export type ExpectedBindings = {
    operations: readonly string[];
    exports: readonly string[];
    abiVersion: number;
    backend: BindingBackend;
};

/** Check the file against the selected operations/wrappers and the backend symbol rules. */
export function validateBindingFile(
    file: BindingFileV1,
    expected: ExpectedBindings,
): Validation<ResolvedBindings> {
    const diagnostics: BoundaryDiagnostic[] = [];
    if (file.schemaVersion !== BINDING_SCHEMA_VERSION)
        diagnostics.push(
            diagnostic(
                'binding/unsupported-schema',
                `Unsupported binding schema version ${String(file.schemaVersion)}`,
                undefined,
            ),
        );
    if (file.abiVersion !== expected.abiVersion)
        diagnostics.push(
            diagnostic(
                'binding/unsupported-abi',
                `Binding ABI version ${String(file.abiVersion)} does not match the selected ABI ${expected.abiVersion}`,
                undefined,
                undefined,
                [],
                ['Do not equate the binding version with the target key'],
            ),
        );

    const expectedOperations = new Set(expected.operations);
    const expectedExports = new Set(expected.exports);
    const seenHosted = new Set<string>();
    const seenExports = new Set<string>();
    const symbols = new Map<string, BindingLocation | undefined>();
    const hosted: ResolvedBinding[] = [];
    const exports: ResolvedBinding[] = [];

    for (const entry of file.hosted) {
        const loc = entry.loc;
        if (seenHosted.has(entry.operation))
            diagnostics.push(
                diagnostic(
                    'binding/duplicate-identity',
                    `Duplicate hosted operation ${JSON.stringify(entry.operation)}`,
                    loc?.span,
                    loc?.sourceId,
                ),
            );
        seenHosted.add(entry.operation);
        if (!expectedOperations.has(entry.operation))
            diagnostics.push(
                diagnostic(
                    'binding/unknown-identity',
                    `Hosted operation ${JSON.stringify(entry.operation)} is not in the complete operation table`,
                    loc?.span,
                    loc?.sourceId,
                ),
            );
        const problem = symbolProblem(entry.symbol, expected.backend);
        if (problem)
            diagnostics.push(
                diagnostic(
                    problem === 'reserved' ? 'binding/reserved-symbol' : 'binding/invalid-symbol',
                    problem === 'reserved'
                        ? `${backendLabel(expected.backend)} foreign symbol ${JSON.stringify(entry.symbol)} uses a reserved or generated name`
                        : `${backendLabel(expected.backend)} foreign symbol ${JSON.stringify(entry.symbol)} has invalid syntax`,
                    loc?.span,
                    loc?.sourceId,
                ),
            );
        const previous = symbols.get(entry.symbol);
        if (previous)
            diagnostics.push(
                diagnostic(
                    'binding/duplicate-symbol',
                    `Duplicate foreign symbol ${JSON.stringify(entry.symbol)}`,
                    loc?.span,
                    loc?.sourceId,
                    [{ ...previous, label: 'the first use is here' }],
                ),
            );
        else symbols.set(entry.symbol, loc);
        hosted.push({ identity: entry.operation, symbol: entry.symbol, ...(loc ? { loc } : {}) });
    }

    for (const entry of file.exports) {
        const loc = entry.loc;
        if (seenExports.has(entry.definition))
            diagnostics.push(
                diagnostic(
                    'binding/duplicate-identity',
                    `Duplicate exported definition ${JSON.stringify(entry.definition)}`,
                    loc?.span,
                    loc?.sourceId,
                ),
            );
        seenExports.add(entry.definition);
        if (!expectedExports.has(entry.definition))
            diagnostics.push(
                diagnostic(
                    'binding/unknown-identity',
                    `Exported definition ${JSON.stringify(entry.definition)} is not a selected wrapper`,
                    loc?.span,
                    loc?.sourceId,
                ),
            );
        const problem = symbolProblem(entry.symbol, expected.backend);
        if (problem)
            diagnostics.push(
                diagnostic(
                    problem === 'reserved' ? 'binding/reserved-symbol' : 'binding/invalid-symbol',
                    problem === 'reserved'
                        ? `${backendLabel(expected.backend)} foreign symbol ${JSON.stringify(entry.symbol)} uses a reserved or generated name`
                        : `${backendLabel(expected.backend)} foreign symbol ${JSON.stringify(entry.symbol)} has invalid syntax`,
                    loc?.span,
                    loc?.sourceId,
                ),
            );
        const previous = symbols.get(entry.symbol);
        if (previous)
            diagnostics.push(
                diagnostic(
                    'binding/duplicate-symbol',
                    `Duplicate foreign symbol ${JSON.stringify(entry.symbol)}`,
                    loc?.span,
                    loc?.sourceId,
                    [{ ...previous, label: 'the first use is here' }],
                ),
            );
        else symbols.set(entry.symbol, loc);
        exports.push({ identity: entry.definition, symbol: entry.symbol, ...(loc ? { loc } : {}) });
    }

    for (const operation of expected.operations)
        if (!seenHosted.has(operation))
            diagnostics.push(
                diagnostic(
                    'binding/missing-binding',
                    `Hosted operation ${JSON.stringify(operation)} has no binding entry, even if the program never calls it`,
                    undefined,
                ),
            );
    for (const definition of expected.exports)
        if (!seenExports.has(definition))
            diagnostics.push(
                diagnostic(
                    'binding/missing-binding',
                    `Selected wrapper ${JSON.stringify(definition)} has no export binding entry`,
                    undefined,
                ),
            );

    if (diagnostics.length) return invalid(...diagnostics);
    return valid({
        schemaVersion: BINDING_SCHEMA_VERSION,
        abiVersion: file.abiVersion,
        hosted,
        exports,
    });
}

/** Accept text, a raw value, or an already-parsed file, then validate it against expectations. */
export function resolveBindings(
    input: BindingFileInput | undefined,
    expected: ExpectedBindings,
): Validation<ResolvedBindings> {
    if (!input)
        return validateBindingFile(
            {
                schemaVersion: BINDING_SCHEMA_VERSION,
                abiVersion: expected.abiVersion,
                hosted: [],
                exports: [],
            },
            expected,
        );
    if (input.kind === 'parsed') return validateBindingFile(input.file, expected);
    const text = input.kind === 'text' ? input.text : JSON.stringify(input.value, undefined, 0);
    const source = input.source;
    const parsed = parseBindingFile(text, source ? { id: source.id } : undefined);
    if (!parsed.ok) return parsed;
    return validateBindingFile(parsed.value, expected);
}
