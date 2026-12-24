// Stage 3 of docs/platforms-plan-phase6.md: the `sqlite` platform (examples/platforms/sqlite).
//
//   1. contract and layout     toolchain-free: adapters, exposure, authority, vendored inventory
//   2. leaky variants          toolchain-free: malformed programs the checker must reject
//   3. conformance corpus      C (vendored amalgamation) and ts-node (node:sqlite), ordinary and
//                              optimized, strict and deferred, one table (sqlite-corpus.ts)
//   4. trap and abort          transactions abandoned by an uncatchable failure
//   5. dishonest hosts         hosts that break the lifetime rules: forgot-release, double
//                              release, close with live statements, a borrow used after return
//   6. cache and artifacts     host code, vendored sources and platform modules key the build
//   7. extensibility           `Db.busyTimeout` added by declarations and adapter edits only,
//                              built with a compiler that predates the change (no `src/` change)
//
// There is no Go adapter: the plan's vendoring measurement rejected `modernc.org/sqlite` (see
// "Stage 3 findings"), so the platform advertises C and ts-node and rejects `--target go`.
// Execution is skipped per missing toolchain unless LAMINAR_REQUIRE_SQLITE=1, which the dedicated
// CI job sets; the toolchain-free parts always run.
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
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    buildArtifact,
    emitArtifact,
    emitProject,
    prepareProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { runArtifact } from '@/src/boundary/index.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { BackendDiagnostic, tsTarget } from '@/src/backend/target.ts';
import { CompileError } from '@/src/frontend.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget } from '../boundary/helpers.ts';
import {
    FULL_MODE_APPS,
    FULL_MODES,
    MODES,
    SQLITE_ROOT,
    corpus,
    expectedFor,
    modeName,
    type Mode,
} from './sqlite-corpus.ts';
import { ORIGINAL, rewrite } from '@/examples/platforms/sqlite/tools/vendor-sqlite.ts';

setDefaultTimeout(900_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const platformDir = join(SQLITE_ROOT, 'platform');
const appsDir = join(SQLITE_ROOT, 'apps');
const leakyDir = join(SQLITE_ROOT, 'leaky');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

type Target = 'native' | 'ts';
const targets: readonly Target[] = ['native', 'ts'];
const adapterOf: Record<Target, 'c' | 'ts'> = { native: 'c', ts: 'ts' };

/** `node:sqlite` is what the ts-node adapter runs on; it needs Node 24 (the artifact runs `node`). */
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
    ts: () => tsTarget('phase6-sqlite'),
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

type Run = { status: number | null; stdout: string; stderr: string };
type Built = ReturnType<typeof buildArtifact>;

function runBuilt(
    artifact: Built,
    args: string[] = [],
    environment: Record<string, string> = {},
): Run {
    const result = runArtifact(artifact, { args, environment: { ...process.env, ...environment } });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

const buildRoot = tmp('laminar-phase6-sqlite-build-');
let buildCounter = 0;
const shared = new Map<string, Built>();

/** Builds one application once per (adapter, mode); every case that needs it shares the build. */
function build(file: string, target: Target, mode: Mode): Built {
    const key = `${file}|${target}|${mode.optimize}|${mode.typeErrors}`;
    let built = shared.get(key);
    if (!built) {
        built = buildArtifact(
            prepareProject(
                request(file, target, { optimize: mode.optimize, typeErrors: mode.typeErrors }),
            ),
            {
                destination: join(buildRoot, String(buildCounter++)),
                optimize: mode.optimize,
                cache: { mode: 'disabled' },
            },
        );
        shared.set(key, built);
    }
    return built;
}

const lines = (text: string[]) => (text.length ? `${text.join('\n')}\n` : '');

// ---------------------------------------------------------------------------------------------
// Workspaces: a private copy of the platform plus applications, for variants that edit the
// platform. Applications live outside the platform root (stage-2 finding R2).
// ---------------------------------------------------------------------------------------------

type Workspace = { root: string; platform: string; app: (name: string, text: string) => string };

function workspace(options: { vendor?: boolean } = {}): Workspace {
    const root = tmp('laminar-phase6-sqlite-ws-');
    const platform = join(root, 'platform');
    cpSync(platformDir, platform, {
        recursive: true,
        filter: (source) =>
            options.vendor !== false || !source.endsWith(join('host', 'c', 'vendor')),
    });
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

/** Replaces `from` with `to` in a file of the copy; the edit must apply exactly once. */
function edit(w: Workspace, path: string, from: string, to: string): void {
    const file = join(w.platform, path);
    const text = readFileSync(file, 'utf8');
    const parts = text.split(from);
    if (parts.length !== 2)
        throw Error(`${path}: expected exactly one occurrence of ${JSON.stringify(from)}`);
    writeFileSync(file, parts.join(to));
}

function editManifest(w: Workspace, change: (json: any) => void): void {
    const file = join(w.platform, 'platform.json');
    const json = JSON.parse(readFileSync(file, 'utf8'));
    change(json);
    writeFileSync(file, `${JSON.stringify(json, null, 4)}\n`);
}

const IMPORTS = `app { pf: platform "../platform" }
import pf.Console
import pf.Db
import pf.Query
import pf.Sql
import pf.Stmt
import pf.Value
`;
const SIGNATURE = `
main :: (mut ~Db) ={Db.Error, Console.OutputError, !Sql.Read, !Sql.Write, !Sql.Open, !Console.Stdout}> ()
`;
/** Names every `Db.Error` case; the wildcard covers errors a body can add (output, division). */
const DESCRIBE = `
fn describe(err) {
    match err {
        Db(failure) -> describeFailure(failure)
        _ -> "other error"
    }
}

describeFailure :: (Db.Failure) => String
fn describeFailure(failure) {
    match failure {
        Syntax(m) -> "Syntax: \${m}"
        Constraint(m) -> "Constraint: \${m}"
        Busy -> "Busy"
        Misuse(m) -> "Misuse: \${m}"
        Io(m) -> "Io: \${m}"
        Range(m) -> "Range: \${m}"
    }
}
`;
const HEADER = `${IMPORTS}${DESCRIBE}${SIGNATURE}`;

// ---------------------------------------------------------------------------------------------
// 1. Contract and layout
// ---------------------------------------------------------------------------------------------

const manifest = JSON.parse(readFileSync(join(platformDir, 'platform.json'), 'utf8'));
const adapterManifest = (profile: string) =>
    manifest.adapters.find((a: any) => a.profile === profile);

describe('contract and layout', () => {
    it('advertises exactly the C and ts-node adapters', () => {
        expect(manifest.adapters.map((a: any) => a.profile)).toEqual(['c-native', 'ts-node']);
        expect(manifest.id).toBe('local:sqlite');
    });

    it('rejects Go before any toolchain probe, listing the adapters it has', () => {
        // The Go adapter is not advertised (see the plan's stage 3 findings): `modernc.org/sqlite`
        // cannot be vendored within the bound and could not be built or verified here.
        let probed = false;
        let message = '';
        try {
            prepareProject(
                request(join(appsDir, 'hello.lm'), 'go', {
                    resolveTarget: () => {
                        probed = true;
                        return cNativeTarget;
                    },
                }),
            );
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            expect(error.diagnostics[0]!.code).toBe('platform/unsupported-adapter');
            message = error.diagnostics[0]!.message;
        }
        expect(probed).toBe(false);
        expect(message).toContain('local:sqlite/c-native (c-native)');
        expect(message).toContain('local:sqlite/ts-node (ts-node)');
    });

    it('binds every operation on both adapters and implements each one', () => {
        const operations = Object.keys(adapterManifest('c-native').operations);
        expect(Object.keys(adapterManifest('ts-node').operations)).toEqual(operations);
        const sources: string[] = adapterManifest('c-native').assembly.sources;
        const c = sources.map((path) => readFileSync(join(platformDir, path), 'utf8'));
        // The ts-node operations are in three files. `host.ts` re-exports the other two, so a
        // symbol must be defined in exactly one of the three.
        const ts = ['host.ts', 'sqlite_part.ts', 'sqlite_open.ts'].map((name) =>
            readFileSync(join(platformDir, 'host/ts', name), 'utf8'),
        );
        expect(ts[0]).toContain("export * from './sqlite_part.js';");
        expect(ts[0]).toContain("export * from './sqlite_open.js';");
        for (const operation of operations) {
            // C: one source defines the symbol, and the same source puts it in the host table (as
            // an initializer in the shell, by assignment in a part's bind function).
            // ts-node: a missing export is only `f is not a function` at the first call (stage-0
            // finding F5), so it is checked here.
            const symbol = adapterManifest('c-native').operations[operation];
            const defining = c.filter((text) => text.includes(`static lm_status ${symbol}(`));
            expect([symbol, defining.length]).toEqual([symbol, 1]);
            expect(defining[0]).toMatch(new RegExp(`(\\.|->)${symbol} = ${symbol}\\b`));
            const tsSymbol = adapterManifest('ts-node').operations[operation];
            const definition = new RegExp(`export (function|const) ${tsSymbol}\\b`);
            expect([tsSymbol, ts.filter((text) => definition.test(text)).length]).toEqual([
                tsSymbol,
                1,
            ]);
        }
    });

    it('exposes the public modules and keeps Diag private', () => {
        const contract = readFileSync(join(platformDir, 'platform.lm'), 'utf8');
        expect(contract).toContain('exposes [Sql, Db, Stmt, Value, Query, Console, Driver]');
        expect(manifest.modules).toContain('Diag');
        expect(contract).not.toContain('Diag');
    });

    it('does not let an application reach stderr, declare operations or call a driver helper', () => {
        const w = workspace({ vendor: false });
        const rejected: [string, string, string, string][] = [
            ['imports the private module', 'import pf.Diag\n', '', 'import-path'],
            [
                'declares a hosted operation',
                '',
                'type Local = []\nimpl Local {\n    hosted write :: (String) => ()\n}\n',
                'platform/unauthorized-hosted',
            ],
            [
                'reaches Diag through the driver',
                '',
                'fn leak() { Driver.Diag.error("x") }\n',
                'unknown-member',
            ],
            [
                'calls a driver helper that is not there',
                '',
                'fn leak() { Driver.failed("x", "y") }\n',
                'unknown-member',
            ],
        ];
        for (const [name, imports, declarations, code] of rejected) {
            const text = `${IMPORTS}${imports}${declarations}${SIGNATURE}fn main(mut ~db) { () }\n`;
            const file = w.app(name.replace(/\W+/g, '-'), text);
            expect([name, codeOf(file)]).toEqual([name, code]);
        }
    });

    it('vendors the SQLite amalgamation as pinned bytes that appear in the artifact inventory', () => {
        const dir = join(platformDir, 'host/c/vendor');
        const c = readFileSync(join(dir, 'sqlite3.c'));
        const h = readFileSync(join(dir, 'sqlite3.h'));
        expect(sha(c)).toBe('4bb7380ff2eb07f74011438f97835c5fe2e5c5e04a6b76b91b497049f8a3a42e');
        expect(sha(h)).toBe('97fff2067aae5e439455b6037cb4f6542086f5b7a6c1716d4e202c4f651744e1');
        expect(h.toString('utf8')).toContain('#define SQLITE_VERSION        "3.53.3"');
        const artifact = emitArtifact(
            prepareProject(
                request(join(appsDir, 'hello.lm'), 'native', { resolveTarget: fixedTarget.native }),
            ),
            {
                destination: join(tmp('laminar-phase6-sqlite-emit-'), 'out'),
                cache: { mode: 'disabled' },
            },
        );
        const hashes = new Map(artifact.description.files.map((f) => [f.path, f.sha256]));
        expect(hashes.get('host/host/c/vendor/sqlite3.c')).toBe(sha(c));
        expect(hashes.get('host/host/c/vendor/sqlite3.h')).toBe(sha(h));
        expect(hashes.has('host/host/c/sqlite_amalgamation.c')).toBe(true);
        // The ts-node adapter has no vendored sources to inventory.
        const tsArtifact = emitArtifact(
            prepareProject(
                request(join(appsDir, 'hello.lm'), 'ts', { resolveTarget: fixedTarget.ts }),
            ),
            {
                destination: join(tmp('laminar-phase6-sqlite-emit-'), 'out'),
                cache: { mode: 'disabled' },
            },
        );
        expect(tsArtifact.description.files.some((f) => f.path.includes('vendor'))).toBe(false);
    });

    // The vendored files are the pinned upstream amalgamation with only the mechanical include
    // rewrites in tools/vendor-sqlite.mjs (the platform assembler's include scanner refuses the
    // stock file). Re-deriving them needs the original, which is not in the repository.
    it.skipIf(!process.env.LAMINAR_SQLITE_ORIGINAL)(
        're-derives the vendored files from the original',
        () => {
            const from = process.env.LAMINAR_SQLITE_ORIGINAL!;
            for (const name of ['sqlite3.c', 'sqlite3.h']) {
                const original = readFileSync(join(from, name), 'utf8');
                expect(sha(original)).toBe(ORIGINAL[name]);
                expect(rewrite(original)).toBe(
                    readFileSync(join(platformDir, 'host/c/vendor', name), 'utf8'),
                );
            }
        },
    );

    it('rewrites include lines and nothing else', () => {
        expect(rewrite('#include <math.h>   /* amalgamator: keep */')).toBe('#include <math.h>');
        expect(rewrite('# include "mingw.h"')).toBe('# include <mingw.h>');
        expect(rewrite('# include INC_STRINGIFY(SQLITE_CUSTOM_INCLUDE)')).toContain('# error');
        const untouched =
            '#include "other.h"\nint x = 1; /* #include "mingw.h" */\n#include <stdio.h>';
        expect(rewrite(untouched)).toBe(untouched);
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Leaky variants: the checker rejects them; controls are accepted
// ---------------------------------------------------------------------------------------------

describe('the type checker rejects the leaky variants', () => {
    const cases = readdirSync(leakyDir)
        .filter((name) => name.endsWith('.lm') && !name.startsWith('control-'))
        .sort();
    it('has every case of the plan', () => {
        expect(cases).toEqual([
            'capture-db.lm',
            'capture-statement.lm',
            'close-borrowed-db.lm',
            'double-finalize.lm',
            'dup-db.lm',
            'finalize-borrowed-statement.lm',
            'leaked-connection.lm',
            'leaked-statement.lm',
            'owned-db-across-throw.lm',
            'return-borrowed-db.lm',
            'return-statement.lm',
            'statement-across-throw.lm',
            'statement-in-record.lm',
        ]);
    });
    for (const name of cases) {
        const file = join(leakyDir, name);
        const expected = /^\/\/ rejected: ([a-z-]+)\./m.exec(readFileSync(file, 'utf8'))![1]!;
        it(`rejects ${name} with ${expected} on both adapters`, () => {
            for (const target of targets) expect(codeOf(file, target)).toBe(expected);
        });
    }
    for (const name of ['control-manual-statement.lm', 'control-scoped.lm'])
        it(`accepts ${name}`, () => {
            for (const target of targets) expect(codeOf(join(leakyDir, name), target)).toBe('ok');
        });
});

// ---------------------------------------------------------------------------------------------
// 3. The conformance corpus
// ---------------------------------------------------------------------------------------------

for (const target of targets) {
    describe.skipIf(!available[target])(`conformance corpus: ${adapterOf[target]} adapter`, () => {
        for (const entry of corpus) {
            const modes = FULL_MODE_APPS.has(entry.app) ? FULL_MODES : MODES;
            for (const mode of modes)
                it(`${entry.name} (${modeName(mode)})`, () => {
                    const artifact = build(join(appsDir, `${entry.app}.lm`), target, mode);
                    const dir = tmp('laminar-phase6-sqlite-run-');
                    const args = (entry.args ?? []).map((arg) =>
                        arg === '$DB' ? join(dir, 'x.db') : arg,
                    );
                    const run = runBuilt(artifact, args);
                    expect([entry.name, run.status, run.stdout]).toEqual([
                        entry.name,
                        entry.status ?? 0,
                        lines(expectedFor(entry.stdout, adapterOf[target])),
                    ]);
                    if (entry.stderr)
                        for (const part of entry.stderr) expect(run.stderr).toContain(part);
                    else expect(run.stderr).toBe('');
                });
        }
    });
}

describe('the two adapters agree on every shared case', () => {
    it('reads the same text for every row except the documented int-range one', () => {
        for (const entry of corpus) {
            const both = typeof entry.stdout === 'object' && !Array.isArray(entry.stdout);
            expect([entry.app, both]).toEqual([entry.app, entry.app === 'int-range']);
        }
    });
});

// ---------------------------------------------------------------------------------------------
// 4. Transactions: trap and abort
// ---------------------------------------------------------------------------------------------

describe('a transaction abandoned by an uncatchable failure', () => {
    it('is rejected under strict checking, where the type error is reported', () => {
        expect(codeOf(join(appsDir, 'bank-abort.lm'))).toBe('type-mismatch');
    });

    for (const target of targets)
        describe.skipIf(!available[target])(`${adapterOf[target]} adapter`, () => {
            for (const mode of [
                { optimize: false, typeErrors: 'defer' },
                { optimize: true, typeErrors: 'defer' },
            ] as Mode[])
                it(`rolls back on close and leaves the committed state (${modeName(mode)})`, () => {
                    const dir = tmp('laminar-phase6-sqlite-abort-');
                    const file = join(dir, 'bank.db');
                    const abort = build(join(appsDir, 'bank-abort.lm'), target, mode);
                    const verify = build(join(appsDir, 'bank-verify.lm'), target, mode);
                    for (const attempt of [1, 2]) {
                        const run = runBuilt(abort, [file]);
                        // No Laminar cleanup runs: the run is an unexpected failure (70), the host
                        // reports the handles it found and rolls the open transaction back.
                        expect([attempt, run.status, run.stdout]).toEqual([
                            attempt,
                            70,
                            'before\ndebited; in transaction true\n',
                        ]);
                        expect(run.stderr).toContain('leaks: db=1 stmt=0');
                        const after = runBuilt(verify, [file]);
                        expect([attempt, after.status, after.stdout, after.stderr]).toEqual([
                            attempt,
                            0,
                            'in transaction false\nalice 100\nbob 50\n',
                            '',
                        ]);
                    }
                });
        });

    // A host that lives on after a trap has to reclaim the connection the *program* opened: no
    // Laminar cleanup ran, so it still holds the write lock and the next entry would get `Busy`.
    it.skipIf(!available.native)(
        'does not lock out the next entry of the same process (c adapter)',
        () => {
            const w = workspace();
            editManifest(w, (json) => {
                json.adapters.find((a: any) => a.profile === 'c-native').entryPolicy = 'repeatable';
            });
            const enter = 'enter(part, &host, argc > 1 ? argv[1] : ":memory:")';
            edit(
                w,
                'host/c/main.c',
                `    int code = ${enter};\n`,
                `    fprintf(stderr, "first entry: %d\\n", ${enter});\n    int code = ${enter};\n`,
            );
            // Both entries run this program; the committed `entries` row tells them apart.
            const file = w.app(
                'two-entries',
                interpolated(`${HEADER}fn main(mut ~db) {
    Db.exec(~db, "CREATE TABLE IF NOT EXISTS entries(n INTEGER PRIMARY KEY)")
    Db.exec(~db, "CREATE TABLE IF NOT EXISTS work(entry INTEGER)")
    Db.exec(~db, "INSERT INTO entries DEFAULT VALUES")
    let entry = Db.lastInsertId(~db)
    Db.transaction(~db, fn (mut ~d) {
        Db.exec(~d, "INSERT INTO work VALUES (@{entry})")
        Console.line("entry @{entry} wrote; in transaction @{Db.inTransaction(~d)}")
        if entry == 1 { Db.exec(~d, 1 + "x") }
    })
    let rows = Query.query(~db, "SELECT entry FROM work", [])
    let only = match rows {
        [[Value.Integer(n)]] -> "only entry @{n}"
        _ -> "something else"
    }
    Console.line("committed work: @{only}")
}
`),
            );
            const artifact = buildArtifact(
                prepareProject(request(file, 'native', { typeErrors: 'defer' })),
                { destination: join(w.root, 'out'), cache: { mode: 'disabled' } },
            );
            const run = runBuilt(artifact, [join(w.root, 'two-entries.db')]);
            expect(run.stderr).toMatch(/^fatal: .*\nleaks: db=1 stmt=0\nfirst entry: 70\n$/);
            expect([run.status, run.stdout]).toEqual([
                0,
                lines([
                    'entry 1 wrote; in transaction true',
                    'entry 2 wrote; in transaction true',
                    'committed work: only entry 2',
                ]),
            ]);
        },
    );

    it('keeps a committed transaction across runs on a file database', () => {
        for (const target of targets) {
            if (!available[target]) continue;
            const dir = tmp('laminar-phase6-sqlite-file-');
            const file = join(dir, 'notes.db');
            const mode = MODES[0]!;
            const notes = build(join(appsDir, 'notes.lm'), target, mode);
            // The first run migrates and fills; a second run finds the table and fails the
            // migration with a checked error, which the driver reports (65) after closing.
            expect(runBuilt(notes, [file]).status).toBe(0);
            const again = runBuilt(notes, [file]);
            expect(again.status).toBe(65);
            expect(again.stderr).toContain('error: Syntax: table notes already exists');
            expect(runBuilt(notes, [file]).stdout).toBe('');
        }
    });
});

// ---------------------------------------------------------------------------------------------
// 5. Dishonest hosts
//
// Hosts are trusted foreign code. A well-typed program cannot break the lifetime rules, so each
// case here makes the platform lie: a declaration that calls a consuming operation borrowed
// (`release`, `shut`), or an adapter that forgets to release. The host must report each one as
// documented misuse or as a leak, never crash.
// ---------------------------------------------------------------------------------------------

/** Adds `Stmt.release :: (~Stmt)` and `Db.shut :: (~Db)`: borrowed spellings of the consuming ops. */
function addUnsafeOperations(w: Workspace): void {
    edit(
        w,
        'Stmt.lm',
        '    hosted finalize       :: (mut Stmt)                => ()\n',
        '    hosted finalize       :: (mut Stmt)                => ()\n    hosted release        :: (mut ~Stmt)                   => ()\n',
    );
    edit(
        w,
        'Db.lm',
        '    hosted liveStatements :: (mut ~Db)         ={!Sql.Read}> Int\n',
        '    hosted liveStatements :: (mut ~Db)         ={!Sql.Read}> Int\n    hosted shut           :: (mut ~Db)         ={Error, !Sql.Open}> ()\n',
    );
    editManifest(w, (json) => {
        for (const adapter of json.adapters)
            Object.assign(
                adapter.operations,
                adapter.profile === 'c-native'
                    ? { 'Stmt.release': 'host_stmt_release', 'Db.shut': 'host_db_shut' }
                    : { 'Stmt.release': 'releaseStatement', 'Db.shut': 'shut' },
            );
    });
    edit(
        w,
        'host/c/sqlite_part.c',
        '/* ---- lifecycle',
        `static lm_status host_stmt_release(void *ctx, uint64_t h, lm_stmt_release_outcome *out) {
    BEGIN(out);
    stmt_slot *t = find_stmt(ctx, h);
    if (!t) return FATAL(ctx, out, "stale-handle", "release: stale statement handle");
    release_stmt(t);
    return OK(out);
}

/* ---- lifecycle`,
    );
    edit(
        w,
        'host/c/sqlite_part.c',
        '    host->host_stmt_finalize = host_stmt_finalize;\n',
        '    host->host_stmt_finalize = host_stmt_finalize;\n    host->host_stmt_release = host_stmt_release;\n',
    );
    edit(
        w,
        'host/c/sqlite_open.c',
        '/* ---- binding',
        `static lm_status host_db_shut(void *ctx, uint64_t h, lm_db_shut_outcome *out) {
    lm_db_close_outcome closed;
    host_db_close(ctx, h, &closed);
    BEGIN(out);
    out->status = closed.status;
    out->owner = closed.owner;
    memcpy(&out->as, &closed.as, sizeof out->as);
    return out->status;
}

/* ---- binding`,
    );
    edit(
        w,
        'host/c/sqlite_open.c',
        '    host->host_db_close = host_db_close;\n',
        '    host->host_db_close = host_db_close;\n    host->host_db_shut = host_db_shut;\n',
    );
    edit(
        w,
        'host/ts/sqlite_part.ts',
        'export function finalize(',
        `export function releaseStatement(handle: bigint): null {
    const s = findStmt(handle);
    if (!s) return fatal('release: stale statement handle');
    release(s);
    return null;
}

export function finalize(`,
    );
    edit(
        w,
        'host/ts/sqlite_open.ts',
        'export function close(',
        'export const shut = (handle: bigint): null => close(handle);\n\nexport function close(',
    );
}

/** An adapter that never releases: statements keep their handle, or the database stays open. */
function forgetStatementRelease(w: Workspace): void {
    edit(
        w,
        'host/c/sqlite_part.c',
        '    release_stmt(t);\n    return OK(out);\n}\n\n/* ---- lifecycle',
        '    (void)t;\n    return OK(out);\n}\n\n/* ---- lifecycle',
    );
    edit(
        w,
        'host/ts/sqlite_part.ts',
        "    if (!s) return fatal('finalize: stale statement handle');\n    release(s);",
        "    if (!s) return fatal('finalize: stale statement handle');",
    );
}

function forgetDatabaseClose(w: Workspace): void {
    edit(
        w,
        'host/c/sqlite_part.c',
        '    release_db(d);\n    return outstanding;\n',
        '    return outstanding;\n',
    );
    edit(
        w,
        'host/ts/sqlite_part.ts',
        '    slot.live = false;\n    try {\n        slot.db.close();\n    } catch {\n        // already unusable; the handle is released either way\n    }\n',
        '',
    );
}

type Dishonest = {
    name: string;
    prepare: (w: Workspace) => void;
    /** The body of `main`; `@{...}` is Laminar string interpolation. */
    body: string;
    status: number;
    stdout: string[];
    stderr: string[];
    /** The host must not print a leak report (everything was released or reclaimed in time). */
    noLeakReport?: boolean;
};

const interpolated = (text: string) => text.replaceAll('@{', '${');

const dishonest: Dishonest[] = [
    {
        name: 'a host that forgets to release a statement is reported when the database closes',
        prepare: forgetStatementRelease,
        body: `fn main(mut ~db) {
    {
        let s = ~Stmt.scoped(Stmt.prepare(~db, "SELECT 1"))
        Stmt.step(~s)
    }
    Console.line("statement scope left; live @{Db.liveStatements(~db)}")
}`,
        status: 65,
        stdout: ['statement scope left; live 1'],
        stderr: ['error: Misuse: statements outstanding: 1'],
        noLeakReport: true,
    },
    {
        name: 'a host that forgets to close the database leaks it: reported, exit 71, reclaimed',
        prepare: forgetDatabaseClose,
        body: `fn main(mut ~db) {
    Console.line("done")
}`,
        status: 71,
        stdout: ['done'],
        stderr: ['leaks: db=1 stmt=0'],
    },
    {
        name: 'releasing a statement twice is an unexpected failure, never a crash',
        prepare: addUnsafeOperations,
        body: `fn main(mut ~db) {
    let mut s = Stmt.prepare(~db, "SELECT 1")
    try {
        Stmt.release(~s)
        Console.line("released once; live @{Db.liveStatements(~db)}")
        Stmt.release(~s)
        Console.line("not reached")
        Stmt.finalize(s)
    } catch {
        err -> {
            Stmt.finalize(s)
            throw err
        }
    }
}`,
        status: 70,
        stdout: ['released once; live 0'],
        stderr: ['fatal: ', 'stale statement handle', 'leaks: db=1 stmt=0'],
    },
    {
        name: 'a statement used after its release is a checked Misuse, then its finalize is a failure',
        prepare: addUnsafeOperations,
        body: `fn main(mut ~db) {
    let mut s = Stmt.prepare(~db, "SELECT 1")
    try {
        Stmt.release(~s)
        let stepped = try { "@{Stmt.step(~s)}" } catch { err -> describe(err) }
        Console.line("step after release: @{stepped}")
        let bound = try {
            Stmt.bindInt(~s, 1, 1)
            "bound"
        } catch { err -> describe(err) }
        Console.line("bind after release: @{bound}")
        Stmt.finalize(s)
    } catch {
        err -> {
            Stmt.finalize(s)
            throw err
        }
    }
}`,
        status: 70,
        stdout: [
            'step after release: Misuse: stale statement handle',
            'bind after release: Misuse: stale statement handle',
        ],
        stderr: ['fatal: ', 'stale statement handle', 'leaks: db=1 stmt=0'],
    },
    {
        name: 'closing a database with live statements finalizes them and reports the count',
        prepare: addUnsafeOperations,
        body: `fn main(mut ~db) {
    let mut s = Stmt.prepare(~db, "SELECT 1")
    try {
        let closed = try {
            Db.shut(~db)
            "closed"
        } catch { err -> describe(err) }
        Console.line("shut: @{closed}")
        let stepped = try { "@{Stmt.step(~s)}" } catch { err -> describe(err) }
        Console.line("step after the database closed: @{stepped}")
        Stmt.finalize(s)
    } catch {
        err -> {
            Stmt.finalize(s)
            throw err
        }
    }
}`,
        status: 70,
        stdout: [
            'shut: Misuse: statements outstanding: 1',
            'step after the database closed: Misuse: stale statement handle',
        ],
        stderr: ['fatal: ', 'stale statement handle'],
        noLeakReport: true,
    },
    {
        name: 'a borrow used after its owner was released: checked where possible, a failure otherwise',
        prepare: addUnsafeOperations,
        body: `fn main(mut ~db) {
    Db.shut(~db)
    let executed = try {
        Db.exec(~db, "SELECT 1")
        "ok"
    } catch { err -> describe(err) }
    Console.line("exec after shut: @{executed}")
    let prepared = try {
        {
            let s = ~Stmt.scoped(Stmt.prepare(~db, "SELECT 1"))
            "prepared"
        }
    } catch { err -> describe(err) }
    Console.line("prepare after shut: @{prepared}")
    Console.line("live: @{Db.liveStatements(~db)}")
}`,
        status: 70,
        stdout: [
            'exec after shut: Misuse: stale database handle',
            'prepare after shut: Misuse: stale database handle',
        ],
        stderr: ['fatal: ', 'stale database handle'],
        noLeakReport: true,
    },
    {
        name: 'a database closed behind the driver is reported by the driver as a stale close',
        prepare: addUnsafeOperations,
        body: `fn main(mut ~db) {
    Db.shut(~db)
    Console.line("shut")
}`,
        status: 65,
        stdout: ['shut'],
        stderr: ['error: Misuse: stale database handle'],
        noLeakReport: true,
    },
    {
        name: 'a deferred type error inside a statement scope is a trap that leaks both handles',
        prepare: () => {},
        body: `fn main(mut ~db) {
    {
        let s = ~Stmt.scoped(Stmt.prepare(~db, "SELECT 1"))
        Console.line("in scope; live @{Db.liveStatements(~db)}")
        let bad = 1 + "x"
        Stmt.step(~s)
    }
    Console.line("not reached")
}`,
        status: 70,
        stdout: ['in scope; live 1'],
        stderr: ['fatal: ', 'leaks: db=1 stmt=1'],
    },
];

for (const target of targets)
    describe.skipIf(!available[target])(`dishonest hosts: ${adapterOf[target]} adapter`, () => {
        for (const entry of dishonest)
            it(entry.name, () => {
                const w = workspace({ vendor: target === 'native' });
                entry.prepare(w);
                const file = w.app('dishonest', `${HEADER}${interpolated(entry.body)}\n`);
                const mode: Mode = { optimize: false, typeErrors: 'defer' };
                const artifact = buildArtifact(
                    prepareProject(request(file, target, { typeErrors: mode.typeErrors })),
                    { destination: join(w.root, 'out'), cache: { mode: 'disabled' } },
                );
                const run = runBuilt(artifact);
                // The stderr is part of the comparison only when it explains a mismatch.
                const matches = run.status === entry.status && run.stdout === lines(entry.stdout);
                expect([run.status, run.stdout, matches ? '' : run.stderr]).toEqual([
                    entry.status,
                    lines(entry.stdout),
                    '',
                ]);
                for (const part of entry.stderr) expect(run.stderr).toContain(part);
                if (entry.noLeakReport) expect(run.stderr).not.toContain('leaks:');
            });
    });

// ---------------------------------------------------------------------------------------------
// 6. Cache and artifacts: what keys a build
// ---------------------------------------------------------------------------------------------

describe('what invalidates a build', () => {
    const emitKey = (file: string, target: Target) => {
        const artifact = emitArtifact(
            prepareProject(request(file, target, { resolveTarget: fixedTarget[target] })),
            {
                destination: join(tmp('laminar-phase6-sqlite-key-'), 'out'),
                cache: { mode: 'disabled' },
            },
        );
        return {
            key: artifact.assemblyFingerprint,
            files: new Map(artifact.description.files.map((f) => [f.path, f.sha256])),
        };
    };
    const bank = readFileSync(join(appsDir, 'bank.lm'), 'utf8');
    const append = (w: Workspace, path: string, text: string) =>
        writeFileSync(
            join(w.platform, path),
            `${readFileSync(join(w.platform, path), 'utf8')}${text}`,
        );

    // Generated code embeds source locations, so keys are comparable only inside one workspace
    // root (stage-0 finding V12): every case emits, edits in place and emits again.
    it('is stable for unchanged sources', () => {
        const w = workspace();
        const file = w.app('bank', bank);
        for (const target of targets)
            expect(emitKey(file, target).key).toBe(emitKey(file, target).key);
    });

    const hostCases: [string, Target, (w: Workspace) => void, string][] = [
        [
            'the C shell',
            'native',
            (w) => edit(w, 'host/c/main.c', 'static int enter(', '/* edited */\nstatic int enter('),
            'host/host/c/main.c',
        ],
        [
            'the C part',
            'native',
            (w) =>
                edit(
                    w,
                    'host/c/sqlite_part.c',
                    '#define TAG_BASE',
                    '/* edited */\n#define TAG_BASE',
                ),
            'host/host/c/sqlite_part.c',
        ],
        [
            'the C code for Db.open',
            'native',
            (w) =>
                edit(
                    w,
                    'host/c/sqlite_open.c',
                    'static lm_status host_db_open(',
                    '/* edited */\nstatic lm_status host_db_open(',
                ),
            'host/host/c/sqlite_open.c',
        ],
        [
            'a header of the C part',
            'native',
            (w) =>
                edit(
                    w,
                    'host/c/sqlite_part_internal.h',
                    '#define BEGIN',
                    '/* edited */\n#define BEGIN',
                ),
            'host/host/c/sqlite_part_internal.h',
        ],
        [
            'the amalgamation wrapper (its compile-time options)',
            'native',
            (w) =>
                edit(
                    w,
                    'host/c/sqlite_amalgamation.c',
                    '#define SQLITE_DQS 0',
                    '#define SQLITE_DQS 1',
                ),
            'host/host/c/sqlite_amalgamation.c',
        ],
        [
            'the vendored amalgamation',
            'native',
            (w) => append(w, 'host/c/vendor/sqlite3.c', '\n/* patched */\n'),
            'host/host/c/vendor/sqlite3.c',
        ],
        [
            'the vendored header',
            'native',
            (w) => append(w, 'host/c/vendor/sqlite3.h', '\n/* patched */\n'),
            'host/host/c/vendor/sqlite3.h',
        ],
        [
            'an unused file under the vendored include root',
            'native',
            (w) => append(w, 'host/c/vendor/Readme.md', '\nedited\n'),
            'host/host/c/vendor/Readme.md',
        ],
        [
            'the ts-node host code',
            'ts',
            (w) =>
                edit(
                    w,
                    'host/ts/host.ts',
                    'export function line(',
                    '// edited\nexport function line(',
                ),
            'host/ts/host.ts',
        ],
        [
            'the ts-node part',
            'ts',
            (w) =>
                edit(
                    w,
                    'host/ts/sqlite_part.ts',
                    'const TAG = 1n << 63n;',
                    '// edited\nconst TAG = 1n << 63n;',
                ),
            'host/ts/sqlite_part.ts',
        ],
        [
            'the ts-node code for Db.open',
            'ts',
            (w) =>
                edit(
                    w,
                    'host/ts/sqlite_open.ts',
                    'export function open(',
                    '// edited\nexport function open(',
                ),
            'host/ts/sqlite_open.ts',
        ],
        [
            'the ts-node driver',
            'ts',
            (w) => edit(w, 'host/ts/driver.ts', 'let code = 0;', '// edited\nlet code = 0;'),
            'host/ts/driver.ts',
        ],
    ];
    for (const [name, target, change, path] of hostCases)
        it(`changes the ${adapterOf[target]} build when ${name} changes`, () => {
            const w = workspace();
            const file = w.app('bank', bank);
            const before = emitKey(file, target);
            change(w);
            const after = emitKey(file, target);
            expect(after.key).not.toBe(before.key);
            // Only the edited file's hash moves; the Laminar output is unchanged.
            expect(after.files.get(path)).toBeDefined();
            expect(after.files.get(path)).not.toBe(before.files.get(path));
            for (const [other, hash] of before.files)
                if (other !== path && !other.endsWith('recipe.json'))
                    expect([other, after.files.get(other)]).toEqual([other, hash]);
        });

    const moduleCases: [string, string, string, string][] = [
        ['a platform module (Db.transaction)', 'Db.lm', '"SAVEPOINT lm_tx"', '"SAVEPOINT lm_tx2"'],
        ['the driver (an exit status text)', 'Driver.lm', 'database is locked', 'database is busy'],
        ['the entry wrapper', 'entry.lm', 'Driver.run(main, target)', 'Driver.run(main, target)\n'],
    ];
    for (const [name, path, from, to] of moduleCases)
        for (const target of targets)
            it(`changes the ${adapterOf[target]} build when ${name} changes`, () => {
                const w = workspace();
                const file = w.app('bank', bank);
                const before = emitKey(file, target);
                edit(w, path, from, to);
                const after = emitKey(file, target);
                expect(after.key).not.toBe(before.key);
                // The generated program moved (the wrapper's text is not part of it); the foreign
                // host sources did not.
                const program =
                    target === 'native' ? 'generated/program.c' : 'laminar_generated/program.ts';
                if (path !== 'entry.lm')
                    expect(after.files.get(program)).not.toBe(before.files.get(program));
                for (const [other, hash] of before.files)
                    if (/^host\/(host|ts)\//.test(other))
                        expect([other, after.files.get(other)]).toEqual([other, hash]);
            });

    it('restores an emitted artifact from the cache and misses after a host change', () => {
        const cache = tmp('laminar-phase6-sqlite-cache-');
        const w = workspace();
        const file = w.app('bank', bank);
        const emitWith = () =>
            emitArtifact(
                prepareProject(request(file, 'native', { resolveTarget: fixedTarget.native })),
                {
                    destination: join(tmp('laminar-phase6-sqlite-cached-'), 'out'),
                    cache: { mode: 'enabled', directory: cache },
                },
            );
        expect(emitWith().cacheStatus).toBe('miss');
        expect(emitWith().cacheStatus).toBe('hit');
        edit(w, 'host/c/sqlite_part.c', '#define TAG_BASE', '/* edited */\n#define TAG_BASE');
        expect(emitWith().cacheStatus).toBe('miss');
        expect(emitWith().cacheStatus).toBe('hit');
    });
});

// ---------------------------------------------------------------------------------------------
// 7. The host-operation extensibility proof: `Db.busyTimeout`
//
// The platform exists; one operation is added afterwards by declarations and adapter edits only:
//
//     Db.lm                  hosted busyTimeout :: (~Db, Int) ={Error, !Sql.Write}> ()
//     platform.json          one operation per adapter
//     host/c/sqlite_part.c   host_db_busy_timeout (sqlite3_busy_timeout)
//     host/ts/sqlite_part.ts busyTimeout (PRAGMA busy_timeout)
//
// Nothing else changes: not the contract, the driver, the entry wrapper or any compiler file.
// The extended platform is then built and run with an earlier compiler, extracted with `git archive`
// (the method of phase6-extensibility.test.ts). That commit predates both the extension and the
// platform's present form: its own `sqlite` has flat errors and no part files. The compiler of the
// commit that opened phase 6 cannot serve here, because `Db.Error` carries a union
// (`Db(Failure)`), which it rejects with `boundary/unsupported-type`.
// ---------------------------------------------------------------------------------------------

const EARLIER_COMPILER = '934695bd392aa0a2302f84937a02f368a99aa110';

function addBusyTimeout(w: Workspace): void {
    edit(
        w,
        'Db.lm',
        '    hosted liveStatements :: (mut ~Db)         ={!Sql.Read}> Int\n',
        '    hosted liveStatements :: (mut ~Db)         ={!Sql.Read}> Int\n    // Waits up to `milliseconds` for a lock before reporting `Busy`; 0 reports it at once.\n    hosted busyTimeout    :: (mut ~Db, Int)    ={Error, !Sql.Write}> ()\n',
    );
    editManifest(w, (json) => {
        for (const adapter of json.adapters)
            adapter.operations['Db.busyTimeout'] =
                adapter.profile === 'c-native' ? 'host_db_busy_timeout' : 'busyTimeout';
    });
    edit(
        w,
        'host/c/sqlite_part.c',
        '/* ---- Stmt ---',
        `static lm_status host_db_busy_timeout(void *ctx, uint64_t h, int64_t ms, lm_db_busy_timeout_outcome *out) {
    BEGIN(out);
    db_slot *d = find_db(ctx, h, NULL);
    if (!d) return MISUSE(out, "stale database handle");
    if (ms < 0 || ms > 2147483647) return MISUSE(out, "timeout out of range");
    int rc = sqlite3_busy_timeout(d->db, (int)ms);
    if (rc != SQLITE_OK) return SQL_FAIL(ctx, out, d->db, rc);
    return OK(out);
}

/* ---- Stmt ---`,
    );
    edit(
        w,
        'host/c/sqlite_part.c',
        '    host->host_db_live_statements = host_db_live_statements;\n',
        '    host->host_db_live_statements = host_db_live_statements;\n    host->host_db_busy_timeout = host_db_busy_timeout;\n',
    );
    edit(
        w,
        'host/ts/sqlite_part.ts',
        '// ---- Stmt ---',
        `export function busyTimeout(handle: bigint, milliseconds: number): null {
    const found = findDb(handle);
    if (!found) return misuse('stale database handle');
    if (!(milliseconds >= 0 && milliseconds <= 2147483647)) return misuse('timeout out of range');
    guarded(() => found[1].db.exec(\`PRAGMA busy_timeout = \${Math.trunc(milliseconds)}\`));
    return null;
}

// ---- Stmt ---`,
    );
}

/**
 * Sets the timeout (when `milliseconds` is positive), rejects a negative one, then collides with a
 * second connection holding the write lock. `PRAGMA busy_timeout` reads the setting back.
 */
const BUSY_APP = (milliseconds: number) =>
    interpolated(`${IMPORTS}${DESCRIBE}
fn timeout(mut ~db) {
    let rows = Query.query(~db, "PRAGMA busy_timeout", [])
    match rows {
        [[Value.Integer(n)]] -> n
        _ -> 0 - 1
    }
}
${SIGNATURE}fn main(mut ~db) {
    Db.exec(~db, "CREATE TABLE IF NOT EXISTS t(n INTEGER)")
    Console.line("timeout before: @{timeout(~db)}")
    ${milliseconds > 0 ? `Db.busyTimeout(~db, ${milliseconds})` : '()'}
    Console.line("timeout after: @{timeout(~db)}")
    let negative = try {
        Db.busyTimeout(~db, 0 - 1)
        "accepted"
    } catch { err -> describe(err) }
    Console.line("negative: @{negative}")
    let rows = Query.query(~db, "SELECT file FROM pragma_database_list WHERE name = 'main'", [])
    let file = match rows {
        [[Value.Text(path)]] -> path
        _ -> ""
    }
    Db.withSecond(~db, file, fn (mut ~mine, mut ~other) {
        Db.exec(~other, "BEGIN EXCLUSIVE")
        let locked = try {
            Db.exec(~mine, "INSERT INTO t VALUES (1)")
            "ok"
        } catch { err -> describe(err) }
        Console.line("locked: @{locked}")
        Db.exec(~other, "ROLLBACK")
    })
}
`);

const busyOutput = (milliseconds: number) => [
    'timeout before: 0',
    `timeout after: ${milliseconds}`,
    'negative: Misuse: timeout out of range',
    'locked: Busy',
];

describe('adding Db.busyTimeout needs declarations and adapter edits only', () => {
    it('edits exactly the declaration, the manifest and the two adapters', () => {
        const before = workspace();
        const after = workspace();
        addBusyTimeout(after);
        const files = (dir: string, prefix = ''): string[] =>
            readdirSync(join(dir, prefix)).flatMap((name) => {
                const path = join(prefix, name);
                return statSync(join(dir, path)).isDirectory() ? files(dir, path) : [path];
            });
        const names = files(before.platform);
        expect(files(after.platform)).toEqual(names);
        const changed = names.filter(
            (path) =>
                !readFileSync(join(before.platform, path)).equals(
                    readFileSync(join(after.platform, path)),
                ),
        );
        // The contract, the driver, the entry wrapper and every other module are untouched.
        expect(changed.sort()).toEqual([
            'Db.lm',
            'host/c/sqlite_part.c',
            'host/ts/sqlite_part.ts',
            'platform.json',
        ]);
        const [old, now] = [
            JSON.parse(readFileSync(join(before.platform, 'platform.json'), 'utf8')),
            JSON.parse(readFileSync(join(after.platform, 'platform.json'), 'utf8')),
        ];
        expect(now.modules).toEqual(old.modules);
        for (const [index, adapter] of now.adapters.entries()) {
            const previous = old.adapters[index];
            const added = Object.keys(adapter.operations).filter(
                (key) => !(key in previous.operations),
            );
            expect(added).toEqual(['Db.busyTimeout']);
            expect({ ...adapter, operations: 0 }).toEqual({ ...previous, operations: 0 });
        }
    });

    it('checks and emits with the extension and is an unknown member without it', () => {
        const extended = workspace();
        addBusyTimeout(extended);
        const file = extended.app('busy-timeout', BUSY_APP(250));
        for (const target of targets) expect(codeOf(file, target)).toBe('ok');
        const plain = workspace();
        const same = plain.app('busy-timeout', BUSY_APP(250));
        for (const target of targets) expect(codeOf(same, target)).toBe('unknown-member');
    });

    // The wait is observable: the same lock contention takes at least the configured timeout
    // longer than the run that does not set one. Process start-up is common to both runs.
    for (const target of targets)
        it.skipIf(!available[target])(
            `sets and honors the timeout on the ${adapterOf[target]} adapter`,
            () => {
                const w = workspace({ vendor: target === 'native' });
                addBusyTimeout(w);
                const dir = tmp('laminar-phase6-sqlite-timeout-');
                const timed = (milliseconds: number) => {
                    const file = w.app(`timeout-${milliseconds}`, BUSY_APP(milliseconds));
                    const artifact = buildArtifact(prepareProject(request(file, target)), {
                        destination: join(w.root, `out-${milliseconds}`),
                        cache: { mode: 'disabled' },
                    });
                    const started = performance.now();
                    const run = runBuilt(artifact, [join(dir, `db-${milliseconds}.db`)]);
                    return { run, elapsed: performance.now() - started };
                };
                const impatient = timed(0);
                const patient = timed(400);
                expect([impatient.run.status, impatient.run.stdout]).toEqual([
                    0,
                    lines(busyOutput(0)),
                ]);
                expect([patient.run.status, patient.run.stdout]).toEqual([
                    0,
                    lines(busyOutput(400)),
                ]);
                expect(patient.run.stderr).toBe('');
                expect(patient.elapsed - impatient.elapsed).toBeGreaterThan(300);
            },
        );
});

const git = (args: string[], input?: Buffer) =>
    spawnSync('git', args, { cwd: repoRoot, input, maxBuffer: 1 << 30 });
const earlierAvailable = git(['cat-file', '-e', `${EARLIER_COMPILER}^{commit}`]).status === 0;
if (!earlierAvailable && process.env.LAMINAR_REQUIRE_SQLITE)
    throw Error(
        `LAMINAR_REQUIRE_SQLITE is set but commit ${EARLIER_COMPILER} is not available; ` +
            'fetch the full history (actions/checkout with fetch-depth: 0)',
    );

/**
 * The `node_modules` holding this checkout's dependencies: normally `<repo>/node_modules`, but a
 * git worktree of a checkout whose packages were installed elsewhere resolves them from a parent
 * directory, so walk up until one has the compiler's formatter dependency.
 */
function dependencies(): string {
    for (let dir = repoRoot; dir !== join(dir, '..'); dir = join(dir, '..'))
        if (existsSync(join(dir, 'node_modules', 'oxfmt'))) return join(dir, 'node_modules');
    return join(repoRoot, 'node_modules');
}

/** The compiler as it was at `EARLIER_COMPILER`, with this checkout's dependencies. */
let earlierRoot: string | undefined;
function earlier(): string {
    if (earlierRoot) return earlierRoot;
    const root = tmp('laminar-phase6-sqlite-base-');
    const archive = git(['archive', '--format=tar', EARLIER_COMPILER]);
    if (archive.status !== 0) throw Error(`git archive failed: ${archive.stderr}`);
    const extract = spawnSync('tar', ['-x', '-C', root], {
        input: archive.stdout,
        maxBuffer: 1 << 30,
    });
    if (extract.status !== 0) throw Error(`tar failed: ${extract.stderr}`);
    symlinkSync(dependencies(), join(root, 'node_modules'));
    return (earlierRoot = root);
}

describe.skipIf(!earlierAvailable)(
    `a compiler that predates the change (${EARLIER_COMPILER.slice(0, 7)}) builds the extended platform`,
    () => {
        const laminar = (
            command: 'run' | 'check',
            file: string,
            target: Target,
            args: string[] = [],
        ) => {
            const argv = [join(earlier(), 'cli/laminar.ts'), command, file, '--target', target];
            if (args.length) argv.push('--', ...args);
            const result = spawnSync(process.execPath, argv, {
                cwd: earlier(),
                encoding: 'utf8',
                env: { ...process.env, LAMINAR_BUILD_CACHE: '0' },
            });
            return { status: result.status, stdout: result.stdout, stderr: result.stderr };
        };

        it('is the earlier compiler, not this checkout', () => {
            expect(existsSync(join(earlier(), 'src/platform-project.ts'))).toBe(true);
            // That tree has the platform as it was, without the operation, the `Db` error case or
            // the part files: what is built below comes from the workspace.
            const old = join(earlier(), 'examples/platforms/sqlite/platform');
            const db = readFileSync(join(old, 'Db.lm'), 'utf8');
            expect(db).toContain('alias Error = [Syntax(String), ');
            expect(db).not.toContain('busyTimeout');
            expect(existsSync(join(old, 'host/c/sqlite_part.c'))).toBe(false);
        });

        it('checks the platform and an unextended application', () => {
            const w = workspace({ vendor: false });
            const file = w.app('plain', `${HEADER}fn main(mut ~db) { Console.line("hello") }\n`);
            const result = laminar('check', file, 'ts');
            expect([result.status, result.stderr]).toEqual([0, '']);
        });

        for (const target of targets)
            it.skipIf(!available[target])(
                `builds and runs Db.busyTimeout on the ${adapterOf[target]} adapter`,
                () => {
                    const w = workspace({ vendor: target === 'native' });
                    addBusyTimeout(w);
                    const dir = tmp('laminar-phase6-sqlite-earlier-');
                    const file = w.app('busy-timeout', BUSY_APP(250));
                    const result = laminar('run', file, target, [join(dir, 'earlier.db')]);
                    expect([result.status, result.stdout]).toEqual([0, lines(busyOutput(250))]);
                    expect(result.stderr).toBe('');
                },
            );
    },
);
