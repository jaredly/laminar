// A hosted Go application compiles through the boundary path, which registers the same string
// runtime helpers as a standalone Go program. Reachable Float interpolation must keep the Float
// display function, while unused helpers (printString, quoteDisplay) and an unused display function
// are pruned.
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget } from '@/src/backend/target.ts';
import { assembleArtifact, localToolchainResolver, runArtifact } from '@/src/boundary/index.ts';
import { defaultAssemblyDrivers } from '@/src/boundary-targets.ts';
import { emitLocalCli } from '@/examples/platforms/portable-cli/prototype.ts';
import { backendAvailable } from '../backend/backends.ts';

const temporary: string[] = [];
afterEach(() => {
    for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
const destination = () => {
    const root = mkdtempSync(join(tmpdir(), 'laminar-go-float-'));
    temporary.push(root);
    return join(root, 'artifact');
};

const FLOAT_APP = `import pf.Console
fn main() {
    let value = 1.5
    Console.line("value \${value}")
}`;
const INT_APP = `import pf.Console
fn main() {
    let value = 3
    Console.line("value \${value}")
}`;
const PLAIN_APP = `import pf.Console
fn main() {
    Console.line("hello")
}`;

const programOf = (application: string, optimize: boolean): string => {
    const prepared = emitLocalCli({
        profile: 'go-native',
        resolveTarget: () => goTarget('test'),
        typeErrors: 'strict',
        application,
        optimize,
    });
    if (!prepared.ok) throw Error(JSON.stringify(prepared.diagnostics));
    const program = prepared.value.emitted.files.find(
        (file) => file.path === 'host/host/go/laminar_generated/bindings/program.go',
    );
    if (!program) throw Error('missing generated Go program');
    return program.text;
};

describe('hosted Go Float interpolation', () => {
    for (const optimize of [false, true])
        it(`keeps reachable helpers and prunes unused ones (optimized=${optimize})`, () => {
            const float = programOf(FLOAT_APP, optimize);
            expect(float).toMatch(/_display_u40_display = func\(value float64\) string/);
            expect(float).not.toContain('printString');
            expect(float).not.toContain('quoteDisplay');
            const int = programOf(INT_APP, optimize);
            expect(int).not.toMatch(/_display_u40_display/);
            const plain = programOf(PLAIN_APP, optimize);
            expect(plain).not.toMatch(/_display_u40_display/);
        });

    it.skipIf(!backendAvailable('go'))(
        'executes Float interpolation in a hosted Go app',
        () => {
            const prepared = emitLocalCli({
                profile: 'go-native',
                resolveTarget: () => detectTarget('go'),
                typeErrors: 'strict',
                application: FLOAT_APP,
            });
            if (!prepared.ok) throw Error(JSON.stringify(prepared.diagnostics));
            const artifact = assembleArtifact(
                prepared.value.emitted,
                {
                    destination: destination(),
                    inputs: prepared.value.inputs,
                    resolver: localToolchainResolver,
                },
                defaultAssemblyDrivers,
            );
            if (!artifact.ok) throw Error(JSON.stringify(artifact));
            const run = runArtifact(artifact.value);
            if (!run.ok) throw Error(JSON.stringify(run.diagnostics));
            expect(run.status).toBe(0);
            expect(run.stdout).toBe('value 1.5\n');
            expect(run.stderr).toBe('');
        },
        120000,
    );
});
