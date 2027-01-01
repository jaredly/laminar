import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { changedFiles, planChanges, runSelection, selectChanges } from './changed.ts';

function fixture(
    run: (
        root: string,
        write: (path: string, text?: string) => void,
        git: (...args: string[]) => string,
    ) => void | Promise<void>,
) {
    const root = mkdtempSync(join(tmpdir(), 'laminar-changed-'));
    const write = (path: string, text = '') => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    };
    const git = (...args: string[]) => {
        const child = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
        if (child.status) throw Error(child.stderr);
        return child.stdout.trim();
    };
    git('init', '-q');
    git('config', 'user.name', 'Selection Test');
    git('config', 'user.email', 'selection@example.invalid');
    write('README.md', 'fixture');
    git('add', '.');
    git('commit', '-qm', 'base');
    return Promise.resolve()
        .then(() => run(root, write, git))
        .finally(() => rmSync(root, { recursive: true, force: true }));
}

const selection = (path: string, status = 'M') => selectChanges('.', 'HEAD', [{ path, status }]);
const selectedTests = (path: string) => selection(path).commands.flat();

test('dynamic inputs select all file-read consumers and standalone benchmark gates', () => {
    for (const path of ['src/systematic.test.lm', 'test/flow.test.lm'])
        expect(selectedTests(path)).toEqual(
            expect.arrayContaining(['./test/corpus.test.ts', './test/corpus/']),
        );
    for (const path of [
        'test/diagnostics/codes/unbound-name.lm',
        'test/diagnostics/codes/unbound-name.txt',
    ])
        expect(selectedTests(path)).toEqual(
            expect.arrayContaining([
                './test/diagnostics.test.ts',
                './test/diagnostics-coverage.test.ts',
            ]),
        );
    for (const path of ['examples/programs/snake.lm', 'examples/servers/server-pool.lm'])
        expect(selectedTests(path)).toEqual(
            expect.arrayContaining([
                './test/examples.test.ts',
                './test/diagnostics-mutations.test.ts',
                './test/go/tasks.test.ts',
                './test/examples-check.test.ts',
            ]),
        );
    for (const path of [
        'examples/platforms/game-2d/platform/Draw.lm',
        'examples/platforms/game-2d/platform/platform.json',
        'test/support/example-check-expectations.ts',
        'scripts/check-examples.ts',
    ]) {
        const plan = selection(path);
        expect(plan.mode, path).toBe('selected');
        expect(plan.commands.flat(), path).toContain('./test/examples-check.test.ts');
    }
    expect(selectedTests('parser-generator/self.cst')).toContain('./parser-generator/self.test.ts');
    for (const path of ['bench/algorithms/laminar/io.lm', 'bench/algorithms/probes/integers.lm']) {
        expect(selectedTests(path)).toContain('./test/algorithm-benchmarks.test.ts');
        expect(selection(path).commands.at(-1)).toEqual(['test/run-tier.ts', 'algorithms']);
    }
    expect(selectedTests('src/frontend/check.ts')).toContain('./test/diagnostics-coverage.test.ts');
});

test('the undo library, its fixtures and the todo example select their tests, not the full suite', () => {
    const library = [
        './test/state/modules.test.ts',
        './test/state/random.test.ts',
        './test/state/example.test.ts',
        './test/wasm/state-random.test.ts',
        './test/web-format.test.ts',
    ];
    for (const status of ['M', 'A', '?'])
        for (const path of ['lib/state/Seq.lm', 'lib/state/History.lm']) {
            const plan = selection(path, status);
            expect(plan.mode, path).toBe('selected');
            expect(plan.commands.flat(), path).toEqual(expect.arrayContaining(library));
        }
    for (const path of ['test/state/Item.lm', 'test/state/State.lm', 'test/state/random.lm']) {
        const plan = selection(path);
        expect(plan.mode, path).toBe('selected');
        expect(plan.commands.flat(), path).toEqual(
            expect.arrayContaining([
                './test/state/random.test.ts',
                './test/wasm/state-random.test.ts',
            ]),
        );
    }
    const example = selection('examples/state/main.lm');
    expect(example.mode).toBe('selected');
    expect(example.commands.flat()).toEqual(
        expect.arrayContaining([
            './test/state/example.test.ts',
            './test/web-examples.test.ts',
            './test/web-format.test.ts',
        ]),
    );
    // A removed library module still has no reliable owner.
    expect(selection('lib/state/Seq.lm', 'D').mode).toBe('full');
});

test('shared infrastructure, toolchains, unknown inputs, new modules and removals require full validation', () => {
    for (const path of [
        'test/backend/lm-corpus.ts',
        'test/run-tier.ts',
        'test/changed.ts',
        'src/build.ts',
        'src/build-cache.ts',
        'src/compiled-test-runner.ts',
        'src/test-runner.ts',
        'package.json',
        'bun.lock',
        'tsconfig.json',
        'bunfig.toml',
        '.github/workflows/backend.yml',
        '.tool-versions',
        'src/frontend/laminar.cst',
        'some-new-fixture.lm',
        'bench/algorithms/fixtures.ts',
        'bench/algorithms/probes/batch-lifetime.lm',
        'bench/algorithms/laminar/unknown.lm',
        'bench/algorithms/c/plain.c',
        'test/unknown.txt',
        'test/__snapshots__/missing.test.ts.snap',
    ]) {
        const plan = selection(path);
        expect(plan.mode, path).toBe('full');
        expect(plan.commands).toEqual([['test/run-tier.ts', 'full']]);
        expect(plan.reasons.length).toBeGreaterThan(0);
    }
    expect(selection('src/frontend/new.ts', '?').mode).toBe('full');
    expect(selection('test/examples.test.ts', 'D').mode).toBe('full');
    expect(selection('test/examples.test.ts', 'R100').mode).toBe('full');
    expect(selection('docs/architecture.md').commands).toEqual([]);
});

test('schema conformance support files select the conformance suite instead of the full suite', () => {
    for (const path of [
        'test/support/schema-conformance/fixtures.ts',
        'test/support/schema-conformance/differential.ts',
        'test/support/schema-conformance/blockers.ts',
    ])
        for (const status of ['M', 'A', '?']) {
            const plan = selection(path, status);
            expect(plan.mode, path).toBe('selected');
            expect(plan.commands.flat(), path).toContain('./test/schema-conformance.test.ts');
        }
    // A removed support file still cannot be mapped to an owner.
    expect(selection('test/support/schema-conformance/old.ts', 'D').mode).toBe('full');
    // New schema spec/planner files have established ownership rather than escalating to full.
    for (const path of ['src/schema/spec.ts', 'src/schema/plan.ts'])
        expect(selection(path, 'A').mode, path).toBe('selected');
    // Schema-specific tests and the runtime benchmark select their own owners.
    for (const path of [
        'test/schema-plan.test.ts',
        'test/schema-conformance.test.ts',
        'test/schema-spec-golden.test.ts',
    ])
        expect(selectedTests(path), path).toContain(`./${path}`);
    expect(selectedTests('scripts/bench-schema-runtime.ts')).toContain(
        './test/schema-js-runtime.test.ts',
    );
    // Other files under test/support remain shared infrastructure.
    expect(selection('test/support/other.ts').mode).toBe('full');
    // Editing the compiled schema library or the JS artifact generator selects tests by import.
    expect(selection('src/schema-js.ts').commands[0]).toEqual([
        'test/run-tier.ts',
        'reference',
        '--changed=HEAD',
        '--pass-with-no-tests',
    ]);
});

test('top-level contributor and agent guides are not test inputs', () => {
    for (const path of ['Readme.md', 'README.md', 'AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md'])
        for (const status of ['?', 'M', 'D'])
            expect(selection(path, status)).toMatchObject({ mode: 'selected', commands: [] });
});

test('Git comparison includes staged, unstaged, branch, untracked and renamed paths with spaces', () =>
    fixture((root, write, git) => {
        write('src/leaf.ts', 'export const n = 1;');
        write('examples/space name.lm', '1');
        git('add', '.');
        git('commit', '-qm', 'inputs');
        const base = git('rev-parse', 'HEAD');
        write('src/leaf.ts', 'export const n = 2;');
        git('add', '.');
        git('commit', '-qm', 'branch change');
        write('examples/space name.lm', '2');
        git('add', '.');
        write('examples/space name.lm', '3');
        write('test/new test.test.ts', '');
        expect(changedFiles(root, base)).toEqual([
            { status: 'M', path: 'examples/space name.lm' },
            { status: 'M', path: 'src/leaf.ts' },
            { status: '?', path: 'test/new test.test.ts' },
        ]);
        expect(changedFiles(root, 'HEAD').some((c) => c.path === 'src/leaf.ts')).toBe(false);
        git('mv', 'src/leaf.ts', 'src/renamed.ts');
        expect(planChanges(root, 'HEAD').mode).toBe('full');
        expect(planChanges(root, 'missing-base').mode).toBe('full');
        expect(planChanges(root, 'missing-base').reasons[0]).toContain('Cannot inspect changes');
    }));

test('snapshot owners and added tests are selected directly; mixed inputs form a union', () =>
    fixture((root, write) => {
        write('test/example.test.ts');
        const plan = selectChanges(root, 'base-revision', [
            { status: 'M', path: 'src/eval-typed.ts' },
            { status: 'M', path: 'test/__snapshots__/example.test.ts.snap' },
            { status: '?', path: 'test/new.test.ts' },
            { status: 'A', path: 'examples/language/new.lm' },
        ]);
        expect(plan.mode).toBe('selected');
        expect(plan.commands[0]).toEqual([
            'test/run-tier.ts',
            'reference',
            '--changed=base-revision',
            '--pass-with-no-tests',
        ]);
        expect(plan.commands[1]).toEqual(
            expect.arrayContaining([
                './test/example.test.ts',
                './test/new.test.ts',
                './test/examples.test.ts',
                './test/go/tasks.test.ts',
            ]),
        );
    }));

test('Bun import selection and explicit fixture selection execute current assertions and propagate failure', () =>
    fixture(async (root, write, git) => {
        write('src/leaf.ts', 'export const value = 1;');
        write(
            'test/leaf.test.ts',
            "import {expect,test} from 'bun:test'; import {value} from '../src/leaf.ts'; test('leaf', () => expect(value).toBe(1));",
        );
        write(
            'test/unrelated.test.ts',
            "import {test} from 'bun:test'; test('unrelated sentinel', () => {throw Error('must not run')});",
        );
        write('examples/programs/snake.lm', '1');
        for (const path of [
            'test/examples.test.ts',
            'test/diagnostics-mutations.test.ts',
            'test/go/tasks.test.ts',
            'test/examples-check.test.ts',
        ])
            write(
                path,
                `import {expect,test} from 'bun:test'; import {readFileSync} from 'node:fs'; test('fixture', () => expect(readFileSync(${JSON.stringify(join(root, 'examples/programs/snake.lm'))}, 'utf8')).toBe('1'));`,
            );
        git('add', '.');
        git('commit', '-qm', 'tests');
        // Both static code and a dynamically read fixture change together.
        write('src/leaf.ts', 'export const value = 1; // edit');
        write('examples/programs/snake.lm', '2');
        const plan = planChanges(root, 'HEAD');
        expect(plan.mode).toBe('selected');
        const outputs: string[] = [];
        const status = await runSelection(plan, async (command) => {
            const child = spawnSync(
                process.execPath,
                ['test', '--parallel=4', ...command.slice(2)],
                {
                    cwd: root,
                    encoding: 'utf8',
                    env: { ...process.env, CI: 'true' },
                },
            );
            outputs.push(child.stdout + child.stderr);
            return child.status ?? 1;
        });
        expect(outputs).toHaveLength(2);
        expect(outputs[0]).toContain('1 pass');
        expect(outputs[0]).not.toContain('unrelated sentinel');
        expect(outputs[1]).toContain('4 fail');
        expect(status).not.toBe(0);
        let calls = 0;
        expect(
            await runSelection(plan, async () => {
                calls++;
                return 7;
            }),
        ).toBe(7);
        expect(calls).toBe(1);
    }));

test('CLI dry-run explains fallback and handles an empty working tree without running tests', () =>
    fixture((root, write, git) => {
        write('test/changed.ts', readFileSync(join(import.meta.dir, 'changed.ts'), 'utf8'));
        write(
            'bench/algorithms/manifest.ts',
            readFileSync(join(import.meta.dir, '../bench/algorithms/manifest.ts'), 'utf8'),
        );
        git('add', '.');
        git('commit', '-qm', 'selector');
        const invoke = (...args: string[]) =>
            spawnSync(process.execPath, ['test/changed.ts', ...args], {
                cwd: root,
                encoding: 'utf8',
            });
        const empty = invoke('--dry-run');
        expect(empty.status).toBe(0);
        expect(JSON.parse(empty.stdout).commands).toEqual([]);
        write('bunfig.toml', '[test]');
        expect(JSON.parse(invoke('--dry-run').stdout).commands).toEqual([
            ['test/run-tier.ts', 'full'],
        ]);
        expect(JSON.parse(invoke('--base', 'not-a-ref', '--dry-run').stdout).mode).toBe('full');
        expect(invoke('--only').status).not.toBe(0);
    }));
