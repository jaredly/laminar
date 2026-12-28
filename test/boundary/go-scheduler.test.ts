// Tasks of a program of ABI 3 on Go, which call the host at the same time (`"scheduler": true`).
//
//   1. a host       under the race detector if there is a C compiler, plain and optimized
//   2. hot reload   a version that replaces another while a task waits in the host
//   3. the bindings what a scheduler changes, and that nothing changes without one
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { HotSlots, HotVersion } from '@/src/backend/hot.ts';
import { goHotTarget } from '@/src/hot/compiled/go.ts';
import { backendAvailable } from '../backend/backends.ts';
import { startHotProgram } from '../backend/hot-program.ts';
import { APP, EXPORTS, GO_HOST, PROBE, SERVICES } from './go-scheduler-host.ts';
import {
    BINDINGS,
    build,
    emit,
    emitted,
    PROGRAM,
    removeStages,
    run,
    stage,
    type Program,
} from './go-reference.ts';

setDefaultTimeout(300_000);
afterAll(removeStages);

const go = backendAvailable('go');
/** Without a C compiler Go has no race detector. */
const race =
    go && spawnSync('go', ['env', 'CGO_ENABLED'], { encoding: 'utf8' }).stdout.trim() === '1';
const CORPUS: Program = {
    app: APP,
    exports: EXPORTS,
    module: ['Probe', PROBE],
    adapter: { scheduler: true, runtimeServices: SERVICES },
};

for (const optimize of [false, true])
    describe.skipIf(!go)(`a Go host of tasks (optimized=${optimize}, race=${race})`, () => {
        let root: string;
        beforeAll(() => {
            const files = emitted(CORPUS, { optimization: { optimize } });
            root = build(files, GO_HOST, { race, endless: true });
        });
        const refused = (why: string) =>
            `3 lifecycle: function cannot be called now: ${why}|3 lifecycle: entry is not available: ${why}|`;
        const printed: Record<string, string> = {
            busy: 'true true true 220',
            faults: [
                '2 host-fault: no luck',
                '3 lifecycle: entry is not available: no luck',
                '2 host-fault: no luck',
                '2 host-fault: a host operation was interrupted, but its task is not cancelled',
                '2 panic: host or runtime panic',
                '',
            ].join('|'),
            cancels: 'close 5 <nil>|cancelled|7 context canceled 0',
            detached: `51225|${refused('the instance was destroyed')}`,
            breaks: `51225|${refused('no luck')}`,
            destroys: `51225|${refused('the instance was destroyed')}`,
        };
        for (const [scenario, expected] of Object.entries(printed))
            it(scenario, () => {
                const out = run(root, join(root, 'host'), [scenario]);
                expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, expected]);
            });
    });

// A module is loaded with the C library.
it.skipIf(!race || process.platform === 'win32')('goes on in a new version', async () => {
    const slots = new HotSlots();
    const [first, next] = [CORPUS, { ...CORPUS, app: APP.replace('10 * a', '100 * a') }].map(
        (program, n) => emit(program, { hot: new HotVersion(slots, n > 0) }),
    );
    expect(next!.abiFingerprint).toBe(first!.abiFingerprint);
    const root = stage({
        ...Object.fromEntries(first!.files.map((file) => [file.path, file.text!])),
        'go.mod': 'module host\n\ngo 1.24\n',
        'main.go': GO_HOST.replace('os.Args[1]', '"hot"'),
    });
    const target = goHotTarget();
    const host = target.buildHost(first!, root);
    const module = target.buildModule(next!, { host: root, directory: 'hot/v1' });
    const { say, waits, load, reply, end, exited } = startHotProgram(host);
    expect(await reply()).toBe('ready 1');
    await waits();
    expect(await say('busy')).toBe('true 60');
    expect(await say('next')).toBe('1001');
    expect(await load(1, module)).toBe('loaded 1');
    expect(await say('busy')).toBe('true 420');
    expect(await say('next')).toBe('1001');
    expect(await say('cancels')).toBe('close 5 <nil>|cancelled|7 context canceled');
    expect(await say('faults')).toBe('no luck context canceled 3');
    end();
    expect(await exited).toBe(0);
});

describe('the bindings', () => {
    const texts = (scheduler: boolean) =>
        emitted({
            app: 'f :: () => Int\nfn f() { 0 }',
            exports: ['f'],
            module: ['Probe', PROBE],
            adapter: { scheduler, runtimeServices: SERVICES },
        });

    it('give an operation that waits a context, with or without a scheduler', () => {
        const hosts = [true, false].map((scheduler) => {
            const text = texts(scheduler)[BINDINGS]!;
            const from = text.indexOf('type Host interface');
            return text.slice(from, text.indexOf('}', from) + 1);
        });
        expect(hosts[0]).toBe(hosts[1]!);
        expect(hosts[0]).toMatchInlineSnapshot(`
          "type Host interface {
          	ProbeOpen() LmProbeOpenOutcome
          	ProbeClose(ctx context.Context, a0 uint64) LmProbeCloseOutcome
          	ProbeMark(a0 Probe_Item, a1 string) LmProbeMarkOutcome
          	ProbeApply(a0 Fn_Int_to_Int, a1 int64) LmProbeApplyOutcome
          	ProbeAdder(a0 int64) LmProbeAdderOutcome
          	// It may write through a0.
          	ProbeShift(a0 *Tuple_Int_Int) LmProbeShiftOutcome
          	ProbePick(a0 int64) LmProbePickOutcome
          	ProbeFail(a0 int64) LmProbeFailOutcome
          	ProbeSay(a0 string) LmProbeSayOutcome
          	ProbeHang(ctx context.Context) LmProbeHangOutcome
          	ProbeHung(ctx context.Context) LmProbeHungOutcome
          	ProbeLie(ctx context.Context) LmProbeLieOutcome
          	ProbeNext(ctx context.Context, a0 Probe_Item) LmProbeNextOutcome
          	ProbeHeard(a0 int64) LmProbeHeardOutcome
          }"
        `);
    });

    it('have what stops all tasks only with one', () => {
        const [scheduled, alone] = [true, false].map((scheduler) => texts(scheduler)[BINDINGS]!);
        const fingerprint = (text: string) => /LmAbiFingerprint = "(.*)"/.exec(text)![1];
        expect(fingerprint(scheduled!)).not.toBe(fingerprint(alone!));
        expect(scheduled).toContain('stopped atomic.Pointer[Fatal]');
        expect(scheduled).not.toContain('hosting');
        expect(alone).not.toContain('atomic.Pointer');
        expect(alone).toContain('hosting bool');
    });

    it('stop what is never cancelled too, once the instance is', () => {
        const program = emitted(CORPUS)[PROGRAM]!;
        expect(program).not.toContain('context.Background()');
        // What must not be lost is given to an operation that is told only of the instance's end.
        expect(program).toContain('instance.host.ProbeClose(instance.work, ');
        expect(program).toContain('instance.host.ProbeHang(task)');
    });
});
