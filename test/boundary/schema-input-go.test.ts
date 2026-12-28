// Standard library Phase 4: `Schema.Input` is a recursive nominal union whose record entries are
// `Schema.InputField` records with `key` and `value` fields. Crossing a hosted Go boundary proves
// the record migration uses the general recursive transfer machinery and keeps entry order and
// duplicate keys intact in both directions.
import { afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { backendAvailable } from '../backend/backends.ts';
import { goNativeTarget } from './helpers.ts';

setDefaultTimeout(300_000);

const roots: string[] = [];
let goCache: string | undefined;
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    goCache = undefined;
});

const unavailable = backendAvailable('go') ? undefined : 'no Go toolchain on PATH';
if (unavailable) {
    if (process.env.LAMINAR_REQUIRE_GO_RECURSIVE)
        throw Error(`LAMINAR_REQUIRE_GO_RECURSIVE: go-native is unavailable (${unavailable})`);
    console.warn(
        `[schema-input-go] UNAVAILABLE go-native: ${unavailable}. The Schema.Input boundary test did not run.`,
    );
}

// Any `derive schema` in the graph supplies the compiler's Schema module to every module.
// Keep it in its own module so the hosted module stays a plain hosted contract.
const MARKER = `type Marker = {x: Int}
impl Marker { derive schema }
`;
const MODULE = `type SchemaInput = {}
impl SchemaInput {
    echo :: (Schema.Input) => Schema.Input
    fn echo(input) { input }
}
echoInput :: (Schema.Input) => Schema.Input
fn echoInput(input) { SchemaInput.echo(input) }
`;

function emitCorpus(optimize: boolean): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: {
            '/main.lm': 'import SchemaInput\nimport Marker\n()',
            '/Marker.lm': MARKER,
            '/SchemaInput.lm': MODULE,
        },
        operations: [{ module: '/SchemaInput.lm', name: 'SchemaInput.echo', ownerId: 'fixture' }],
        exports: [{ name: 'echoInput' }],
        profile: 'go-native',
        target: goNativeTarget,
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation) => ({
                operation: operation.id,
                symbol: 'OpEcho',
            })),
            exports: fixture.exports.map((entry) => ({
                definition: entry.definition,
                symbol: 'EchoInput',
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}

const bindingsSource = (emitted: EmittedBoundary): string =>
    emitted.files.find((f) => f.path === 'laminar_generated/bindings/bindings.go')!.text;

function stage(emitted: EmittedBoundary): string {
    const root = mkdtempSync(join(tmpdir(), 'boundary-schema-input-go-'));
    roots.push(root);
    for (const f of emitted.files) {
        const path = join(root, f.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, f.bytes);
    }
    writeFileSync(join(root, 'go.mod'), 'module host\n\ngo 1.24\n');
    return root;
}

const goEnv = () => ({
    ...process.env,
    GOCACHE: (goCache ??= (() => {
        const path = mkdtempSync(join(tmpdir(), 'boundary-schema-input-go-cache-'));
        roots.push(path);
        return path;
    })()),
    GOWORK: 'off',
    GOFLAGS: '',
    GOPROXY: 'off',
    GOSUMDB: 'off',
    CGO_ENABLED: '0',
    GOTOOLCHAIN: 'local',
});

function run(command: string, args: string[], cwd: string) {
    const out = spawnSync(command, args, { cwd, env: goEnv(), encoding: 'utf8' });
    if (out.status !== 0) throw Error(`${command}: ${out.status}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
}

/** The generated Go record type behind `Schema.InputField` has a content hash name. */
function fieldType(source: string): string {
    const found =
        /type (Lm_[0-9a-f]+) struct \{\n\tF_6b6579 string \/\/ key\n\tF_76616c7565 \*LmU_/.exec(
            source,
        )?.[1];
    if (!found) throw Error('No generated InputField record type');
    return found;
}

const MAIN = (field: string) => String.raw`
package main

import (
	"fmt"
	"os"
	"reflect"
	"strings"

	"host/laminar_generated/bindings"
)

type Input = bindings.LmEchoInputArg0
type Field = bindings.${field}

func must(ok bool, what string) {
	if !ok {
		fmt.Fprintln(os.Stderr, "FAILED: "+what)
		os.Exit(1)
	}
}

func same(a, b any) bool { return reflect.DeepEqual(a, b) }

func field(key string, value Input) Field {
	v := value
	return Field{F_6b6579: key, F_76616c7565: &v}
}

func ptr(value Input) *Input { return &value }

func keys(entries []Field) string {
	var out strings.Builder
	for _, entry := range entries {
		out.WriteString(entry.F_6b6579)
		out.WriteString(",")
	}
	return out.String()
}

func sample() Input {
	nested := bindings.LmEchoInputArg0_IRecord([]Field{
		field("x", bindings.LmEchoInputArg0_IInteger("1")),
		field("x", bindings.LmEchoInputArg0_IInteger("2")),
		field("y", bindings.LmEchoInputArg0_IRecord([]Field{
			field("z", bindings.LmEchoInputArg0_ISome(ptr(bindings.LmEchoInputArg0_ICase("Leaf", []Input{
				bindings.LmEchoInputArg0_IString("payload"),
			})))),
		})),
	})
	return bindings.LmEchoInputArg0_IRecord([]Field{
		field("beta", bindings.LmEchoInputArg0_IBool(true)),
		field("alpha", bindings.LmEchoInputArg0_IList([]Input{
			bindings.LmEchoInputArg0_IInteger("7"),
			bindings.LmEchoInputArg0_ISome(ptr(nested)),
			bindings.LmEchoInputArg0_INone(),
			bindings.LmEchoInputArg0_IString("end"),
		})),
		field("beta", bindings.LmEchoInputArg0_IString("dup")),
		field("tail", bindings.LmEchoInputArg0_ICase("Done", nil)),
	})
}

type host struct {
	calls int
	got   Input
}

func (h *host) OpEcho(a0 Input) bindings.LmOpEchoOutcome {
	h.calls++
	h.got = a0
	return bindings.LmOpEchoOutcome{Status: bindings.StatusOk, Value: a0}
}

func checkOrder(value Input, top string, nested string, what string) {
	entries, ok := bindings.LmEchoInputArg0__Get_IRecord(value)
	must(ok, what+": a record")
	must(keys(entries) == top, what+": top-level entry order and duplicates: "+keys(entries))
	values, ok := bindings.LmEchoInputArg0__Get_IList(*entries[1].F_76616c7565)
	must(ok && len(values) == 4, what+": alpha list")
	some, ok := bindings.LmEchoInputArg0__Get_ISome(values[1])
	must(ok && some != nil, what+": nested Some")
	nestedEntries, ok := bindings.LmEchoInputArg0__Get_IRecord(*some)
	must(ok, what+": nested record")
	must(keys(nestedEntries) == nested, what+": nested entry order and duplicates: "+keys(nestedEntries))
}

func main() {
	input := sample()
	checkOrder(input, "beta,alpha,beta,tail,", "x,x,y,", "input")

	h := &host{}
	instance, failure := bindings.New(h)
	must(failure == nil, "New")
	out := instance.EchoInput(bindings.LmEchoInputArgs{A0: input})
	must(out.Status == bindings.StatusOk, "echo status")
	must(h.calls == 1, "the hosted operation ran once")
	must(same(h.got, input), "the host received the same recursive value")
	checkOrder(h.got, "beta,alpha,beta,tail,", "x,x,y,", "host argument")
	must(same(out.Value, input), "the returned value round trips")
	checkOrder(out.Value, "beta,alpha,beta,tail,", "x,x,y,", "returned value")
	must(instance.Destroy() == nil, "Destroy")
	fmt.Println("OK")
}
`;

describe('Go boundary: recursive Schema.Input with ordered InputField entries', () => {
    it('keeps record entry order and duplicate keys across the hosted boundary', () => {
        if (unavailable) {
            console.warn(`[schema-input-go] UNAVAILABLE: ${unavailable}`);
            return;
        }
        for (const optimize of [false, true]) {
            const emitted = emitCorpus(optimize);
            const root = stage(emitted);
            writeFileSync(join(root, 'main.go'), MAIN(fieldType(bindingsSource(emitted))));
            run('go', ['vet', './...'], root);
            run('go', ['build', '-o', join(root, 'program'), '.'], root);
            expect(run(join(root, 'program'), [], root)).toBe('OK\n');
        }
    });
});
