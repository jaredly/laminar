// Phases 4 and 5 of docs/plans/allow-toplevel-errors.md: in defer mode the checker accepts a
// platform `main` that throws beyond its contract when every case both rows list has the same
// payload, and lowering wraps it so the shared cases still travel the typed channel while the
// extras escape uncaught. Strict mode keeps rejecting the call.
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
import { prepareProject, runProject } from '../../src/platform-project.ts';
import { tsTarget, type TargetConfig } from '../../src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const examples = join(import.meta.dir, '../../examples/platforms');
const hasC = backendAvailable('native');
const hasGo = backendAvailable('go');

/** `main` throws `Boom` beyond the contract's `Console.OutputError` row. */
const APP = `app { pf: platform "../pf" }

fn main() {
    Console.line("hi")
    throw Boom
}
`;

/** The source text a diagnostic marks, for a check that links the application into one file. */
function markedText(error: CompileError, diagnostic: Diagnostic): string | undefined {
    const primary = diagnostic.primary;
    const source = primary && error.sources?.get(primary.sourceId);
    return primary && source ? source.text.slice(primary.span.start, primary.span.end) : undefined;
}

function workspace(app = APP) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-toplevel-')));
    roots.push(root);
    cpSync(join(examples, 'async-cli'), join(root, 'pf'), { recursive: true });
    mkdirSync(join(root, 'app'), { recursive: true });
    const file = join(root, 'app', 'main.lm');
    writeFileSync(file, app);
    return {
        request: (
            typeErrors: 'strict' | 'defer',
            onTypeErrors?: (error: CompileError) => void,
        ) => ({
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target: 'ts',
            typeErrors,
            resolveTarget: () => tsTarget('test'),
            onTypeErrors,
        }),
    };
}

describe('async-cli main that throws beyond the contract', () => {
    it('defer prepares after lowering the extra throw, with no diagnostics', () => {
        const reported: CompileError[] = [];
        const project = prepareProject(
            workspace().request('defer', (error) => reported.push(error)),
        );
        expect(reported.flatMap((error) => error.diagnostics).map((d) => d.code)).toEqual([]);
        expect(project.profile).toBe('ts-node');
    });

    it('strict still reports throws-mismatch at Driver.run(main)', () => {
        let failure: CompileError | undefined;
        try {
            prepareProject(workspace().request('strict'));
        } catch (error) {
            if (error instanceof CompileError) failure = error;
        }
        expect(failure).toBeInstanceOf(CompileError);
        expect(failure!.diagnostics.map((d) => d.code)).toEqual(['throws-mismatch']);
        const [diagnostic] = failure!.diagnostics;
        expect(markedText(failure!, diagnostic!)).toBe('Driver.run(main)');
        expect(diagnostic!.message).toBe(
            'These functions throw different errors: [OutputFailed] and [Boom, OutputFailed, ...a]',
        );
    });
});

// Phase 5: the lowered adapter still sends `OutputFailed` through `Driver.run`'s typed catch, so
// the platform's exit convention applies, while `Boom` is beyond the contract and escapes.
describe('async-cli extra main errors run in defer', () => {
    const app = (body: string) => `app { pf: platform "../pf" }\nfn main() {\n${body}\n}\n`;
    const run = (body: string) => {
        const project = prepareProject(workspace(app(body)).request('defer'));
        return runProject(project, { cache: { mode: 'disabled' } });
    };

    it('a normal return is unchanged', () => {
        const result = run('Console.line("hi")');
        expect(result.stdout).toBe('hi\n');
        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
    });

    it('the contract error is still handled by the platform (74)', () => {
        const result = run('Console.line("before")\n    throw OutputFailed');
        expect(result.stdout).toBe('before\n');
        expect(result.status).toBe(74);
    });

    it('an extra error escapes with the host fatal exit and names the case (70)', () => {
        const result = run('Console.line("before")\n    throw Boom');
        expect(result.stdout).toBe('before\n');
        expect(result.stderr).toMatch(/Boom/);
        expect(result.status).toBe(70);
    });
});

/**
 * Phase 6: the same coerced adapter lowered for the compiled profiles. The wrapper is ordinary
 * IR, so its shared-case arms rethrow through `Driver.run`'s typed catch while the `others` arm
 * reaches the Phase 3 fatal path.
 *
 * Exit convention per profile: the TypeScript host driver catches the uncaught value and exits
 * 70 (its host fatal convention); compiled adapters have no host catch, so C `exit(1)` and Go
 * `os.Exit(1)` abort directly at the escape point. Both name the case.
 */
describe('portable-cli main that throws beyond the contract (native, Go, TS)', () => {
    /** `main` throws `Boom` beyond `Console.OutputError` after one successful line. */
    const EXTRA = `app { pf: platform "../pf" }
import pf.Console
fn main() {
    Console.line("before")
    throw Boom
}
`;
    const NORMAL = `app { pf: platform "../pf" }
import pf.Console
fn main() {
    Console.line("before")
}
`;
    const cases = [
        ...(hasC ? [['native', 'c-native', () => cNativeTarget] as const] : []),
        ...(hasGo ? [['go', 'go-native', () => goNativeTarget] as const] : []),
        ['ts', 'ts-node', () => tsTarget('test')] as const,
    ];

    function workspace(app: string) {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-toplevel-')));
        roots.push(root);
        cpSync(join(examples, 'portable-cli'), join(root, 'pf'), { recursive: true });
        mkdirSync(join(root, 'app'), { recursive: true });
        const file = join(root, 'app', 'main.lm');
        writeFileSync(file, app);
        return {
            request: (
                target: string,
                resolveTarget: () => TargetConfig,
                extra: object = {},
            ) => ({
                file,
                text: readFileSync(file, 'utf8'),
                sourceId: file,
                target,
                typeErrors: 'defer' as const,
                resolveTarget,
                ...extra,
            }),
        };
    }

    for (const [target, profile, resolveTarget] of cases) {
        it(`${target}: defer prepares the coerced adapter with no diagnostics`, () => {
            const reported: CompileError[] = [];
            const project = prepareProject(
                workspace(EXTRA).request(target, resolveTarget, {
                    onTypeErrors: (error: CompileError) => reported.push(error),
                }),
            );
            expect(reported.flatMap((error) => error.diagnostics).map((d) => d.code)).toEqual([]);
            expect(project.profile).toBe(profile);
        });

        it(`${target}: a normal return is unchanged`, () => {
            const project = prepareProject(workspace(NORMAL).request(target, resolveTarget));
            const result = runProject(project, { cache: { mode: 'disabled' } });
            expect(result.stdout).toBe('before\n');
            expect(result.stderr).toBe('');
            expect(result.status).toBe(0);
        });

        it(`${target}: the contract error is still handled (74) with Boom in the row`, () => {
            const project = prepareProject(workspace(EXTRA).request(target, resolveTarget));
            const result = runProject(project, {
                cache: { mode: 'disabled' },
                args: ['--fail-output'],
            });
            expect(result.stdout).toBe('');
            expect(result.status).toBe(74);
        });

        it(`${target}: an extra error aborts and names the case`, () => {
            const project = prepareProject(workspace(EXTRA).request(target, resolveTarget));
            const result = runProject(project, { cache: { mode: 'disabled' } });
            expect(result.stdout).toContain('before\n');
            if (target === 'ts') {
                // The host driver catches LaminarUncaught and keeps Phase 5's 70/stderr report.
                expect(result.status).toBe(70);
                expect(result.stderr).toMatch(/Boom/);
            } else {
                // Compiled adapters abort directly at the escape point (exit(1)/os.Exit(1)).
                expect(result.status).toBe(1);
                expect(result.stdout).toContain('laminar uncaught error:');
                expect(result.stdout).toContain('Boom');
            }
        });
    }
});
