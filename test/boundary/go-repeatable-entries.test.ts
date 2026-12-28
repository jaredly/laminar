// The entry policy of a Go instance, run by a real Go host. A `repeatable` instance serves any
// number of entries, one at a time: a result or a declared error leaves it ready. A `single` one
// serves one. Under either, an instance that failed stays failed.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { backendAvailable } from '../backend/backends.ts';
import { goNativeTarget } from './helpers.ts';

setDefaultTimeout(120_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temporary = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'boundary-go-entries-'));
    roots.push(root);
    return root;
};

const ROOT = '/app/main.lm';
const PACKAGE = '/app/pf';
const CONTRACT = `${PACKAGE}/platform.lm`;
const CONFIG = `${PACKAGE}/platform.json`;

const LOOKUP = `type Lookup = {}
impl Lookup {
    alias Failure = [Bad(String), Missing]
    hosted next :: (Int) ={Failure}> Int
}
`;

const APP = `import pf.Lookup

pNext :: (Int) ={Lookup.Failure}> Int
fn pNext(n) { Lookup.next(n) + 1 }
pReverse :: (List(Int)) => List(Int)
fn pReverse(xs) { reversed(xs, []) }
reversed :: (List(Int), List(Int)) => List(Int)
fn reversed(xs, out) {
    match xs {
        [] -> out
        [x, ...rest] -> reversed(rest, [x, ...out])
    }
}
pText :: (String) => String
fn pText(s) { "\${s}!" }
pTrap :: (Int) => Int
fn pTrap(n) { if n > 0 { "not a number" } else { n } }
main :: () => Int
fn main() { 0 }
`;

type Policy = 'single' | 'repeatable';

function emit(adapter: { entryPolicy?: Policy; product?: string }, optimize = false) {
    const prepared = preparePlatformProject({
        root: { id: ROOT, path: ROOT, text: `app { pf: platform "./pf" }\n${APP}` },
        contract: {
            id: CONTRACT,
            path: CONTRACT,
            text: `platform "local:entries"\nrequires {\n    main :: () => Int\n}\nexposes [Lookup]\n`,
        },
        config: {
            id: CONFIG,
            path: CONFIG,
            text: JSON.stringify({
                schemaVersion: 2,
                id: 'local:entries',
                adapters: { 'go-native': adapter },
            }),
        },
        host: new MemoryModuleHost({ [`${PACKAGE}/Lookup.lm`]: LOOKUP }),
        modules: ['Lookup'],
        exports: ['pNext', 'pReverse', 'pText', 'pTrap'],
        profile: 'go-native',
        target: goNativeTarget,
        typeErrors: 'defer',
    });
    const boundary = prepared.validate();
    if (!boundary.ok) throw Error(JSON.stringify(boundary.diagnostics));
    return emitBoundary(boundary.value, defaultBoundaryTargets, { optimization: { optimize } });
}

const bindingsOf = (emitted: EmittedBoundary): string =>
    emitted.files.find((file) => file.path.endsWith('bindings.go'))!.text;

const HOST = String.raw`
package main

import (
	"fmt"
	"os"
	"strconv"
	"sync"
	"sync/atomic"

	"host/laminar_generated/bindings"
)

func must(ok bool, what string) {
	if !ok {
		fmt.Fprintln(os.Stderr, "FAILED: "+what)
		os.Exit(1)
	}
}

type host struct {
	mode   string
	calls  atomic.Int64
	during func()
}

func (h *host) HOSTED(n int64) bindings.OUTCOME {
	h.calls.Add(1)
	if h.during != nil {
		h.during()
	}
	switch h.mode {
	case "declared":
		out := bindings.OUTCOME{Status: bindings.StatusDeclaredError}
		out.Error.Case = 2
		return out
	case "fault":
		return bindings.OUTCOME{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "down"}}
	case "panic":
		panic("host exploded")
	}
	return bindings.OUTCOME{Status: bindings.StatusOk, Value: n * 2}
}

func start(h *host) *bindings.Instance {
	instance, failure := bindings.New(h)
	must(failure == nil, "New")
	return instance
}

func next(i *bindings.Instance, n int64) (bindings.Status, int64) {
	out := i.PNext(bindings.LmPNextArgs{A0: n})
	return out.Status, out.Value
}

// Every entry is refused, and none of them reaches the host.
func refused(i *bindings.Instance, h *host, what string) {
	before := h.calls.Load()
	for n := 0; n < 100; n++ {
		status, _ := next(i, 1)
		must(status == bindings.StatusLifecycleError, what+": next")
		must(i.PText(bindings.LmPTextArgs{A0: "a"}).Status == bindings.StatusLifecycleError, what+": text")
	}
	must(h.calls.Load() == before, what+": the host was called")
}

func single() {
	for _, mode := range []string{"", "declared"} {
		h := &host{mode: mode}
		i := start(h)
		status, _ := next(i, 1)
		must(status != bindings.StatusFatal && status != bindings.StatusLifecycleError, "single")
		refused(i, h, "finished")
		must(i.Destroy() == nil, "Destroy")
	}
}

func repeatable() {
	h := &host{}
	i := start(h)
	for n := int64(0); n < 10000; n++ {
		status, value := next(i, n)
		must(status == bindings.StatusOk && value == n*2+1, "next "+strconv.FormatInt(n, 10))
		list := i.PReverse(bindings.LmPReverseArgs{A0: []int64{n, n + 1, n + 2}})
		must(list.Status == bindings.StatusOk && len(list.Value) == 3 && list.Value[0] == n+2 && list.Value[2] == n, "reverse")
		text := i.PText(bindings.LmPTextArgs{A0: strconv.FormatInt(n, 10)})
		must(text.Status == bindings.StatusOk && text.Value == strconv.FormatInt(n, 10)+"!", "text")
	}
	must(h.calls.Load() == 10000, "one host call an entry")

	// A declared error is an ordinary outcome.
	for n := 0; n < 100; n++ {
		h.mode = "declared"
		status, _ := next(i, 1)
		must(status == bindings.StatusDeclaredError, "declared error")
		h.mode = ""
		status, _ = next(i, 1)
		must(status == bindings.StatusOk, "after a declared error")
	}

	// From inside an entry, another entry and Destroy are refused, and do the running one no harm.
	h.during = func() {
		must(i.PText(bindings.LmPTextArgs{A0: "a"}).Status == bindings.StatusLifecycleError, "nested entry")
		must(i.Destroy() != nil, "Destroy while running")
	}
	for n := 0; n < 3; n++ {
		status, value := next(i, 4)
		must(status == bindings.StatusOk && value == 9, "the outer entry")
	}
	h.during = nil

	// Goroutines contend for the instance: an entry runs alone or not at all.
	var inside, served atomic.Int64
	h.during = func() {
		must(inside.Add(1) == 1, "two entries at once")
		inside.Add(-1)
	}
	var group sync.WaitGroup
	for g := 0; g < 8; g++ {
		group.Add(1)
		go func() {
			defer group.Done()
			for n := int64(0); n < 500; {
				status, value := next(i, n)
				if status == bindings.StatusLifecycleError {
					continue
				}
				must(status == bindings.StatusOk && value == n*2+1, "contended entry")
				served.Add(1)
				n++
			}
		}()
	}
	group.Wait()
	must(served.Load() == 4000, "every goroutine was served")

	must(i.Destroy() == nil, "Destroy")
	refused(i, h, "destroyed")
}

func failed() {
	for _, mode := range []string{"trap", "panic", "fault", "argument"} {
		h := &host{}
		i := start(h)
		if POLICY == "repeatable" {
			for n := 0; n < 5; n++ {
				status, _ := next(i, 1)
				must(status == bindings.StatusOk, "before "+mode)
			}
		}
		var status bindings.Status
		switch mode {
		case "trap":
			status = i.PTrap(bindings.LmPTrapArgs{A0: 1}).Status
		case "argument":
			status = i.PText(bindings.LmPTextArgs{A0: string([]byte{0xC3, 0x28})}).Status
		default:
			h.mode = mode
			status, _ = next(i, 1)
			h.mode = ""
		}
		must(status == bindings.StatusFatal, mode+" is fatal")
		refused(i, h, "failed by "+mode)

		// Another instance is not affected.
		other := start(h)
		status, _ = next(other, 1)
		must(status == bindings.StatusOk, "another instance after "+mode)
		must(other.Destroy() == nil && i.Destroy() == nil, "Destroy after "+mode)
	}
}

func main() {
	if POLICY == "repeatable" {
		repeatable()
	} else {
		single()
	}
	failed()
	fmt.Println("ok")
}
`;

function execute(emitted: EmittedBoundary, policy: Policy): string {
    const root = temporary();
    for (const file of emitted.files) {
        const path = join(root, file.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.bytes);
    }
    const [, hosted, outcome] = /type Host interface \{\n\t(\w+)\(a0 int64\) (\w+)\n\}/.exec(
        bindingsOf(emitted),
    )!;
    writeFileSync(join(root, 'go.mod'), 'module host\n\ngo 1.24\n');
    writeFileSync(
        join(root, 'main.go'),
        HOST.replaceAll('HOSTED', hosted!)
            .replaceAll('OUTCOME', outcome!)
            .replaceAll('POLICY', JSON.stringify(policy)),
    );
    const out = spawnSync('go', ['run', '.'], {
        cwd: root,
        encoding: 'utf8',
        env: {
            ...process.env,
            GOWORK: 'off',
            GOFLAGS: '',
            GOPROXY: 'off',
            GOSUMDB: 'off',
            CGO_ENABLED: '0',
            GOTOOLCHAIN: 'local',
        },
    });
    if (out.status !== 0) throw Error(`go run: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
}

describe('the Go entry policy', () => {
    it('is declared by an executable or an embedded adapter, and is `single` otherwise', () => {
        const fallback = bindingsOf(emit({}));
        expect(bindingsOf(emit({ entryPolicy: 'single' }))).toBe(fallback);
        const repeatable = bindingsOf(emit({ entryPolicy: 'repeatable' }));
        expect(bindingsOf(emit({ entryPolicy: 'repeatable', product: 'embedded' }))).toBe(
            repeatable,
        );
        // The state after a normal entry is all that differs.
        expect(fallback).toContain('\t\tstate = lmStateFinished\n');
        expect(repeatable).toBe(
            fallback.replace('\t\tstate = lmStateFinished\n', '\t\tstate = lmStateReady\n'),
        );
    });

    for (const policy of ['repeatable', 'single'] as const)
        for (const optimize of [false, true])
            it.skipIf(!backendAvailable('go'))(
                `${policy}: serves its entries and keeps a failed instance failed (optimized=${optimize})`,
                () => {
                    expect(execute(emit({ entryPolicy: policy }, optimize), policy)).toBe('ok\n');
                },
            );
});
