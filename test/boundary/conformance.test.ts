import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture, type BuildBoundaryFixtureInput } from './fixture.ts';
import { backendAvailable } from '../backend/backends.ts';
import { wasmTarget } from '@/src/backend/target.ts';
import { boundaryEffectAliases, cNativeTarget, goNativeTarget } from './helpers.ts';
const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    goCache = undefined;
});
function stage(emitted: EmittedBoundary) {
    const root = mkdtempSync(join(tmpdir(), 'boundary-conformance-'));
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
    return out.stdout;
}
function emit(input: BuildBoundaryFixtureInput, optimize: boolean) {
    const fixture = buildBoundaryFixture({ effectAliases: boundaryEffectAliases, ...input });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((op, n) => ({
                operation: op.id,
                symbol:
                    input.profile === 'c-native' || input.profile === 'wasm-direct-node'
                        ? `host_${n}`
                        : `Op${n}`,
            })),
            exports: fixture.exports.map((exp) => ({
                definition: exp.definition,
                symbol:
                    input.profile === 'c-native'
                        ? 'app_run'
                        : input.profile === 'wasm-direct-node'
                          ? 'run'
                          : 'Run',
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}
let goCache: string | undefined;
const goEnv = () => ({
    ...process.env,
    GOCACHE: (goCache ??= (() => {
        const p = mkdtempSync(join(tmpdir(), 'boundary-go-cache-'));
        roots.push(p);
        return p;
    })()),
    GOWORK: 'off',
    GOFLAGS: '',
    GOPROXY: 'off',
    GOSUMDB: 'off',
    CGO_ENABLED: '0',
    GOTOOLCHAIN: 'local',
});
const cFlags = [
    '-std=c11',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-pedantic',
    ...(process.platform === 'darwin'
        ? [
              '-Wno-nullability-extension',
              '-Wno-nullability-completeness',
              '-Wno-expansion-to-defined',
          ]
        : []),
    '-fsanitize=address,undefined',
    '-fno-sanitize-recover=all',
];

describe('stage 4 lifecycle and deferred-error conformance', () => {
    it('isolates C threaded and nested distinct instances and rejects concurrent same-instance entry', () => {
        if (!backendAvailable('native') || process.platform === 'win32') return;
        const source = `type Host := {}
impl Host {
    begin :: () ={!Stdout}> ()
    fn begin() { () }
    value :: () => Int
    fn value() { 0 }
}
run :: () => Int
fn run() { Host.begin()\n let operation = Host.value\n operation() }
`;
        const emitted = emit(
            {
                root: '/main.lm',
                modules: { '/main.lm': 'import Host\n()', '/Host.lm': source },
                profile: 'c-native',
                target: cNativeTarget,
                operations: [
                    { module: '/Host.lm', name: 'Host.begin', ownerId: 'fixture' },
                    { module: '/Host.lm', name: 'Host.value', ownerId: 'fixture' },
                ],
                exports: [{ name: 'run' }],
            },
            true,
        );
        const root = stage(emitted);
        writeFileSync(
            join(root, 'main.c'),
            `#include "bindings.h"
#include <assert.h>
#include <pthread.h>
#include <stdio.h>
typedef struct { pthread_mutex_t mutex; pthread_cond_t condition; int entered, release; } Gate;
typedef struct { lm_instance *instance, *nested; Gate *gate; int64_t id; } Context;
static lm_status begin(void *raw, lm_0_outcome *out) {
 Context *context=raw;
 if(context->nested) {lm_run_outcome nested={0};assert(app_run(context->nested,&nested)==LM_STATUS_OK);assert(nested.as.ok.value==99);nested.owner.release(nested.owner.context);}
 if(context->gate){Gate *gate=context->gate;pthread_mutex_lock(&gate->mutex);gate->entered++;pthread_cond_broadcast(&gate->condition);while(!gate->release)pthread_cond_wait(&gate->condition,&gate->mutex);pthread_mutex_unlock(&gate->mutex);}
 *out=(lm_0_outcome){0};return LM_STATUS_OK;
}
static lm_status value(void *raw,lm_1_outcome *out){*out=(lm_1_outcome){0};out->as.ok.value=((Context *)raw)->id;return LM_STATUS_OK;}
static void create(Context *context){lm_host host={0};host.context=context;host.host_0=begin;host.host_1=value;lm_failure failure={0};assert(lm_create(&host,&context->instance,&failure)==LM_STATUS_OK);}
static void *execute(void *raw){Context *context=raw;lm_run_outcome out={0};assert(app_run(context->instance,&out)==LM_STATUS_OK);assert(out.as.ok.value==context->id);out.owner.release(out.owner.context);return NULL;}
static void wait_entered(Gate *gate,int count){pthread_mutex_lock(&gate->mutex);while(gate->entered<count)pthread_cond_wait(&gate->condition,&gate->mutex);pthread_mutex_unlock(&gate->mutex);}
int main(void){
 for(int n=0;n<30;n++){
  Gate gate={PTHREAD_MUTEX_INITIALIZER,PTHREAD_COND_INITIALIZER,0,0};Context a={NULL,NULL,&gate,11},b={NULL,NULL,&gate,22};create(&a);create(&b);
  pthread_t first,second;assert(pthread_create(&first,NULL,execute,&a)==0);wait_entered(&gate,1);
  lm_run_outcome denied={0};assert(app_run(a.instance,&denied)==LM_STATUS_LIFECYCLE_ERROR);assert(lm_destroy(a.instance)==LM_STATUS_LIFECYCLE_ERROR);
  assert(pthread_create(&second,NULL,execute,&b)==0);wait_entered(&gate,2);
  pthread_mutex_lock(&gate.mutex);gate.release=1;pthread_cond_broadcast(&gate.condition);pthread_mutex_unlock(&gate.mutex);
  pthread_join(first,NULL);pthread_join(second,NULL);assert(lm_destroy(a.instance)==LM_STATUS_OK);assert(lm_destroy(b.instance)==LM_STATUS_OK);pthread_mutex_destroy(&gate.mutex);pthread_cond_destroy(&gate.condition);
 }
 Context inner={NULL,NULL,NULL,99};create(&inner);Context outer={NULL,inner.instance,NULL,42};create(&outer);execute(&outer);assert(lm_destroy(outer.instance)==LM_STATUS_OK);assert(lm_destroy(inner.instance)==LM_STATUS_OK);puts("OK");return 0;
}
`,
        );
        run(
            'clang',
            [
                ...cFlags,
                '-O2',
                '-pthread',
                '-Igenerated',
                'generated/program.c',
                'generated/bindings.c',
                'main.c',
                '-lm',
                '-o',
                join(root, 'program'),
            ],
            root,
        );
        expect(run(join(root, 'program'), [], root)).toBe('OK\n');
    }, 120000);

    it('keeps Go dispatch instance scoped across concurrent and nested distinct instances, including first-class hosts', () => {
        if (!backendAvailable('go')) return;
        const source = `type Host := {}
impl Host {
    begin :: () ={!Stdout}> ()
    fn begin() { () }
    value :: () => Int
    fn value() { 0 }
}
run :: () => Int
fn run() { Host.begin()\n let operation = Host.value\n operation() }
()`;
        const emitted = emit(
            {
                root: '/main.lm',
                modules: { '/main.lm': 'import Host\n()', '/Host.lm': source.trim().slice(0, -2) },
                profile: 'go-native',
                target: goNativeTarget,
                operations: [
                    { module: '/Host.lm', name: 'Host.begin', ownerId: 'fixture' },
                    { module: '/Host.lm', name: 'Host.value', ownerId: 'fixture' },
                ],
                exports: [{ name: 'run' }],
            },
            true,
        );
        const root = stage(emitted);
        writeFileSync(join(root, 'go.mod'), 'module host\n\ngo 1.24\n');
        writeFileSync(
            join(root, 'main.go'),
            `package main
import("fmt";"sync";"host/laminar_generated/bindings")
type host struct { id int64; entered chan struct{}; release chan struct{}; nested *bindings.Instance }
func(h *host) Op0() bindings.LmOp0Outcome {
 if h.nested != nil { out:=h.nested.Run(); if out.Status!=bindings.StatusOk || out.Value!=99 {panic("nested dispatch")} }
 if h.entered != nil {h.entered<-struct{}{}; <-h.release}
 return bindings.LmOp0Outcome{Status:bindings.StatusOk}
}
func(h *host) Op1() bindings.LmOp1Outcome {return bindings.LmOp1Outcome{Status:bindings.StatusOk,Value:h.id}}
func newHost(h *host)*bindings.Instance {i,f:=bindings.New(h);if f!=nil{panic(f)}; return i}
func main(){
 for iteration:=0;iteration<30;iteration++ {
  entered:=make(chan struct{},2); release:=make(chan struct{}); var wg sync.WaitGroup
  a:=newHost(&host{id:11,entered:entered,release:release}); b:=newHost(&host{id:22,entered:entered,release:release})
  for _,pair:=range []struct{i *bindings.Instance; id int64}{{a,11},{b,22}} {wg.Add(1); go func(i *bindings.Instance,id int64){defer wg.Done(); out:=i.Run();if out.Status!=bindings.StatusOk||out.Value!=id{panic("concurrent host misrouted")}}(pair.i,pair.id)}
  <-entered; <-entered;close(release);wg.Wait();a.Destroy();b.Destroy()
 }
 inner:=newHost(&host{id:99}); outer:=newHost(&host{id:42,nested:inner});out:=outer.Run();if out.Status!=bindings.StatusOk||out.Value!=42{panic("outer dispatch lost")};outer.Destroy();inner.Destroy()
 fmt.Println("OK")
}`,
        );
        run('go', ['build', '-o', join(root, 'program'), '.'], root, goEnv());
        expect(run(join(root, 'program'), [], root, goEnv())).toBe('OK\n');
        // Optional race instrumentation uses cgo internally; generated glue itself remains Go-only.
        if (backendAvailable('native')) {
            run('go', ['build', '-race', '-o', join(root, 'race-program'), '.'], root, {
                ...goEnv(),
                CGO_ENABLED: '1',
            });
            expect(run(join(root, 'race-program'), [], root)).toBe('OK\n');
        }
    }, 120000);

    // Direct Wasm (`wasm-direct-node`) takes part only in this deferred-failure check: it needs
    // no toolchain (Node runs the loader). The two lifecycle tests above are native-lifetime
    // concerns (C threads, Go dispatch); `list-conformance.test.ts` and
    // `recursive-conformance.test.ts` omit it until stage 3 (`List` and recursive nominals).
    for (const profile of ['c-native', 'go-native', 'wasm-direct-node'] as const)
        for (const mode of ['pure', 'dual'] as const)
            for (const optimize of [false, true])
                it(`${profile} ${mode} optimized=${optimize}: traps deferred failures and rejects strict checking`, async () => {
                    if (
                        profile !== 'wasm-direct-node' &&
                        !backendAvailable(profile === 'c-native' ? 'native' : 'go')
                    )
                        return;
                    const input: BuildBoundaryFixtureInput = {
                        root: '/main.lm',
                        modules: { '/main.lm': `run :: () => Int\nfn run() { "wrong" }\n()` },
                        operations: [],
                        exports: [{ name: 'run' }],
                        profile,
                        target:
                            profile === 'c-native'
                                ? cNativeTarget
                                : profile === 'go-native'
                                  ? goNativeTarget
                                  : wasmTarget(),
                        mode,
                        typeErrors: 'defer',
                        languagePolicy: { typeErrors: 'defer' },
                    };
                    expect(() =>
                        buildBoundaryFixture({
                            ...input,
                            typeErrors: 'strict',
                            languagePolicy: { typeErrors: 'strict' },
                        }),
                    ).toThrow();
                    const root = stage(emit(input, optimize));
                    if (profile === 'wasm-direct-node') {
                        const { createProgram } = await import(
                            join(root, 'laminar_generated/loader.mjs')
                        );
                        const wasm = readFileSync(join(root, 'laminar_generated/program.wasm'));
                        for (let n = 0; n < 20; n++) {
                            const program = createProgram(wasm, {});
                            let failure: any;
                            try {
                                program.run();
                            } catch (error) {
                                failure = error;
                            }
                            // The deferred failure is a guest trap: a fatal outcome, not a value.
                            expect(failure?.status).toBe('fatal');
                            expect(String(failure?.message)).toContain('type-mismatch');
                        }
                        return;
                    }
                    if (profile === 'c-native') {
                        writeFileSync(
                            join(root, 'main.c'),
                            `#include "bindings.h"\n#include <assert.h>\n#include <string.h>\nint main(void){for(int n=0;n<100;n++){lm_host host={0};lm_instance *i=NULL;lm_failure failure={0};assert(lm_create(&host,&i,&failure)==LM_STATUS_OK);lm_run_outcome out={0};assert(app_run(i,&out)==LM_STATUS_FATAL);assert(strcmp(out.as.failure.code,"deferred-type-error")==0);assert(lm_destroy(i)==LM_STATUS_OK);if(out.owner.release)out.owner.release(out.owner.context);}return 0;}\n`,
                        );
                        run(
                            'clang',
                            [
                                ...cFlags,
                                optimize ? '-O2' : '-O0',
                                '-Igenerated',
                                'generated/program.c',
                                'generated/bindings.c',
                                'main.c',
                                '-lm',
                                '-o',
                                join(root, 'program'),
                            ],
                            root,
                        );
                    } else {
                        writeFileSync(join(root, 'go.mod'), 'module host\n\ngo 1.24\n');
                        writeFileSync(
                            join(root, 'main.go'),
                            `package main\nimport "host/laminar_generated/bindings"\ntype host struct{}\nfunc main(){for n:=0;n<100;n++{i,f:=bindings.New(&host{});if f!=nil{panic(f)};out:=i.Run();if out.Status!=bindings.StatusFatal||out.Failure.Code!="deferred-type-error"{panic("deferred failure lost")};if i.Destroy()!=nil{panic("destroy")}}}\n`,
                        );
                        run('go', ['build', '-o', join(root, 'program'), '.'], root, goEnv());
                    }
                    run(join(root, 'program'), [], root);
                }, 120000);
});
