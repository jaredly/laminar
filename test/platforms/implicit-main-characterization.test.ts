// End-to-end checker coverage for linking, probing, and rejecting conflicts with implicit main.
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
import type { Diagnostic } from '@/src/diagnostics.ts';
import { CompileError } from '@/src/frontend.ts';
import { prepareProject } from '@/src/platform-project.ts';
import { tsTarget } from '@/src/backend/target.ts';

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

/** The check result: the thrown `CompileError`, or undefined when it passes. */
function check(
    app: string,
    files?: Record<string, string>,
    typeErrors: 'strict' | 'defer' = 'strict',
): CompileError | undefined {
    try {
        prepareProject({ ...workspace(app, files).request(), typeErrors });
    } catch (error) {
        if (error instanceof CompileError) return error;
        throw error;
    }
    return undefined;
}

const HEADER = 'app { pf: platform "../pf" }\n';
const CONSOLE = HEADER + 'import pf.Console\n\n';
const implicitMainNote = "`main` is implicit: it is made from this file's top-level expressions";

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
        expect(diagnostic!.related).toContainEqual({
            sourceId: diagnostic!.primary?.sourceId,
            span: diagnostic!.primary!.span,
            label: implicitMainNote,
        });
    });

    it('rejects a throw beyond the main contract in strict mode, but accepts it in defer', () => {
        const app = CONSOLE + `Console.print("hi")\nthrow Boom\n`;
        const failure = check(app);
        expect(failure).toBeInstanceOf(CompileError);
        expect(failure!.diagnostics.map((d) => d.code)).toEqual(['uncaught-error']);
        expect(failure!.diagnostics[0]!.message).toBe('Nothing catches Boom, thrown from `main`');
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
        expect(diagnostic.related.map((r) => r.label)).not.toContain(implicitMainNote);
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

describe('demo-io application with explicit main and dead top-level expressions', () => {
    it('rejects throwing and non-throwing expressions in both strict and defer mode', () => {
        for (const typeErrors of ['strict', 'defer'] as const) {
            for (const first of ['Console.print("extra")', '42']) {
                const app = CONSOLE + `fn main() { Console.print("hi") }\n\n${first}\n99\n`;
                const failure = check(app, undefined, typeErrors);
                expect(failure).toBeInstanceOf(CompileError);
                expect(failure!.diagnostics.map((d) => d.code)).toEqual([
                    'platform/unreachable-top-level-expression',
                ]);
                const diagnostic = failure!.diagnostics[0]!;
                expect(diagnostic.stage).toBe('usage');
                expect(diagnostic.message).toBe(
                    'Top-level expressions in this application never run; `main` is defined at line 5',
                );
                expect(diagnostic.primary?.sourceId).toEndWith('/app/main.lm');
                const source = failure!.sources!.get(diagnostic.primary!.sourceId!);
                expect(diagnostic.primary?.span.start).toBe(source.text.indexOf(first));
                expect(diagnostic.related).toEqual([]);
            }
        }
    });

    it('also treats a main declaration without a body as explicit', () => {
        for (const typeErrors of ['strict', 'defer'] as const) {
            const failure = check(HEADER + '42\nmain :: () => ()\n', undefined, typeErrors);
            expect(failure).toBeInstanceOf(CompileError);
            expect(failure!.diagnostics.map((d) => d.code)).toEqual([
                'platform/unreachable-top-level-expression',
            ]);
            expect(markedText(failure!, failure!.diagnostics[0]!)).toBe('4');
        }
    });
});

// Phase 1 of docs/plans/retire-implicit-main.md (decision 2). The entry discards the values of its
// top-level expressions. Expected to fail until phase 2; the mirror of the 'reports the user's final
// expression type' pin above, which phase 2 deletes.
describe('demo-io application whose final expression is a value (retire-implicit-main decision 2)', () => {
    it.failing(
        'runs a script ending in a value on a unit-main contract and discards the value',
        () => {
            expect(check(CONSOLE + 'Console.print("hi")\n1 + 2\n')).toBeUndefined();
        },
    );
});
