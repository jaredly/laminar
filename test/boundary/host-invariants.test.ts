// The rules of `docs/host-invariants.md`, each followed by a hand-written host that works on the
// program's own values, and compared with the reference evaluator. A few hosts break a rule, to
// pin down what the program checks: a lens write and an owned match test no reference count, and
// AddressSanitizer turns off the pool that catches a drop outside an instance.
//
// The C host uses the published types, helpers and entries. Functions, which entries do not have yet,
// it calls directly, compiled with `program.c`. ABI 3 is not emitted for Go at all,
// so the Go host is put into `program.go`. Later phases move the rest to entries.
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { emitCReferenceSource } from '@/src/backends/c/boundary.ts';
import { emitBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { backendAvailable } from '../backend/backends.ts';
import { typedProgram } from '../backend/typed-program.ts';
import { cNativeTarget, goNativeTarget } from './helpers.ts';
import { C_HOST } from './host-invariants-c-host.ts';
import { APP, DEFINITIONS, PROBE, SCENARIOS } from './host-invariants-corpus.ts';
import { GO_MAIN, GO_PROBE } from './host-invariants-go-host.ts';

setDefaultTimeout(300_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PACKAGE = '/app/pf';

/** The directory of a new build of the corpus. */
function stage(profile: 'c-native' | 'go-native', optimize: boolean): string {
    const unit = (path: string, text: string) => ({ id: path, path, text });
    const prepared = preparePlatformProject({
        root: unit('/app/main.lm', `app { pf: platform "./pf" }\n${APP}`),
        contract: unit(
            `${PACKAGE}/platform.lm`,
            `platform "local:invariants"\nrequires {\n    main :: () => Int\n}\nexposes [Probe]\n`,
        ),
        config: unit(
            `${PACKAGE}/platform.json`,
            JSON.stringify({
                schemaVersion: 2,
                id: 'local:invariants',
                adapters: {
                    [profile]: {
                        abiVersion: profile === 'c-native' ? 3 : 2,
                        product: 'executable',
                        entryPolicy: 'repeatable',
                    },
                },
            }),
        ),
        host: new MemoryModuleHost({ [`${PACKAGE}/Probe.lm`]: PROBE }),
        modules: ['Probe'],
        // As an entry, `sameState` borrows its argument however the program is optimized.
        exports: [
            ...['keepAll', 'sameState'],
            ...(profile === 'c-native'
                ? [
                      ...['made', 'fresh', 'constant', 'prepend', 'rest'],
                      ...['step', 'bumpList', 'renew', 'stop', 'fault'],
                  ]
                : []),
        ],
        profile,
        target: profile === 'c-native' ? cNativeTarget : goNativeTarget,
        typeErrors: 'strict',
    });
    const boundary = prepared.validate();
    if (!boundary.ok) throw Error(JSON.stringify(boundary.diagnostics));
    const root = mkdtempSync(join(tmpdir(), 'host-invariants-'));
    roots.push(root);
    const write = (name: string, text: string) => {
        const path = join(root, name);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
    };
    const options = { optimization: { optimize } };
    if (profile === 'c-native') {
        const emitted = emitCReferenceSource(boundary.value, options);
        write('generated/bindings.h', emitted.header);
        write('generated/bindings_internal.h', emitted.internalHeader);
        write('generated/bindings.c', emitted.bindings);
        write('generated/program.c', emitted.program);
    } else
        for (const file of emitBoundary(boundary.value, defaultBoundaryTargets, options).files)
            write(file.path, file.text);
    return root;
}

function run(root: string, command: string, args: string[], env: NodeJS.ProcessEnv = {}) {
    return spawnSync(command, args, {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, ...env },
    });
}

function checked(root: string, command: string, args: string[], env?: NodeJS.ProcessEnv): string {
    const out = run(root, command, args, env);
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
}

const reference: Record<string, unknown> = {};
beforeAll(() => {
    for (const [name, block] of Object.entries(SCENARIOS))
        reference[name] = executeTypedProgram(typedProgram(DEFINITIONS + block));
});

it('the reference evaluator', () => {
    expect(reference).toEqual({
        holds: '3 12 s3 7, 3 12 s3 7',
        gives: '3 22 s3 7',
        writes: '3 12 s3 7, 110 18 s3 11',
        constants: '6 9',
        replaces: '21 66 s20 43',
        throws: '5 9 18 s3 11',
        instances: '1 6 s1 3, 2 9 s2 5',
        faults: '3 12 s3 7',
        ends: 's6',
        functions: '13 14 4 15 s4 9',
    });
});

for (const optimize of [false, true])
    describe.skipIf(!backendAvailable('native') || process.platform === 'win32')(
        `C hosts (optimized=${optimize})`,
        () => {
            let root: string;
            beforeAll(() => {
                root = stage('c-native', optimize);
                writeFileSync(join(root, 'generated/main.c'), C_HOST);
                // AddressSanitizer turns the pool off, so what depends on the pool runs apart.
                for (const [name, sanitizers] of [
                    ['address', 'address,undefined'],
                    ['pooled', 'undefined'],
                ] as const)
                    checked(root, 'clang', [
                        '-std=c11',
                        '-Wall',
                        '-Wextra',
                        '-Werror',
                        optimize ? '-O2' : '-O0',
                        `-fsanitize=${sanitizers}`,
                        '-fno-sanitize-recover=all',
                        'generated/main.c',
                        'generated/bindings.c',
                        '-pthread',
                        '-lm',
                        '-o',
                        name,
                    ]);
            });
            const host = (build: 'address' | 'pooled', scenario: string) =>
                run(root, join(root, build), [scenario], {
                    ASAN_OPTIONS: 'detect_stack_use_after_return=1',
                });

            for (const build of ['address', 'pooled'] as const)
                for (const scenario of Object.keys(SCENARIOS))
                    it(`${scenario} (${build})`, () => {
                        const out = host(build, scenario);
                        expect(out.stderr).toBe('');
                        expect(out.status).toBe(0);
                        expect(out.stdout).toBe(reference[scenario] as string);
                    });

            it('writes through a lens without testing the count', () => {
                for (const build of ['address', 'pooled'] as const) {
                    const out = host(build, 'lends_shared');
                    expect(out.status).toBe(0);
                    // The other holder had `3 12 s3 7`.
                    expect(out.stdout).toBe('8 15 s3 9');
                }
            });
            it('takes an owned argument apart without testing the count', () => {
                const out = host('address', 'gives_shared');
                expect(out.status).not.toBe(0);
                expect(out.stderr).toContain('heap-use-after-free');
            });
            it('drops outside an instance only by accident of the pool being off', () => {
                expect(host('address', 'drops_outside').stdout).toBe('dropped');
                const out = host('pooled', 'drops_outside');
                expect(out.status).not.toBe(0);
                expect(out.stdout).toBe('');
            });
        },
    );

for (const optimize of [false, true])
    it.skipIf(!backendAvailable('go'))(`Go hosts (optimized=${optimize})`, () => {
        const root = stage('go-native', optimize);
        const generated = join(root, 'laminar_generated/bindings');
        const program = readFileSync(join(generated, 'program.go'), 'utf8');
        const end = '\treturn &lmBoundaryProgram{';
        expect(program.split(end)).toHaveLength(2);
        writeFileSync(
            join(generated, 'program.go'),
            program.replace(end, () => GO_PROBE + end) +
                '\nvar HostInvariants func() map[string]string\n',
        );
        const [, hosted, outcome] = /type Host interface \{\n\t(\w+)\(a0 int64\) (\w+)\n\}/.exec(
            readFileSync(join(generated, 'bindings.go'), 'utf8'),
        )!;
        writeFileSync(join(root, 'go.mod'), 'module host\n\ngo 1.24\n');
        writeFileSync(
            join(root, 'main.go'),
            GO_MAIN.replaceAll('HOSTED', hosted!).replaceAll('OUTCOME', outcome!),
        );
        const out = checked(root, 'go', ['run', '.'], {
            GOWORK: 'off',
            GOFLAGS: '',
            GOPROXY: 'off',
            GOSUMDB: 'off',
            CGO_ENABLED: '0',
            GOTOOLCHAIN: 'local',
        });
        expect(JSON.parse(out)).toEqual({ ...reference, lends_shared: '8 15 s3 9' });
    });
