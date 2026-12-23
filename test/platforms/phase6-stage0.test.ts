// Stage 0 of docs/plans/platforms-plan-phase6.md: verification of the assumptions the `sqlite`
// platform and the later phase-6 stages rest on, through the production platform API. The
// fixture platform `phase6-stage0/pf` is not SQLite: it models only lifetimes (generation-tagged
// handles, two resource types, string-payload checked errors, leak reporting) with a C, Go and
// ts-node adapter. Findings and decisions are recorded in the plan ("Stage 0 findings").
//
// Contract checking and emission need no foreign toolchain. Execution is skipped per adapter
// when its toolchain is missing, and each program is built once per adapter.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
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

setDefaultTimeout(600_000);

const fixture = join(import.meta.dir, 'phase6-stage0');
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
const fixedTarget = {
    native: () => cNativeTarget,
    go: () => goNativeTarget,
    ts: () => tsTarget('phase6-stage0'),
} as const;

type Workspace = {
    root: string;
    request: (
        target: Target,
        extra?: Partial<PlatformProjectRequest> & { toolchainFree?: boolean },
    ) => PlatformProjectRequest;
};

/** A private copy of the fixture platform plus one application, under one temporary root. */
function workspace(
    app: string,
    options: { manifest?: (json: any) => void; files?: Record<string, string> } = {},
): Workspace {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-phase6-stage0-')));
    roots.push(root);
    cpSync(join(fixture, 'pf'), join(root, 'pf'), { recursive: true });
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
        request: (target, extra = {}) => {
            const { toolchainFree, ...rest } = extra;
            return {
                file,
                text: app,
                sourceId: file,
                target,
                typeErrors: 'strict',
                mode: 'dual',
                resolveTarget:
                    toolchainFree || target === 'ts'
                        ? fixedTarget[target]
                        : () => detectTarget(target),
                ...rest,
            } as PlatformProjectRequest;
        },
    };
}

const appText = (name: string) => readFileSync(join(fixture, 'apps', name), 'utf8');

/** The first diagnostic code of a failed preparation or emission, or `ok`. */
function codeOf(w: Workspace, target: Target, extra: object = {}): string {
    try {
        emitProject(prepareProject(w.request(target, { toolchainFree: true, ...extra })));
        return 'ok';
    } catch (error) {
        if (error instanceof CompileError) {
            const first = error.diagnostics[0]!;
            // Boundary failures share one code and carry the specific one as a message prefix.
            const specific = /^(boundary\/[a-z-]+)/.exec(first.message);
            return specific?.[1] ?? first.code;
        }
        // Backend lowering diagnostics (for example `int-range`) are not compile errors.
        if (error instanceof BackendDiagnostic) return error.code;
        throw error;
    }
}

const HEADER = `app { pf: platform "../pf" }
import pf.Console
import pf.Db
import pf.Stmt
import pf.Sql

main :: (mut ~Db) ={Db.Error, Console.OutputError, !Sql.Read, !Sql.Write, !Sql.Open, !Console.Stdout}> ()
fn main(mut ~db) {
`;
const body = (text: string) => `${HEADER}${text}\n}\n`;

describe('contract shape', () => {
    it('accepts two resource types, ~Db -> mut Stmt and multi-case string errors on every adapter', () => {
        const w = workspace(appText('transport.lm'));
        for (const target of targets) expect(codeOf(w, target)).toBe('ok');
    });

    it('allows only the module-named resource to be public: one resource type per module', () => {
        // A second resource declared in Db.lm and used in a public signature is a private-type leak.
        const w = workspace(body('    ()'), {
            files: {
                'Db.lm': readFileSync(join(fixture, 'pf/Db.lm'), 'utf8')
                    .replace('type resource Db', 'type resource Db\ntype resource Extra')
                    .replace(
                        'hosted echoText',
                        'hosted extra :: (mut ~Db) => mut Extra\n    hosted echoText',
                    ),
            },
        });
        expect(codeOf(w, 'native')).toBe('private-type-leak');
    });

    it('requires a throws row on a lens-taking `main` to match the contract exactly', () => {
        // Effects may be a subset; the thrown-error row may not (a lens callback is invariant).
        const fewerEffects = workspace(
            `app { pf: platform "../pf" }
import pf.Console
import pf.Db
import pf.Sql

main :: (mut ~Db) ={Db.Error, Console.OutputError, !Console.Stdout}> ()
fn main(mut ~db) { Console.line("hi") }
`,
        );
        expect(codeOf(fewerEffects, 'native')).toBe('ok');
        const fewerErrors = workspace(
            `app { pf: platform "../pf" }
import pf.Console
import pf.Db
import pf.Sql

fn main(mut ~db) { Console.line("hi") }
`,
        );
        expect(codeOf(fewerErrors, 'native')).toBe('throws-mismatch');
    });
});

describe('the type checker rejects the leaky variants', () => {
    const cases: [string, string, string][] = [
        [
            'double finalize',
            '    let mut s = Stmt.prepare(~db, "x")\n    Stmt.finalize(s)\n    Stmt.finalize(s)',
            'use-after-move',
        ],
        [
            'a leaked statement',
            '    let mut s = Stmt.prepare(~db, "x")\n    ()',
            'linear-unconsumed',
        ],
        [
            'a statement held across a throwing call',
            '    let mut s = Stmt.prepare(~db, "x")\n    Db.exec(~db, "y")\n    Stmt.finalize(s)',
            'linear-live-at-throw',
        ],
        [
            'a statement stored in a record and leaked',
            '    let mut s = Stmt.prepare(~db, "x")\n    let mut r = {s: s}\n    ()',
            'linear-unconsumed',
        ],
        ['closing a borrowed Db', '    Db.close(db)', 'unrestored-lens'],
        ['duplicating a Db', '    let again = dup(~db)\n    ()', 'dup-linear'],
        [
            'a closure capturing the borrowed Db',
            '    let f = fn () { Db.liveStatements(~db) }\n    ()',
            'borrowed-capture',
        ],
        [
            'an owned Db live across a throwing call',
            '    let mut d = Db.open(":memory:")\n    let mut s = Stmt.prepare(~d, "x")\n    Stmt.finalize(s)\n    Db.close(d)',
            'linear-live-at-throw',
        ],
    ];
    for (const [name, text, code] of cases)
        it(`rejects ${name}`, () => {
            expect(codeOf(workspace(body(text)), 'native')).toBe(code);
        });

    it('rejects a cleanup that can throw, but accepts one that catches inside', () => {
        const producer = (cleanup: string) =>
            `${HEADER}    let s = ~statement(~db, "x")\n    ()\n}\n\nfn statement(mut ~db, sql) ~{\n    lens s <- Stmt.prepare(~db, sql)\n    ${cleanup}\n    ()\n}\n`;
        expect(codeOf(workspace(producer('Stmt.step(~s)')), 'native')).toBe('throw-in-cleanup');
        expect(codeOf(workspace(producer('Stmt.finalize(s)')), 'native')).toBe('ok');
    });

    it('rejects a second live statement and a Db use while a lens statement is open', () => {
        const producer = `fn statement(mut ~db, sql) ~{
    lens s <- Stmt.prepare(~db, sql)
    Stmt.finalize(s)
    ()
}
`;
        const sequential = workspace(
            `${body('    let a = ~statement(~db, "a")\n    let b = ~statement(~db, "b")\n    Console.line("${Stmt.step(~a)} ${Stmt.step(~b)}")')}\n${producer}`,
        );
        expect(codeOf(sequential, 'native')).toBe('use-while-borrowed');
    });
});

describe('the wire subset at hosted signatures', () => {
    const probe = (signature: string) =>
        workspace(body('    ()').replace('import pf.Sql', 'import pf.Sql\nimport pf.Probe'), {
            files: {
                'Probe.lm': `type resource Probe\n\nimpl Probe {\n    hosted make :: () => mut Probe\n    hosted drop :: (mut Probe) => ()\n    ${signature}\n}\n`,
                'platform.lm': readFileSync(join(fixture, 'pf/platform.lm'), 'utf8').replace(
                    'exposes [',
                    'exposes [Probe, ',
                ),
            },
            manifest: (json) => {
                json.modules.push('Probe');
                for (const adapter of json.adapters)
                    Object.assign(
                        adapter.operations,
                        adapter.profile === 'c-native'
                            ? {
                                  'Probe.make': 'host_make',
                                  'Probe.drop': 'host_drop',
                                  'Probe.f': 'host_f',
                              }
                            : adapter.profile === 'go-native'
                              ? { 'Probe.make': 'Make', 'Probe.drop': 'Drop', 'Probe.f': 'F' }
                              : { 'Probe.make': 'make', 'Probe.drop': 'drop', 'Probe.f': 'f' },
                    );
            },
        });

    const rejected: [string, string, string][] = [
        ['Option(Int)', 'hosted f :: (mut ~Probe) => Option(Int)', 'boundary/unsupported-nominal'],
        ['a tuple', 'hosted f :: (mut ~Probe) => (Int, String)', 'boundary/unsupported-tuple'],
        [
            'a callback parameter',
            'hosted f :: (mut ~Probe, (Int) => Int) => Int',
            'boundary/unresolved-parameter',
        ],
        [
            'a resource in an error payload',
            'hosted f :: (mut ~Probe) ={[Bad(Probe)]}> ()',
            'boundary/resource-placement',
        ],
        ['a borrowed result', 'hosted f :: (mut ~Probe) => mut ~Probe', 'boundary/lens'],
        ['a resource in a record', 'hosted f :: (mut ~Probe) => {h: Probe}', 'linear-plain'],
        ['a resource in an Option', 'hosted f :: (mut ~Probe) => Option(Probe)', 'linear-plain'],
    ];
    const accepted: [string, string][] = [
        ['Vector(U8)', 'hosted f :: (mut ~Probe) => Vector(U8)'],
        ['a closed record', 'hosted f :: (mut ~Probe) => {a: Int, b: String}'],
        // Lists and vectors were rejected here until platform unions 03 made them transferable.
        ['Vector of records', 'hosted f :: (mut ~Probe) => Vector({a: Int, b: String})'],
        ['Vector(Int)', 'hosted f :: (mut ~Probe) => Vector(Int)'],
        ['List(String)', 'hosted f :: (mut ~Probe) => List(String)'],
        // Structural unions were rejected here until platform unions made them transferable.
        ['a payload union result', 'hosted f :: (mut ~Probe) => [A(Int), B(String)]'],
        // Nominal sums and recursive types were rejected here until platform unions 04 made them transferable.
        [
            'a recursive union through a list',
            'type Tree := [Leaf(Int), Branch(List(Tree))]\n    hosted f :: (mut ~Probe, Tree) => Tree',
        ],
        [
            'a nominal sum',
            'type Msg := [Add(String), Done]\n    hosted f :: (mut ~Probe, Msg) => Msg',
        ],
        ['Float, Bool, U8, U32', 'hosted f :: (mut ~Probe, Float, Bool, U8, U32) => U32'],
        ['two owned resources in', 'hosted f :: (mut Probe, mut Probe) => mut Probe'],
        [
            'record, Int and multi-field error payloads',
            'hosted f :: (mut ~Probe) ={[A({code: Int, msg: String}), B(Int), C(Int, String), D]}> ()',
        ],
    ];
    for (const [name, signature, code] of rejected)
        it(`rejects ${name} on every adapter with ${code}`, () => {
            const w = probe(signature);
            // `Option` crosses on the TypeScript adapters only (a stop-gap of platform unions 04, stage 6,
            // because tea-ui's `Model` holds options; task 07 owns the real design). The others still refuse it.
            const tsOption = name === 'Option(Int)' || name === 'an Option result';
            for (const target of targets)
                expect(codeOf(w, target)).toBe(tsOption && target === 'ts' ? 'ok' : code);
        });
    for (const [name, signature] of accepted)
        it(`accepts ${name}`, () => {
            const w = probe(signature);
            for (const target of targets) expect(codeOf(w, target)).toBe('ok');
        });

    // Stage 4 (host-owned lending) lifted the stage-0 rule for exactly one form: a call-scoped
    // `~R` parameter on an exported wrapper. Owned resources and resource results stay rejected.
    const wrapperWith = (signature: string, body: string) =>
        workspace(body0(), {
            files: {
                'entry.lm': `${readFileSync(join(fixture, 'pf/entry.lm'), 'utf8')}\nplatformPeek :: ${signature}\nfn platformPeek${body}\n`,
            },
            manifest: (json) => {
                json.entries.push('platformPeek');
                for (const adapter of json.adapters)
                    adapter.exports.platformPeek =
                        adapter.profile === 'c-native'
                            ? 'app_peek'
                            : adapter.profile === 'go-native'
                              ? 'Peek'
                              : 'platformPeek';
            },
        });
    function body0() {
        return body('    ()');
    }
    it('accepts a borrowed resource parameter on an exported wrapper (C and ts-node)', () => {
        const w = wrapperWith(
            '(mut ~Db) ={!Sql.Read}> Int',
            '(mut ~db) { Db.liveStatements(~db) }',
        );
        expect(codeOf(w, 'native')).toBe('ok');
        expect(codeOf(w, 'ts')).toBe('ok');
    });
    it('says plainly that go-native does not take a borrowed wrapper parameter yet', () => {
        const w = wrapperWith(
            '(mut ~Db) ={!Sql.Read}> Int',
            '(mut ~db) { Db.liveStatements(~db) }',
        );
        expect(codeOf(w, 'go')).toBe('boundary/unsupported-lending');
    });
    it('still rejects an owned resource parameter and a resource result on a wrapper', () => {
        const owned = wrapperWith('(mut Db) => Int', '(mut db) { Db.closeForce(db) }');
        const result = wrapperWith(
            '(String) ={Db.Error, !Sql.Open}> mut Db',
            '(path) { Db.open(path) }',
        );
        for (const target of targets) {
            expect(codeOf(owned, target)).toBe('boundary/resource-placement');
            expect(codeOf(result, target)).toBe('boundary/resource-placement');
        }
    });
});

describe('a single-backend platform', () => {
    it('rejects another target with the adapter list before any toolchain probe', () => {
        const w = workspace(body('    ()'), {
            manifest: (json) => {
                json.adapters = json.adapters.filter((a: any) => a.profile === 'go-native');
            },
        });
        let probed = false;
        let message = '';
        try {
            prepareProject(
                w.request('native', {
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
        expect(message).toContain('local:spike/go-native (go-native)');
    });
});

type Run = { status: number | null; stdout: string; stderr: string };

/** Build and run one application on one adapter. */
function run(
    app: string,
    target: Target,
    typeErrors: 'strict' | 'defer' = 'strict',
    env = {},
): Run {
    const w = workspace(app);
    const project = prepareProject(w.request(target, { typeErrors }));
    const artifact = buildArtifact(project, {
        destination: join(w.root, 'build-out'),
        cache: { mode: 'disabled' },
    });
    const result = runArtifact(artifact, { args: [], environment: { ...process.env, ...env } });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** Run on every available adapter. */
function runAll(app: string, typeErrors: 'strict' | 'defer' = 'strict', env = {}) {
    const out = {} as Record<Target, Run>;
    for (const target of targets)
        if (available[target]) out[target] = run(app, target, typeErrors, env);
    return out;
}

const agree = (results: Record<string, Run>, expected: Run) => {
    for (const [name, result] of Object.entries(results))
        expect([
            name,
            result.status,
            result.stdout,
            result.stderr.trim().split('\n').pop(),
        ]).toEqual([name, expected.status, expected.stdout, expected.stderr]);
};

describe('execution parity across C, Go and ts-node', () => {
    it('transports Int, U64, text, string-payload errors and a lens-scoped statement', () => {
        agree(runAll(appText('transport.lm')), {
            status: 0,
            stdout: [
                'max 9223372036854775807 min -9223372036854775808',
                'echo max 9223372036854775807 min -9223372036854775808',
                'echo big 9007199254740991 neg -9007199254740991',
                'echo u64 4294967295',
                'text héllo ✓',
                'step true then false',
                'live 0',
                'constraint: CHECK constraint failed: FAIL now',
                'busy ok',
                'log:',
                'FAIL now',
                'BUSY now',
                '',
                '',
            ].join('\n'),
            stderr: 'leaks: db=0 stmt=0',
        });
    });

    it('abstracts the effect and error rows of a callback and rolls back on every failure', () => {
        agree(runAll(appText('transaction.lm')), {
            status: 0,
            stdout: [
                'n=42',
                'after ok: BEGIN',
                'COMMIT',
                '',
                'caught CHECK constraint failed: INSERT FAIL',
                'after failure: BEGIN',
                'COMMIT',
                'BEGIN',
                'INSERT FAIL',
                'ROLLBACK',
                '',
                'original survived: CHECK constraint failed: UPDATE FAIL',
                'div caught',
                'end: BEGIN',
                'COMMIT',
                'BEGIN',
                'INSERT FAIL',
                'ROLLBACK',
                'SET-ROLLBACK-FAIL',
                'BEGIN',
                'UPDATE FAIL',
                'ROLLBACK',
                'BEGIN',
                'ROLLBACK',
                '',
                '',
            ].join('\n'),
            stderr: 'leaks: db=0 stmt=0',
        });
    });

    it('scopes statements with a callback so the Db stays usable and statements nest', () => {
        agree(runAll(appText('statements.lm')), {
            status: 0,
            stdout: [
                'outer true',
                'live=2 true',
                'after: live=0',
                'failed: CHECK constraint failed: INSERT FAIL live=0',
                '',
            ].join('\n'),
            stderr: 'leaks: db=0 stmt=0',
        });
    });

    it('reports a failing consuming close as a checked error; the handle is gone', () => {
        // The host kept the Db open, so the Laminar side cannot retry; the host leak report
        // shows it. C and Go share the PIN-STMT hook with ts-node.
        agree(runAll(appText('close-failure.lm')), {
            status: 65,
            stdout: 'pinned; live=1\n',
            stderr: 'leaks: db=1 stmt=1',
        });
    });

    it('treats a host fatal as unexpected: exit 70, no cleanup, handles leaked', () => {
        const results = runAll(appText('host-fatal.lm'));
        for (const [name, result] of Object.entries(results)) {
            expect([name, result.status, result.stdout]).toEqual([name, 70, 'before\n']);
            expect(result.stderr).toContain('leaks: db=1');
        }
    });

    it('treats a deferred type error as an uncatchable trap that skips cleanup', () => {
        const results = runAll(appText('deferred-trap.lm'), 'defer');
        for (const [name, result] of Object.entries(results)) {
            expect([name, result.status, result.stdout]).toEqual([name, 70, 'before\n']);
            expect(result.stderr).toContain('leaks: db=1');
        }
        // The same program is rejected under strict checking.
        expect(codeOf(workspace(appText('deferred-trap.lm')), 'native')).toBe('type-mismatch');
    });
});

describe('64-bit integers', () => {
    it('are exact on C and Go but not on ts-node, where Int is a safe-range number', () => {
        const results = runAll(appText('int-extremes.lm'));
        const exact = [
            'max+0 9223372036854775807',
            'max-1 9223372036854775806',
            'max eq true',
            'echo of max 9223372036854775807',
            '',
        ].join('\n');
        for (const target of ['native', 'go'] as const)
            if (results[target]) {
                expect(results[target].status).toBe(0);
                expect(results[target].stdout).toBe(exact);
            }
        // A bigint returned for an Int meets number arithmetic and fails unexpectedly.
        expect(results.ts.status).toBe(70);
        expect(results.ts.stderr).toMatch(/Cannot mix BigInt/);
    });

    it('reject an out-of-safe-range Int literal when targeting ts-node', () => {
        const w = workspace(body('    Console.line("${Db.echoInt(~db, 9007199254740993)}")'));
        expect(codeOf(w, 'ts')).toBe('int-range');
        expect(codeOf(w, 'native')).toBe('ok');
    });
});

describe('entry lifecycle and instance isolation', () => {
    it.skipIf(!available.native)('returns a lifecycle error for a second entry on C', () => {
        const result = run(body('    ()'), 'native', 'strict', { SPIKE_TWICE: '1' });
        expect(result.stderr).toContain('second entry status=3 (lifecycle=3)');
    });

    it.skipIf(!available.native)('runs two C instances in one process independently', () => {
        const result = run(appText('statements.lm'), 'native', 'strict', { SPIKE_TWO: '1' });
        expect(result.stderr).toContain('two instances: 0/0 0/0');
    });

    it.skipIf(!available.go)(
        'runs eight Go instances concurrently, each single-flight (the pool-of-instances model)',
        () => {
            const result = run(appText('statements.lm'), 'go', 'strict', { SPIKE_PAR: '1' });
            expect(result.status).toBe(0);
            const lines = result.stderr.split('\n').filter((line) => line.startsWith('status='));
            expect(lines).toEqual(Array(8).fill('status=0 value=0 second=3 dbs=0'));
        },
    );
});
