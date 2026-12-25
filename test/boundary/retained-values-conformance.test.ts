// Stage 4 of docs/plans/platform-retained-value-bindings.md: the production assembly of an ABI 3
// platform on `ts-node` and `ts-browser`. The generated program is a module of `createProgram`,
// authored host entry code constructs it and supplies the operations, and a non-UI example keeps a
// compound value across repeated entries. Everything runs on Node and the pinned TypeScript
// compiler (the same `tsc` the assembler invokes); no native toolchain is involved.
//
//   1. assembly      the emitted inventory and recipe, with no operations module and no static host import
//   2. build + run   the keeper example built by the production assembler: ts-node driver over a
//                    child process, ts-browser module in process; two instances, one imported module
//   3. type-only     the example's host sources import the generated contract as a type and are
//                    typechecked by the assembler; a wrong host fails the build
//   4. ABI 1 and 2   a static host module still produces the module exports and static import
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    buildArtifact,
    emitProject,
    prepareProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { tsTarget } from '@/src/backend/target.ts';
import { CompileError } from '@/src/frontend.ts';
import { resolvedAdapters } from '../platforms/resolved-manifest.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const example = join(repoRoot, 'examples/platforms/retained-values');
const ledger = join(example, 'apps/ledger/main.lm');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};

type Target = 'ts' | 'ts-browser';
const resolvers = {
    ts: () => tsTarget('retained-conformance'),
    'ts-browser': () => tsTarget('retained-conformance', { features: ['browser'] }),
} as const;

const request = (
    file: string,
    target: Target,
    extra: Partial<PlatformProjectRequest> = {},
): PlatformProjectRequest =>
    ({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target,
        typeErrors: 'strict',
        resolveTarget: resolvers[target],
        ...extra,
    }) as PlatformProjectRequest;

const text = (emitted: ReturnType<typeof emitProject>, path: string): string =>
    emitted.files.find((file) => file.path === path)?.text ??
    (() => {
        throw Error(`No emitted file ${path}`);
    })();

// ---------------------------------------------------------------------------------------------
// 1. Assembly
// ---------------------------------------------------------------------------------------------

describe('the keeper platform assembles for the reference interface', () => {
    for (const target of ['ts', 'ts-browser'] as const)
        describe(target, () => {
            const project = prepareProject(request(ledger, target));
            const emitted = emitProject(project, { optimize: true });
            const program = text(emitted, 'laminar_generated/program.ts');
            const bindings = text(emitted, 'laminar_generated/bindings.ts');

            it('selects ABI 3 and declares no operations module', () => {
                expect(emitted.abiVersion).toBe(3);
                expect(emitted.recipe.profile).toBe(target === 'ts' ? 'ts-node' : 'ts-browser');
                expect('operations' in emitted.recipe).toBe(false);
            });

            it('emits a factory, with no static import of any host module', () => {
                expect(program).toContain(
                    'export function createProgram(hostOperations: LmPublic.LmHostOperations): LmPublic.LmProgram',
                );
                expect(program).not.toMatch(/^import (?!type)[^\n]*host/m);
                expect(program).not.toContain('__laminar_host');
                // The generated contract is imported into the program as a type, never as a value.
                expect(program).toContain('import type * as LmPublic from "./bindings.js";');
            });

            it('exports no entry, no wrapper and no helper at module level', () => {
                expect(program).toMatch(/^export function createProgram\(/m);
                for (const name of [
                    'platformStart',
                    'platformStep',
                    'values',
                    'main',
                    'setHost',
                    'startProgram',
                ])
                    expect(program).not.toMatch(
                        new RegExp(`^export (?:function\\*?|const) ${name}\\b`, 'm'),
                    );
            });

            it('declares the program instance and the operations the host implements', () => {
                expect(bindings).toContain('export interface LmProgram extends LmProgramExports');
                expect(bindings).toContain('export interface LmHostOperations {');
                expect(bindings).toMatch(/hostNote\(a0: Reading\): number;/);
                expect(bindings).toMatch(/platformStep\(a0: State, a1: number\)/);
            });

            it('allocates the runtime, the entry guard and the hosted shims once, inside the factory', () => {
                const factory = program.slice(program.indexOf('export function createProgram'));
                expect(factory.match(/createRuntime\(/g)?.length).toBe(1);
                expect(factory).toContain('let entryActive: boolean = false;');
                // The hosted-call shim is a factory-level constant, not rebuilt at each use.
                expect(factory.match(/\(\(f: any\) =>/g)?.length ?? 0).toBeLessThanOrEqual(
                    factory.match(/const __lm_host_\d+/g)?.length ?? 0,
                );
                expect(
                    program.slice(0, program.indexOf('export function createProgram')),
                ).not.toContain('let entryActive');
            });

            it('keeps no handle table', () => {
                expect(program).not.toMatch(/FinalizationRegistry|WeakRef|handleTable|handles\b/);
            });
        });

    it('generates the same declarations for both profiles', () => {
        const node = emitProject(prepareProject(request(ledger, 'ts')), { optimize: true });
        const browser = emitProject(prepareProject(request(ledger, 'ts-browser')), {
            optimize: true,
        });
        expect(text(browser, 'laminar_generated/bindings.ts')).toBe(
            text(node, 'laminar_generated/bindings.ts'),
        );
    });
});

// ---------------------------------------------------------------------------------------------
// 2. Build and run
// ---------------------------------------------------------------------------------------------

type Run = {
    summaries: string[];
    acked: number[];
    kept: boolean[];
    texts: string[];
    tags: string[][];
};
const SUMMARIES = [
    'ledger: 3 over 1 entries',
    'ledger: 3 over 1 entries',
    'ledger: 7 over 2 entries',
    'ledger: 7 over 2 entries',
    'ledger: 12 over 3 entries',
];

describe('the built keeper platform', () => {
    it('runs two instances of one imported module on ts-node, each with its own operations', () => {
        const destination = join(tmp('retained-node-'), 'artifact');
        const artifact = buildArtifact(prepareProject(request(ledger, 'ts')), {
            destination,
            optimize: true,
        });
        const run = spawnSync('node', ['dist/host/ts/driver.js'], {
            cwd: artifact.root,
            encoding: 'utf8',
        });
        expect(run.status).toBe(0);
        const { a, b } = JSON.parse(run.stdout) as { a: Run; b: Run };
        // The same program, so the same summaries; the operations differ, so the answers do.
        expect(a.summaries).toEqual(SUMMARIES);
        expect(b.summaries).toEqual(SUMMARIES);
        expect(a.acked).toEqual([30, 0, 40, 0, 50]);
        expect(b.acked).toEqual([300, 0, 400, 0, 500]);
        // The host's callback was handed the program's own value and read its fields in place.
        expect(a.texts).toEqual(SUMMARIES);
        expect(a.tags[0]).toEqual(['seen', SUMMARIES[0]!]);
        expect(b.texts).toEqual(SUMMARIES);
        // An input of zero returns the state given: the kept value came back as the same object.
        expect(a.kept).toEqual([false, true, false, true, false]);
        expect(b.kept).toEqual(a.kept);
    });

    it('runs the same loop in process on ts-browser', async () => {
        const destination = join(tmp('retained-browser-'), 'artifact');
        const artifact = buildArtifact(prepareProject(request(ledger, 'ts-browser')), {
            destination,
            optimize: true,
        });
        const module = (await import(
            pathToFileURL(join(artifact.root, 'dist/host/ts-browser/index.js')).href
        )) as { run(scale: number, inputs: number[]): Run };
        const first = module.run(10, [3, 0, 4]);
        const second = module.run(100, [3, 0, 4]);
        expect(first.summaries).toEqual(SUMMARIES.slice(0, 3));
        expect(first.acked).toEqual([30, 0, 40]);
        expect(second.acked).toEqual([300, 0, 400]);
        expect(first.kept).toEqual([false, true, false]);
        // Entering again after the first instance's entries leaves both unaffected.
        expect(module.run(10, [3, 0, 4])).toEqual(first);
    });

    it('does not run any application entry when the program module is imported', async () => {
        const destination = join(tmp('retained-import-'), 'artifact');
        const artifact = buildArtifact(prepareProject(request(ledger, 'ts')), {
            destination,
            optimize: true,
        });
        const program = (await import(
            pathToFileURL(join(artifact.root, 'dist/laminar_generated/program.js')).href
        )) as Record<string, unknown>;
        expect(typeof program.createProgram).toBe('function');
        for (const name of [
            'platformStart',
            'platformStep',
            'values',
            'main',
            'startProgram',
            'setHost',
        ])
            expect(program[name]).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------------------------
// 3. Authored host code is typechecked against the generated contract
// ---------------------------------------------------------------------------------------------

describe('authored host entry code', () => {
    /** The example copied to a scratch directory, with one host file replaced. */
    function variant(host: string, file: string, source: string) {
        const root = tmp('retained-variant-');
        cpSync(example, root, { recursive: true });
        writeFileSync(join(root, 'platform/host', host, file), source);
        return join(root, 'apps/ledger/main.lm');
    }

    it('fails the build when an operation breaks the generated contract', () => {
        const app = variant(
            'ts',
            'host.ts',
            `import type { LmHostOperations } from '../../laminar_generated/bindings.js';
export type Seen = { texts: string[]; tags: string[][] };
export function createOperations(scale: number, seen: Seen): LmHostOperations {
    return { hostNote(reading) { return reading.items[0].text; } };
}
`,
        );
        const destination = join(tmp('retained-bad-'), 'artifact');
        let error: unknown;
        try {
            buildArtifact(prepareProject(request(app, 'ts')), { destination, optimize: true });
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(CompileError);
        expect(String((error as Error).message)).toMatch(/TypeScript build|error TS/);
    });

    it('imports the generated contract as a type only, and the program only in the entry', () => {
        for (const host of ['ts', 'ts-browser']) {
            const operations = readFileSync(
                join(example, 'platform/host', host, 'host.ts'),
                'utf8',
            );
            expect(operations).toMatch(/^import type \{ LmHostOperations \}/m);
            expect(operations).not.toMatch(/laminar_generated\/program/);
        }
        const driver = readFileSync(join(example, 'platform/host/ts/driver.ts'), 'utf8');
        expect(driver).toContain(
            "import { createProgram } from '../../laminar_generated/program.js'",
        );
    });

    it('defaults the operations module under ABI 1, and names it', () => {
        const root = tmp('retained-abi1-');
        cpSync(example, root, { recursive: true });
        const manifest = join(root, 'platform/platform.json');
        const config = JSON.parse(readFileSync(manifest, 'utf8'));
        for (const adapter of Object.values<any>(config.adapters)) adapter.abiVersion = 1;
        writeFileSync(manifest, JSON.stringify(config, null, 2));
        const prepared = prepareProject(request(join(root, 'apps/ledger/main.lm'), 'ts'));
        expect(prepared.spec.assembly?.declaration).toMatchObject({
            module: 'host/ts',
            operations: 'host.ts',
        });
    });

    it('needs no operations module under ABI 3', () => {
        for (const adapter of Object.values(
            resolvedAdapters(join(example, 'platform/platform.json')),
        )) {
            expect(adapter.abiVersion).toBe(3);
            expect(adapter.assembly).not.toHaveProperty('operations');
        }
    });
});

// ---------------------------------------------------------------------------------------------
// 4. ABI 1 and 2 are unchanged
// ---------------------------------------------------------------------------------------------

describe('ABI 1 and 2 products keep their module exports and static host import', () => {
    const walkthrough = join(repoRoot, 'examples/platforms/author-walkthrough');

    it('emits the static module for a ts-node platform with an operations module', () => {
        const app = join(walkthrough, 'apps/draws.lm');
        const emitted = emitProject(prepareProject(request(app, 'ts')), { optimize: true });
        const program = text(emitted, 'laminar_generated/program.ts');
        expect(emitted.abiVersion).toBe(1);
        expect(program).toMatch(/^import \* as __laminar_host from "[^"]*host\.js";/m);
        expect(program).toMatch(/^export function platformRun\(/m);
        expect(program).toMatch(/^export function setHost\(/m);
        expect(program).not.toContain('createProgram');
        expect(emitted.files.some((file) => file.path === 'laminar_generated/bindings.ts')).toBe(
            false,
        );
    });

    it('emits the factory for the tea-ui platform (ABI 3, no operations) on both profiles', () => {
        for (const target of ['ts-browser', 'ts'] as const) {
            const app = join(repoRoot, 'examples/platforms/tea-ui/apps/counter/main.lm');
            const emitted = emitProject(prepareProject(request(app, target)), { optimize: true });
            const program = text(emitted, 'laminar_generated/program.ts');
            expect(emitted.abiVersion).toBe(3);
            expect(program).toMatch(/^export function createProgram\(/m);
            expect(program).not.toMatch(/^export function platformStep\(/m);
            expect(program).not.toContain('__laminar_host');
            expect(
                emitted.files.some((file) => file.path === 'laminar_generated/bindings.ts'),
            ).toBe(true);
        }
    });
});
