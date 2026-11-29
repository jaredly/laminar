// The platform-neutral front end: this module and its imports must run in a browser.
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from './frontend/laminar-parser.ts';
import type { Decl, RejectsItem, TopItem } from './frontend/ast.ts';
import { Checker } from './frontend/check.ts';
import { lowerTypedProgram } from './typed-ir/lower-typed.ts';
import type { Elaboration } from './frontend/elaborated.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
import { BackendDiagnostic } from './backend/target.ts';
import { TypeDiagnostic } from './frontend/types.ts';
import { declaredMode, modes, policyFor, type Mode, type Policy } from './frontend/mode.ts';

export type CompileStage = 'usage' | 'parse' | 'type' | 'backend' | 'build';
export type SourceLocation = { line: number; column: number };

/** Every compiler failure, with its stage, stable code and (when known) source position. */
export class CompileError extends Error {
    constructor(
        readonly stage: CompileStage,
        readonly code: string,
        message: string,
        readonly location?: SourceLocation,
    ) {
        super(message);
        this.name = 'CompileError';
    }
    /** `file:line:column: stage error [code]: message`, as compilers conventionally report. */
    format(file = '<source>'): string {
        const where = this.location
            ? `${file}:${this.location.line}:${this.location.column}`
            : file;
        return `${where}: ${this.stage} error [${this.code}]: ${this.message}`;
    }
}

/** 1-based line and column of a source offset. */
function locate(source: string, offset: number): SourceLocation {
    const before = source.slice(0, Math.max(0, offset)).split('\n');
    return { line: before.length, column: before.at(-1)!.length + 1 };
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
    const fail = (code: string, message: string, at = location): CheckedRejection => ({
        name,
        location,
        failure: { code, message, location: at },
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
            const at = locate(source, error.loc),
                found = `${error.code}: ${error.message}`;
            if (index < last)
                return fail(
                    'early-rejection',
                    `Only the last item may be refused, but an earlier one was\n${found}`,
                    at,
                );
            if (error.code !== block.code)
                return fail(
                    'wrong-code',
                    `Expected ${block.code}, but the checker said\n${found}`,
                    at,
                );
            if (block.message !== undefined && !error.message.includes(block.message))
                return fail(
                    'wrong-message',
                    `Expected a message with "${block.message}", but the checker said\n${found}`,
                    at,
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
        throw new CompileError('parse', 'lex', (error as Error).message);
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
    const names = new Set<string>();
    let declaration: Decl | undefined;
    for (const node of nodes) {
        const parsed = grammar.parse<TopItem>('TopItem', node);
        if (parsed.type === 'failure')
            throw new CompileError(
                'parse',
                'syntax',
                'Unrecognized top-level item',
                locate(source, node.loc),
            );
        const item = parsed.value;
        if (item.type === 'decl') {
            declaration = item;
            continue;
        }
        if (item.type === 'rejects') {
            tests.push({ rejects: item, checker: checker.fork(`unit/rejects/${item.loc}`) });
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
                if (names.has(item.name))
                    throw new TypeDiagnostic(
                        'duplicate-test',
                        item.loc,
                        `There is already a test named "${item.name}"`,
                    );
                names.add(item.name);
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
            // A type leaves a signature waiting for its function.
            if (!elaboration) continue;
            elaborations.push(elaboration);
            if (item.type === 'fn' && item.name) definitions.push(elaboration);
        } catch (error) {
            if (error instanceof TypeDiagnostic)
                throw new CompileError(
                    'type',
                    error.code,
                    error.message,
                    locate(source, error.loc),
                );
            throw new CompileError(
                'type',
                'internal',
                (error as Error).message,
                locate(source, node.loc),
            );
        }
        declaration = undefined;
    }
    return { elaborations, tests, imports: checker.imports };
}

/** Map a backend diagnostic to its source position through the typed IR origin table. */
export function backendError(error: unknown, source: string, program?: TypedProgram): CompileError {
    if (error instanceof CompileError) return error;
    if (!(error instanceof BackendDiagnostic))
        return new CompileError('backend', 'internal', (error as Error).message);
    const loc = error.node
        ? program?.units.flatMap((u) => u.origins).find((o) => o.id === error.node)?.loc
        : undefined;
    return new CompileError(
        'backend',
        error.code,
        error.message,
        loc === undefined ? undefined : locate(source, loc),
    );
}
