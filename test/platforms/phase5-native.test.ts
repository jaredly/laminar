// Stage 4 of docs/done/platforms-plan-phase5.md: the `imageDraw` platform and its native
// adapters. One application type drives command-line parsing, validation and drawing on C and
// Go. The platform's `Cli`/`Driver` walk the schema; application source names no parser.
//
// Foreign compilers are expensive (and `bun test` lowers the generated program in a slower
// interpreter tier), so each adapter/optimization pair is emitted and built once and then the
// executable is invoked repeatedly for every corpus case.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
    cpSync,
    existsSync,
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
    prepareProject,
    buildArtifact,
    emitProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { runArtifact } from '@/src/boundary/index.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { CompileError } from '@/src/frontend.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget } from '../boundary/helpers.ts';

setDefaultTimeout(600_000);

const examples = join(import.meta.dir, '../../examples/platforms');
const hasC = backendAvailable('native');
const hasGo = backendAvailable('go');

import {
    BACKGROUND,
    BLOCKS,
    FOREGROUND,
    MAIN,
    MODE,
    SETTINGS,
    cliInvalid,
    validCases,
} from './image-draw-corpus.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Workspace = {
    root: string;
    file: string;
    text: string;
    destination: (name: string) => string;
    request: (
        target: string,
        extra?: Partial<{
            typeErrors: 'strict' | 'defer';
            resolveTarget: () => ReturnType<typeof detectTarget>;
        }>,
    ) => PlatformProjectRequest;
};

/** A private copy of the example package and an application, under one temporary root. */
function workspace(
    options: {
        settings?: string;
        main?: string;
        mode?: string;
        manifest?: (json: any) => void;
    } = {},
): Workspace {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-image-draw-')));
    roots.push(root);
    cpSync(join(examples, 'image-draw'), join(root, 'pf'), { recursive: true });
    mkdirSync(join(root, 'app'));
    writeFileSync(join(root, 'app/Mode.lm'), options.mode ?? MODE);
    writeFileSync(join(root, 'app/Settings.lm'), options.settings ?? SETTINGS);
    const file = join(root, 'app/main.lm');
    writeFileSync(file, options.main ?? MAIN);
    if (options.manifest) {
        const path = join(root, 'pf/platform.json');
        const json = JSON.parse(readFileSync(path, 'utf8'));
        options.manifest(json);
        writeFileSync(path, JSON.stringify(json));
    }
    const text = readFileSync(file, 'utf8');
    return {
        root,
        file,
        text,
        destination: (name) => join(root, name),
        request: (target, extra = {}) => ({
            file,
            text,
            sourceId: file,
            target,
            typeErrors: extra.typeErrors ?? 'strict',
            resolveTarget: extra.resolveTarget ?? (() => detectTarget(target as 'native' | 'go')),
        }),
    };
}

let sharedWorkspace: Workspace | undefined;
const shared = () => (sharedWorkspace ??= workspace());

type Built = { artifact: ReturnType<typeof buildArtifact>; destination: string };
const builds = new Map<string, Built>();

/** Emit and build once per (adapter, optimization) pair. */
function sharedBuild(target: 'native' | 'go', optimize: boolean): Built {
    const key = `${target}:${optimize ? 'optimized' : 'ordinary'}`;
    const cached = builds.get(key);
    if (cached) return cached;
    const w = shared();
    const destination = w.destination(`build-${target}-${optimize ? 'o' : 'd'}`);
    const project = prepareProject(w.request(target));
    const artifact = buildArtifact(project, {
        destination,
        optimize,
        cache: { mode: 'disabled' },
    });
    const built = { artifact, destination };
    builds.set(key, built);
    return built;
}

type Run = { status: number | null; stderr: string; sha?: string };

function invoke(built: Built, label: string, args: readonly string[]): Run {
    const output = join(built.destination, `${label}.rgba`);
    rmSync(output, { force: true });
    const result = runArtifact(built.artifact, {
        args: [...args],
        environment: { ...process.env, LAMINAR_IMAGE_OUTPUT: output },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    const sha = existsSync(output)
        ? createHash('sha256').update(readFileSync(output)).digest('hex')
        : undefined;
    return { status: result.status, stderr: result.stderr ?? '', sha };
}

describe('image-draw package', () => {
    it('emits both entry wrappers and every hosted operation without a compiler', () => {
        const w = shared();
        const project = prepareProject(w.request('native', { resolveTarget: () => cNativeTarget }));
        expect(project.resolvedSchemas.map((schema) => schema.written)).toEqual(['Config']);
        const emitted = emitProject(project);
        const bindings = emitted.files.find((file) => file.path.endsWith('bindings.h'))!.text;
        expect(bindings).toMatch(/platform_run_args\(/);
        expect(bindings).toMatch(/platform_run_input\(/);
        expect(bindings).toContain('canvas_put_pixel');
        expect(bindings).toContain('driver_report');
    });

    it('keeps package modules outside the public contract private to the application', () => {
        const w = workspace({
            main: MAIN.replace('import pf.Rgb', 'import pf.Rgb\nimport pf.Cli'),
        });
        expect(() => prepareProject(w.request('native'))).toThrow(/Private platform module Cli/);
    });
});

describe.skipIf(!hasC || !hasGo)('native conformance', () => {
    // Each case asserts the same expected hash or code on both adapters at both optimization
    // levels, which is the cross-adapter agreement the phase gates.
    for (const [label, target] of [
        ['c-native', 'native'],
        ['go-native', 'go'],
    ] as const) {
        it(`${label} produces the agreed pixels and validation codes`, () => {
            const artifacts = [
                { label, built: sharedBuild(target, false) },
                { label: `${label}-O2`, built: sharedBuild(target, true) },
            ];
            if (target === 'go') {
                // The Go module exposes the same two wrappers through its generated bindings.
                // A built artifact stages the module's generated files, so locate them through
                // the recipe rather than guessing the staging prefix.
                const recipe = JSON.parse(
                    readFileSync(
                        join(artifacts[0]!.built.destination, 'build/recipe.json'),
                        'utf8',
                    ),
                ) as { generated: { path: string; role: string }[] };
                const goBindingsPath = recipe.generated.find(
                    (file) => file.role === 'binding' && file.path.endsWith('bindings.go'),
                )!.path;
                const goBindings = readFileSync(
                    join(artifacts[0]!.built.destination, goBindingsPath),
                    'utf8',
                );
                expect(goBindings).toContain('PlatformRunArgs');
                expect(goBindings).toContain('PlatformRunInput');
            }

            for (const entry of validCases) {
                const name = entry.name.replace(/\s/g, '-');
                for (const { label: adapter, built } of artifacts) {
                    const run = invoke(built, `${adapter}-${name}`, entry.args);
                    expect([adapter, run.status, run.stderr]).toEqual([adapter, 0, '']);
                    expect([adapter, run.sha]).toEqual([adapter, entry.pngHash]);
                }
            }

            for (const entry of cliInvalid()) {
                const name = entry.name.replace(/\s/g, '-');
                for (const { label: adapter, built } of artifacts) {
                    const run = invoke(built, `${adapter}-${name}`, entry.args!);
                    // No image is presented after a validation failure.
                    expect(run.sha).toBeUndefined();
                    expect([adapter, run.status, run.stderr]).toEqual([
                        adapter,
                        2,
                        `${entry.cli}\n`,
                    ]);
                }
            }
        });
    }
});

/** Run `prepareProject` and return the diagnostics, or `ok`. */
function preparationCode(w: Workspace, target: 'native' | 'go', typeErrors: 'strict' | 'defer') {
    try {
        prepareProject(w.request(target, { typeErrors }));
        return 'ok';
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.diagnostics.map((diagnostic) => diagnostic.code).join(',');
    }
}

describe('strict and deferred type errors', () => {
    it('fails a Config without a schema under both adapters', () => {
        const w = workspace({ settings: SETTINGS.replace('    derive schema\n', '') });
        for (const target of ['native', 'go'] as const)
            expect(preparationCode(w, target, 'strict')).not.toBe('ok');
    });

    it('fails an unsupported Config shape under both adapters even with deferral', () => {
        const w = workspace({
            settings: SETTINGS.replace(
                '    title: String = "image",',
                '    title: String = "image",\n    callback: () ={![]}> Int,',
            ),
        });
        for (const target of ['native', 'go'] as const)
            expect(preparationCode(w, target, 'defer')).toContain('platform/schema-invalid');
    });

    it('defers an unrelated error but rejects it under strict checking', () => {
        const w = workspace({
            main: MAIN.replace(
                'fn main(config, mut ~canvas) {',
                'fn unused() { 1 + "x" }\n\nfn main(config, mut ~canvas) {',
            ),
        });
        for (const target of ['native', 'go'] as const) {
            expect(preparationCode(w, target, 'defer')).toBe('ok');
            expect(preparationCode(w, target, 'strict')).toContain('type-mismatch');
        }
    });
});

describe.skipIf(!hasC || process.platform === 'win32')('sanitized cleanup', () => {
    it('releases the canvas on a caught bounds error and allocates nothing on rejection', () => {
        const built = sharedBuild('native', false);
        const executable = join(built.destination, 'sanitized');
        const compile = spawnSync(
            'clang',
            [
                '-std=c11',
                '-O1',
                '-Wall',
                '-Wextra',
                '-Werror',
                '-pedantic',
                ...(process.platform === 'darwin'
                    ? ['-Wno-nullability-extension', '-Wno-nullability-completeness']
                    : []),
                '-fsanitize=address,undefined',
                '-fno-sanitize-recover=all',
                '-fno-omit-frame-pointer',
                `-I${join(built.destination, 'host/c/laminar_generated')}`,
                join(built.destination, 'host/c/laminar_generated/program.c'),
                join(built.destination, 'host/c/laminar_generated/bindings.c'),
                join(built.destination, 'host/c/main.c'),
                '-o',
                executable,
                '-lm',
            ],
            { encoding: 'utf8' },
        );
        expect(compile.status).toBe(0);

        const run = (args: string[], output: string) =>
            spawnSync(executable, args, {
                encoding: 'utf8',
                env: { ...process.env, LAMINAR_IMAGE_OUTPUT: output },
            });

        // A caught `OutOfBounds` still presents and releases exactly once.
        const bounds = run([...BLOCKS, '--width', '200'], join(shared().root, 'bounds.rgba'));
        expect([bounds.status, bounds.stderr]).toEqual([0, '']);

        // A rejected configuration never allocates a canvas, so cleanup is still clean.
        const rejected = run([...BACKGROUND, ...FOREGROUND], join(shared().root, 'rejected.rgba'));
        expect([rejected.status, rejected.stderr]).toEqual([2, 'missing:mode\n']);
        expect(existsSync(join(shared().root, 'rejected.rgba'))).toBe(false);
    });
});
