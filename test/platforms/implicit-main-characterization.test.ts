// Phase 0 of docs/plans/implicit-main.md: pin today's behavior for the two "what happens today"
// rows, probed with demo-io applications (workspace(app) style from allow-toplevel-errors.test.ts).
// Both rows change in Part 1: expressions without a `main` become the implicit main's body, and
// expressions beside a defined `main` become `platform/unreachable-top-level-expression`. Update
// these expectations deliberately when a phase lands, not silently.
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

function workspace(app: string) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-implicit-main-')));
    roots.push(root);
    cpSync(join(examples, 'demo-io'), join(root, 'pf'), { recursive: true });
    mkdirSync(join(root, 'app'), { recursive: true });
    const file = join(root, 'app', 'main.lm');
    writeFileSync(file, app);
    return {
        request: () => ({
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target: 'ts',
            typeErrors: 'strict' as const,
            resolveTarget: () => tsTarget('test'),
        }),
        file,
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
function check(app: string): CompileError | undefined {
    try {
        prepareProject(workspace(app).request());
    } catch (error) {
        if (error instanceof CompileError) return error;
        throw error;
    }
    return undefined;
}

describe('demo-io application with top-level expressions and no main', () => {
    const app = `app { pf: platform "../pf" }
import pf.Console

Console.print("hi")
1 + 2
`;

    it('reports uncaught-error at the expression, checked as a stand-alone entry', () => {
        const failure = check(app);
        expect(failure).toBeInstanceOf(CompileError);
        expect(failure!.diagnostics.map((d) => d.code)).toEqual(['uncaught-error', 'unbound-name']);
        const [first] = failure!.diagnostics;
        expect(first!.message).toBe('Nothing catches IoError, thrown here');
        expect(markedText(failure!, first!)).toBe('Console');
    });

    it('reports unbound-name for main inside the linked platformRun, not user code', () => {
        const failure = check(app);
        const [, second] = failure!.diagnostics;
        expect(second!.message).toBe('Unbound name main');
        // The span points into the platform's linked `entry.lm` text, which the user never wrote.
        expect(markedText(failure!, second!)).toBe('main');
        const primary = second!.primary!;
        const source =
            primary.sourceId === undefined ? undefined : failure!.sources?.get(primary.sourceId);
        expect(source).toBeDefined();
        expect(source!.text).toContain('fn platformRun() { Driver.run(main) }');
        expect(source!.text).not.toBe(app);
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
