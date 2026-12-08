// Stage 4 of docs/plans/platforms-plan-phase5.md: the `imageDraw` platform and its native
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
} from '../../src/platform-project.ts';
import { runArtifact } from '../../src/boundary/index.ts';
import { detectTarget } from '../../src/backend/host.ts';
import { CompileError } from '../../src/frontend.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';

setDefaultTimeout(600_000);

const examples = join(import.meta.dir, '../../examples/platforms');
const hasC = backendAvailable('native');
const hasGo = backendAvailable('go');

const MODE = `type Mode := [
    /// Checkerboard tiles.
    Blocks
    /// Diagonal stripes.
    Stripes
]

impl Mode {
    derive schema
}
`;

const SETTINGS = `import ./Mode
import pf.Rgb

type Settings := {
    /// Canvas background.
    background: Rgb,
    /// Canvas foreground.
    foreground: Rgb,
    /// Optional accent used every eleventh pixel.
    accent: Option(Rgb),
    /// Pattern to draw.
    mode: Mode,
    /// Panel width in pixels.
    width: U8 = 16,
    /// Panel height in pixels.
    height: U8 = 12,
    /// Repeat factor mixed into the pattern.
    repeats: U8 = 1,
    /// Draw a one-pixel border.
    border: Bool = true,
    /// A free-form label that is not drawn.
    title: String = "image",
}

impl Settings {
    derive schema
}
`;

const MAIN = `app { pf: platform "../pf" }
import ./Settings as Config
import ./Mode
import pf.Canvas
import pf.Rgb

fn base(shade: Int, background: Rgb, foreground: Rgb): Rgb {
    if shade == 0 then background else foreground
}

fn shadeOf(x: Int, y: Int, mode: Mode, repeats: Int): Int {
    match mode {
        Mode.Blocks -> ((x / 2) + (y / 2) + repeats) % 2
        Mode.Stripes -> (x + y + repeats) % 4
    }
}

fn choose(
    shade: Int,
    x: Int,
    y: Int,
    width: Int,
    height: Int,
    border: Bool,
    background: Rgb,
    foreground: Rgb,
    accent: Option(Rgb),
): Rgb {
    if border && (x == 0 || y == 0 || x == width - 1 || y == height - 1) then {
        foreground
    } else {
        match accent {
            Option.Some(color) -> {
                if (x * 3 + y * 5) % 11 == 0 then color else base(shade, background, foreground)
            }
            Option.None -> base(shade, background, foreground)
        }
    }
}

fn row(
    x: Int,
    y: Int,
    width: Int,
    height: Int,
    mode: Mode,
    repeats: Int,
    border: Bool,
    background: Rgb,
    foreground: Rgb,
    accent: Option(Rgb),
    ~canvas: ~Canvas,
) {
    if x >= width then { () } else {
        let color = choose(
            shadeOf(x, y, mode, repeats),
            x,
            y,
            width,
            height,
            border,
            background,
            foreground,
            accent,
        )
        Canvas.putPixel(~canvas, x, y, color)
        row(
            x + 1,
            y,
            width,
            height,
            mode,
            repeats,
            border,
            background,
            foreground,
            accent,
            ~canvas,
        )
    }
}

fn rows(
    y: Int,
    width: Int,
    height: Int,
    mode: Mode,
    repeats: Int,
    border: Bool,
    background: Rgb,
    foreground: Rgb,
    accent: Option(Rgb),
    ~canvas: ~Canvas,
) {
    if y >= height then { () } else {
        row(
            0,
            y,
            width,
            height,
            mode,
            repeats,
            border,
            background,
            foreground,
            accent,
            ~canvas,
        )
        rows(
            y + 1,
            width,
            height,
            mode,
            repeats,
            border,
            background,
            foreground,
            accent,
            ~canvas,
        )
    }
}

fn main(config, ~canvas) {
    let Config.{background, foreground, accent, mode, width, height, repeats, border, title: _} = config
    try {
        rows(
            0,
            Int.fromInteger(width),
            Int.fromInteger(height),
            mode,
            Int.fromInteger(repeats),
            border,
            background,
            foreground,
            accent,
            ~canvas,
        )
    } catch {
        OutOfBounds(_) -> {
            try { Canvas.putPixel(~canvas, 0, 0, foreground) } catch { _ -> () }
        }
        DivisionByZero -> { () }
    }
}
`;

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
    options: { settings?: string; main?: string; mode?: string; manifest?: (json: any) => void } = {},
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
            mode: 'dual' as const,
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

const BACKGROUND = ['--background', '16,32,48,255'];
const FOREGROUND = ['--foreground', '200,180,160,255'];
const BLOCKS = [...BACKGROUND, ...FOREGROUND, '--mode', 'Blocks'];

// The hashes are SHA-256 of the deterministic PNG both hosts write to LAMINAR_IMAGE_OUTPUT
// (8-bit RGBA, filter-0 rows, stored deflate blocks), so C and Go must agree byte for byte.
const validCases: { name: string; args: string[]; hash: string }[] = [
    {
        name: 'defaults',
        args: BLOCKS,
        hash: '1fc05414aca42b178fe4c4229e806fa04fc2dc8a8c9b62c4257bd5f224eb7842',
    },
    {
        name: 'explicit defaults',
        args: [
            ...BLOCKS,
            '--width',
            '16',
            '--height',
            '12',
            '--repeats',
            '1',
            '--border',
            'true',
            '--title',
            'image',
        ],
        hash: '1fc05414aca42b178fe4c4229e806fa04fc2dc8a8c9b62c4257bd5f224eb7842',
    },
    {
        name: 'stripes',
        args: [
            ...BACKGROUND,
            ...FOREGROUND,
            '--mode',
            'Stripes',
            '--width',
            '20',
            '--height',
            '10',
        ],
        hash: 'caa3e047cb6b8ad491f9c1925cb354e723510342e36d63df8ef79c4f59e0cfb6',
    },
    {
        name: 'option accent',
        args: [...BLOCKS, '--accent', '250,10,20,255'],
        hash: '0f4f576e433514c2d4effdc9578c0db32f66fdccc0ddec314fa9cb3b72a6c61c',
    },
    {
        name: 'out of bounds handled',
        args: [...BLOCKS, '--width', '200'],
        hash: '331fe25626cd99df11d05b53d2a87fcc444908dfde68bca031994d7c9ba38702',
    },
];

const invalidCases: { name: string; args: string[]; code: string }[] = [
    { name: 'missing required', args: [...BACKGROUND, ...FOREGROUND], code: 'missing:mode' },
    { name: 'unknown field', args: [...BLOCKS, '--bogus', '1'], code: 'unknown:bogus' },
    {
        name: 'out of range',
        args: [...BLOCKS, '--width', '300'],
        code: 'integer-range:width',
    },
    {
        name: 'negative unsigned',
        args: [...BLOCKS, '--width', '-1'],
        code: 'canonical-integer:width',
    },
    {
        name: 'enum case',
        args: [...BACKGROUND, ...FOREGROUND, '--mode', 'Wide'],
        code: 'enum-case:mode',
    },
    {
        name: 'duplicate flag',
        args: [...BACKGROUND, ...BACKGROUND, ...FOREGROUND, '--mode', 'Blocks'],
        code: 'duplicate:background',
    },
    { name: 'bool token', args: [...BLOCKS, '--border', 'yes'], code: 'bool-token:border' },
    {
        name: 'record arity',
        args: ['--background', '1,2,3', ...FOREGROUND, '--mode', 'Blocks'],
        code: 'record-arity:background',
    },
    {
        name: 'canonical integer',
        args: [...BLOCKS, '--width', '01'],
        code: 'canonical-integer:width',
    },
    { name: 'missing flag value', args: [...BLOCKS, '--width'], code: 'missing-value:width' },
    {
        name: 'bad record channel',
        args: ['--background', '1,2,300,255', ...FOREGROUND, '--mode', 'Blocks'],
        code: 'integer-range:background.b',
    },
];

describe('image-draw package', () => {
    it('emits both entry wrappers and every hosted operation without a compiler', () => {
        const w = shared();
        const project = prepareProject(
            w.request('native', { resolveTarget: () => cNativeTarget }),
        );
        expect(project.resolvedSchemas.map((schema) => schema.written)).toEqual(['Config']);
        const emitted = emitProject(project);
        const bindings = emitted.files.find((file) => file.path.endsWith('bindings.h'))!.text;
        expect(bindings).toMatch(/app_run_args\(/);
        expect(bindings).toMatch(/app_run_input\(/);
        expect(bindings).toContain('host_put_pixel');
        expect(bindings).toContain('host_report');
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
                    readFileSync(join(artifacts[0]!.built.destination, 'build/recipe.json'), 'utf8'),
                ) as { generated: { path: string; role: string }[] };
                const goBindingsPath = recipe.generated.find(
                    (file) => file.role === 'binding' && file.path.endsWith('bindings.go'),
                )!.path;
                const goBindings = readFileSync(
                    join(artifacts[0]!.built.destination, goBindingsPath),
                    'utf8',
                );
                expect(goBindings).toContain('RunArgs');
                expect(goBindings).toContain('RunInput');
            }

            for (const entry of validCases) {
                const name = entry.name.replace(/\s/g, '-');
                for (const { label: adapter, built } of artifacts) {
                    const run = invoke(built, `${adapter}-${name}`, entry.args);
                    expect([adapter, run.status, run.stderr]).toEqual([adapter, 0, '']);
                    expect([adapter, run.sha]).toEqual([adapter, entry.hash]);
                }
            }

            for (const entry of invalidCases) {
                const name = entry.name.replace(/\s/g, '-');
                for (const { label: adapter, built } of artifacts) {
                    const run = invoke(built, `${adapter}-${name}`, entry.args);
                    // No image is presented after a validation failure.
                    expect(run.sha).toBeUndefined();
                    expect([adapter, run.status, run.stderr]).toEqual([
                        adapter,
                        2,
                        `${entry.code}\n`,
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
                'fn main(config, ~canvas) {',
                'fn unused() { 1 + "x" }\n\nfn main(config, ~canvas) {',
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
                `-I${join(built.destination, 'generated')}`,
                join(built.destination, 'generated/program.c'),
                join(built.destination, 'generated/bindings.c'),
                join(built.destination, 'host/host/c/main.c'),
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
