// Phase 4 of docs/plans/allow-toplevel-errors.md: in defer mode the checker accepts a platform
// `main` that throws beyond its contract when every case both rows list has the same payload.
// The coercion is recorded on the elaboration; lowering it is Phase 5, so preparation still
// fails after checking. Strict mode keeps rejecting the call.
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

function workspace() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-toplevel-')));
    roots.push(root);
    cpSync(join(examples, 'async-cli'), join(root, 'pf'), { recursive: true });
    mkdirSync(join(root, 'app'), { recursive: true });
    const file = join(root, 'app', 'main.lm');
    writeFileSync(file, APP);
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
    it('defer accepts the extra throw: checking reports no diagnostics', () => {
        const reported: CompileError[] = [];
        let failure: unknown;
        try {
            prepareProject(workspace().request('defer', (error) => reported.push(error)));
        } catch (error) {
            failure = error;
        }
        // Preparation still fails past checking until Phase 5 lowers the adapter.
        expect(failure).toBeDefined();
        expect(reported.flatMap((error) => error.diagnostics).map((d) => d.code)).toEqual([]);
        expect(
            failure instanceof CompileError ? failure.diagnostics.map((d) => d.code) : [],
        ).not.toContain('throws-mismatch');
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
