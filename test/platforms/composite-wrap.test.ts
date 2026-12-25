// A composite whose own `Store` wraps a dependency's resource: built and run on ts-node and C, and
// three applications the contract must reject, each with its own error code.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { prepareProject, runProject, type PlatformProjectRequest } from '@/src/platform-project.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { backendAvailable } from '../backend/backends.ts';
import { composite, type Files } from './composite-wrap/files.ts';

setDefaultTimeout(180_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const cache = { mode: 'disabled' as const };

/** An application at `app/main.lm`, next to the two packages, which the test may rewrite. */
function workspace(app: string, files: Files = composite) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-wrap-')));
    roots.push(root);
    for (const [path, text] of Object.entries({ ...files, 'app/main.lm': app })) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
    const file = join(root, 'app/main.lm');
    const prepare = (target: string, more: Partial<PlatformProjectRequest> = {}) =>
        prepareProject({
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target,
            typeErrors: 'strict',
            ...more,
        });
    /** The codes of the diagnostics that stop the application, without looking for a toolchain. */
    const codes = (): string[] => {
        try {
            prepare('native', { resolveTarget: contractCheckTarget });
            return [];
        } catch (error) {
            const diagnostics = (error as { diagnostics?: { code: string }[] }).diagnostics;
            if (!diagnostics) throw error;
            return diagnostics.map((one) => one.code);
        }
    };
    return { prepare, codes };
}

/** Runs `main` through the driver: the store is opened and closed around it. */
const RUN = `app { pf: platform "../store" }
import pf.Log
import pf.Store

main :: (mut ~Store) ={Store.Error, !Log.Write}> ()
fn main(mut ~store) {
    Log.line("start")
    Store.put(~store, "answer", 42)
    Log.line("answer \${Store.get(~store, "answer")}")
    try {
        Log.line("\${Store.get(~store, "absent")}")
    } catch {
        Missing(key) -> Log.line("missing \${key}")
        Failed(message) -> Log.line("failed \${message}")
    }
    Log.line("\${Store.get(~store, "gone")}")
}
`;
/** What \`RUN\` prints on every backend, and its exit status: the last \`get\` is not caught. */
const OUTPUT = 'start\nanswer 42\nmissing absent\nclosed\n';
const STATUS = 3;

for (const [target, backend] of [
    ['ts', 'ts'],
    ['native', 'native'],
] as const)
    test.skipIf(!backendAvailable(backend))(
        `a store wrapping a dependency's resource runs on ${target}`,
        () => {
            const w = workspace(RUN);
            expect(runProject(w.prepare(target), { cache })).toEqual({
                status: STATUS,
                stdout: OUTPUT,
                stderr: '',
            });
        },
    );

test('the application cannot import the dependency resource it does not expose', () => {
    const w = workspace(RUN.replace('import pf.Log', 'import pf.Db\nimport pf.Log'));
    expect(w.codes()).toEqual(['import-path']);
});

test('the application cannot read the field of the wrapper', () => {
    const w = workspace(RUN.replace('Store.put(~store, "answer", 42)', 'let db = store.db'));
    expect(w.codes()).toEqual(['opaque-representation']);
});

test('the application cannot open a store the contract does not let it open', () => {
    const w = workspace(
        RUN.replace(
            'Log.line("start")',
            'let mut other = Store.open("other")\n    Store.close(other)\n    Log.line("start")',
        ),
    );
    expect(w.codes()).toEqual(['undeclared-effect']);
});
