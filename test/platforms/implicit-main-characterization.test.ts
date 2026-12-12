// End-to-end checker coverage for linking and probing an implicit main. The two original
// characterization cases with an explicit main retain their behavior until Phase 4.
import { afterAll, describe, expect, it } from 'bun:test';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Diagnostic } from '../../src/diagnostics.ts';
import { CompileError } from '../../src/frontend.ts';
import { prepareProject } from '../../src/platform-project.ts';
import { tsTarget } from '../../src/backend/target.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const examples = join(import.meta.dir, '../../examples/platforms');

function workspace(app: string, files: Record<string, string> = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-implicit-main-')));
    roots.push(root);
    cpSync(join(examples, 'demo-io'), join(root, 'pf'), { recursive: true });
    mkdirSync(join(root, 'app'), { recursive: true });
    const file = join(root, 'app', 'main.lm');
    writeFileSync(file, app);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    return {
        request: () => ({
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target: 'ts',
            typeErrors: 'strict' as const,
            resolveTarget: () => tsTarget('test'),
        }),
    };
}

/** The source text a diagnostic marks, for a check that links the application into one file. */
function markedText(error: CompileError, diagnostic: Diagnostic): string | undefined {
    const primary = diagnostic.primary;
    const source =
        primary?.sourceId === undefined ? undefined : error.sources?.get(primary.sourceId);
    return primary && source ? source.text.slice(primary.span.start, primary.span.end) : undefined;
}

/** The strict-mode check result: the thrown `CompileError`, or undefined when it passes. */
function check(app: string, files?: Record<string, string>): CompileError | undefined {
    try {
        prepareProject(workspace(app, files).request());
    } catch (error) {
        if (error instanceof CompileError) return error;
        throw error;
    }
    return undefined;
}

const HEADER = 'app { pf: platform "../pf" }\n';
const CONSOLE = HEADER + 'import pf.Console\n\n';

describe('demo-io application with top-level expressions and no main', () => {
    it('checks the expressions as main, including references to later definitions', () => {
        const app = CONSOLE + `1 + 2\nConsole.print(message())\nfn message() { "hi" }\n`;
        const project = prepareProject(workspace(app).request());
        expect(project.validate().ok).toBe(true);
    });

    it('reports the user’s final expression type, not the link trailer’s unit type', () => {
        const app = CONSOLE + `Console.print("hi")\n1 + 2`;
        const failure = check(app);
        expect(failure).toBeInstanceOf(CompileError);
        expect(failure!.diagnostics.map((d) => d.code)).toEqual(['type-mismatch']);
        const [diagnostic] = failure!.diagnostics;
        expect(diagnostic!.primary?.label).toBe('required main interface');
        expect(markedText(failure!, diagnostic!)).toBe('C');
    });

    it('rejects a throw beyond the main contract in strict mode, but accepts it in defer', () => {
        const app = CONSOLE + `Console.print("hi")\nthrow Boom\n`;
        const failure = check(app);
        expect(failure).toBeInstanceOf(CompileError);
        expect(failure!.diagnostics.map((d) => d.code)).toEqual(['throws-mismatch']);
        expect(failure!.diagnostics[0]!.primary?.label).toBe('required main interface');
        const reported: CompileError[] = [];
        const project = prepareProject({
            ...workspace(app).request(),
            typeErrors: 'defer',
            onTypeErrors: (error) => reported.push(error),
        });
        expect(reported).toEqual([]);
        expect(project.validate().ok).toBe(true);
    });

    it('keeps a body error at the offending expression in the application source', () => {
        const app = CONSOLE + `Console.print("hi")\nmissingMessage()\n`;
        const failure = check(app);
        expect(failure).toBeInstanceOf(CompileError);
        const diagnostic = failure!.diagnostics.find((d) => d.code === 'unbound-name')!;
        expect(diagnostic.primary?.sourceId).toEndWith('/app/main.lm');
        expect(diagnostic.primary?.label).toBeUndefined();
        expect(markedText(failure!, diagnostic)).toBe('missingMessage');
    });

    it('does not wrap top-level expressions in an imported type module', () => {
        const failure = check(HEADER + 'import Helper\n()\n', {
            'app/Helper.lm': 'type Helper := {}\n()\n',
        });
        expect(failure).toBeInstanceOf(CompileError);
        expect(failure!.diagnostics.map((d) => d.code)).toEqual(['module-expression']);
        expect(failure!.diagnostics[0]!.primary?.sourceId).toEndWith('/app/Helper.lm');
    });

    it('does not synthesize main from the link trailer alone', () => {
        // The stub does not reference main, so it is the requirement check that rejects it.
        const failure = check(HEADER + 'fn helper() { () }\n', {
            'pf/entry.lm': 'fn platformRun() { 0 }\n()\n',
        });
        expect(failure).toBeInstanceOf(CompileError);
        expect(failure!.diagnostics.map((d) => d.code)).toEqual(['platform/missing-requirement']);
    });
});

describe('demo-io application with a main plus a dead top-level expression', () => {
    it('a throwing expression is reported as uncaught-error and never runs', () => {
        const app = `app { pf: platform "../pf" }
import pf.Console

fn main() {
    Console.print("hi")
}

Console.print("extra")
`;
        const failure = check(app);
        expect(failure).toBeInstanceOf(CompileError);
        expect(failure!.diagnostics.map((d) => d.code)).toEqual(['uncaught-error']);
        expect(markedText(failure!, failure!.diagnostics[0]!)).toBe('Console');
    });

    it('a non-throwing expression passes the check silently (dead code today)', () => {
        const app = `app { pf: platform "../pf" }
import pf.Console

fn main() {
    Console.print("hi")
}

1 + 2
`;
        expect(check(app)).toBeUndefined();
    });
});
