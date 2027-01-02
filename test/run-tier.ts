import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backendAvailable, type BackendName } from './backend/backends.ts';
import { dedicatedTests } from './dedicated-tests.ts';

const [tier, ...args] = process.argv.slice(2);
// Set by the corpus jobs in CI, which leave out what a job of its own runs.
const skipDedicated = args.includes('--skip-dedicated');
const testArgs = args.filter((arg) => arg !== '--skip-dedicated');
// Bun's path ignore also drops a file that is named.
const skipped = skipDedicated
    ? Object.keys(dedicatedTests).map((file) => `--path-ignore-patterns=**/${file}`)
    : [];
const root = join(import.meta.dir, '..');

async function run(args: string[], env = process.env) {
    const child = Bun.spawn([process.execPath, ...args], {
        cwd: root,
        env,
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
    });
    const status = await child.exited;
    if (status !== 0) process.exit(status);
}

async function tests(backends: BackendName[], selection: string[] = []) {
    const env: NodeJS.ProcessEnv = { ...process.env, LAMINAR_BACKENDS: backends.join(',') };
    const go = backends.includes('go');
    const executing = go || backends.includes('native');
    for (const backend of backends)
        if (!backendAvailable(backend))
            throw Error(`Required backend toolchain missing for ${backend}`);
    if (go) {
        if (!Bun.which('gofmt')) throw Error('Required Go toolchain command missing: gofmt');
        // Two file workers, each running one top-level build at a time.
        // Limit concurrent Go build actions and retain two schedulers for task/race tests.
        env.GOFLAGS = [process.env.GOFLAGS, '-p=1'].filter(Boolean).join(' ');
        env.GOMAXPROCS = '2';
    }
    await run(
        [
            'test',
            // setup.ts's default timeout reaches only the first file of a process.
            '--timeout=60000',
            `--parallel=${go ? 2 : 4}`,
            ...(executing ? ['--max-concurrency=1'] : []),
            ...skipped,
            ...selection,
            ...testArgs,
        ],
        env,
    );
}

async function algorithms() {
    // These validations launch compiler subprocesses outside the Bun test runner.
    process.env.LAMINAR_VERIFY_IR = '1';
    const output = mkdtempSync(join(tmpdir(), 'laminar-algorithms-'));
    console.log(`Algorithm validation artifacts: ${output}`);
    await run(['bench/algorithms/run.ts', '--quick', '--out', join(output, 'differential')]);
    await run(['bench/algorithms/interop.ts', join(output, 'interop')]);
    await run([
        'bench/algorithms/run.ts',
        '--quick',
        '--sanitize',
        '--out',
        join(output, 'sanitized'),
    ]);
}

switch (tier) {
    case 'core':
        await tests(
            ['reference'],
            [
                '--path-ignore-patterns=**/test/extended/**',
                '--path-ignore-patterns=**/test/algorithm-benchmarks.test.ts',
                '--path-ignore-patterns=**/test/corpus/**',
                '--path-ignore-patterns=**/test/c/reachability-*.test.ts',
            ],
        );
        break;
    case 'reference':
        await tests(['reference']);
        break;
    case 'execution':
        await tests(['native', 'go']);
        break;
    case 'native':
    case 'go':
        await tests([tier]);
        break;
    case 'extended':
        await tests(['reference'], ['./test/extended', './test/algorithm-benchmarks.test.ts']);
        break;
    case 'algorithms':
    case 'full':
        if (args.length) throw Error(`The ${tier} tier does not take test flags or filters`);
        if (tier === 'full') {
            await run(['x', '--no-install', 'tsc', '--noEmit']);
            await tests(['reference']);
            await tests(['native', 'go']);
        }
        await algorithms();
        break;
    default:
        throw Error(`Unknown test tier: ${tier}`);
}
