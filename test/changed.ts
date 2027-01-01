/** Conservative local selection. Bun owns the static import graph; these rules own file reads. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { manifest } from '../bench/algorithms/manifest.ts';

export type Change = { path: string; status: string };
export type Selection = {
    mode: 'selected' | 'full';
    base: string;
    changes: Change[];
    reasons: string[];
    commands: string[][];
};

function git(root: string, args: string[]) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (result.status !== 0) throw Error(result.stderr.trim() || 'Git inspection failed');
    return result.stdout;
}

/** One diff includes committed branch changes, staged edits, and unstaged edits. */
export function changedFiles(root: string, base: string): Change[] {
    const revision = git(root, [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${base}^{commit}`,
    ]).trim();
    const fields = git(root, ['diff', '--name-status', '-z', '--no-renames', revision, '--']).split(
        '\0',
    );
    const changes: Change[] = [];
    for (let i = 0; i < fields.length - 1; i += 2)
        changes.push({ status: fields[i], path: fields[i + 1] });
    for (const path of git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0'))
        if (path) changes.push({ status: '?', path });
    return changes.sort((a, b) => a.path.localeCompare(b.path));
}

const tier = (name: string, ...args: string[]) => ['test/run-tier.ts', name, ...args];
const corpus = ['./test/corpus.test.ts', './test/corpus/'];
const diagnostics = ['./test/diagnostics.test.ts', './test/diagnostics-coverage.test.ts'];
const examples = [
    './test/examples.test.ts',
    './test/diagnostics-mutations.test.ts',
    './test/go/tasks.test.ts',
    './test/examples-check.test.ts',
];
const exampleCorpus = ['./test/examples-check.test.ts'];
// The undo library in lib/state/, its randomized walk and todo example (phases 1 to 5).
const stateLibrary = [
    './test/state/modules.test.ts',
    './test/state/random.test.ts',
    './test/state/example.test.ts',
    './test/wasm/state-random.test.ts',
    './test/web-format.test.ts',
];
const stateFixtures = ['./test/state/random.test.ts', './test/wasm/state-random.test.ts'];
const stateExample = [
    './test/state/example.test.ts',
    './test/web-examples.test.ts',
    './test/web-format.test.ts',
];
const benchmarkInputs = new Set([
    ...['io', ...manifest.workloads].map((name) => `bench/algorithms/laminar/${name}.lm`),
    'bench/algorithms/probes/integers.lm',
    'bench/algorithms/probes/bitwise.lm',
]);
const shared = new Set([
    'src/build.ts',
    'src/build-cache.ts',
    'src/compiled-test-runner.ts',
    'src/test-runner.ts',
]);

// Relocated shared primitives (tech-debt step 3): new files whose ownership is established, so
// they select like a modification instead of escalating to the full suite.
const relocated = new Set([
    'src/core/errors.ts',
    'src/core/ir-scheme.ts',
    'src/core/semantic.ts',
    'src/core/text.ts',
    'src/frontend/builtin-table.ts',
    'src/frontend/nominal.ts',
    'src/frontend/policy.ts',
    'src/frontend/unit-check.ts',
    'src/module-graph.ts',
    // Relocated shared runtime/lowering pieces (tech-debt step 4).
    'src/backend/text.ts',
    'src/frontend/verify-elaboration.ts',
    'src/lowering/erase-records.ts',
    'src/lowering/erase-unions.ts',
    'src/lowering/error-types.ts',
    'src/lowering/pattern-coverage.ts',
    'src/lowering/type-aliases.ts',
    'src/runtime/definition-table.ts',
    'src/runtime/errors.ts',
    'src/runtime/fingerprint.ts',
    // Unified schema spec and planner (schema-spec-unification).
    'src/schema/spec.ts',
    'src/schema/plan.ts',
]);

export function selectChanges(root: string, base: string, changes: Change[]): Selection {
    const reasons: string[] = [];
    const paths = new Set<string>();
    let staticImports = false,
        algorithms = false;
    for (const { path, status } of changes) {
        // These guides are not runtime inputs, even when removed or renamed.
        if (
            /^docs\/.+\.md$/.test(path) ||
            /^(?:Readme|README|AGENTS|CLAUDE|CONTRIBUTING)\.md$/.test(path)
        )
            continue;
        // The old import graph is unavailable after removals/renames. Never infer ownership.
        if (!['M', 'A', '?'].includes(status)) {
            reasons.push(`${path}: removed or unsupported Git status ${status}`);
        } else if (/^test\/support\/schema-conformance\/[^/]+\.ts$/.test(path)) {
            // Fixtures, blockers and runners are imported only by the conformance suite and the
            // golden fingerprint test; the suite also reads the compiled schema library and JS
            // artifact through src imports.
            paths.add('./test/schema-conformance.test.ts');
            paths.add('./test/schema-spec-golden.test.ts');
        } else if (path === 'scripts/bench-schema-runtime.ts') {
            paths.add('./test/schema-js-runtime.test.ts');
        } else if (
            [
                'test/schema-conformance.test.ts',
                'test/schema-spec-golden.test.ts',
                'test/schema-plan.test.ts',
                'test/schema-js-runtime.test.ts',
                'test/schema-lists-js.test.ts',
                'test/schema-shapes-lists.test.ts',
                'test/record-defaults-schema.test.ts',
            ].includes(path)
        ) {
            paths.add(`./${path}`);
        } else if (
            path === 'test/support/example-check-expectations.ts' ||
            path === 'scripts/check-examples.ts'
        ) {
            exampleCorpus.forEach((p) => paths.add(p));
        } else if (
            shared.has(path) ||
            (path.startsWith('test/') && !path.endsWith('.test.ts') && path.endsWith('.ts'))
        ) {
            reasons.push(`${path}: shared test/build infrastructure`);
        } else if (['src/systematic.test.lm', 'test/flow.test.lm'].includes(path)) {
            corpus.forEach((p) => paths.add(p));
        } else if (/^test\/diagnostics\/.+\.(lm|txt)$/.test(path)) {
            diagnostics.forEach((p) => paths.add(p));
        } else if (/^examples\/(language|programs|servers)\/[^/]+\.lm$/.test(path)) {
            examples.forEach((p) => paths.add(p));
        } else if (/^lib\/.+\.lm$/.test(path)) {
            // The library modules: their own tests, and every state test that imports them.
            stateLibrary.forEach((p) => paths.add(p));
        } else if (/^test\/state\/[^/]+\.lm$/.test(path)) {
            // Fixtures of the randomized walk, read by its reference, TypeScript and Wasm tests.
            stateFixtures.forEach((p) => paths.add(p));
        } else if (/^examples\/state\/[^/]+\.lm$/.test(path)) {
            // The todo example: its output, the playground picker, and the formatter.
            stateExample.forEach((p) => paths.add(p));
            exampleCorpus.forEach((p) => paths.add(p));
        } else if (/^examples\/.+\.lm$/.test(path) || /^examples\/.+platform\.json$/.test(path)) {
            // Platform packages and other example sources are covered by the corpus gate.
            exampleCorpus.forEach((p) => paths.add(p));
        } else if (path === 'parser-generator/self.cst') {
            paths.add('./parser-generator/self.test.ts');
        } else if (path === 'src/frontend/laminar.cst') {
            // This grammar generates the shared frontend; validate all consumers after regeneration.
            paths.add('./parser-generator/reconciliation.test.ts');
            reasons.push(`${path}: shared grammar; regenerate with bun run laminar-parser`);
        } else if (benchmarkInputs.has(path)) {
            paths.add('./test/algorithm-benchmarks.test.ts');
            algorithms = true;
        } else if (path.endsWith('.snap')) {
            const owner = path.replace('/__snapshots__/', '/').replace(/\.snap$/, '');
            if (owner.endsWith('.test.ts') && existsSync(join(root, owner)))
                paths.add(`./${owner}`);
            else reasons.push(`${path}: snapshot without a known test owner`);
        } else if (/^(src|parser-generator|test)\/.+\.ts$/.test(path)) {
            staticImports = true;
            // Ensure new/untracked tests run even if Bun cannot discover them through Git.
            if (path.endsWith('.test.ts')) paths.add(`./${path}`);
            // This guard reads source text rather than importing these modules.
            if (
                /^src\/frontend\/[^/]+\.ts$/.test(path) ||
                [
                    'src/frontend.ts',
                    'src/core/errors.ts',
                    'src/throws.ts',
                    'src/typed-ir/lower-typed.ts',
                    'src/typed-ir/verify-ir.ts',
                ].includes(path)
            )
                paths.add('./test/diagnostics-coverage.test.ts');
            if (status !== 'M' && !path.endsWith('.test.ts') && !relocated.has(path))
                reasons.push(`${path}: new code without established import ownership`);
        } else {
            reasons.push(
                `${path}: no reliable dependency rule (configuration, toolchain, or unknown input)`,
            );
        }
    }
    const commands = reasons.length
        ? [tier('full')]
        : [
              ...(staticImports
                  ? [tier('reference', `--changed=${base}`, '--pass-with-no-tests')]
                  : []),
              ...(paths.size ? [tier('reference', ...[...paths].sort())] : []),
              ...(algorithms ? [tier('algorithms')] : []),
          ];
    return { mode: reasons.length ? 'full' : 'selected', base, changes, reasons, commands };
}

export function planChanges(root: string, base: string): Selection {
    try {
        return selectChanges(root, base, changedFiles(root, base));
    } catch (error) {
        return {
            mode: 'full',
            base,
            changes: [],
            reasons: [`Cannot inspect changes: ${String(error)}`],
            commands: [tier('full')],
        };
    }
}

/** Stop on the first failure, including compiler/toolchain and assertion failures. */
export async function runSelection(plan: Selection, run: (command: string[]) => Promise<number>) {
    for (const command of plan.commands) {
        const status = await run(command);
        if (status !== 0) return status;
    }
    return 0;
}

if (import.meta.main) {
    let base = 'HEAD',
        dryRun = false;
    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--dry-run') dryRun = true;
        else if (args[i] === '--base' && args[i + 1]) base = args[++i];
        else throw Error('Usage: bun run test:changed [--base <revision>] [--dry-run]');
    }
    const root = join(import.meta.dir, '..');
    const plan = planChanges(root, base);
    if (dryRun) console.log(JSON.stringify(plan, null, 2));
    else {
        console.log(`Change-aware local feedback against ${base}: ${plan.mode}`);
        for (const reason of plan.reasons) console.log(`  ${reason}`);
        if (!plan.commands.length)
            console.log('No test inputs changed. Full validation: bun run test:full');
        process.exitCode = await runSelection(plan, async (command) => {
            console.log(`Running: bun ${command.join(' ')}`);
            const child = Bun.spawn([process.execPath, ...command], {
                cwd: root,
                env: process.env,
                stdin: 'inherit',
                stdout: 'inherit',
                stderr: 'inherit',
            });
            return child.exited;
        });
    }
}
