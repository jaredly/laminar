// Generated files a platform host imports are mirrored into the platform package source tree
// on emit/build so IDE imports resolve. Only temporary copies are used; the checked-in examples
// are never written to.
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tsTarget, wasmTarget } from '@/src/backend/target.ts';
import type { EmittedBoundary } from '@/src/boundary/index.ts';
import {
    emitArtifact,
    emitProject,
    buildArtifact,
    contractCheckTarget,
    prepareProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { generatedSourceFiles, writeGeneratedSources } from '@/src/platform-generated.ts';
import { goNativeTarget } from '../boundary/helpers.ts';
import { createWorkspace } from './image-draw-corpus.ts';

// Full checks/lowerings of the image-draw schema application exceed Bun's 5 s default.
setDefaultTimeout(60_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const examples = join(import.meta.dir, '../../examples/platforms');
const noCache = { mode: 'disabled' as const };

const tempRoot = (): string => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-generated-in-source-')));
    roots.push(root);
    return root;
};

const TEST_APP = `app { pf: platform "../pf" }
import pf.Console

fn main() {
    Console.print("hello from generated-in-source")
}
`;

function testPlatformWorkspace(app = TEST_APP) {
    const root = tempRoot();
    cpSync(join(examples, 'test-platform'), join(root, 'pf'), {
        recursive: true,
        filter: (path) => !/(^|[\\/])laminar_generated($|[\\/])/.test(path),
    });
    mkdirSync(join(root, 'app'));
    const file = join(root, 'app/main.lm');
    writeFileSync(file, app);
    const text = readFileSync(file, 'utf8');
    return {
        root,
        pf: join(root, 'pf'),
        file,
        text,
        request: (target: string, extra: Partial<PlatformProjectRequest> = {}) =>
            ({
                file,
                text,
                sourceId: file,
                target,
                typeErrors: 'strict',
                ...extra,
            }) as PlatformProjectRequest,
        destination: (name: string) => join(root, name),
    };
}

function expectMirrored(packageRoot: string, emitted: EmittedBoundary) {
    const files = generatedSourceFiles(emitted);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
        const path = join(packageRoot, file.path);
        expect(existsSync(path)).toBe(true);
        expect(readFileSync(path).equals(Buffer.from(file.bytes))).toBe(true);
    }
}

describe('generated files in the platform source tree', () => {
    test('ts-node writes program.ts and program-bindings.json beside the host', () => {
        const w = testPlatformWorkspace();
        const project = prepareProject(w.request('ts', { resolveTarget: () => tsTarget('test') }));
        expect(project.profile).toBe('ts-node');
        expect(project.generatedSourceRoot).toBe(realpathSync(w.pf));
        const emitted = emitProject(project);
        const artifact = emitArtifact(project, {
            destination: w.destination('out'),
            cache: noCache,
        });
        expect(artifact.description.state).toBe('emitted');
        for (const path of [
            'host/ts/laminar_generated/program.ts',
            'host/ts/laminar_generated/program-bindings.json',
        ]) {
            const expected = emitted.files.find((file) => file.path === path)!;
            expect(readFileSync(join(w.pf, path)).equals(Buffer.from(expected.bytes))).toBe(true);
        }
        expectMirrored(w.pf, emitted);
    });

    test('ts-browser with a schema writes schema/config.ts and host-adapter.ts', () => {
        const w = createWorkspace();
        roots.push(w.root);
        const pf = realpathSync(join(w.root, 'pf'));
        const project = prepareProject({
            file: w.file,
            text: w.text,
            sourceId: w.file,
            target: 'ts-browser',
            typeErrors: 'strict',
            resolveTarget: () => tsTarget('test', { features: ['browser'] }),
        });
        expect(project.profile).toBe('ts-browser');
        expect(project.generatedSourceRoot).toBe(pf);
        const emitted = emitProject(project);
        const generated = emitted.files
            .filter((file) => file.path.startsWith('host/ts-browser/laminar_generated/'))
            .map((file) => file.path);
        expect(generated).toContain('host/ts-browser/laminar_generated/schema/config.ts');
        expect(generated).toContain('host/ts-browser/laminar_generated/host-adapter.ts');
        const artifact = emitArtifact(project, {
            destination: join(w.root, 'out'),
            cache: noCache,
        });
        expect(artifact.description.state).toBe('emitted');
        expectMirrored(pf, emitted);
    });

    test('go-native writes inside the authored module root', () => {
        const w = testPlatformWorkspace();
        const project = prepareProject(w.request('go', { resolveTarget: () => goNativeTarget }));
        expect(project.profile).toBe('go-native');
        const emitted = emitProject(project);
        expect(emitted.recipe.profile).toBe('go-native');
        const artifact = emitArtifact(project, {
            destination: w.destination('out'),
            cache: noCache,
        });
        expect(artifact.description.state).toBe('emitted');
        for (const name of ['bindings.go', 'program.go', 'bindings.json']) {
            const source = `laminar_generated/bindings/${name}`;
            const expected = emitted.files.find((file) => file.path === `host/host/go/${source}`)!;
            const written = join(w.pf, 'host/go', source);
            expect(existsSync(written)).toBe(true);
            expect(readFileSync(written).equals(Buffer.from(expected.bytes))).toBe(true);
        }
        expect(existsSync(join(w.pf, 'laminar_generated'))).toBe(false);
        expectMirrored(w.pf, emitted);
    });

    test('wasm-direct-node writes loader, declarations, wasm and bindings beside the host', () => {
        const w = testPlatformWorkspace();
        const project = prepareProject(w.request('wasm', { resolveTarget: () => wasmTarget() }));
        expect(project.profile).toBe('wasm-direct-node');
        const emitted = emitProject(project);
        const artifact = emitArtifact(project, {
            destination: w.destination('out'),
            cache: noCache,
        });
        expect(artifact.description.state).toBe('emitted');
        for (const path of [
            'host/wasm/laminar_generated/loader.mjs',
            'host/wasm/laminar_generated/loader.d.ts',
            'host/wasm/laminar_generated/program.wasm',
            'host/wasm/laminar_generated/program-bindings.json',
        ]) {
            const expected = emitted.files.find((file) => file.path === path)!;
            expect(readFileSync(join(w.pf, path)).equals(Buffer.from(expected.bytes))).toBe(true);
        }
        expectMirrored(w.pf, emitted);
    });

    test('C mirrors the public and internal headers beside the host sources', () => {
        const w = testPlatformWorkspace();
        const manifest = join(w.pf, 'platform.json');
        const config = JSON.parse(readFileSync(manifest, 'utf8'));
        config.adapters['c-native'].assembly = { sourceRoots: ['host/c'] };
        writeFileSync(manifest, JSON.stringify(config));

        const request = w.request('native', { resolveTarget: contractCheckTarget });
        const project = prepareProject(request);
        const artifact = emitArtifact(project, {
            destination: w.destination('out'),
            cache: noCache,
        });
        for (const name of ['bindings.h', 'bindings_internal.h']) {
            const path = `host/c/laminar_generated/${name}`;
            expect(readFileSync(join(w.pf, path))).toEqual(readFileSync(join(artifact.root, path)));
        }
        expect(artifact.files.some(({ path }) => path === 'host/c/main.c')).toBe(true);
        expect(prepareProject(request).files).toEqual(project.files);
    });

    test('building TS node and browser hosts leaves both mirrors available', () => {
        const root = tempRoot();
        cpSync(join(examples, 'retained-values'), root, {
            recursive: true,
            filter: (path) => !/(^|[\\/])laminar_generated($|[\\/])/.test(path),
        });
        const file = join(root, 'apps/ledger/main.lm');
        const build = (target: string) =>
            buildArtifact(
                prepareProject({
                    file,
                    text: readFileSync(file, 'utf8'),
                    sourceId: file,
                    target,
                    typeErrors: 'strict',
                    resolveTarget: contractCheckTarget,
                }),
                { destination: join(root, target), cache: noCache },
            );

        const nodeProgram = 'host/ts/laminar_generated/program.ts';
        const browserProgram = 'host/ts-browser/laminar_generated/program.ts';
        const nodeMirror = join(root, 'platform', nodeProgram);
        const browserMirror = join(root, 'platform', browserProgram);

        const node = build('ts');
        expect(existsSync(browserMirror)).toBe(false);
        const nodeBytes = readFileSync(nodeMirror);
        expect(nodeBytes).toEqual(readFileSync(join(node.root, nodeProgram)));
        const marker = new Date(1_000_000_000_000);
        utimesSync(nodeMirror, marker, marker);

        const browser = build('ts-browser');
        expect(readFileSync(browserMirror)).toEqual(
            readFileSync(join(browser.root, browserProgram)),
        );
        expect(readFileSync(nodeMirror)).toEqual(nodeBytes);
        expect(statSync(nodeMirror).mtimeMs).toBe(marker.getTime());
    });

    test('a dirty Go module: project files exclude the mirror and match a clean copy', () => {
        const w = testPlatformWorkspace();
        const clean = testPlatformWorkspace();
        const dirty = prepareProject(w.request('go', { resolveTarget: () => goNativeTarget }));
        const emitted = emitArtifact(dirty, {
            destination: w.destination('out'),
            cache: noCache,
        });
        expect(emitted.description.state).toBe('emitted');
        expect(existsSync(join(w.pf, 'host/go/laminar_generated/bindings/bindings.go'))).toBe(true);
        // Re-preparing the same workspace sees the mirror on disk, but it must not leak into
        // the assembly inputs: the file set is exactly the clean workspace's, bytes included.
        const dirtyAgain = prepareProject(w.request('go', { resolveTarget: () => goNativeTarget }));
        const pristine = prepareProject(
            clean.request('go', { resolveTarget: () => goNativeTarget }),
        );
        expect(dirtyAgain.files.map((file) => file.path)).toEqual(
            pristine.files.map((file) => file.path),
        );
        expect(dirtyAgain.files.map((file) => file.path)).toEqual(
            dirty.files.map((file) => file.path),
        );
        expect(
            dirtyAgain.files.some((file) => file.path.split('/').includes('laminar_generated')),
        ).toBe(false);
        // And building from the dirty tree still works.
        const rebuilt = emitArtifact(dirtyAgain, {
            destination: w.destination('out-again'),
            cache: noCache,
        });
        expect(rebuilt.description.state).toBe('emitted');
    });

    test('writeGeneratedSources: false writes no laminar_generated directory', () => {
        const w = testPlatformWorkspace();
        const project = prepareProject(
            w.request('ts', {
                resolveTarget: () => tsTarget('test'),
                writeGeneratedSources: false,
            }),
        );
        expect(project.generatedSourceRoot).toBeUndefined();
        emitArtifact(project, { destination: w.destination('out'), cache: noCache });
        expect(existsSync(join(w.pf, 'host/ts/laminar_generated'))).toBe(false);
    });

    test('the default platform emits without writing next to the application', () => {
        const root = tempRoot();
        const file = join(root, 'main.lm');
        const text = `app { host: platform "laminar:default" }\nfn main() {\n    ()\n}\n`;
        writeFileSync(file, text);
        const project = prepareProject({
            file,
            text,
            sourceId: file,
            target: 'ts',
            typeErrors: 'strict',
            resolveTarget: () => tsTarget('test'),
        });
        expect(project.generatedSourceRoot).toBeUndefined();
        const emitted = emitProject(project);
        expect(
            emitted.files.some((f) => f.path.startsWith('host/ts-node/laminar_generated/')),
        ).toBe(true);
        const artifact = emitArtifact(project, {
            destination: join(root, 'out'),
            cache: noCache,
        });
        expect(artifact.description.state).toBe('emitted');
        expect(existsSync(join(root, 'laminar_generated'))).toBe(false);
        expect(existsSync('/@laminar/default')).toBe(false);
    });

    test('repeated writes skip unchanged files', () => {
        const w = testPlatformWorkspace();
        const project = prepareProject(w.request('ts', { resolveTarget: () => tsTarget('test') }));
        emitArtifact(project, { destination: w.destination('one'), cache: noCache });
        const program = join(w.pf, 'host/ts/laminar_generated/program.ts');
        const fixed = new Date(1_000_000_000_000);
        utimesSync(program, fixed, fixed);
        const before = statSync(program).mtimeMs;
        emitArtifact(project, { destination: w.destination('two'), cache: noCache });
        expect(statSync(program).mtimeMs).toBe(before);
    });
});

describe('writeGeneratedSources', () => {
    test('rejects destinations outside the root and creates nothing for an empty list', () => {
        const root = tempRoot();
        expect(() =>
            writeGeneratedSources(root, [
                { path: '../escape.txt', bytes: new TextEncoder().encode('nope') },
            ]),
        ).toThrow(/outside/);
        const missing = join(root, 'never-created');
        writeGeneratedSources(missing, []);
        expect(existsSync(missing)).toBe(false);
        const empty = {
            files: [] as EmittedBoundary['files'],
            recipe: { module: 'host/ts', profile: 'ts-node' } as EmittedBoundary['recipe'],
        } as unknown as EmittedBoundary;
        expect(generatedSourceFiles(empty)).toEqual([]);
    });
});
