// Stage 6 of docs/plans/platform-retained-value-bindings.md: the completion checks that are not about
// one stage. The measurements themselves are `bench/tea-ui-reference-compare.ts` (raw results in
// `bench/results/`), never a timing assertion.
//
//   1. schema-independent  reference passing needs no derived schema: the keeper platform's emitted
//                          product has no schema codec and no application type derives one
//   2. no registry         nothing retains values strongly on the host's behalf: no table, no
//                          finalization, no weak reference in the ABI 3 generator sources, the bindings or
//                          the generated program factory
//   3. harness             the comparison script builds both arms (the structural baseline extracted from
//                          git history and the working tree) and the arms agree
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    emitProject,
    prepareProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { tsTarget } from '@/src/backend/target.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const keeper = join(repoRoot, 'examples/platforms/retained-values');
const ledger = join(keeper, 'apps/ledger/main.lm');
const todo = join(repoRoot, 'examples/platforms/tea-ui/apps/todo/main.lm');

type Target = 'ts' | 'ts-browser';
const request = (file: string, target: Target): PlatformProjectRequest =>
    ({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target,
        typeErrors: 'strict',
        mode: 'dual',
        resolveTarget: () =>
            tsTarget('retained-closure', target === 'ts-browser' ? { features: ['browser'] } : {}),
    }) as PlatformProjectRequest;

const emit = (file: string, target: Target) =>
    emitProject(prepareProject(request(file, target)), { optimize: true });
const fileText = (emitted: ReturnType<typeof emit>, path: string): string =>
    emitted.files.find((file) => file.path === path)?.text ??
    (() => {
        throw Error(`No emitted file ${path}`);
    })();

const lmSources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
            ? lmSources(join(dir, entry.name))
            : entry.name.endsWith('.lm')
              ? [join(dir, entry.name)]
              : [],
    );

describe('reference passing is independent of derived schemas', () => {
    it('has no Laminar source in the keeper example that derives or mentions a schema', () => {
        const sources = lmSources(keeper);
        expect(sources.length).toBeGreaterThan(0);
        for (const source of sources)
            expect(readFileSync(source, 'utf8')).not.toMatch(
                /derives\s+schema|\.schema\(|Schema\./,
            );
    });

    for (const target of ['ts', 'ts-browser'] as const)
        it(`emits no schema codec for the keeper platform on ${target}, and still passes values`, () => {
            const emitted = emit(ledger, target);
            expect(emitted.abiVersion).toBe(3);
            expect(emitted.files.filter((file) => /schema/i.test(file.path))).toEqual([]);
            const program = fileText(emitted, 'laminar_generated/program.ts');
            const bindings = fileText(emitted, 'laminar_generated/bindings.ts');
            // Neither the factory nor the declarations mention a schema, an encoder or a decoder.
            expect(program).not.toMatch(/encodeInput|decodeInput|schemaTransport|Schema\b/);
            expect(bindings).not.toMatch(/encodeInput|decodeInput|schemaTransport|Schema\b/);
            // The compound value crosses by reference: a record declaration and the factory.
            expect(bindings).toContain('export interface LmProgram extends LmProgramExports');
            expect(program).toMatch(/^export function createProgram\(/m);
        });

    it('keeps schemas where an application asks for them (tea-ui derives them for save and load)', () => {
        const emitted = emit(todo, 'ts-browser');
        expect(emitted.files.some((file) => /schema\/model\.ts$/.test(file.path))).toBe(true);
        // ... and still crosses Model and Msg by reference: the bindings never import a codec.
        const bindings = fileText(emitted, 'laminar_generated/bindings.ts');
        expect(bindings).not.toMatch(/import [^\n]*schema/i);
    });
});

describe('no strong retention registry exists', () => {
    // The bindings module is declarations plus pure helpers: no table of any kind. (The generators use
    // ordinary compile-time maps; those are not host retention and are not scanned.)
    const forbidden =
        /FinalizationRegistry|WeakRef|WeakMap|WeakSet|handleTable|HandleTable|new Map\b|new Set\b|\bretain\(|\brelease\(/;

    it('has none in the ABI 3 generator and helper sources', () => {
        for (const file of [
            'src/backend/boundary-reference.ts',
            'src/backends/ts/reference.ts',
            'src/backends/ts/boundary-bindings.ts',
        ])
            expect(readFileSync(join(repoRoot, file), 'utf8')).not.toMatch(
                /FinalizationRegistry|WeakRef|handleTable|HandleTable/,
            );
    });

    for (const [name, file] of [
        ['keeper', ledger],
        ['tea-ui', todo],
    ] as const)
        for (const target of ['ts', 'ts-browser'] as const)
            it(`has none in the ${name} bindings or program factory on ${target}`, () => {
                const emitted = emit(file, target);
                const bindings = fileText(emitted, 'laminar_generated/bindings.ts');
                expect(bindings).not.toMatch(forbidden);
                const program = fileText(emitted, 'laminar_generated/program.ts');
                // The factory is the application's code plus the per-instance wiring; the runtime that
                // precedes it is shared language machinery (its own caches are not host retention).
                const factory = program.slice(program.indexOf('export function createProgram'));
                expect(factory).not.toMatch(/FinalizationRegistry|WeakRef|handleTable|HandleTable/);
                expect(factory).not.toMatch(/\bretain\b|\brelease\b/);
                expect(program).not.toMatch(/FinalizationRegistry|WeakRef/);
            });
});

describe('the comparison harness', () => {
    const baseline = spawnSync('git', ['cat-file', '-e', '1eee99e'], { cwd: repoRoot });
    const run = baseline.status === 0 ? it : it.skip;

    run(
        'builds the structural baseline and the reference arm, which agree, and runs the arms',
        () => {
            const scratch = mkdtempSync(join(tmpdir(), 'compare-smoke-'));
            try {
                const out = join(scratch, 'smoke.jsonl');
                const result = spawnSync(
                    process.execPath,
                    [
                        'bench/tea-ui-reference-compare.ts',
                        '--sizes',
                        '0,10',
                        '--samples',
                        '2',
                        '--warmup',
                        '1',
                        '--heap-frames',
                        '0',
                        '--out',
                        out,
                    ],
                    { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, TMPDIR: scratch } },
                );
                expect(result.stderr).toBe('');
                expect(result.status).toBe(0);
                const rows = readFileSync(out, 'utf8')
                    .trim()
                    .split('\n')
                    .map((line) => JSON.parse(line));
                const arms = new Set(rows.filter((row) => row.arm).map((row) => row.arm));
                expect([...arms].sort()).toEqual(['materialized', 'reference', 'structural']);
                const identity = rows.filter((row) => row.kind === 'identity');
                expect(identity).toHaveLength(2);
                for (const row of identity) {
                    // The reference arm passes by identity; the structural arm builds fresh values.
                    expect(row.reference).toEqual({
                        echoModelIsInput: true,
                        echoViewIsInput: true,
                        rejectedModelIsInput: true,
                    });
                    expect(row.structural.echoModelFreshObject).toBe(true);
                    expect(row.structural.rejectedModelIsInput).toBe(false);
                }
            } finally {
                rmSync(scratch, { recursive: true, force: true });
            }
        },
    );
});
