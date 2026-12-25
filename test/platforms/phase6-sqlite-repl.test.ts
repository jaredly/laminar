// Stage 4 of docs/plans/platforms-plan-phase6.md: `sqlite-repl` (examples/platforms/sqlite-repl),
// a host-owned database lent to repeated entries. The first compiler-touching stage of the phase:
// borrowed resource parameters on exported wrappers, an adapter-declared `repeatable` entry
// policy for embedded native and node products, and a ts-node re-entry guard.
//
//   1. layout and contract     toolchain-free: adapters, product and entry policy, exposure, the
//                              files shared byte for byte with `sqlite`, the manifest rules
//   2. the compiler boundary   what the phase-6 opening compiler rejects (the work this stage
//                              did), and what still stays rejected
//   3. execution               C and ts-node, ordinary+strict and optimized+deferred, one table
//                              of request scripts: state persisting between entries, failing
//                              requests rolling back, stale and closed handles, overlapping
//                              entries, an unexpected failure and a fresh instance
//   4. what an entry leaves    a leaked statement is finalized with its entry and reported at
//      behind                  exit; a refused entry ends nothing; a dishonest host proves both
//
// The embedding hosts (host/c/main.c, host/ts/driver.ts) are line-oriented repls with one
// protocol; see the platform Readme. Execution is skipped per missing toolchain unless
// LAMINAR_REQUIRE_SQLITE=1, which the CI job sets; the toolchain-free parts always run.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { foreignName } from '@/src/platform/foreign-names.ts';
import {
    buildArtifact,
    emitProject,
    prepareProject,
    runProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { runArtifact } from '@/src/boundary/index.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { BackendDiagnostic, tsTarget } from '@/src/backend/target.ts';
import { CompileError } from '@/src/frontend.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget } from '../boundary/helpers.ts';
import { declaredOperations, openingSpelling } from './opening-spelling.ts';
import { resolvedAdapters } from './resolved-manifest.ts';

setDefaultTimeout(900_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const examples = join(repoRoot, 'examples/platforms');
const replRoot = join(examples, 'sqlite-repl');
const platformDir = join(replRoot, 'platform');
const appsDir = join(replRoot, 'apps');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};

type Target = 'native' | 'ts';
const targets: readonly Target[] = ['native', 'ts'];
const adapterName: Record<Target, string> = { native: 'c', ts: 'ts' };

const nodeHasSqlite =
    spawnSync(
        'node',
        [
            '--disable-warning=ExperimentalWarning',
            '-e',
            "process.exit(Number(process.versions.node.split('.')[0]) >= 24 && require('node:sqlite') ? 0 : 1)",
        ],
        { encoding: 'utf8' },
    ).status === 0;
const available: Record<Target, boolean> = {
    native: backendAvailable('native'),
    ts: nodeHasSqlite,
};
if (process.env.LAMINAR_REQUIRE_SQLITE)
    for (const target of targets)
        if (!available[target]) throw Error(`LAMINAR_REQUIRE_SQLITE needs the ${target} toolchain`);

const fixedTarget = {
    native: () => cNativeTarget,
    ts: () => tsTarget('phase6-sqlite-repl'),
} as const;

function request(
    file: string,
    target: Target | 'go',
    extra: Partial<PlatformProjectRequest> = {},
): PlatformProjectRequest {
    return {
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target,
        typeErrors: 'strict',
        resolveTarget: target === 'ts' ? fixedTarget.ts : () => detectTarget(target as 'native'),
        ...extra,
    } as PlatformProjectRequest;
}

/** The first diagnostic code of a failed toolchain-free emission, or `ok`. */
function codeOf(
    file: string,
    target: Target = 'native',
    extra: Partial<PlatformProjectRequest> = {},
) {
    try {
        emitProject(
            prepareProject(request(file, target, { resolveTarget: fixedTarget[target], ...extra })),
        );
        return 'ok';
    } catch (error) {
        if (error instanceof CompileError) {
            const first = error.diagnostics[0]!;
            return /^(boundary\/[a-z-]+)/.exec(first.message)?.[1] ?? first.code;
        }
        if (error instanceof BackendDiagnostic) return error.code;
        throw error;
    }
}

// ---------------------------------------------------------------------------------------------
// Workspaces: a private copy of the platform (without the vendored sources unless the build
// needs them) plus applications.
// ---------------------------------------------------------------------------------------------

type Workspace = { root: string; platform: string; app: (name: string, text: string) => string };

function workspace(options: { vendor?: boolean; manifest?: (json: any) => void } = {}): Workspace {
    const root = tmp('laminar-phase6-repl-ws-');
    const platform = join(root, 'platform');
    cpSync(platformDir, platform, {
        recursive: true,
        filter: (source) =>
            options.vendor === true || !source.endsWith(join('host', 'c', 'vendor')),
    });
    if (options.manifest) {
        const path = join(platform, 'platform.json');
        const json = JSON.parse(readFileSync(path, 'utf8'));
        options.manifest(json);
        writeFileSync(path, JSON.stringify(json, null, 4));
    }
    mkdirSync(join(root, 'apps'));
    return {
        root,
        platform,
        app: (name, text) => {
            const file = join(root, 'apps', `${name}.lm`);
            writeFileSync(file, text);
            return file;
        },
    };
}

const HEADER = `app { pf: platform "../platform" }
import pf.Db
import pf.Log
import pf.Sql
import pf.Stmt
import pf.Query

handle :: (mut ~Db, String) ={Db.Error, !Sql.Read, !Sql.Write, !Log.Write}> String
`;

// ---------------------------------------------------------------------------------------------
// 1. Layout and contract
// ---------------------------------------------------------------------------------------------

describe('the sqlite-repl platform: layout and contract', () => {
    const manifest = JSON.parse(readFileSync(join(platformDir, 'platform.json'), 'utf8'));
    const resolved = resolvedAdapters(join(platformDir, 'platform.json'));

    it('advertises C and ts-node, both embedded products with a repeatable entry policy', () => {
        expect(manifest.id).toBe('local:sqlite-repl');
        expect(
            Object.entries(resolved).map(([profile, a]) => [profile, a.product, a.entryPolicy]),
        ).toEqual([
            ['c-native', 'embedded', 'repeatable'],
            ['ts-node', 'embedded', 'repeatable'],
        ]);
        expect(manifest.entries).toEqual(['platformHandle']);
    });

    it('binds no operation that opens or closes a database', () => {
        for (const adapter of Object.values(manifest.adapters))
            expect(adapter).not.toHaveProperty('operations');
        // The part's host-side functions are exported beside the operations: none has the name of an
        // operation, and the file with the hosted `Db.open` and `Db.close` is not part of this
        // platform.
        const part = readFileSync(join(platformDir, 'host/ts/sqlite_part.ts'), 'utf8');
        const operations = declaredOperations(platformDir);
        const symbols = operations.map((name) => foreignName(name, 'ts-node'));
        for (const symbol of ['connect', 'openDatabase', 'closeDatabase', 'destroy', 'entryEnd']) {
            expect(part).toMatch(new RegExp(`^export (function|const) ${symbol}\\b`, 'm'));
            expect(symbols).not.toContain(symbol);
        }
        expect(operations.filter((name) => /\.(open|close)$/.test(name))).toEqual([]);
        for (const file of ['c/sqlite_open.c', 'c/sqlite_open.h', 'ts/sqlite_open.ts'])
            expect(existsSync(join(platformDir, 'host', file))).toBe(false);
        expect(readFileSync(join(platformDir, 'Db.lm'), 'utf8')).not.toMatch(
            /hosted (open|close)\b/,
        );
    });

    it('binds every operation and entry in both adapters (stage-0 finding F5)', () => {
        const read = (path: string) => readFileSync(join(platformDir, path), 'utf8');
        // `host.ts` re-exports the part, so a symbol must be defined in exactly one of the two.
        const ts = ['host/ts/host.ts', 'host/ts/sqlite_part.ts'].map(read);
        expect(ts[0]).toContain("export * from './sqlite_part.js';");
        const driver = read('host/ts/driver.ts');
        const c: string[] = manifest.adapters['c-native'].assembly.sources
            .filter((path: string) => !path.endsWith('sqlite_amalgamation.c'))
            .map(read);
        expect(c.length).toBe(2);
        // The names come from the declarations: `Module.name` in each module file.
        const operations = declaredOperations(platformDir);
        expect(operations.length).toBe(23);
        for (const name of operations) {
            const tsSymbol = foreignName(name, 'ts-node')!;
            const definition = new RegExp(`^export (function|const) ${tsSymbol}\\b`, 'm');
            expect([tsSymbol, ts.filter((text) => definition.test(text)).length]).toEqual([
                tsSymbol,
                1,
            ]);
            // One source defines the C symbol, and the same source puts it in the host table (as
            // an initializer in the shell, by assignment in the part's bind function).
            const symbol = foreignName(name, 'c-native')!;
            const defining = c.filter((text) => text.includes(`static lm_status ${symbol}(`));
            expect([symbol, defining.length]).toEqual([symbol, 1]);
            expect(defining[0]).toMatch(new RegExp(`(\\.|->)${symbol} = ${symbol}\\b`));
        }
        expect(driver).toContain('platformHandle(handle, request)');
        expect(read('host/c/main.c')).toContain('platform_handle(r->instance');
    });

    it('rejects --target go with the adapter list, before any toolchain probe', () => {
        const file = join(appsDir, 'repl.lm');
        let probed = false;
        try {
            prepareProject(
                request(file, 'go', {
                    resolveTarget: () => {
                        probed = true;
                        throw Error('probed');
                    },
                }),
            );
            throw Error('expected a rejection');
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            const first = (error as CompileError).diagnostics[0]!;
            expect(first.code).toBe('platform/unsupported-adapter');
            expect(first.message).toEndWith('; supported: c-native, ts-node');
        }
        expect(probed).toBe(false);
    });

    it('is an embedded product: `run` refuses it before building anything', () => {
        const project = prepareProject(request(join(appsDir, 'repl.lm'), 'ts'));
        expect(project.product).toBe('embedded');
        expect(() => runProject(project)).toThrow(/embedding host/);
    });

    it('checks the application and every other application of the stage', () => {
        for (const name of ['repl', 'trap'])
            for (const target of targets) {
                // `trap` has a deliberate type error: it checks only when deferred.
                const typeErrors = name === 'trap' ? 'defer' : 'strict';
                expect(codeOf(join(appsDir, `${name}.lm`), target, { typeErrors })).toBe('ok');
            }
        expect(codeOf(join(appsDir, 'trap.lm'), 'ts', { typeErrors: 'strict' })).not.toBe('ok');
    });

    it('shares its SQL modules, SQLite part and vendored sources byte for byte with the sqlite platform', () => {
        const shared = [
            'Sql.lm',
            'Value.lm',
            'Stmt.lm',
            'Query.lm',
            'host/c/sqlite_part.h',
            'host/c/sqlite_part_internal.h',
            'host/c/sqlite_part.c',
            'host/ts/sqlite_part.ts',
            'host/c/sqlite_amalgamation.c',
            'host/c/vendor/sqlite3.c',
            'host/c/vendor/sqlite3.h',
            'host/c/vendor/Readme.md',
        ];
        for (const file of shared)
            expect(
                readFileSync(join(platformDir, file)).equals(
                    readFileSync(join(examples, 'sqlite/platform', file)),
                ),
            ).toBe(true);
    });

    describe('the entry policy is validated against the product', () => {
        const edit = (change: (adapter: any) => void) =>
            workspace({
                manifest: (json) => change(json.adapters['ts-node']),
            });
        const app = (w: Workspace) =>
            w.app('main', `${HEADER}fn handle(mut ~db, request) { request }\n`);

        it('accepts the manifest as shipped', () => {
            const w = edit(() => {});
            expect(codeOf(app(w), 'ts')).toBe('ok');
        });

        it('rejects `repeatable` on an executable product', () => {
            const w = edit((a) => {
                a.product = 'executable';
            });
            expect(codeOf(app(w), 'ts')).toBe('platform/entry-policy');
        });

        it('rejects an unknown policy', () => {
            const w = edit((a) => {
                a.entryPolicy = 'many';
            });
            expect(codeOf(app(w), 'ts')).toBe('platform/config');
        });

        it('`single` on an embedded product is accepted and changes the build identity', () => {
            const base = prepareProject(request(app(edit(() => {})), 'ts')).validate();
            const single = prepareProject(
                request(
                    app(
                        edit((a) => {
                            a.entryPolicy = 'single';
                        }),
                    ),
                    'ts',
                ),
            ).validate();
            expect(base.ok && single.ok).toBe(true);
            if (base.ok && single.ok) {
                expect(base.value.conventions.entryPolicy).toBe('repeatable');
                expect(single.value.conventions.entryPolicy).toBe('single');
                expect(base.value.abiFingerprint).not.toBe(single.value.abiFingerprint);
            }
        });
    });

    describe('what an application cannot do with the lent handle', () => {
        const attempt = (name: string, text: string) => {
            const w = workspace();
            return codeOf(w.app(name, `${HEADER}${text}`), 'ts');
        };

        it('has no way to open or close a database', () => {
            expect(
                attempt(
                    'open',
                    'fn handle(mut ~db, request) { let mut other = Db.open(":memory:")\n request }\n',
                ),
            ).toBe('unknown-member');
            expect(
                attempt('close', 'fn handle(mut ~db, request) { Db.close(db)\n request }\n'),
            ).toBe('unknown-member');
        });

        it('cannot keep the borrow in a closure, duplicate it or hand it back', () => {
            expect(
                attempt(
                    'capture',
                    'fn handle(mut ~db, request) {\n let f = fn () { Db.liveStatements(~db) }\n "${f()}"\n}\n',
                ),
            ).toBe('borrowed-capture');
            expect(
                attempt(
                    'dup',
                    'fn handle(mut ~db, request) {\n let copy = dup(~db)\n request\n}\n',
                ),
            ).toBe('dup-linear');
        });

        it('cannot name the entry wrapper, which is appended by the platform', () => {
            expect(
                attempt(
                    'wrapper',
                    'fn handle(mut ~db, request) { platformHandle(~db, request).body }\n',
                ),
            ).not.toBe('ok');
        });
    });

    describe('the wrapper rules the compiler enforces (stage 0 table, amended)', () => {
        // Only `~R` on a wrapper parameter is new; the other placements stay rejected. The
        // platform-level cases are in phase6-stage0.test.ts ('owned resource parameter and a
        // resource result'). Here: the lens form must be a plain borrow.
        it('the shipped wrapper takes exactly one borrowed handle and a string', () => {
            const project = prepareProject(request(join(appsDir, 'repl.lm'), 'native'));
            const validated = project.validate();
            expect(validated.ok).toBe(true);
            if (validated.ok) {
                const [root] = validated.value.roots;
                expect(root!.ownership.parameters).toEqual(['borrowed', 'shared']);
                expect(root!.errors.cases).toEqual([]);
            }
        });
    });
});

// ---------------------------------------------------------------------------------------------
// 2. The compiler boundary: the compiler that opened phase 6 cannot build this platform
// ---------------------------------------------------------------------------------------------

const PHASE6_BASE = '22c11aab063f937eadcc5cf871c7bc056f988435';
const git = (args: string[], input?: Buffer) =>
    spawnSync('git', args, { cwd: repoRoot, input, maxBuffer: 1 << 30 });
const baseAvailable = git(['cat-file', '-e', `${PHASE6_BASE}^{commit}`]).status === 0;
if (!baseAvailable && process.env.LAMINAR_REQUIRE_SQLITE)
    throw Error(`LAMINAR_REQUIRE_SQLITE is set but commit ${PHASE6_BASE} is not available`);

/** The `node_modules` holding this checkout's dependencies (a worktree resolves them upward). */
function dependencies(): string {
    for (let dir = repoRoot; dir !== join(dir, '..'); dir = join(dir, '..'))
        if (existsSync(join(dir, 'node_modules', 'oxfmt'))) return join(dir, 'node_modules');
    return join(repoRoot, 'node_modules');
}

let pristineRoot: string | undefined;
function pristine(): string {
    if (pristineRoot) return pristineRoot;
    const root = tmp('laminar-phase6-repl-base-');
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

describe.skipIf(!baseAvailable)(
    `the compiler of the opening commit (${PHASE6_BASE.slice(0, 7)}) cannot build sqlite-repl`,
    () => {
        // Host-owned lending is compiler work (src/boundary/transfer.ts and the C and TypeScript
        // lowerings), unlike every stage before it: the platform is declarations plus adapters,
        // but the entry wrapper needs a borrowed resource parameter. The pristine compiler says
        // so with the stage-0 diagnostic.
        for (const target of targets)
            it(`rejects the lent handle on ${adapterName[target]} with boundary/lens`, () => {
                const out = tmp('laminar-phase6-repl-pristine-');
                // The opening commit reads the lens spellings of that time.
                const old = join(out, 'sqlite-repl');
                cpSync(replRoot, old, { recursive: true });
                openingSpelling(old);
                const result = spawnSync(
                    process.execPath,
                    [
                        join(pristine(), 'cli/laminar.ts'),
                        'emit',
                        join(old, 'apps', 'repl.lm'),
                        '--mode',
                        'dual',
                        '--type-errors',
                        'strict',
                        '--target',
                        target,
                        '-o',
                        join(out, 'artifact'),
                    ],
                    {
                        cwd: pristine(),
                        encoding: 'utf8',
                        env: { ...process.env, LAMINAR_BUILD_CACHE: '0' },
                    },
                );
                expect(result.status).not.toBe(0);
                expect(`${result.stdout}${result.stderr}`).toContain('boundary/lens');
            });
    },
);

// ---------------------------------------------------------------------------------------------
// 3. Execution
// ---------------------------------------------------------------------------------------------

type Mode = { optimize: boolean; typeErrors: 'strict' | 'defer' };
const modeName = (mode: Mode) =>
    `${mode.optimize ? 'optimized' : 'ordinary'}+${mode.typeErrors === 'strict' ? 'strict' : 'deferred'}`;
const MODES: readonly Mode[] = [
    { optimize: false, typeErrors: 'strict' },
    { optimize: true, typeErrors: 'defer' },
];

type Built = ReturnType<typeof buildArtifact>;
const buildRoot = tmp('laminar-phase6-repl-build-');
let buildCounter = 0;
const builds = new Map<string, Built>();

function build(
    file: string,
    target: Target,
    mode: Mode,
    extra: Partial<PlatformProjectRequest> = {},
): Built {
    const key = `${file}|${target}|${mode.optimize}|${mode.typeErrors}`;
    let built = extra.sourceId ? undefined : builds.get(key);
    if (!built) {
        built = buildArtifact(
            prepareProject(
                request(file, target, {
                    optimize: mode.optimize,
                    typeErrors: mode.typeErrors,
                    ...extra,
                }),
            ),
            {
                destination: join(buildRoot, String(buildCounter++)),
                optimize: mode.optimize,
                cache: { mode: 'disabled' },
            },
        );
        if (!extra.sourceId) builds.set(key, built);
    }
    return built;
}

type Run = { status: number | null; stdout: string[]; stderr: string };

/** Runs the repl host: one request per line on stdin, one reply per line on stdout. */
function repl(artifact: Built, script: readonly string[], args: string[] = []): Run {
    const result = runArtifact(artifact, {
        args,
        stdin: script.length ? `${script.join('\n')}\n` : '',
        environment: { ...process.env },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    const out = result.stdout ?? '';
    return {
        status: result.status,
        stdout: out === '' ? [] : out.replace(/\n$/, '').split('\n'),
        stderr: result.stderr ?? '',
    };
}

/** A line starting with `~` matches by prefix (engine wording after the stable start differs). */
function expectLines(actual: readonly string[], expected: readonly string[]) {
    expect(actual.length).toBe(expected.length);
    expected.forEach((line, index) => {
        if (line.startsWith('~')) expect(actual[index]!.startsWith(line.slice(1))).toBe(true);
        else expect(actual[index]).toBe(line);
    });
}

type Script = {
    name: string;
    app?: string;
    /** Run on a fresh database file (so a second run can see what the first left). */
    file?: boolean;
    script: string[];
    stdout: string[];
    status?: number;
    /** Substrings stderr must contain; when absent stderr must be empty. */
    stderr?: string[];
    modes?: readonly Mode[];
};

const T = 'CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT NOT NULL UNIQUE)';
const SCRIPTS: Script[] = [
    {
        name: 'state persists between entries',
        script: [
            T,
            "INSERT INTO t(v) VALUES ('héllo ✓'),('b')",
            'SELECT id, v FROM t ORDER BY id',
            "UPDATE t SET v = 'c' WHERE id = 2",
            'SELECT v FROM t WHERE id = 2',
            '!changes',
            'DELETE FROM t WHERE id = 99',
            'SELECT count(*) FROM t',
            '!ping',
            '!live',
        ],
        stdout: [
            'ok ok 0',
            'ok ok 2',
            'ok 1|héllo ✓\\n2|b',
            'ok ok 1',
            'ok c',
            'ok 1',
            'ok ok 0',
            'ok 2',
            'ok pong',
            'live db=1 stmt=0',
        ],
    },
    {
        name: 'a failing request rolls back and does not poison the next one',
        script: [
            T,
            "INSERT INTO t(id, v) VALUES (1, 'one')",
            "INSERT INTO t(id, v) VALUES (2, 'two'); INSERT INTO t(id, v) VALUES (1, 'dup')",
            'SELECT count(*) FROM t',
            'SELEC bad',
            "INSERT INTO t(v) VALUES ('three')",
            'SELECT id, v FROM t ORDER BY id',
            'INSERT INTO nope VALUES (1)',
            'INSERT INTO t(v) VALUES (NULL)',
            "INSERT INTO t(v) VALUES ('one')",
            'SELECT count(*) FROM t',
            '!live',
        ],
        stdout: [
            'ok ok 0',
            'ok ok 1',
            '~error Constraint UNIQUE constraint failed: t.id',
            'ok 1',
            '~error Syntax near "SELEC"',
            'ok ok 1',
            'ok 1|one\\n2|three',
            '~error Syntax no such table: nope',
            '~error Constraint NOT NULL constraint failed: t.v',
            '~error Constraint UNIQUE constraint failed: t.v',
            'ok 2',
            'live db=1 stmt=0',
        ],
    },
    {
        name: 'stale, closed, reopened and foreign handles are detected',
        file: true,
        script: [
            T,
            "INSERT INTO t(v) VALUES ('x')",
            '!close',
            'SELECT 1',
            '!stale SELECT 1',
            '!stale !changes',
            '!open',
            '!stale SELECT 1',
            'SELECT count(*) FROM t',
            '!wrongkind SELECT 1',
            '!close',
            '!close',
            '!ping',
            '!live',
        ],
        stdout: [
            'ok ok 0',
            'ok ok 1',
            'closed 0',
            'refused stale database handle',
            'error Misuse stale database handle',
            'error Misuse stale database handle',
            'opened',
            'error Misuse stale database handle',
            'ok 1',
            'error Misuse stale database handle',
            'closed 0',
            'refused stale database handle',
            'refused stale database handle',
            'live db=0 stmt=0',
        ],
    },
    {
        name: 'overlapping entries are rejected with a documented error',
        script: [
            T,
            '!hook same',
            '!log',
            '!hook other',
            '!log',
            '!hook none',
            "INSERT INTO t(v) VALUES ('after')",
            'SELECT count(*) FROM t',
        ],
        stdout: [
            'ok ok 0',
            'hook same',
            'nested refused connection in use',
            'ok logged',
            'hook other',
            'nested lifecycle entry is not available',
            'ok logged',
            'hook none',
            'ok ok 1',
            'ok 1',
        ],
        stderr: ['log: from handle'],
    },
    {
        name: 'an unexpected failure ends the entry; the host rolls back and continues',
        app: 'trap.lm',
        script: [
            T,
            "INSERT INTO t(v) VALUES ('kept')",
            '!trap',
            'SELECT v FROM t',
            '!trap',
            "INSERT INTO t(v) VALUES ('after')",
            'SELECT count(*) FROM t',
            '!live',
        ],
        stdout: [
            'ok ok 0',
            'ok ok 1',
            'fatal',
            'ok kept',
            'fatal',
            'ok ok 1',
            'ok 2',
            'live db=1 stmt=0',
        ],
        stderr: ['fatal:'],
        // A deferred type error exists only in the deferred build.
        modes: [
            { optimize: true, typeErrors: 'defer' },
            { optimize: false, typeErrors: 'defer' },
        ],
    },
    {
        name: 'multi-line requests and backslashes round trip',
        script: [T, "INSERT INTO t(v) VALUES ('a\\\\b')", 'SELECT\\n v\\n FROM t', '!ping'],
        stdout: ['ok ok 0', 'ok ok 1', 'ok a\\\\b', 'ok pong'],
    },
];

/** The volume script: many entries against one open database, nothing accumulating. */
function volume(count: number) {
    const script = [T];
    let expected = 0;
    for (let i = 0; i < count; i++) {
        script.push(`INSERT INTO t(v) VALUES ('row ${i}')`);
        expected++;
        if (i % 10 === 9) script.push('!ping');
    }
    script.push('SELECT count(*) FROM t', 'SELECT v FROM t WHERE id = 1', '!live');
    return { script, expected };
}

for (const target of targets)
    describe.skipIf(!available[target])(`execution on the ${adapterName[target]} adapter`, () => {
        const dir = tmp(`laminar-phase6-repl-run-${adapterName[target]}-`);
        let databases = 0;
        const databaseFile = () => join(dir, `db${databases++}.sqlite`);

        for (const mode of MODES)
            describe(modeName(mode), () => {
                for (const entry of SCRIPTS) {
                    if (
                        entry.modes &&
                        !entry.modes.some(
                            (m) => m.optimize === mode.optimize && m.typeErrors === mode.typeErrors,
                        )
                    )
                        continue;
                    it(entry.name, () => {
                        const artifact = build(join(appsDir, entry.app ?? 'repl.lm'), target, mode);
                        const args = entry.file ? [databaseFile()] : [];
                        const run = repl(artifact, entry.script, args);
                        expectLines(run.stdout, entry.stdout);
                        expect(run.status).toBe(entry.status ?? 0);
                        if (entry.stderr)
                            for (const text of entry.stderr) expect(run.stderr).toContain(text);
                        else expect(run.stderr).toBe('');
                    });
                }

                it('a file database outlives the process and the next run sees the committed state', () => {
                    const artifact = build(join(appsDir, 'repl.lm'), target, mode);
                    const file = databaseFile();
                    const first = repl(
                        artifact,
                        [
                            T,
                            "INSERT INTO t(v) VALUES ('one'),('two')",
                            "INSERT INTO t(id, v) VALUES (1, 'dup')",
                        ],
                        [file],
                    );
                    expectLines(first.stdout, [
                        'ok ok 0',
                        'ok ok 2',
                        '~error Constraint UNIQUE constraint failed: t.id',
                    ]);
                    const second = repl(
                        artifact,
                        [
                            'SELECT id, v FROM t ORDER BY id',
                            "INSERT INTO t(v) VALUES ('three')",
                            'SELECT count(*) FROM t',
                        ],
                        [file],
                    );
                    expectLines(second.stdout, ['ok 1|one\\n2|two', 'ok ok 1', 'ok 3']);
                    expect([first.status, second.status, first.stderr, second.stderr]).toEqual([
                        0,
                        0,
                        '',
                        '',
                    ]);
                });

                it('serves a thousand entries from one instance and one open database', () => {
                    const artifact = build(join(appsDir, 'repl.lm'), target, mode);
                    const { script, expected } = volume(1000);
                    const run = repl(artifact, script, [databaseFile()]);
                    expect(run.status).toBe(0);
                    expect(run.stderr).toBe('');
                    expect(run.stdout.length).toBe(script.length);
                    expect(run.stdout.slice(-3)).toEqual([
                        `ok ${expected}`,
                        'ok row 0',
                        'live db=1 stmt=0',
                    ]);
                    expect(run.stdout.filter((line) => line === 'ok pong').length).toBe(100);
                });
            });

        it('a database the host cannot open is a clean failure of the host', () => {
            const artifact = build(join(appsDir, 'repl.lm'), target, MODES[0]!);
            const run = repl(artifact, ['!ping'], [join(dir, 'no', 'such', 'directory', 'x.db')]);
            expect(run.status).toBe(70);
            expect(run.stdout).toEqual([]);
            expect(run.stderr).toContain('fatal:');
        });
    });

// ---------------------------------------------------------------------------------------------
// 4. What an entry leaves behind: the host ends every entry that ran, and only those
// ---------------------------------------------------------------------------------------------

/** Replaces the one occurrence of `from` in a workspace's platform file. */
function edit(w: Workspace, path: string, from: string, to: string): void {
    const file = join(w.platform, path);
    const text = readFileSync(file, 'utf8');
    expect([path, text.split(from).length - 1]).toEqual([path, 1]);
    writeFileSync(
        file,
        text.replace(from, () => to),
    );
}

/** Makes `Stmt.finalize` report success without releasing the statement, or fail outright. */
function dishonestFinalize(w: Workspace, how: 'forgets' | 'fails'): void {
    edit(
        w,
        'host/c/sqlite_part.c',
        '    release_stmt(t);\n    return OK(out);\n}\n\n/* ---- lifecycle',
        `    ${how === 'forgets' ? 'return OK(out)' : 'return FATAL(ctx, out, "host", "finalize: broken")'};\n}\n\n/* ---- lifecycle`,
    );
    edit(
        w,
        'host/ts/sqlite_part.ts',
        "    if (!s) return fatal('finalize: stale statement handle');\n    release(s);\n",
        `    if (!s) return fatal('finalize: stale statement handle');\n${how === 'forgets' ? '' : "    fatal('finalize: broken');\n"}`,
    );
}

/** Holds a statement with a current row across a `Log.line`, where `!hook` enters again. */
const HOLDS_STATEMENT = `${HEADER}fn handle(mut ~db, request) {
    let s = ~Stmt.scoped(Stmt.prepare(~db, "SELECT 41 UNION ALL SELECT 42"))
    Stmt.step(~s)
    Log.line("holding")
    let first = Stmt.columnInt(~s, 0)
    Stmt.step(~s)
    "\${first} \${Stmt.columnInt(~s, 0)} live \${Db.liveStatements(~db)}"
}
`;

for (const target of targets)
    describe.skipIf(!available[target])(
        `what an entry leaves behind: ${adapterName[target]} adapter`,
        () => {
            const run = (
                app: string,
                script: string[],
                prepare: (w: Workspace) => void = () => {},
            ) => {
                const w = workspace({ vendor: target === 'native' });
                prepare(w);
                const file = w.app('main', app);
                return repl(build(file, target, MODES[0]!, { sourceId: file }), script);
            };
            const app = readFileSync(join(appsDir, 'repl.lm'), 'utf8');

            it('a statement leaked by a successful request is finalized when the request ends and reported at exit', () => {
                // `run` in repl.lm prepares one statement for the column count, and `Query.query`
                // another one for a query: 1 + 2 + 0 leaked.
                const result = run(
                    app,
                    [T, '!live', 'SELECT 7', '!live', '!ping', '!close', '!live'],
                    (w) => dishonestFinalize(w, 'forgets'),
                );
                expect(result.stdout).toEqual([
                    'ok ok 0',
                    'live db=1 stmt=0',
                    'ok 7',
                    'live db=1 stmt=0',
                    'ok pong',
                    'closed 0',
                    'live db=0 stmt=0',
                ]);
                expect(result.stderr).toBe('leaks: db=0 stmt=3\n');
                expect(result.status).toBe(71);
            });

            it('a failed request reports the host failure and what was reclaimed, not a leak', () => {
                const result = run(app, ['SELECT 7', '!live', '!ping'], (w) =>
                    dishonestFinalize(w, 'fails'),
                );
                expect(result.stdout).toEqual(['fatal', 'live db=1 stmt=0', 'ok pong']);
                expect(result.stderr).toBe('fatal: finalize: broken\nreclaimed: 1 statement(s)\n');
                expect(result.status).toBe(0);
            });

            it('a refused nested entry leaves the statement of the running entry alone', () => {
                const result = run(HOLDS_STATEMENT, [
                    '!hook other',
                    'go',
                    'go',
                    '!hook same',
                    'go',
                    '!live',
                ]);
                expect(result.stdout).toEqual([
                    'hook other',
                    'nested lifecycle entry is not available',
                    'ok 41 42 live 1',
                    'nested lifecycle entry is not available',
                    'ok 41 42 live 1',
                    'hook same',
                    'nested refused connection in use',
                    'ok 41 42 live 1',
                    'live db=2 stmt=0',
                ]);
                expect(result.stderr).toBe('log: holding\n'.repeat(3));
                expect(result.status).toBe(0);
            });
        },
    );

// Without `repeatable` a second entry on the same instance is refused: the policy is what lets
// the host call again, not an accident of the adapters. (The ts-node module has no state to
// finish, so the control is the C adapter.)
describe.skipIf(!available.native)(
    'the entry policy is what makes the second entry possible (C)',
    () => {
        it('with entryPolicy "single" the second request is a lifecycle error', () => {
            const w = workspace({
                vendor: true,
                manifest: (json) => {
                    json.adapters['c-native'].entryPolicy = 'single';
                },
            });
            const file = w.app('repl', readFileSync(join(appsDir, 'repl.lm'), 'utf8'));
            const artifact = build(file, 'native', MODES[0]!, { sourceId: file });
            const run = repl(artifact, ['!ping', '!ping', '!ping']);
            expect(run.stdout).toEqual([
                'ok pong',
                'lifecycle entry is not available',
                'lifecycle entry is not available',
            ]);
        });
    },
);
