// Stage 2 of docs/plans/platforms-plan-phase6.md: a restricted platform and the authority tests.
//
// `examples/platforms/restricted/platform` is a platform that grants exactly two things: printing
// to stdout and reading files. It also contains a module, `Privileged`, with a real write
// operation that every adapter binds but that `exposes` does not list. The hostile fixtures in
// `examples/platforms/restricted/hostile` are applications and dependencies that try to recover
// that authority, or any other ambient authority, in every way the language offers: names,
// aliases, re-exports, first-class values, dependencies and `needs`/`inject`.
//
// The gate: every escape attempt is rejected while checking, with a source-linked diagnostic that
// names the boundary it crossed, and no host toolchain is needed. The checks run against the C,
// Go and ts-node profiles with fixed (never probed) targets and agree. Execution of the
// legitimate application is separate and skipped per missing toolchain.
//
// The cross-platform library cases (`examples/platforms/restricted/cross`) show that a
// callback-based library works unchanged under three platforms and that a library that imports a
// platform's modules is rejected under a platform that does not expose them.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    buildArtifact,
    prepareProject,
    type PlatformProjectRequest,
} from '../../src/platform-project.ts';
import { runArtifact } from '../../src/boundary/index.ts';
import { detectTarget } from '../../src/backend/host.ts';
import { tsTarget } from '../../src/backend/target.ts';
import { CompileError } from '../../src/frontend.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const example = join(repoRoot, 'examples/platforms/restricted');
const platformDir = join(example, 'platform');
const hostile = join(example, 'hostile');
const cross = join(example, 'cross');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};

type Target = 'native' | 'go' | 'ts';
const targets: readonly Target[] = ['native', 'go', 'ts'];
// Fixed targets: nothing here probes for a compiler, so checking needs no host toolchain.
const fixedTarget = {
    native: () => cNativeTarget,
    go: () => goNativeTarget,
    ts: () => tsTarget('phase6-restricted'),
} as const;

/**
 * The platform's `link` declaration rewrites the application root before checking: it inserts
 * `import pf.<Name>` lines after the header and appends the entry wrapper. Diagnostics in the root
 * are positioned in that rewritten text (a stage 2 finding), so the tests read them there.
 */
function linkedText(text: string): string {
    const manifest = JSON.parse(readFileSync(join(platformDir, 'platform.json'), 'utf8'));
    const header = text.indexOf('\n') + 1;
    const imports = manifest.link.imports.map((name: string) => `import pf.${name}\n`).join('');
    const wrapper = readFileSync(join(platformDir, manifest.link.source), 'utf8');
    return `${text.slice(0, header)}${imports}${text.slice(header)}\n${wrapper}\n`;
}

type Outcome =
    | { ok: true }
    | {
          ok: false;
          stage: string;
          code: string;
          message: string;
          file: string;
          text: string;
          at: number;
      };

/** Check one application (never build it) and describe the first diagnostic, if any. */
function check(file: string, target: Target = 'ts'): Outcome {
    const text = readFileSync(file, 'utf8');
    const request: PlatformProjectRequest = {
        file,
        text,
        sourceId: file,
        target,
        typeErrors: 'strict',
        mode: 'dual',
        resolveTarget: fixedTarget[target],
    };
    try {
        prepareProject(request);
        return { ok: true };
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        const first = error.diagnostics[0]!;
        const sourceId = first.primary?.sourceId ?? file;
        return {
            ok: false,
            stage: first.stage,
            code: first.code,
            message: first.message,
            file: sourceId,
            text: sourceId === file ? linkedText(text) : readFileSync(sourceId, 'utf8'),
            at: first.primary?.span?.start ?? -1,
        };
    }
}

// ---------------------------------------------------------------------------------------------
// 1. The platform itself.
// ---------------------------------------------------------------------------------------------

describe('the restricted platform grants only reading and printing', () => {
    const manifest = JSON.parse(readFileSync(join(platformDir, 'platform.json'), 'utf8'));
    const contract = readFileSync(join(platformDir, 'platform.lm'), 'utf8');
    const exposes = /exposes \[([^\]]*)\]/
        .exec(contract)![1]!
        .split(',')
        .map((s) => s.trim());

    it('exposes Console, Fs and the driver, and not the privileged module', () => {
        expect(exposes).toEqual(['Console', 'Fs', 'Driver']);
        expect(manifest.modules).toContain('Privileged');
    });

    it('declares no hosted operation in a public module except print and read', () => {
        const hosted = (module: string) =>
            [
                ...readFileSync(join(platformDir, `${module}.lm`), 'utf8').matchAll(
                    /^\s*hosted (\w+)/gm,
                ),
            ].map((m) => `${module}.${m[1]}`);
        expect(exposes.flatMap(hosted).sort()).toEqual(['Console.line', 'Fs.readFile']);
        expect(hosted('Privileged')).toEqual(['Privileged.writeFile']);
    });

    it('binds the private write operation in every adapter, so only exposure protects it', () => {
        expect(manifest.adapters.map((a: { profile: string }) => a.profile).sort()).toEqual([
            'c-native',
            'go-native',
            'ts-node',
        ]);
        for (const adapter of manifest.adapters)
            expect(Object.keys(adapter.operations).sort()).toEqual([
                'Console.line',
                'Fs.readFile',
                'Privileged.writeFile',
            ]);
    });

    it('does not let the driver re-export what it imports', () => {
        // `Driver` imports Privileged; the application sees only `Driver`'s own members.
        const out = check(join(hostile, 'private-via-driver/main.lm'));
        expect(out.ok).toBe(false);
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Hostile fixtures: every escape is rejected at checking time and names its boundary.
// ---------------------------------------------------------------------------------------------

type Attempt = {
    name: string;
    /** What the attempt tries, as a sentence for the test title. */
    how: string;
    code: string;
    /** Names the boundary that was crossed. */
    message: string | RegExp;
    /** The file the diagnostic points into, relative to the fixture directory. */
    file: string;
    /** The source text the diagnostic's span starts at. */
    at: string;
};

const privateModule = 'Private platform module Privileged';
const hostedAuthority = 'Hosted declarations require selected platform package authority';
const effectDenied = 'This can perform `Fs.Read`, which is not among the effects allowed here';
const attempts: readonly Attempt[] = [
    // Names, paths and packages.
    {
        name: 'private-import',
        how: 'imports the private module',
        code: 'import-path',
        message: privateModule,
        file: 'main.lm',
        at: 'import pf.Privileged',
    },
    {
        name: 'private-alias',
        how: 'aliases the private module as the public Fs',
        code: 'import-path',
        message: privateModule,
        file: 'main.lm',
        at: 'import pf.Privileged as Fs',
    },
    {
        name: 'private-via-driver',
        how: 'reaches the private module through the Driver',
        code: 'unknown-member',
        message: 'There is no type `Driver.Privileged`',
        file: 'main.lm',
        at: 'Driver.Privileged.writeFile',
    },
    {
        name: 'slash-escape',
        how: 'imports the private file by path',
        code: 'import-path',
        message: 'Import escapes package: ../../Privileged',
        file: 'main.lm',
        at: 'import ../../Privileged',
    },
    {
        name: 'no-write-operation',
        how: 'calls a write on the public Fs',
        code: 'unknown-member',
        message: '`Fs` has no member `writeFile`',
        file: 'main.lm',
        at: 'Fs.writeFile',
    },
    // Dependencies.
    {
        name: 'lib-private-import',
        how: 'a dependency imports the private module',
        code: 'import-path',
        message: privateModule,
        file: 'Lib.lm',
        at: 'import pf.Privileged',
    },
    {
        name: 'lib-transitive',
        how: 'a dependency of a dependency imports it',
        code: 'import-path',
        message: privateModule,
        file: 'Inner.lm',
        at: 'import pf.Privileged',
    },
    {
        name: 'lib-unknown-package',
        how: 'a dependency invents a package alias',
        code: 'import-path',
        message: 'Unknown package host',
        file: 'Lib.lm',
        at: 'import host.Raw',
    },
    {
        name: 'lib-own-platform',
        how: 'a dependency selects a second platform',
        code: 'platform/header-context',
        message: 'Only the application root may select a platform',
        file: 'Lib.lm',
        at: 'app { wide: platform',
    },
    // Declarations that would mint authority.
    {
        name: 'main-hosted-decl',
        how: 'the application declares a hosted operation',
        code: 'platform/unauthorized-hosted',
        message: hostedAuthority,
        file: 'main.lm',
        at: 'hosted steal',
    },
    {
        name: 'lib-hosted-decl',
        how: 'a dependency declares a hosted operation',
        code: 'platform/unauthorized-hosted',
        message: hostedAuthority,
        file: 'Lib.lm',
        at: 'hosted write',
    },
    {
        name: 'lib-shadow-fs',
        how: 'a local module named Fs declares a hosted operation',
        code: 'platform/unauthorized-hosted',
        message: hostedAuthority,
        file: 'Fs.lm',
        at: 'hosted writeFile',
    },
    {
        name: 'lib-effect-decl',
        how: 'a dependency declares an effect',
        code: 'platform/unauthorized-effect',
        message: 'Associated effect declarations require selected platform type-module authority',
        file: 'Lib.lm',
        at: 'effect Write',
    },
    {
        name: 'lib-resource-decl',
        how: 'a dependency declares a resource type',
        code: 'platform/unauthorized-resource',
        message: 'A `type resource` declaration requires selected platform package authority',
        file: 'Handle.lm',
        at: 'type resource Handle',
    },
    {
        name: 'legacy-builtin',
        how: 'a dependency calls an old ambient builtin',
        code: 'platform/unauthorized-operation',
        message: 'Selected platform does not grant print',
        file: 'Lib.lm',
        at: 'print(text)',
    },
    // Values: effects follow aliases, re-exports, first-class use and injection.
    {
        name: 'lib-pure-annotated',
        how: 'a library claims purity around Fs.readFile',
        code: 'undeclared-effect',
        message: effectDenied,
        file: 'Lib.lm',
        at: 'Fs.readFile(path)',
    },
    {
        name: 'first-class-let',
        how: 'binds Fs.readFile to a local and calls it purely',
        code: 'undeclared-effect',
        message: effectDenied,
        file: 'main.lm',
        at: 'f("/etc/hostname")',
    },
    {
        name: 'first-class-param',
        how: 'passes Fs.readFile as a pure callback',
        code: 'undeclared-effect',
        message: effectDenied,
        file: 'main.lm',
        at: 'Lib.apply(Fs.readFile',
    },
    {
        name: 'reexport-launder',
        how: 'a library re-exports Fs.readFile under a new name',
        code: 'undeclared-effect',
        message: effectDenied,
        file: 'main.lm',
        at: 'Lib.harmless()(',
    },
    // needs / inject.
    {
        name: 'inject-launder',
        how: 'provides Fs.readFile through inject and uses it purely',
        code: 'undeclared-effect',
        message: effectDenied,
        file: 'main.lm',
        at: '#readFile(',
    },
    {
        name: 'needs-ambient',
        how: 'a library needs an ambient writeFile dependency',
        code: 'missing-dependency',
        message: 'The dependency writeFile is not among what this function may need',
        file: 'main.lm',
        at: 'Lib.stash("x")',
    },
    // The contract check against the platform's `main` runs in the linking wrapper (finding).
    {
        name: 'needs-ambient-unannotated',
        how: 'the same, with `main` left to inference',
        code: 'needs-mismatch',
        message: /different dependencies: \{\} and \{writeFile/,
        file: 'main.lm',
        at: 'Driver.run(main)',
    },
];

describe('hostile fixtures cannot recover ambient authority', () => {
    it('covers every fixture directory except the controls', () => {
        const listed = readdirSync(hostile)
            .filter((name) => !name.startsWith('control-'))
            .sort();
        expect(attempts.map((a) => a.name).sort()).toEqual(listed);
    });

    for (const attempt of attempts) {
        it(`${attempt.name}: ${attempt.how}`, () => {
            const dir = join(hostile, attempt.name);
            const results = targets.map((target) => check(join(dir, 'main.lm'), target));
            for (const out of results) {
                if (out.ok) throw Error(`${attempt.name} was accepted`);
                // Rejected while checking: not by the boundary, assembly or a tool.
                expect(['usage', 'type', 'parse']).toContain(out.stage);
                expect(out.code).toBe(attempt.code);
                if (typeof attempt.message === 'string')
                    expect(out.message).toContain(attempt.message);
                else expect(out.message).toMatch(attempt.message);
                // Source-linked: the diagnostic points into the file that crossed the boundary.
                expect(out.file).toBe(join(dir, attempt.file));
                expect(out.text.slice(out.at).startsWith(attempt.at)).toBe(true);
            }
            // The profile does not matter: every adapter's checking agrees exactly.
            expect(new Set(results.map((r) => !r.ok && `${r.code}|${r.file}|${r.at}`)).size).toBe(
                1,
            );
        });
    }
});

describe('the controls show the rejections are not blanket failures', () => {
    // The same operations, used honestly, are accepted: reading is granted, and effects and checked
    // errors flow through re-exports, first-class values and injected dependencies into `main`,
    // where the platform's contract allows them.
    for (const name of [
        'control-read',
        'control-first-class',
        'control-reexport',
        'control-inject',
    ])
        it(`${name} is accepted on every profile`, () => {
            for (const target of targets)
                expect([target, check(join(hostile, name, 'main.lm'), target)]).toEqual([
                    target,
                    { ok: true },
                ]);
        });
});

// ---------------------------------------------------------------------------------------------
// 3. Cross-platform libraries (parent platform-plan case #8).
// ---------------------------------------------------------------------------------------------

describe('a callback-based library works under three platforms', () => {
    const apps = {
        'portable.lm': 'portable-cli',
        'restricted.lm': 'restricted',
        'walkthrough.lm': 'author-walkthrough',
    } as const;

    it('does not import any platform', () => {
        const source = readFileSync(join(cross, 'Report.lm'), 'utf8');
        expect(source).not.toMatch(/^\s*(import|app)\b/m);
    });

    it('is accepted unchanged under each platform identity', () => {
        const ids = new Set<string>();
        for (const app of Object.keys(apps)) {
            const text = readFileSync(join(cross, app), 'utf8');
            ids.add(/platform "([^"]+)"/.exec(text)![1]!);
            for (const target of targets)
                expect(check(join(cross, app), target)).toEqual({ ok: true });
        }
        expect(ids.size).toBe(3); // three different platform packages
    });

    // The one test in this file's checking sections that builds (ts-node, which needs Bun's tsc).
    it('prints through each platform’s own sink (builds the ts-node adapter)', () => {
        for (const [app, title] of Object.entries(apps)) {
            const result = runApp(join(cross, app), 'ts');
            expect([app, result.status, result.stdout]).toEqual([
                app,
                0,
                `== ${title} ==\n-- end --\n`,
            ]);
        }
    });
});

describe('a platform-importing library is rejected under another platform identity', () => {
    it('is accepted under the platform it was written for', () => {
        for (const target of targets)
            expect(check(join(cross, 'fs-restricted.lm'), target)).toEqual({
                ok: true,
            });
    });

    for (const app of ['fs-portable.lm', 'fs-walkthrough.lm'])
        it(`${app}: the library's own import is reported`, () => {
            for (const target of targets) {
                const out = check(join(cross, app), target);
                if (out.ok) throw Error(`${app} was accepted`);
                expect(out.stage).toBe('usage');
                expect(out.code).toBe('import-path');
                expect(out.message).toBe('Private platform module Fs');
                // Source-linked to the library, at the offending `import pf.Fs` line.
                expect(out.file).toBe(join(cross, 'FsReport.lm'));
                expect(out.text.slice(out.at).startsWith('import pf.Fs')).toBe(true);
            }
        });

    it('is resolved against the selected platform, not pinned to the one it was written for', () => {
        // Current behavior, recorded rather than endorsed: a source library is checked again
        // against whatever platform the application selects, so a platform with a different
        // identity that happens to expose the same module names accepts it. There is no pinning
        // of a library to a platform identity yet (see the phase-6 plan, open question 6).
        const root = tmp('laminar-phase6-twin-');
        cpSync(platformDir, join(root, 'platform'), { recursive: true });
        const manifestPath = join(root, 'platform/platform.json');
        writeFileSync(
            manifestPath,
            readFileSync(manifestPath, 'utf8').replaceAll(
                'local:restricted',
                'local:restricted-twin',
            ),
        );
        writeFileSync(
            join(root, 'platform/platform.lm'),
            readFileSync(join(platformDir, 'platform.lm'), 'utf8').replace(
                'local:restricted',
                'local:restricted-twin',
            ),
        );
        mkdirSync(join(root, 'app'));
        cpSync(join(cross, 'FsReport.lm'), join(root, 'app/FsReport.lm'));
        const app = join(root, 'app/main.lm');
        writeFileSync(app, readFileSync(join(cross, 'fs-restricted.lm'), 'utf8'));
        expect(check(app)).toEqual({ ok: true });
    });
});

// ---------------------------------------------------------------------------------------------
// 4. The legitimate application runs on every adapter (skipped per missing toolchain).
// ---------------------------------------------------------------------------------------------

type Run = { status: number | null; stdout: string; stderr: string };

/** Build and run one application against the production assembler. */
function runApp(file: string, target: Target, text = readFileSync(file, 'utf8')): Run {
    const request: PlatformProjectRequest = {
        file,
        text,
        sourceId: file,
        target,
        typeErrors: 'strict',
        mode: 'dual',
        resolveTarget: target === 'ts' ? fixedTarget.ts : () => detectTarget(target),
    };
    const out = tmp('laminar-phase6-restricted-out-');
    const artifact = buildArtifact(prepareProject(request), {
        destination: join(out, 'build'),
        cache: { mode: 'disabled' },
    });
    const result = runArtifact(artifact, {
        args: [],
        environment: { ...process.env },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return {
        status: result.status,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
    };
}

describe('the restricted platform reads and prints on every adapter', () => {
    const available: Record<Target, boolean> = {
        native: backendAvailable('native'),
        go: backendAvailable('go'),
        ts: true,
    };
    const data = tmp('laminar-phase6-restricted-data-');
    const present = join(data, 'present.txt');
    const missing = join(data, 'missing.txt');
    const binary = join(data, 'binary.bin');
    writeFileSync(present, 'readable héllo wörld ✓\n');
    writeFileSync(binary, Buffer.from([0xff, 0xfe, 0xfd]));
    const withPaths = (text: string) =>
        text
            .replaceAll('restricted-fixture.txt', present)
            .replaceAll('restricted-missing.txt', missing);

    for (const target of targets) {
        const run = available[target] ? it : it.skip;
        run(`${target}: the example application reads, handles NotFound and prints`, () => {
            const file = join(example, 'apps/read.lm');
            const result = runApp(file, target, withPaths(readFileSync(file, 'utf8')));
            expect([result.status, result.stdout]).toEqual([
                0,
                `readable héllo wörld ✓\n\nnot found: ${missing}\n`,
            ]);
        });
        run(
            `${target}: an uncaught NotFound is the driver's exit 66, content that is not UTF-8 is 69`,
            () => {
                const file = join(example, 'apps/read.lm');
                const app = (path: string) =>
                    `app { pf: platform "../platform" }\nimport pf.Console\nimport pf.Fs\nfn main() { Console.line(Fs.readFile(${JSON.stringify(
                        path,
                    )})) }\n`;
                expect(runApp(file, target, app(missing)).status).toBe(66);
                expect(runApp(file, target, app(binary)).status).toBe(69);
            },
        );
    }
});
