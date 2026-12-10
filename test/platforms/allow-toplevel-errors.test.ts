// Phase 0 of docs/plans/allow-toplevel-errors.md pins how a platform application whose `main`
// throws more than its contract allows currently fails. In defer, checking reports a
// throws-mismatch at both enforcement sites and preparation still fails. Phases 4 and 5 accept
// the extra throw and let it abort at run time instead.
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
        request: (typeErrors: 'strict' | 'defer', onTypeErrors?: (error: CompileError) => void) => ({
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
    it('defer reports throws-mismatch at Driver.run(main) and platformCheck0(main)', () => {
        const reported: CompileError[] = [];
        expect(() =>
            prepareProject(workspace().request('defer', (error) => reported.push(error))),
        ).toThrow(CompileError);
        const last = reported.at(-1)!;
        expect(last.diagnostics.map((d) => d.code)).toEqual([
            'throws-mismatch',
            'throws-mismatch',
        ]);
        expect(last.diagnostics.map((d) => markedText(last, d))).toEqual([
            'Driver.run(main)',
            'platformCheck0(main)',
        ]);
        for (const diagnostic of last.diagnostics)
            expect(diagnostic.message).toBe(
                'These functions throw different errors: [OutputFailed] and [Boom, OutputFailed, ...a]',
            );
    });

    it('defer fails preparation with the synthetic check relabelled at main', () => {
        let failure: CompileError | undefined;
        try {
            prepareProject(workspace().request('defer'));
        } catch (error) {
            failure = error as CompileError;
        }
        expect(failure).toBeInstanceOf(CompileError);
        expect(failure!.diagnostics.map((d) => d.code)).toEqual(['throws-mismatch']);
        expect(failure!.diagnostics[0]!.primary?.label).toBe('required main interface');
    });
});
