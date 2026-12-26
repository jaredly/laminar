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
// The gate (parent decision 6, part one) is that steps 1 and 2 are declaration and host edits only.
// Two checks enforce it:
//
//   1. Shape of the diff: steps 1 and 2 edit only declarations (`*.lm`), the manifest and the
//      three adapters' host files, and each adapter changes.
//   2. Conformance: every step builds and agrees on C, Go and ts-node (execution is skipped per
//      missing toolchain), and step 3 is accepted everywhere (it was rejected with
//      `boundary/unsupported-type` before platform unions).
//
// See docs/platform-author-guide.md.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { foreignName } from '@/src/platform/foreign-names.ts';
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
import { declaredOperations } from './resolved-manifest.ts';

setDefaultTimeout(600_000);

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
            // The operation's name is derived from its declaration, so no adapter moves at all.
            expect(after.adapters).toEqual(before.adapters);
            expect(declaredOperations(join(walkthrough, from))).not.toContain(operation);
            expect(declaredOperations(join(walkthrough, to))).toContain(operation);
        });
    }

    it('binds every declared operation to an exported ts-node host function', () => {
        // A missing ts-node symbol is not a build error (it is `f is not a function` at the first
        // call), whereas C and Go fail to compile; see the plan's finding F5.
        for (const step of ['step0', 'step1', 'step2', 'step3']) {
            const host = readFileSync(join(walkthrough, step, 'host/ts/host.ts'), 'utf8');
            for (const operation of declaredOperations(join(walkthrough, step)))
                expect(host).toMatch(
                    new RegExp(`export (function|const) ${foreignName(operation, 'ts-node')}\\b`),
                );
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
    // `boundary/unsupported-type`; building step 3 was compiler work, not author work. The
    // compiler now accepts and emits the declaration, so step 3 is the walkthrough's example of
    // what an author does once the compiler supports unions: declare a union, implement it on
    // each adapter with the generated constructors and inspection helpers, and run it.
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
        // Adding operations to a module that already exists does not touch platform.json at all.
        expect(diff.changed).not.toContain('platform.json');
        const [before, after] = [manifest('step2'), manifest('step3')];
        expect(after).toEqual(before);
        const added = declaredOperations(join(walkthrough, 'step3')).filter(
            (operation) => !declaredOperations(join(walkthrough, 'step2')).includes(operation),
        );
        expect(added).toEqual(['Env.lookup', 'Env.describe']);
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
