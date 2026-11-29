// The platform-neutral front end: this module and its imports must run in a browser.
import { LexError, readLines } from '../parser-generator/lexer.ts';
import {
    excerpt,
    locate,
    renderDiagnostic,
    shortForm,
    spanAt,
    type CompileStage,
    type Diagnostic,
    type SourceLocation,
} from './diagnostics.ts';
import { syntaxDiagnostic } from './frontend/syntax-errors.ts';
import { Failed, signatureOnly } from './frontend/recovery.ts';
import { helpFor } from './frontend/help.ts';
import { grammar } from './frontend/laminar-parser.ts';
import type { Decl, Linear, RejectsItem, TopItem } from './frontend/ast.ts';
import { Checker } from './frontend/check.ts';
import { lowerTypedProgram } from './typed-ir/lower-typed.ts';
import type { Elaboration } from './frontend/elaborated.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
import { BackendDiagnostic } from './backend/target.ts';
import { TypeDiagnostic } from './frontend/types.ts';
import { declaredMode, modes, policyFor, type Mode, type Policy } from './frontend/mode.ts';

export type { CompileStage, Diagnostic, SourceLocation } from './diagnostics.ts';

/** The most errors one run reports. */
const mostErrors = 20;

/** Every compiler failure, with its stage, stable code and (when known) source position. */
export class CompileError extends Error {
    /** Everything that is wrong, in the order of the source. The first is this error. */
    readonly diagnostics: readonly Diagnostic[];
    /** The source they are about, when there is one to show. */
    readonly source?: string;
    /** How many more were found than are kept. */
    readonly omitted: number;
    constructor(
        readonly stage: CompileStage,
        readonly code: string,
        message: string,
        readonly location?: SourceLocation,
        detail: { diagnostics?: readonly Diagnostic[]; source?: string; omitted?: number } = {},
    ) {
        super(message);
        this.name = 'CompileError';
        this.diagnostics = detail.diagnostics ?? [{ stage, code, message, related: [], help: [] }];
        this.source = detail.source;
        this.omitted = detail.omitted ?? 0;
    }
    /** The error for `diagnostics`, which are about `source` and in its order. */
    static of(source: string, found: readonly Diagnostic[]): CompileError {
        const diagnostics = found.slice(0, mostErrors),
            first = diagnostics[0]!;
        return new CompileError(
            first.stage,
            first.code,
            first.message,
            first.primary && locate(source, first.primary.span.start),
            { diagnostics, source, omitted: found.length - diagnostics.length },
        );
    }
    /**
     * `file:line:column: stage error [code]: message`, as compilers conventionally report,
     * with a line for each error.
     */
    format(file = '<source>'): string {
        if (this.diagnostics.length < 2 || this.source === undefined)
            return shortForm(this, file, this.location);
        const lines = this.diagnostics.map((d) =>
            shortForm(d, file, d.primary && locate(this.source!, d.primary.span.start)),
        );
        return [...lines, ...this.more()].join('\n');
    }
    private more(): string[] {
        const { omitted } = this;
        return omitted ? [`...and ${omitted} more error${omitted === 1 ? '' : 's'}`] : [];
    }
    /** The message with the source it is about, for a person to read. */
    render(file = '<source>', options: { color?: boolean } = {}): string {
        if (this.source === undefined) return this.format(file);
        const shown = this.diagnostics.map((d) =>
            renderDiagnostic(d, this.source!, { file, ...options }),
        );
        return [...shown, ...this.more()].join('\n\n');
    }
}

/** A fault in the compiler, met while checking the item at `loc`. */
function internalDiagnostic(source: string, loc: number, error: unknown): Diagnostic {
    const { message, stack } = error as Error;
    const environment = (globalThis as { process?: { env?: Record<string, string> } }).process?.env;
    const span = spanAt(source, loc);
    return {
        stage: 'type',
        code: 'internal',
        message: `the compiler failed while checking this item. This is a bug in the compiler: ${message}`,
        ...(span ? { primary: { span } } : {}),
        related: [],
        help: [
            environment?.LAMINAR_DEBUG && stack
                ? stack
                : 'set `LAMINAR_DEBUG=1` to see where the compiler failed',
        ],
    };
}

/** What the checker found wrong, as it is reported. */
export function typeDiagnostic(source: string, error: TypeDiagnostic): Diagnostic {
    const span = spanAt(source, error.loc, error.end);
    // An item is better pointed at by what it is called than by its keyword alone.
    const named = /(fn|type|test)(\s+linear)?\s+("[^"\n]*"|\w+)/y;
    named.lastIndex = span?.start ?? source.length;
    const item = span && /^(fn|type|test)$/.test(source.slice(span.start, span.end));
    const found = item ? named.exec(source) : null;
    if (span && found) span.end = span.start + found[0].length;
    return {
        stage: 'type',
        code: error.code,
        message: error.message,
        ...(span ? { primary: { span, ...(error.label ? { label: error.label } : {}) } } : {}),
        related: error.related.flatMap(({ loc, end, label }) => {
            const at = spanAt(source, loc, end);
            return at ? [{ span: at, label }] : [];
        }),
        help: error.help.length ? error.help : helpFor(error.code),
    };
}

/**
 * The mode a program is compiled in: the `// laminar: <mode>` pragma, else the requested mode,
 * else `pure`. A pragma that disagrees with the requested mode is an error, because the two
 * languages are never mixed.
 */
export function resolvePolicy(source: string, requested?: Mode): Policy {
    const declared = declaredMode(source);
    if (declared && typeof declared === 'object')
        throw new CompileError(
            'usage',
            'unknown-mode',
            `Unknown mode "${declared.invalid}"; expected ${modes.join(' or ')}`,
        );
    if (declared && requested && declared !== requested)
        throw new CompileError(
            'usage',
            'mode-mismatch',
            `The file declares ${declared} mode but ${requested} mode was requested`,
        );
    return policyFor(declared ?? requested ?? 'pure');
}

/** A test that checked, with the program that runs it alone. */
export type CheckedTest = {
    name: string;
    location: SourceLocation;
    /** The definitions above the test, then its body as the entry. */
    program: TypedProgram;
};

/** Why a test or a `rejects` block failed. */
export type TestFailure = {
    code: string;
    message: string;
    /** Where it failed, when that is known. */
    location?: SourceLocation;
    /** The lines of source it is about, marked. */
    excerpt?: string[];
};
/** A `rejects` block, which is settled by checking it. */
export type CheckedRejection = {
    name: string;
    location: SourceLocation;
    failure?: TestFailure;
};

/**
 * Parse and type check a source file, producing verified typed IR. Tests are left out, and so
 * are `rejects` blocks, which are parsed but not checked.
 */
export function checkSource(source: string, options: { mode?: Mode } = {}): TypedProgram {
    const { elaborations, imports } = analyze(source, options);
    try {
        return lowerTypedProgram(elaborations, imports);
    } catch (error) {
        throw backendError(error, source);
    }
}

/**
 * Check a source file, build one program for each of its tests, and settle each of its
 * `rejects` blocks. The results are in the order of the file.
 */
export function checkTests(
    source: string,
    options: { mode?: Mode } = {},
): (CheckedTest | CheckedRejection)[] {
    const { tests } = analyze(source, options);
    return tests.map((test) => {
        if ('rejects' in test) return settleRejection(source, test.rejects, test.checker);
        const { name, location, elaborations, imports } = test;
        try {
            return { name, location, program: lowerTypedProgram(elaborations, imports) };
        } catch (error) {
            throw backendError(error, source);
        }
    });
}

/** Check a block's items on the copy of the checker made where the block is. */
function settleRejection(source: string, block: RejectsItem, checker: Checker): CheckedRejection {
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
    // A signature is one item with the function after it.
    let last = block.items.length - 1;
    while (last > 0 && block.items[last - 1]!.type === 'decl') last--;
    let declaration: Decl | undefined;
    for (const [index, item] of block.items.entries()) {
        try {
            if (
                declaration &&
                (item.type === 'decl' || item.type === 'type-alias' || item.type === 'union')
            )
                throw orphaned(declaration);
            if (item.type === 'decl') {
                declaration = item;
                if (index === block.items.length - 1) throw orphaned(declaration);
                continue;
            }
            checkItem(checker, item, declaration);
            declaration = undefined;
        } catch (error) {
            // Anything else is a fault in the compiler, which no block expects.
            if (!(error instanceof TypeDiagnostic))
                return fail('internal', (error as Error).message);
            const at = error.loc < 0 ? location : locate(source, error.loc),
                diagnostic = typeDiagnostic(source, error),
                found = `${error.code}: ${error.message}`;
            if (index < last)
                return fail(
                    'early-rejection',
                    `Only the last item may be refused, but an earlier one was\n${found}`,
                    at,
                    diagnostic,
                );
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
        }
    }
    return fail('accepted', `Every item was accepted; expected the last to be ${block.code}`);
}

const orphaned = (declaration: Decl) =>
    new TypeDiagnostic('orphan-declaration', declaration.loc, 'Declaration has no implementation');

/** Check one item of a program, and make what it declares visible to the items after it. */
function checkItem(
    checker: Checker,
    item: Exclude<TopItem, { type: 'decl' | 'test' | 'rejects' }>,
    declaration: Decl | undefined,
): Elaboration | undefined {
    if (item.type === 'type-alias' || item.type === 'union') {
        checker.addType(item);
        return undefined;
    }
    const checked = checker.check(item, declaration);
    if (item.type === 'fn' && item.name) checker.publish(checked);
    return checked.elaboration;
}

function analyze(source: string, options: { mode?: Mode }) {
    const policy = resolvePolicy(source, options.mode);
    let nodes;
    try {
        nodes = readLines(source).nodes;
    } catch (error) {
        if (!(error instanceof LexError))
            throw new CompileError('parse', 'internal', (error as Error).message);
        throw CompileError.of(source, [
            {
                stage: 'parse',
                code: 'lex',
                message: error.message,
                primary: {
                    span: { start: error.loc, end: error.end },
                    ...(error.label ? { label: error.label } : {}),
                },
                related: error.related.map(({ loc, end, label }) => ({
                    span: { start: loc, end },
                    label,
                })),
                help: [],
            },
        ]);
    }
    const checker = new Checker(undefined, undefined, undefined, policy),
        elaborations: Elaboration[] = [],
        definitions: Elaboration[] = [];
    const tests: (
        | (Omit<CheckedTest, 'program'> & {
              elaborations: Elaboration[];
              imports: Checker['imports'];
          })
        | { rejects: RejectsItem; checker: Checker }
    )[] = [];
    const names = new Map<string, number>();
    // A mistake in one item is no reason to say nothing about the others.
    const problems: Diagnostic[] = [],
        failed = new Failed();
    /** Go on without what `item` defines, though not without its signature if that holds. */
    const abandon = (item: TopItem, signature: Decl | undefined) => {
        if (
            item.type === 'fn' &&
            item.name !== undefined &&
            signature?.name.text === item.name &&
            !failed.usedBy({ ...item, body: unitBody(item.loc) }, signature)
        )
            try {
                checkItem(checker, signatureOnly(item) as typeof item, signature);
                return;
            } catch (error) {
                if (!(error instanceof TypeDiagnostic)) throw error;
            }
        failed.add(item);
    };
    let declaration: Decl | undefined;
    for (const node of nodes) {
        const parsed = grammar.parse<TopItem>('TopItem', node);
        if (parsed.type === 'failure') {
            problems.push(syntaxDiagnostic(node));
            failed.addUnparsed(node);
            // A signature before this was for it.
            if (declaration) failed.add(declaration);
            declaration = undefined;
            continue;
        }
        const item = parsed.value;
        if (item.type === 'decl') {
            declaration = item;
            continue;
        }
        if (item.type === 'rejects') {
            tests.push({ rejects: item, checker: checker.fork(`unit/rejects/${item.loc}`) });
            continue;
        }
        // A type leaves a signature waiting for its function.
        const isType = item.type === 'type-alias' || item.type === 'union';
        const signature = isType ? undefined : declaration;
        if (failed.usedBy(item, signature)) {
            abandon(item, signature);
            if (!isType) declaration = undefined;
            continue;
        }
        try {
            if (item.type === 'test') {
                if (declaration)
                    throw new TypeDiagnostic(
                        'orphan-declaration',
                        declaration.loc,
                        'Declaration has no implementation',
                    );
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
                const { checked, imports } = checker.checkTest(item);
                tests.push({
                    name: item.name,
                    location: locate(source, item.loc),
                    elaborations: [...definitions, checked.elaboration],
                    imports,
                });
                continue;
            }
            const elaboration = checkItem(checker, item, declaration);
            if (!elaboration) continue;
            elaborations.push(elaboration);
            if (item.type === 'fn' && item.name) definitions.push(elaboration);
        } catch (error) {
            problems.push(
                error instanceof TypeDiagnostic
                    ? typeDiagnostic(source, error)
                    : internalDiagnostic(source, node.loc, error),
            );
            abandon(item, signature);
        }
        if (!isType) declaration = undefined;
    }
    if (problems.length) {
        // Some are found only after a later item has been read.
        const at = (d: Diagnostic) => d.primary?.span.start ?? 0;
        throw CompileError.of(
            source,
            problems.sort((a, b) => at(a) - at(b)),
        );
    }
    return { elaborations, tests, imports: checker.imports };
}

const unitBody = (loc: number): Linear => ({ type: 'tuple', items: [], loc });

/** Map a backend diagnostic to its source position through the typed IR origin table. */
export function backendError(error: unknown, source: string, program?: TypedProgram): CompileError {
    if (error instanceof CompileError) return error;
    if (!(error instanceof BackendDiagnostic))
        return new CompileError('backend', 'internal', (error as Error).message);
    const loc = error.node
        ? program?.units.flatMap((u) => u.origins).find((o) => o.id === error.node)?.loc
        : undefined;
    const span = loc === undefined ? undefined : spanAt(source, loc);
    return CompileError.of(source, [
        {
            stage: 'backend',
            code: error.code,
            message: error.message,
            ...(span ? { primary: { span } } : {}),
            related: [],
            help: [],
        },
    ]);
}
