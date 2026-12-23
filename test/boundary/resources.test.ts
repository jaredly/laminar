// Stage 3 of docs/done/platforms-plan-phase5.md: a platform resource is created, borrowed,
// read and released through the same synchronous ABI on C, Go and TypeScript. The host sees a
// bare handle; the compiler keeps the opaque wrapper and the borrow discipline.
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { tsTarget } from '@/src/backend/target.ts';
import type { TargetConfig } from '@/src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget, goNativeTarget } from './helpers.ts';

const ROOT = '/app/main.lm';
const PACKAGE = '/app/pf';
const CONTRACT = `${PACKAGE}/platform.lm`;
const CONFIG = `${PACKAGE}/platform.json`;

const CANVAS = `type resource Canvas

impl Canvas {
    hosted create   :: (Int) => mut Canvas
    hosted read     :: (mut ~Canvas) => Int
    hosted release  :: (mut Canvas) => ()
}
`;

const APP = `import pf.Canvas

fn main() {
    let mut canvas = Canvas.create(7)
    let seen = Canvas.read(~canvas)
    Canvas.release(canvas)
    seen
}

fn platformRun() { main() }
`;

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    goCache = undefined;
});

const symbols = (profile: string) =>
    profile === 'go-native'
        ? {
              operations: {
                  'Canvas.create': 'Create',
                  'Canvas.read': 'Read',
                  'Canvas.release': 'Release',
              },
              exports: { platformRun: 'Run' },
          }
        : profile === 'ts-node'
          ? {
                operations: {
                    'Canvas.create': 'create',
                    'Canvas.read': 'read',
                    'Canvas.release': 'release',
                },
                exports: { platformRun: 'platformRun' },
            }
          : {
                operations: {
                    'Canvas.create': 'host_create',
                    'Canvas.read': 'host_read',
                    'Canvas.release': 'host_release',
                },
                exports: { platformRun: 'app_run' },
            };

function emit(profile: 'c-native' | 'go-native' | 'ts-node', target: TargetConfig) {
    const prepared = preparePlatformProject({
        root: { id: ROOT, path: ROOT, text: `app { pf: platform "./pf" }\n${APP}` },
        contract: {
            id: CONTRACT,
            path: CONTRACT,
            text: `platform "local:resources"\nrequires {\n    main :: () => Int\n}\nexposes [Canvas]\n`,
        },
        config: {
            id: CONFIG,
            path: CONFIG,
            text: JSON.stringify({
                schemaVersion: 1,
                id: 'local:resources',
                root: '.',
                adapters: [
                    {
                        id: `local:resources/${profile}`,
                        profile,
                        abiVersion: 2,
                        ...symbols(profile),
                        ...(profile === 'ts-node'
                            ? {
                                  assembly: {
                                      module: 'host/ts',
                                      entry: 'driver.ts',
                                      operations: 'host.ts',
                                  },
                              }
                            : {}),
                    },
                ],
            }),
        },
        host: new MemoryModuleHost({ [`${PACKAGE}/Canvas.lm`]: CANVAS }),
        modules: ['Canvas'],
        exports: ['platformRun'],
        profile,
        target,
        mode: 'dual',
        typeErrors: 'strict',
        ...(profile === 'ts-node'
            ? {
                  assembly: {
                      root: PACKAGE,
                      profile: 'ts-node',
                      declaration: {
                          module: 'host/ts',
                          entry: 'driver.ts',
                          operations: 'host.ts',
                      },
                  },
              }
            : {}),
    });
    const boundary = prepared.validate();
    if (!boundary.ok) throw Error(JSON.stringify(boundary.diagnostics));
    return emitBoundary(boundary.value, defaultBoundaryTargets);
}

function stage(emitted: EmittedBoundary): string {
    const root = mkdtempSync(join(tmpdir(), 'boundary-resources-'));
    roots.push(root);
    for (const file of emitted.files) {
        const path = join(root, file.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.bytes);
    }
    return root;
}

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) {
    const out = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout.trim();
}

const cFlags = [
    '-std=c11',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-pedantic',
    ...(process.platform === 'darwin'
        ? ['-Wno-nullability-extension', '-Wno-nullability-completeness']
        : []),
    '-fsanitize=address,undefined',
    '-fno-sanitize-recover=all',
];

let goCache: string | undefined;
const goEnv = () => ({
    ...process.env,
    GOCACHE: (goCache ??= mkdtempSync(join(tmpdir(), 'boundary-go-cache-'))),
    GOWORK: 'off',
    GOFLAGS: '',
    GOPROXY: 'off',
    GOSUMDB: 'off',
    CGO_ENABLED: '0',
    GOTOOLCHAIN: 'local',
});

const C_HOST = `#include "bindings.h"
#include <stdio.h>
typedef struct { uint64_t next; int reads, releases; } Host;
static lm_status host_create(void *ctx, int64_t n, lm_create_outcome *out) {
    Host *host = ctx; (void)n;
    out->status = LM_STATUS_OK;
    out->as.ok.value = host->next++;
    return LM_STATUS_OK;
}
static lm_status host_read(void *ctx, uint64_t handle, lm_read_outcome *out) {
    Host *host = ctx; host->reads++;
    out->status = LM_STATUS_OK;
    out->as.ok.value = (int64_t)(handle + 1);
    return LM_STATUS_OK;
}
static lm_status host_release(void *ctx, uint64_t handle, lm_release_outcome *out) {
    Host *host = ctx; (void)handle; host->releases++;
    out->status = LM_STATUS_OK;
    return LM_STATUS_OK;
}
int main(void) {
    lm_host callbacks = {0};
    Host host = {.next = 41};
    callbacks.context = &host;
    callbacks.host_create = host_create;
    callbacks.host_read = host_read;
    callbacks.host_release = host_release;
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&callbacks, &instance, &failure) != LM_STATUS_OK) return 10;
    lm_run_outcome out = {0};
    if (app_run(instance, &out) != LM_STATUS_OK) return 11;
    printf("%lld %d %d\\n", (long long)out.as.ok.value, host.reads, host.releases);
    if (out.owner.release) out.owner.release(out.owner.context);
    lm_destroy(instance);
    return 0;
}
`;

const GO_MOD = `module run\n\ngo 1.22\n`;

const GO_HOST = `package main

import (
    "fmt"

    "run/laminar_generated/bindings"
)

type Host struct {
    next     uint64
    reads    int
    releases int
}

func (h *Host) Create(n int64) bindings.LmCreateOutcome {
    value := h.next
    h.next++
    return bindings.LmCreateOutcome{Status: bindings.StatusOk, Value: value}
}
func (h *Host) Read(handle uint64) bindings.LmReadOutcome {
    h.reads++
    return bindings.LmReadOutcome{Status: bindings.StatusOk, Value: int64(handle + 1)}
}
func (h *Host) Release(handle uint64) bindings.LmReleaseOutcome {
    h.releases++
    return bindings.LmReleaseOutcome{Status: bindings.StatusOk}
}

func main() {
    host := &Host{next: 41}
    instance, failure := bindings.New(host)
    if failure != nil {
        panic(failure)
    }
    out := instance.Run()
    if out.Status != bindings.StatusOk {
        panic(out.Failure)
    }
    fmt.Println(out.Value, host.reads, host.releases)
}
`;

const TS_HOST = `export const stats = { reads: 0, releases: 0 };
let next = 41n;
export function create(n) {
    const value = next;
    next += 1n;
    return value;
}
export function read(handle) {
    stats.reads += 1;
    return Number(handle) + 1;
}
export function release(handle) {
    stats.releases += 1;
}
`;

describe('stage 3 resource ABI', () => {
    it('runs create/borrow/read/release on C under sanitizers', () => {
        if (!backendAvailable('native') || process.platform === 'win32') return;
        const root = stage(emit('c-native', cNativeTarget));
        writeFileSync(join(root, 'main.c'), C_HOST);
        run(
            'clang',
            [
                ...cFlags,
                '-O1',
                '-Igenerated',
                'main.c',
                'generated/program.c',
                'generated/bindings.c',
                '-lm',
                '-o',
                'app',
            ],
            root,
        );
        expect(run('./app', [], root)).toBe('42 1 1');
    });

    it('runs create/borrow/read/release on Go', () => {
        if (!backendAvailable('go') || process.platform === 'win32') return;
        const root = stage(emit('go-native', goNativeTarget));
        writeFileSync(join(root, 'go.mod'), GO_MOD);
        writeFileSync(join(root, 'main.go'), GO_HOST);
        expect(run('go', ['run', '.'], root, goEnv())).toBe('42 1 1');
    });

    it('runs create/borrow/read/release on TypeScript', () => {
        const root = stage(emit('ts-node', tsTarget('resources')));
        mkdirSync(join(root, 'host/ts'), { recursive: true });
        writeFileSync(join(root, 'host/ts/host.js'), TS_HOST);
        writeFileSync(
            join(root, 'driver.ts'),
            `import { platformRun } from './laminar_generated/program.ts';\nimport { stats } from './host/ts/host.js';\nconsole.log(platformRun(), stats.reads, stats.releases);\n`,
        );
        expect(run('bun', ['driver.ts'], root)).toBe('42 1 1');
    });
});
