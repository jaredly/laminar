// Stage 1 of docs/plans/platforms-plan-phase6.md: the platform-author extensibility gate.
//
// `examples/platforms/author-walkthrough` grows one platform in steps. Each step is a complete
// platform package, so a step's diff against the previous one is exactly what an author edited:
//
//   step0  a `Console` platform (the starting point)
//   step1  + a scalar operation              (Random.nextU32)
//   step2  + a checked error and a String    (Env.get)
//   step3  + a payload union                 (Env.lookup, Env.describe): needed compiler work,
//          which platform unions provide; the host builds and inspects unions on each adapter
//
// The gate (parent decision 6, part one) is that steps 1 and 2 need no change under `src/`. Three
// checks enforce it:
//
//   1. Shape of the diff: steps 1 and 2 edit only declarations (`*.lm`), the manifest and the
//      three adapters' host files, and each adapter changes.
//   2. Conformance: every step builds and agrees on C, Go and ts-node (execution is skipped per
//      missing toolchain), and step 3 is accepted everywhere (it was rejected with
//      `boundary/unsupported-type` before platform unions; the pristine compiler below still is).
//   3. The pristine compiler: steps 1 and 2 are built and run with the compiler exactly as it was
//      in the commit that opened phase 6 (`PHASE6_BASE`), extracted with `git archive`. This is
//      stronger than `git diff --exit-code PHASE6_BASE -- src`: later stages may change `src/` for
//      their own reasons (stage 4 does) without invalidating this gate, while the claim "steps 1-2
//      need no compiler change" stays tested for good.
//
// Check 3 needs git history. It is skipped when the base commit is unavailable (a shallow
// clone) unless LAMINAR_REQUIRE_EXTENSIBILITY=1, which the dedicated CI job sets with a full
// fetch. See docs/platform-author-guide.md.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    buildArtifact,
    emitProject,
    prepareProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { runArtifact } from '@/src/boundary/index.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { BackendDiagnostic, tsTarget } from '@/src/backend/target.ts';
import { CompileError } from '@/src/frontend.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';
import { openingSpelling } from './opening-spelling.ts';

setDefaultTimeout(600_000);

/**
 * The commit that opened phase 6 ("Draft phase 6 platforms plan"). Its `src/` tree is identical to
 * the stage-0 commit a90b60d that followed it. Pinned by full hash; merging keeps it reachable.
 */
const PHASE6_BASE = '22c11aab063f937eadcc5cf871c7bc056f988435';

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const walkthrough = join(repoRoot, 'examples/platforms/author-walkthrough');
const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Target = 'native' | 'go' | 'ts';
const targets: readonly Target[] = ['native', 'go', 'ts'];
const available: Record<Target, boolean> = {
    native: backendAvailable('native'),
    go: backendAvailable('go'),
    ts: true,
};
// The dedicated CI job sets this: nothing may skip there.
if (process.env.LAMINAR_REQUIRE_EXTENSIBILITY)
    for (const target of targets)
        if (!available[target])
            throw Error(`LAMINAR_REQUIRE_EXTENSIBILITY needs the ${target} toolchain`);
const fixedTarget = {
    native: () => cNativeTarget,
    go: () => goNativeTarget,
    ts: () => tsTarget('phase6-extensibility'),
} as const;
const adapterOf: Record<Target, string> = { native: 'c', go: 'go', ts: 'ts' };

const tmp = (prefix: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};

/** Source of one walkthrough application, retargeted at the platform copy named `../pf`. */
const appText = (name: string) =>
    readFileSync(join(walkthrough, 'apps', name), 'utf8').replace(
        /platform "\.\.\/step\d"/,
        'platform "../pf"',
    );

type Workspace = {
    root: string;
    request: (target: Target, extra?: Partial<PlatformProjectRequest>) => PlatformProjectRequest;
};

/** A private copy of one step's platform plus one application, under one temporary root. */
function workspace(
    step: string,
    app: string,
    options: { files?: Record<string, string>; manifest?: (json: any) => void } = {},
): Workspace {
    const root = tmp('laminar-phase6-ext-');
    cpSync(join(walkthrough, step), join(root, 'pf'), {
        recursive: true,
        filter: (path) => !/(^|[\\/])laminar_generated($|[\\/])/.test(path),
    });
    mkdirSync(join(root, 'app'));
    for (const [name, text] of Object.entries(options.files ?? {}))
        writeFileSync(join(root, 'pf', name), text);
    if (options.manifest) {
        const path = join(root, 'pf/platform.json');
        const json = JSON.parse(readFileSync(path, 'utf8'));
        options.manifest(json);
        writeFileSync(path, JSON.stringify(json));
    }
    const file = join(root, 'app/main.lm');
    writeFileSync(file, app);
    return {
        root,
        request: (target, extra = {}) =>
            ({
                file,
                text: app,
                sourceId: file,
                target,
                typeErrors: 'strict',
                resolveTarget: target === 'ts' ? fixedTarget.ts : () => detectTarget(target),
                ...extra,
            }) as PlatformProjectRequest,
    };
}

/** The first diagnostic code of a failed toolchain-free emission, or `ok`. */
function emitCode(w: Workspace, target: Target): string {
    try {
        emitProject(prepareProject(w.request(target, { resolveTarget: fixedTarget[target] })));
        return 'ok';
    } catch (error) {
        if (error instanceof CompileError) {
            const first = error.diagnostics[0]!;
            // Boundary failures share one code and carry the specific one as a message prefix.
            return /^(boundary\/[a-z-]+)/.exec(first.message)?.[1] ?? first.code;
        }
        if (error instanceof BackendDiagnostic) return error.code;
        throw error;
    }
}

type Run = { status: number | null; stdout: string; stderr: string };

function run(step: string, app: string, target: Target, environment: Record<string, string> = {}) {
    const w = workspace(step, appText(app));
    const artifact = buildArtifact(prepareProject(w.request(target)), {
        destination: join(w.root, 'build-out'),
        cache: { mode: 'disabled' },
    });
    const result = runArtifact(artifact, {
        args: [],
        environment: { ...process.env, ...environment },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return {
        status: result.status,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
    } as Run;
}

/** Run on every available adapter and require identical results. */
function agree(
    step: string,
    app: string,
    expected: { status: number; stdout: string },
    environment: Record<string, string> = {},
) {
    for (const target of targets) {
        if (!available[target]) continue;
        const result = run(step, app, target, environment);
        expect([target, result.status, result.stdout]).toEqual([
            target,
            expected.status,
            expected.stdout,
        ]);
    }
}

/** Marsaglia xorshift32 from the same seed the three adapters start with. */
function xorshift32(count: number): number[] {
    let x = 2463534242;
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
        x = (x ^ (x << 13)) >>> 0;
        x = (x ^ (x >>> 17)) >>> 0;
        x = (x ^ (x << 5)) >>> 0;
        out.push(x);
    }
    return out;
}

// ---------------------------------------------------------------------------------------------
// 1. The shape of each step's diff.
// ---------------------------------------------------------------------------------------------

function files(dir: string, prefix = ''): string[] {
    return readdirSync(join(dir, prefix)).flatMap((name) => {
        // Derived in-source mirrors are not authored files and are ignored at any depth.
        if (name === 'laminar_generated') return [];
        const path = join(prefix, name);
        return statSync(join(dir, path)).isDirectory() ? files(dir, path) : [path];
    });
}

/** Paths added, removed or changed from one step to the next, relative to the package. */
function diffSteps(from: string, to: string) {
    const a = join(walkthrough, from);
    const b = join(walkthrough, to);
    const before = new Set(files(a));
    const after = new Set(files(b));
    const same = (path: string) => readFileSync(join(a, path)).equals(readFileSync(join(b, path)));
    return {
        added: [...after].filter((path) => !before.has(path)).sort(),
        removed: [...before].filter((path) => !after.has(path)).sort(),
        changed: [...after].filter((path) => before.has(path) && !same(path)).sort(),
    };
}

const manifest = (step: string) =>
    JSON.parse(readFileSync(join(walkthrough, step, 'platform.json'), 'utf8'));

describe('an extension step edits declarations, the manifest and adapters only', () => {
    const steps = [
        { from: 'step0', to: 'step1', module: 'Random', operation: 'Random.nextU32' },
        { from: 'step1', to: 'step2', module: 'Env', operation: 'Env.get' },
    ];
    for (const { from, to, module, operation } of steps) {
        it(`${from} -> ${to} adds ${operation} without touching the compiler`, () => {
            const diff = diffSteps(from, to);
            expect(diff.removed).toEqual([]);
            // The only new file is the declaration of the new module.
            expect(diff.added).toEqual([`${module}.lm`]);
            // Every edit is a declaration, the manifest, or an adapter host file; never the
            // linking wrapper (effects are inferred), the generated bindings or anything outside
            // the platform package. Paths here are package-relative, so `src/` cannot appear.
            for (const path of diff.changed)
                expect(path).toMatch(
                    /^(platform\.lm|platform\.json|Driver\.lm|host\/(c\/main\.c|go\/main\.go|ts\/host\.ts))$/,
                );
            expect(diff.changed).not.toContain('entry.lm');
            // Every adapter implements the new operation.
            for (const adapter of ['c/main.c', 'go/main.go', 'ts/host.ts'])
                expect(diff.changed).toContain(`host/${adapter}`);

            // The manifest change is exactly: one module, and one new operation per adapter.
            const [before, after] = [manifest(from), manifest(to)];
            expect(after.modules.filter((name: string) => !before.modules.includes(name))).toEqual([
                module,
            ]);
            expect(after.modules.length).toBe(before.modules.length + 1);
            expect(after.adapters.map((x: any) => x.profile)).toEqual(
                before.adapters.map((x: any) => x.profile),
            );
            for (const [index, adapter] of after.adapters.entries()) {
                const old = before.adapters[index];
                const added = Object.keys(adapter.operations).filter(
                    (key) => !(key in old.operations),
                );
                expect(added).toEqual([operation]);
                for (const key of Object.keys(old.operations))
                    expect(adapter.operations[key]).toBe(old.operations[key]);
                // Nothing else about the adapter moves.
                expect({ ...adapter, operations: 0 }).toEqual({ ...old, operations: 0 });
            }
        });
    }

    it('binds every manifest operation to an exported ts-node host function', () => {
        // A missing ts-node symbol is not a build error (it is `f is not a function` at the first
        // call), whereas C and Go fail to compile; see the plan's finding F5.
        for (const step of ['step0', 'step1', 'step2', 'step3']) {
            const host = readFileSync(join(walkthrough, step, 'host/ts/host.ts'), 'utf8');
            const adapter = manifest(step).adapters.find((a: any) => a.profile === 'ts-node');
            for (const symbol of Object.values<string>(adapter.operations))
                expect(host).toMatch(new RegExp(`export (function|const) ${symbol}\\b`));
        }
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Every step builds and agrees on every adapter; step 3 is rejected the same way everywhere.
// ---------------------------------------------------------------------------------------------

describe('toolchain-free emission', () => {
    for (const [step, app] of [
        ['step0', 'hello.lm'],
        ['step1', 'draws.lm'],
        ['step2', 'env.lm'],
    ] as const)
        it(`${step} emits for C, Go and ts-node`, () => {
            const w = workspace(step, appText(app));
            for (const target of targets) expect(emitCode(w, target)).toBe('ok');
        });
});

describe('execution parity across C, Go and ts-node', () => {
    const hello = { status: 0, stdout: 'hello from the walkthrough platform\n' };

    it('step 0: the starting platform prints', () => agree('step0', 'hello.lm', hello));

    it('step 1: the scalar operation returns the same deterministic sequence', () => {
        const [a, b, c] = xorshift32(3);
        agree('step1', 'draws.lm', {
            status: 0,
            stdout: `first ${a}\nsecond ${b}\nthird ${c}\n`,
        });
    });

    it('step 2: a checked error and a Unicode String result agree', () => {
        agree(
            'step2',
            'env.lm',
            {
                status: 0,
                stdout:
                    'greeting: héllo ✓\n' +
                    'not found: WALKTHROUGH_MISSING\n' +
                    'invalid: name must not contain = or NUL\n',
            },
            { WALKTHROUGH_GREETING: 'héllo ✓' },
        );
    });

    it('step 2: an uncaught checked error reaches the driver, which maps it to an exit code', () => {
        agree('step2', 'env-escape.lm', { status: 66, stdout: 'before\n' });
        agree('step2', 'env-invalid.lm', { status: 64, stdout: 'before\n' });
    });

    it('older applications keep working unchanged after each extension', () => {
        // `hello.lm` never mentions Random or Env; widening the contract must not break it.
        for (const step of ['step1', 'step2']) agree(step, 'hello.lm', hello);
    });
});

describe('step 3: a payload union', () => {
    // Before platform unions the boundary refused this declaration on every adapter with
    // `boundary/unsupported-type`; building step 3 was compiler work, not author work. That
    // historical behavior is still asserted below, against the phase-6 compiler built from
    // `PHASE6_BASE`. The current compiler accepts and emits the declaration, so step 3 is now
    // the walkthrough's example of what an author does once the compiler supports unions:
    // declare a union, implement it on each adapter with the generated constructors and
    // inspection helpers, and run it.
    it('is accepted by the checker and by the boundary on every adapter', () => {
        const w = workspace('step3', appText('union-attempt.lm'));
        for (const target of targets) expect(emitCode(w, target)).toBe('ok');
    });

    it('edits only declarations, the manifest and the adapters, relative to step 2', () => {
        const diff = diffSteps('step2', 'step3');
        expect(diff.removed).toEqual([]);
        expect(diff.added).toEqual([]);
        for (const path of diff.changed)
            expect(path).toMatch(
                /^(Env\.lm|platform\.json|host\/(c\/main\.c|go\/main\.go|ts\/host\.ts))$/,
            );
        for (const adapter of ['c/main.c', 'go/main.go', 'ts/host.ts'])
            expect(diff.changed).toContain(`host/${adapter}`);
        const [before, after] = [manifest('step2'), manifest('step3')];
        for (const [index, adapter] of after.adapters.entries()) {
            const old = before.adapters[index];
            expect(
                Object.keys(adapter.operations).filter((key) => !(key in old.operations)),
            ).toEqual(['Env.lookup', 'Env.describe']);
            expect({ ...adapter, operations: 0 }).toEqual({ ...old, operations: 0 });
        }
    });

    // Both cases, through real hosts: the host builds `Found("héllo ✓")` and `Missing()` with the
    // generated constructors (a hosted result), and inspects the same two values on the way back
    // (a hosted parameter). C, Go and ts-node must print the same text. The walkthrough has no
    // browser adapter; the browser profile runs the same union corpus in
    // test/boundary/union-conformance.test.ts.
    const lookupOutput = 'found: héllo ✓\nmissing\nhost saw: Found(héllo ✓)\nhost saw: Missing\n';
    it('constructs and inspects both cases on every available adapter', () => {
        agree(
            'step3',
            'lookup.lm',
            { status: 0, stdout: lookupOutput },
            { WALKTHROUGH_GREETING: 'héllo ✓' },
        );
    });

    it('keeps the earlier applications working unchanged', () => {
        agree('step3', 'hello.lm', {
            status: 0,
            stdout: 'hello from the walkthrough platform\n',
        });
        agree(
            'step3',
            'env.lm',
            {
                status: 0,
                stdout:
                    'greeting: héllo ✓\nnot found: WALKTHROUGH_MISSING\n' +
                    'invalid: name must not contain = or NUL\n',
            },
            { WALKTHROUGH_GREETING: 'héllo ✓' },
        );
        agree('step3', 'env-escape.lm', { status: 66, stdout: 'before\n' });
    });

    // Each shape an author might reach for, with the diagnostic the boundary gives. Everything
    // outside the wire subset is compiler work (a wire layout, generated bindings and converters
    // in every backend); the accepted rows are the in-subset alternatives.
    const probe = (signature: string) =>
        workspace('step2', appText('hello.lm'), {
            files: {
                'Env.lm': readFileSync(join(walkthrough, 'step2/Env.lm'), 'utf8').replace(
                    /\n}\n$/,
                    `\n    ${signature}\n}\n`,
                ),
            },
            manifest: (json) => {
                for (const adapter of json.adapters)
                    adapter.operations['Env.probe'] =
                        adapter.profile === 'c-native'
                            ? 'host_env_probe'
                            : adapter.profile === 'go-native'
                              ? 'EnvProbe'
                              : 'envProbe';
            },
        });
    const rejected: [string, string, string][] = [
        [
            'an Option result',
            'hosted probe :: (String) ={!Read}> Option(String)',
            'boundary/unsupported-nominal',
        ],
        ['a tuple', 'hosted probe :: () ={!Read}> (Int, String)', 'boundary/unsupported-tuple'],
    ];
    const accepted: [string, string][] = [
        [
            'a closed record carrying a presence flag (the union workaround)',
            'hosted probe :: (String) ={!Read}> {found: Bool, value: String}',
        ],
        ['Vector(U8)', 'hosted probe :: (String) ={!Read}> Vector(U8)'],
        ['a payload union result', 'hosted probe :: (String) ={!Read}> [Found(String), Missing]'],
        ['a payload union parameter', 'hosted probe :: ([Found(String), Missing]) ={!Read}> ()'],
        // Lists and vectors were rejected here until platform unions 03 made them transferable.
        ['a List result', 'hosted probe :: () ={!Read}> List(String)'],
        ['a Vector of Strings', 'hosted probe :: () ={!Read}> Vector(String)'],
        [
            'a list of records parameter and result',
            'hosted probe :: (List({id: Int, name: String})) ={!Read}> List({id: Int, name: String})',
        ],
        ['a record parameter', 'hosted probe :: ({a: Int, b: String}) ={!Read}> ()'],
        // Nominal sums and recursive types were rejected here until platform unions 04 made them transferable.
        [
            'a recursive union through a list',
            'type Tree = [Leaf(Int), Branch(List(Tree))]\n    hosted probe :: (Tree) ={!Read}> Tree',
        ],
        [
            'direct recursion',
            'type Chain = [End, Link(Int, Chain)]\n    hosted probe :: (Chain) ={!Read}> Chain',
        ],
        [
            'a nominal sum',
            'type Msg = [Add(String), Done, Remove(Int)]\n    hosted probe :: (Msg) ={!Read}> Msg',
        ],
        [
            'a generic recursive sum',
            'type Node(m) = [Text(String), Column(List(Node(m))), Button(String, m)]\n    hosted probe :: (Node(Int)) ={!Read}> Node(Int)',
        ],
        [
            'a checked error union with payloads (errors are transported, values are not)',
            'hosted probe :: (String) ={[Missing, Found(String)]}> ()',
        ],
    ];
    for (const [name, signature, code] of rejected)
        it(`rejects ${name} on every adapter with ${code}`, () => {
            const w = probe(signature);
            // `Option` crosses on the TypeScript adapters only (a stop-gap of platform unions 04, stage 6,
            // because tea-ui's `Model` holds options; task 07 owns the real design). The others still refuse it.
            const tsOption = name === 'Option(Int)' || name === 'an Option result';
            for (const target of targets)
                expect(emitCode(w, target)).toBe(tsOption && target === 'ts' ? 'ok' : code);
        });
    for (const [name, signature] of accepted)
        it(`accepts ${name}`, () => {
            const w = probe(signature);
            for (const target of targets) expect(emitCode(w, target)).toBe('ok');
        });
});

// ---------------------------------------------------------------------------------------------
// 3. The gate: steps 1 and 2 with the compiler from the commit that opened phase 6.
// ---------------------------------------------------------------------------------------------

const git = (args: string[], input?: Buffer) =>
    spawnSync('git', args, { cwd: repoRoot, input, maxBuffer: 1 << 30 });
const baseAvailable = git(['cat-file', '-e', `${PHASE6_BASE}^{commit}`]).status === 0;
if (!baseAvailable && process.env.LAMINAR_REQUIRE_EXTENSIBILITY)
    throw Error(
        `LAMINAR_REQUIRE_EXTENSIBILITY is set but commit ${PHASE6_BASE} is not available; ` +
            'fetch the full history (actions/checkout with fetch-depth: 0)',
    );

/**
 * The `node_modules` holding this checkout's dependencies: normally `<repo>/node_modules`, but in
 * a git worktree of a checkout whose packages were installed elsewhere that directory is empty
 * and they resolve from a parent, so walk up to the first one that has the formatter dependency
 * (stage-3 finding G9).
 */
function dependencies(): string {
    for (let dir = repoRoot; dir !== join(dir, '..'); dir = join(dir, '..'))
        if (existsSync(join(dir, 'node_modules', 'oxfmt'))) return join(dir, 'node_modules');
    return join(repoRoot, 'node_modules');
}

/** `src/` and everything else at the base commit, with this checkout's dependencies. */
let pristineRoot: string | undefined;
function pristine(): string {
    if (pristineRoot) return pristineRoot;
    const root = tmp('laminar-phase6-base-');
    const archive = git(['archive', '--format=tar', PHASE6_BASE]);
    if (archive.status !== 0) throw Error(`git archive failed: ${archive.stderr}`);
    const extract = spawnSync('tar', ['-x', '-C', root], {
        input: archive.stdout,
        maxBuffer: 1 << 30,
    });
    if (extract.status !== 0) throw Error(`tar failed: ${extract.stderr}`);
    symlinkSync(dependencies(), join(root, 'node_modules'));
    return (pristineRoot = root);
}

/** The walkthrough platform and its applications, in the syntax of the base commit. */
let oldWalkthroughRoot: string | undefined;
function oldWalkthrough(): string {
    if (oldWalkthroughRoot) return oldWalkthroughRoot;
    const root = join(tmp('laminar-phase6-walkthrough-'), 'author-walkthrough');
    cpSync(walkthrough, root, { recursive: true });
    openingSpelling(root);
    return (oldWalkthroughRoot = root);
}

/** `laminar <command>` from the pristine tree against an example application of this checkout. */
function pristineLaminar(command: 'run' | 'check', app: string, target?: Target) {
    const args = [join(pristine(), 'cli/laminar.ts'), command, join(oldWalkthrough(), 'apps', app)];
    if (target) args.push('--target', target);
    const result = spawnSync(process.execPath, args, {
        cwd: pristine(),
        encoding: 'utf8',
        env: {
            ...process.env,
            LAMINAR_BUILD_CACHE: '0',
            WALKTHROUGH_GREETING: 'héllo ✓',
        },
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe.skipIf(!baseAvailable)(
    `the phase-6 compiler (${PHASE6_BASE.slice(0, 7)}) builds steps 1 and 2`,
    () => {
        it('is the compiler of the opening commit, not this checkout', () => {
            // Before and after. This assertion is deliberately historical: the pristine compiler
            // (PHASE6_BASE, before platform unions) checks the step-3 declaration but rejects it
            // at the boundary with `boundary/unsupported-type`, whereas the current compiler
            // accepts and runs it (see "step 3: a payload union" above, which asserts the
            // current behavior). Keeping both proves the runner below really is a compiler
            // without any later extension, and that steps 1-2 needed no compiler change while
            // step 3 did. The same compiler also rejects `List`/`Vector(t)` (lists, platform
            // unions 03), which the current compiler accepts.
            const result = pristineLaminar('check', 'union-attempt.lm');
            expect(result.status).toBe(0); // the checker accepts the declaration ...
            const emitted = spawnSync(
                process.execPath,
                [
                    join(pristine(), 'cli/laminar.ts'),
                    'emit',
                    join(oldWalkthrough(), 'apps/union-attempt.lm'),
                    '--target',
                    'ts',
                    '-o',
                    join(tmp('laminar-phase6-emit-'), 'out'),
                ],
                {
                    cwd: pristine(),
                    encoding: 'utf8',
                    env: { ...process.env, LAMINAR_BUILD_CACHE: '0' },
                },
            );
            expect(emitted.status).not.toBe(0); // ... and the boundary rejects it
            expect(emitted.stdout + emitted.stderr).toContain('boundary/unsupported-type');
        });

        const cases: [string, string, number, string][] = [
            [
                'step 1: scalar operation',
                'draws.lm',
                0,
                xorshift32(3)
                    .map((n, i) => `${['first', 'second', 'third'][i]} ${n}\n`)
                    .join(''),
            ],
            [
                'step 2: checked error and string result',
                'env.lm',
                0,
                'greeting: héllo ✓\nnot found: WALKTHROUGH_MISSING\ninvalid: name must not contain = or NUL\n',
            ],
            ['step 2: uncaught checked error', 'env-escape.lm', 66, 'before\n'],
        ];
        for (const target of targets)
            for (const [name, app, status, stdout] of cases)
                it.skipIf(!available[target])(`${name} (${adapterOf[target]} adapter)`, () => {
                    const result = pristineLaminar('run', app, target);
                    expect([result.status, result.stdout]).toEqual([status, stdout]);
                });
    },
);
