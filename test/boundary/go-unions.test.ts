// Platform unions stage 4: Go declarations, constructors, inspection helpers and both
// conversion directions, executed by a real Go host against the generated `bindings` package.
// The same corpus as the C stage-3 test, plus Go-specific checks: slices are copied and never
// alias either side's storage, inactive fields are ignored on input and zero on output, and an
// invalid tag or malformed active payload is a fatal invalid-value (host panics and host faults
// keep their own classification). Everything is skipped (explicitly, not counted as parity) when
// the Go toolchain is missing.
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { backendAvailable } from '../backend/backends.ts';
import { goNativeTarget } from './helpers.ts';

const roots: string[] = [];
let goCache: string | undefined;
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    goCache = undefined;
});

const HOST_MODULE = `alias HostError = [Broken(String), Rejected([Found(String), Missing])]
type Lookup = {}
impl Lookup {
    lookup :: (String) ={HostError}> [Found(String), Missing]
    fn lookup(key) { Missing }
    bytes :: ([Bytes(Vector(U8)), Empty]) => [Bytes(Vector(U8)), Empty]
    fn bytes(value) { value }
    pair :: ([Pair(String, String, Int), None]) => [Pair(String, String, Int), None]
    fn pair(value) { value }
    record :: ({first: String, id: Int, hit: [Found(String), Missing]}) => {first: String, id: Int, hit: [Found(String), Missing]}
    fn record(value) { value }
    nested :: ([Outer([Inner(String, Int), Nothing]), Bare(String)]) => [Outer([Inner(String, Int), Nothing]), Bare(String)]
    fn nested(value) { value }
    single :: ([Only(Int)]) => [Only(Int)]
    fn single(value) { value }
    colors :: ([Red, Green, Blue]) => [Red, Green, Blue]
    fn colors(value) { value }
    type Point = {name: String, x: Int}
    wrapped :: ([Wrap(Point, Int), Zero]) => [Wrap(Point, Int), Zero]
    fn wrapped(value) { value }
}

run_lookup :: (String) ={HostError}> [Found(String), Missing]
fn run_lookup(key) { Lookup.lookup(key) }
run_bytes :: ([Bytes(Vector(U8)), Empty]) => [Bytes(Vector(U8)), Empty]
fn run_bytes(value) { Lookup.bytes(value) }
run_pair :: ([Pair(String, String, Int), None]) => [Pair(String, String, Int), None]
fn run_pair(value) { Lookup.pair(value) }
run_record :: ({first: String, id: Int, hit: [Found(String), Missing]}) => {first: String, id: Int, hit: [Found(String), Missing]}
fn run_record(value) { Lookup.record(value) }
run_nested :: ([Outer([Inner(String, Int), Nothing]), Bare(String)]) => [Outer([Inner(String, Int), Nothing]), Bare(String)]
fn run_nested(value) { Lookup.nested(value) }
run_single :: ([Only(Int)]) => [Only(Int)]
fn run_single(value) { Lookup.single(value) }
run_colors :: ([Red, Green, Blue]) => [Red, Green, Blue]
fn run_colors(value) { Lookup.colors(value) }
run_wrapped :: ([Wrap(Lookup.Point, Int), Zero]) => [Wrap(Lookup.Point, Int), Zero]
fn run_wrapped(value) { Lookup.wrapped(value) }
`;

const NAMES = ['lookup', 'bytes', 'pair', 'record', 'nested', 'single', 'colors', 'wrapped'];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/** Emit the corpus for the Go profile. */
function emitCorpus(optimize: boolean): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': HOST_MODULE },
        operations: NAMES.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: NAMES.map((name) => ({ name: `run_${name}` })),
        profile: 'go-native',
        target: goNativeTarget,
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: `Op${pascal(NAMES[n]!)}`,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: `Run${pascal(NAMES[n]!)}`,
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
    const root = mkdtempSync(join(tmpdir(), 'boundary-go-unions-'));
    roots.push(root);
    for (const file of emitted.files) {
        const path = join(root, file.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.bytes);
    }
    writeFileSync(join(root, 'go.mod'), 'module host\n\ngo 1.24\n');
    return root;
}

const goEnv = () => ({
    ...process.env,
    GOCACHE: (goCache ??= (() => {
        const path = mkdtempSync(join(tmpdir(), 'boundary-go-cache-'));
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

/** The Go type names of the unions and records a boundary declares, found by their cases. */
function declaredTypes(source: string) {
    const unions = new Map<string, string>();
    for (const match of source.matchAll(
        /\/\/ wire union [0-9a-f]+\n\/\/ cases: ([^\n]*)\ntype (\w+) struct/g,
    ))
        unions.set(match[1]!, match[2]!);
    const find = (cases: string): string => {
        const name = unions.get(cases);
        if (!name) throw Error(`No union with cases ${cases}`);
        return name;
    };
    const record = (fields: string): string => {
        for (const match of source.matchAll(
            /\/\/ wire record [0-9a-f]+\ntype (\w+) struct \{\n([^}]*)\}/g,
        ))
            if (
                match[2]!
                    .trim()
                    .split('\n')
                    .map((line) => line.trim().split(/\s+/)[0])
                    .join(',') === fields
            )
                return match[1]!;
        throw Error(`No record with fields ${fields}`);
    };
    const outcome = (alias: string): { value: string; error: string } => {
        const match = new RegExp(`type ${alias} = Outcome\\[(\\w+), (\\w+|struct\\{\\})\\]`).exec(
            source,
        );
        if (!match) throw Error(`No outcome ${alias}`);
        return { value: match[1]!, error: match[2]! };
    };
    return {
        lookup: find('1=Found, 2=Missing'),
        inner: find('1=Inner, 2=Nothing'),
        outer: find('1=Bare, 2=Outer'),
        record: record('F_6669727374,F_686974,F_6964'),
        point: record('F_6e616d65,F_78'),
        lookupError: outcome('LmOpLookupOutcome').error,
    };
}

const MAIN = (t: ReturnType<typeof declaredTypes>) => String.raw`
package main

import (
	"fmt"
	"os"

	"host/laminar_generated/bindings"
)

type Rec = bindings.${t.record}
type Point = bindings.${t.point}
type InnerU = bindings.${t.inner}
type OuterU = bindings.${t.outer}
type LookupErr = bindings.${t.lookupError}

const hello = "héllo ✓"

func inner(s string, n int64) InnerU    { return bindings.${t.inner}_Inner(s, n) }
func innerNothing() InnerU              { return bindings.${t.inner}_Nothing() }
func outer(v InnerU) OuterU             { return bindings.${t.outer}_Outer(v) }
func bare(s string) OuterU              { return bindings.${t.outer}_Bare(s) }

func must(ok bool, what string) {
	if !ok {
		fmt.Fprintln(os.Stderr, "FAILED: "+what)
		os.Exit(1)
	}
}

type host struct {
	mode     string
	calls    int
	received []byte
	given    []byte
	panicked bool
}

func (h *host) OpLookup(a0 string) bindings.LmOpLookupOutcome {
	h.calls++
	ok := func(v bindings.LmOpLookupResult) bindings.LmOpLookupOutcome {
		return bindings.LmOpLookupOutcome{Status: bindings.StatusOk, Value: v}
	}
	declared := func(e LookupErr) bindings.LmOpLookupOutcome {
		return bindings.LmOpLookupOutcome{Status: bindings.StatusDeclaredError, Error: e}
	}
	if a0 == "hit" {
		return ok(bindings.LmOpLookupResult_Found(hello))
	}
	switch h.mode {
	case "inactive":
		// Garbage in the inactive payload field must be ignored.
		v := bindings.LmOpLookupResult_Missing()
		v.C1V0 = "garbage"
		return ok(v)
	case "badtag0":
		return ok(bindings.LmOpLookupResult{})
	case "badtag99":
		return ok(bindings.LmOpLookupResult{Case: 99, C1V0: "x"})
	case "badutf":
		return ok(bindings.LmOpLookupResult_Found(string([]byte{0xC3, 0x28})))
	case "broken":
		return declared(LookupErr{Case: 1, C1V0: "boom"})
	case "reject":
		return declared(LookupErr{Case: 2, C2V0: bindings.LmOpLookupResult_Found(hello)})
	case "rejectmissing":
		return declared(LookupErr{Case: 2, C2V0: bindings.LmOpLookupResult_Missing()})
	case "rejectbad":
		return declared(LookupErr{Case: 2, C2V0: bindings.LmOpLookupResult{Case: 0}})
	case "rejectbadutf":
		return declared(LookupErr{Case: 2, C2V0: bindings.LmOpLookupResult_Found(string([]byte{0xFF}))})
	case "badtail":
		// The wrong error discriminator is still caught beside valid union payloads.
		return declared(LookupErr{Case: 3, C2V0: bindings.LmOpLookupResult_Missing()})
	case "fault":
		return bindings.LmOpLookupOutcome{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "lookup unavailable"}}
	case "panic":
		h.panicked = true
		panic("host exploded")
	}
	return ok(bindings.LmOpLookupResult_Missing())
}

func (h *host) OpBytes(a0 bindings.LmOpBytesArg0) bindings.LmOpBytesOutcome {
	h.calls++
	if h.mode == "badtag" {
		return bindings.LmOpBytesOutcome{Status: bindings.StatusOk, Value: bindings.LmOpBytesResult{Case: 7}}
	}
	if data, ok := bindings.LmOpBytesArg0__Get_Bytes(a0); ok {
		h.received = data
		out := make([]byte, len(data)+1)
		for i, b := range data {
			out[i] = b + 1
		}
		out[len(data)] = 0x7F
		h.given = out
		return bindings.LmOpBytesOutcome{Status: bindings.StatusOk, Value: bindings.LmOpBytesResult_Bytes(out)}
	}
	must(bindings.LmOpBytesArg0__Is_Empty(a0), "bytes Empty argument")
	return bindings.LmOpBytesOutcome{Status: bindings.StatusOk, Value: bindings.LmOpBytesResult_Empty()}
}

func (h *host) OpPair(a0 bindings.LmOpPairArg0) bindings.LmOpPairOutcome {
	h.calls++
	if a, b, n, ok := bindings.LmOpPairArg0__Get_Pair(a0); ok {
		if h.mode == "badsecond" {
			return bindings.LmOpPairOutcome{Status: bindings.StatusOk, Value: bindings.LmOpPairResult_Pair(a, string([]byte{0xC3, 0x28}), n)}
		}
		return bindings.LmOpPairOutcome{Status: bindings.StatusOk, Value: bindings.LmOpPairResult_Pair(b, a, n+1)}
	}
	must(bindings.LmOpPairArg0__Get_None(a0), "pair None argument")
	return bindings.LmOpPairOutcome{Status: bindings.StatusOk, Value: bindings.LmOpPairResult_None()}
}

func (h *host) OpRecord(a0 Rec) bindings.LmOpRecordOutcome {
	h.calls++
	result := Rec{F_6669727374: a0.F_6669727374, F_6964: a0.F_6964 + 1}
	if _, found := bindings.${t.lookup}__Get_Found(a0.F_686974); found {
		result.F_686974 = bindings.${t.lookup}_Missing()
	} else {
		result.F_686974 = bindings.${t.lookup}_Found(hello)
	}
	if h.mode == "badrecord" {
		result.F_686974.Case = 0
	}
	return bindings.LmOpRecordOutcome{Status: bindings.StatusOk, Value: result}
}

func (h *host) OpNested(a0 bindings.LmOpNestedArg0) bindings.LmOpNestedOutcome {
	h.calls++
	if in, ok := bindings.${t.outer}__Get_Outer(a0); ok {
		if s, n, ok := bindings.${t.inner}__Get_Inner(in); ok {
			return bindings.LmOpNestedOutcome{Status: bindings.StatusOk, Value: outer(inner(s, n+1))}
		}
		return bindings.LmOpNestedOutcome{Status: bindings.StatusOk, Value: bare("was nothing")}
	}
	s, ok := bindings.${t.outer}__Get_Bare(a0)
	must(ok && s == "bare", "nested Bare argument")
	return bindings.LmOpNestedOutcome{Status: bindings.StatusOk, Value: outer(innerNothing())}
}

func (h *host) OpSingle(a0 bindings.LmOpSingleArg0) bindings.LmOpSingleOutcome {
	h.calls++
	n, ok := bindings.LmOpSingleArg0__Get_Only(a0)
	must(ok, "single Only argument")
	return bindings.LmOpSingleOutcome{Status: bindings.StatusOk, Value: bindings.LmOpSingleResult_Only(n * 2)}
}

func (h *host) OpColors(a0 bindings.LmOpColorsArg0) bindings.LmOpColorsOutcome {
	h.calls++
	if h.mode == "badcolor" {
		return bindings.LmOpColorsOutcome{Status: bindings.StatusOk, Value: bindings.LmOpColorsResult{Case: 4}}
	}
	switch {
	case a0.Case == bindings.LmOpColorsArg0__Tag_Red:
		return bindings.LmOpColorsOutcome{Status: bindings.StatusOk, Value: bindings.LmOpColorsResult_Green()}
	case bindings.LmOpColorsArg0__Is_Green(a0):
		return bindings.LmOpColorsOutcome{Status: bindings.StatusOk, Value: bindings.LmOpColorsResult_Blue()}
	}
	return bindings.LmOpColorsOutcome{Status: bindings.StatusOk, Value: bindings.LmOpColorsResult_Red()}
}

func (h *host) OpWrapped(a0 bindings.LmOpWrappedArg0) bindings.LmOpWrappedOutcome {
	h.calls++
	if p, n, ok := bindings.LmOpWrappedArg0__Get_Wrap(a0); ok {
		p.F_78++
		return bindings.LmOpWrappedOutcome{Status: bindings.StatusOk, Value: bindings.LmOpWrappedResult_Wrap(p, n+1)}
	}
	return bindings.LmOpWrappedOutcome{Status: bindings.StatusOk, Value: bindings.LmOpWrappedResult_Zero()}
}

func start(h *host) *bindings.Instance {
	instance, failure := bindings.New(h)
	must(failure == nil, "New")
	return instance
}

func finish(instance *bindings.Instance) { must(instance.Destroy() == nil, "Destroy") }

func fatal(status bindings.Status, failure *bindings.Fatal, code string, what string) {
	must(status == bindings.StatusFatal && failure != nil && failure.Code == code, what+": expected fatal "+code)
}

func main() {
	// Constructors build values without any runtime; inactive fields stay zero.
	{
		found := bindings.${t.lookup}_Found(hello)
		missing := bindings.${t.lookup}_Missing()
		must(found.Case == bindings.${t.lookup}__Tag_Found && missing.Case == bindings.${t.lookup}__Tag_Missing, "constructor tags")
		must(found.Case == 1 && missing.Case == 2, "one-based case-name order")
		must(bindings.${t.lookup}__Is_Found(found) && !bindings.${t.lookup}__Is_Missing(found), "is Found")
		must(bindings.${t.lookup}__Is_Missing(missing) && !bindings.${t.lookup}__Is_Found(missing), "is Missing")
		s, ok := bindings.${t.lookup}__Get_Found(found)
		must(ok && s == hello, "get Found")
		s, ok = bindings.${t.lookup}__Get_Found(missing)
		must(!ok && s == "", "a mismatch yields zero values and false")
		must(bindings.${t.lookup}__Get_Missing(missing) && !bindings.${t.lookup}__Get_Missing(found), "get Missing")
		must(missing.C1V0 == "", "inactive field is zero")
		must(bindings.LmOpLookupResult_Found(hello) == found, "signature alias is the same type")
		must(bindings.LmOpLookupResult__Tag_Found == bindings.${t.lookup}__Tag_Found, "alias tag constant")
		_, ok = bindings.LmOpLookupResult__Get_Found(missing)
		must(!ok, "alias get")
		must(bindings.LmOpLookupResult__Is_Missing(missing), "alias is")
	}

	// A hosted union result: the program converts it and the host's string stays valid.
	{
		h := &host{}
		instance := start(h)
		out := instance.RunLookup(bindings.LmRunLookupArgs{A0: "hit"})
		must(out.Status == bindings.StatusOk, "lookup hit status")
		s, ok := bindings.LmRunLookupResult__Get_Found(out.Value)
		must(ok && s == hello, "lookup hit value")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunLookup(bindings.LmRunLookupArgs{A0: "miss"})
		must(out.Status == bindings.StatusOk && bindings.LmRunLookupResult__Is_Missing(out.Value), "lookup miss")
		finish(instance)
	}
	// Inactive payload fields are ignored on input and zero on output.
	{
		instance := start(&host{mode: "inactive"})
		out := instance.RunLookup(bindings.LmRunLookupArgs{A0: "x"})
		must(out.Status == bindings.StatusOk && bindings.LmRunLookupResult__Is_Missing(out.Value), "inactive status")
		must(out.Value.C1V0 == "", "the program's own output is zeroed")
		finish(instance)
	}
	// Invalid tags and malformed active payloads from the host are fatal invalid-value.
	for _, mode := range []string{"badtag0", "badtag99", "badutf", "rejectbad", "rejectbadutf", "badtail"} {
		instance := start(&host{mode: mode})
		out := instance.RunLookup(bindings.LmRunLookupArgs{A0: "x"})
		fatal(out.Status, out.Failure, "invalid-value", "host "+mode)
		finish(instance)
	}
	// A real declared error beside a successful union result: the two tag domains differ.
	// Broken is error case 1 and Rejected case 2, while Found is union case 1 and Missing 2.
	{
		instance := start(&host{mode: "broken"})
		out := instance.RunLookup(bindings.LmRunLookupArgs{A0: "x"})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 1 && out.Error.C1V0 == "boom", "declared Broken")
		must(out.Error.C2V0.Case == 0, "inactive error payload is zero")
		finish(instance)
	}
	{
		instance := start(&host{mode: "reject"})
		out := instance.RunLookup(bindings.LmRunLookupArgs{A0: "x"})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 2, "declared Rejected")
		s, ok := bindings.LmRunLookupResult__Get_Found(out.Error.C2V0)
		must(ok && s == hello, "union inside a declared error")
		finish(instance)
	}
	{
		instance := start(&host{mode: "rejectmissing"})
		out := instance.RunLookup(bindings.LmRunLookupArgs{A0: "x"})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 2, "declared Rejected(Missing)")
		must(bindings.LmRunLookupResult__Is_Missing(out.Error.C2V0), "Missing inside a declared error")
		finish(instance)
	}
	// Panic and host-fault classification is unchanged by unions.
	{
		h := &host{mode: "fault"}
		instance := start(h)
		out := instance.RunLookup(bindings.LmRunLookupArgs{A0: "x"})
		fatal(out.Status, out.Failure, "host-fault", "host fault")
		must(out.Failure.Message == "lookup unavailable", "host fault message")
		finish(instance)
	}
	{
		h := &host{mode: "panic"}
		instance := start(h)
		out := instance.RunLookup(bindings.LmRunLookupArgs{A0: "x"})
		must(h.panicked && out.Status == bindings.StatusFatal && out.Failure != nil && out.Failure.Code != "invalid-value", "host panic keeps its own classification")
		// The instance already failed, so a second entry is a lifecycle error.
		again := instance.RunLookup(bindings.LmRunLookupArgs{A0: "hit"})
		must(again.Status == bindings.StatusLifecycleError, "lifecycle after failure")
		finish(instance)
	}
	// Lifecycle: a validation failure fails the instance like any other fatal, and a union
	// argument that is invalid is rejected before the host runs.
	{
		h := &host{}
		instance := start(h)
		out := instance.RunBytes(bindings.LmRunBytesArgs{A0: bindings.LmRunBytesArg0{Case: 0}})
		fatal(out.Status, out.Failure, "invalid-value", "zero tag argument")
		must(h.calls == 0, "the host never ran")
		again := instance.RunBytes(bindings.LmRunBytesArgs{A0: bindings.LmRunBytesArg0_Empty()})
		must(again.Status == bindings.StatusLifecycleError, "lifecycle after validation failure")
		finish(instance)
	}

	// Bytes inside a union: copied across the call, independent of both sides' storage.
	{
		h := &host{}
		instance := start(h)
		input := []byte{0x00, 0xFF, 0x10}
		out := instance.RunBytes(bindings.LmRunBytesArgs{A0: bindings.LmRunBytesArg0_Bytes(input)})
		must(out.Status == bindings.StatusOk, "bytes status")
		got, ok := bindings.LmRunBytesResult__Get_Bytes(out.Value)
		must(ok && string(got) == string([]byte{0x01, 0x00, 0x11, 0x7F}), "bytes value")
		must(&h.received[0] != &input[0], "the program's argument does not alias the caller's slice")
		must(&got[0] != &h.given[0], "the result does not alias the host's slice")
		for i := range input {
			input[i] = 0xEE
		}
		for i := range h.given {
			h.given[i] = 0xEE
		}
		must(string(got) == string([]byte{0x01, 0x00, 0x11, 0x7F}), "mutating either source leaves the result alone")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunBytes(bindings.LmRunBytesArgs{A0: bindings.LmRunBytesArg0_Empty()})
		must(out.Status == bindings.StatusOk && bindings.LmRunBytesResult__Is_Empty(out.Value), "bytes Empty")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunBytes(bindings.LmRunBytesArgs{A0: bindings.LmRunBytesArg0_Bytes(nil)})
		got, ok := bindings.LmRunBytesResult__Get_Bytes(out.Value)
		must(out.Status == bindings.StatusOk && ok && len(got) == 1 && got[0] == 0x7F, "nil bytes in a union")
		finish(instance)
	}
	{
		instance := start(&host{mode: "badtag"})
		out := instance.RunBytes(bindings.LmRunBytesArgs{A0: bindings.LmRunBytesArg0_Bytes([]byte{1})})
		fatal(out.Status, out.Failure, "invalid-value", "bytes result with a bad tag")
		finish(instance)
	}

	// Several positional payloads: order preserved; a later invalid item fails the whole value.
	{
		instance := start(&host{})
		out := instance.RunPair(bindings.LmRunPairArgs{A0: bindings.LmRunPairArg0_Pair("ab", "cd", 5)})
		a, b, n, ok := bindings.LmRunPairResult__Get_Pair(out.Value)
		must(out.Status == bindings.StatusOk && ok && a == "cd" && b == "ab" && n == 6, "pair order")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunPair(bindings.LmRunPairArgs{A0: bindings.LmRunPairArg0_None()})
		must(out.Status == bindings.StatusOk && bindings.LmRunPairResult__Is_None(out.Value), "pair None")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunPair(bindings.LmRunPairArgs{A0: bindings.LmRunPairArg0_Pair("fine", string([]byte{0xC3, 0x28}), 1)})
		fatal(out.Status, out.Failure, "invalid-value", "pair argument with an invalid second item")
		finish(instance)
	}
	{
		instance := start(&host{mode: "badsecond"})
		out := instance.RunPair(bindings.LmRunPairArgs{A0: bindings.LmRunPairArg0_Pair("ab", "cd", 5)})
		fatal(out.Status, out.Failure, "invalid-value", "pair result with an invalid second item")
		finish(instance)
	}

	// A union inside a record, in both directions.
	{
		instance := start(&host{})
		in := Rec{F_6964: 41, F_6669727374: "first", F_686974: bindings.LmOpLookupResult_Found("x")}
		out := instance.RunRecord(bindings.LmRunRecordArgs{A0: in})
		must(out.Status == bindings.StatusOk && out.Value.F_6964 == 42 && out.Value.F_6669727374 == "first", "record fields")
		must(bindings.LmOpLookupResult__Is_Missing(out.Value.F_686974), "record union Missing")
		finish(instance)
	}
	{
		instance := start(&host{})
		in := Rec{F_686974: bindings.LmOpLookupResult_Missing()}
		out := instance.RunRecord(bindings.LmRunRecordArgs{A0: in})
		s, ok := bindings.LmOpLookupResult__Get_Found(out.Value.F_686974)
		must(out.Status == bindings.StatusOk && ok && s == hello, "record union Found")
		finish(instance)
	}
	{
		instance := start(&host{})
		in := Rec{F_6669727374: "first", F_686974: bindings.LmOpLookupResult{Case: 7}}
		out := instance.RunRecord(bindings.LmRunRecordArgs{A0: in})
		fatal(out.Status, out.Failure, "invalid-value", "record with an invalid union field")
		finish(instance)
	}
	{
		instance := start(&host{mode: "badrecord"})
		in := Rec{F_6669727374: "first", F_686974: bindings.LmOpLookupResult_Missing()}
		out := instance.RunRecord(bindings.LmRunRecordArgs{A0: in})
		fatal(out.Status, out.Failure, "invalid-value", "host record with an invalid union field")
		finish(instance)
	}

	// Nested unions with multiple payloads.
	{
		instance := start(&host{})
		out := instance.RunNested(bindings.LmRunNestedArgs{A0: outer(inner("deep", 7))})
		in, ok := bindings.${t.outer}__Get_Outer(out.Value)
		must(out.Status == bindings.StatusOk && ok, "nested outer")
		s, n, ok := bindings.${t.inner}__Get_Inner(in)
		must(ok && s == "deep" && n == 8, "nested inner")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunNested(bindings.LmRunNestedArgs{A0: outer(innerNothing())})
		s, ok := bindings.${t.outer}__Get_Bare(out.Value)
		must(out.Status == bindings.StatusOk && ok && s == "was nothing", "nested Nothing")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunNested(bindings.LmRunNestedArgs{A0: bare("bare")})
		in, ok := bindings.${t.outer}__Get_Outer(out.Value)
		must(out.Status == bindings.StatusOk && ok && bindings.${t.inner}__Get_Nothing(in), "nested Bare")
		finish(instance)
	}
	{
		// The outer case is valid but its nested union has an unknown tag.
		instance := start(&host{})
		bad := innerNothing()
		bad.Case = 0
		out := instance.RunNested(bindings.LmRunNestedArgs{A0: outer(bad)})
		fatal(out.Status, out.Failure, "invalid-value", "nested union with a zero tag")
		finish(instance)
	}

	// A single-case union and an all-nullary union.
	{
		instance := start(&host{})
		out := instance.RunSingle(bindings.LmRunSingleArgs{A0: bindings.LmRunSingleArg0_Only(21)})
		n, ok := bindings.LmRunSingleResult__Get_Only(out.Value)
		must(out.Status == bindings.StatusOk && ok && n == 42, "single-case union")
		finish(instance)
	}
	for _, step := range []struct{ in, want uint32 }{{1, 3}, {2, 1}, {3, 2}} {
		// Blue=1, Green=2, Red=3 in case-name order; each color maps to the next.
		instance := start(&host{})
		out := instance.RunColors(bindings.LmRunColorsArgs{A0: bindings.LmRunColorsArg0{Case: step.in}})
		must(out.Status == bindings.StatusOk && out.Value.Case == step.want, fmt.Sprintf("color %d", step.in))
		finish(instance)
	}
	for _, tag := range []uint32{0, 4, 0xFFFFFFFF} {
		instance := start(&host{})
		out := instance.RunColors(bindings.LmRunColorsArgs{A0: bindings.LmRunColorsArg0{Case: tag}})
		fatal(out.Status, out.Failure, "invalid-value", fmt.Sprintf("color tag %d", tag))
		finish(instance)
	}
	{
		instance := start(&host{mode: "badcolor"})
		out := instance.RunColors(bindings.LmRunColorsArgs{A0: bindings.LmRunColorsArg0_Red()})
		fatal(out.Status, out.Failure, "invalid-value", "host color with a bad tag")
		finish(instance)
	}

	// A nominal record payload (the transparent nominal-record wire form) next to a plain item.
	{
		instance := start(&host{})
		out := instance.RunWrapped(bindings.LmRunWrappedArgs{A0: bindings.LmRunWrappedArg0_Wrap(Point{F_6e616d65: "pt", F_78: 9}, 3)})
		p, n, ok := bindings.LmRunWrappedResult__Get_Wrap(out.Value)
		must(out.Status == bindings.StatusOk && ok && p.F_6e616d65 == "pt" && p.F_78 == 10 && n == 4, "wrapped record payload")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunWrapped(bindings.LmRunWrappedArgs{A0: bindings.LmRunWrappedArg0_Zero()})
		must(out.Status == bindings.StatusOk && bindings.LmRunWrappedResult__Is_Zero(out.Value), "wrapped Zero")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunWrapped(bindings.LmRunWrappedArgs{A0: bindings.LmRunWrappedArg0_Wrap(Point{F_6e616d65: string([]byte{0xFF}), F_78: 9}, 3)})
		fatal(out.Status, out.Failure, "invalid-value", "wrapped record with an invalid string")
		finish(instance)
	}
	fmt.Println("OK")
}
`;

describe('Go structural unions: generated bindings', () => {
    it('declares unions in dependency order with constructors, inspectors and aliases', () => {
        const source = bindingsSource(emitCorpus(true));
        const types = declaredTypes(source);
        expect(source.indexOf(`type ${types.inner} struct`)).toBeLessThan(
            source.indexOf(`type ${types.outer} struct`),
        );
        expect(source.indexOf(`type ${types.lookup} struct`)).toBeLessThan(
            source.indexOf(`type ${types.record} struct`),
        );
        // Go spellings: struct with Case and C<disc>V<item> fields, tag constants, constructors,
        // inspection helpers returning typed values plus a bool.
        expect(source).toContain(`type ${types.lookup} struct {\n\tCase uint32`);
        expect(source).toContain('\tC1V0 string // Found');
        expect(source).toContain(`${types.lookup}__Tag_Found uint32 = 1 // Found`);
        expect(source).toContain(`${types.lookup}__Tag_Missing uint32 = 2 // Missing`);
        expect(source).toContain(`func ${types.lookup}_Found(v0 string) ${types.lookup} {`);
        expect(source).toContain(`func ${types.lookup}_Missing() ${types.lookup} {`);
        expect(source).toContain(`func ${types.lookup}__Is_Found(value ${types.lookup}) bool {`);
        expect(source).toContain(
            `func ${types.lookup}__Get_Found(value ${types.lookup}) (v0 string, ok bool) {`,
        );
        expect(source).toContain(
            `func ${types.inner}__Get_Inner(value ${types.inner}) (v0 string, v1 int64, ok bool) {`,
        );
        // Readable signature-local aliases forward to the fingerprint API.
        expect(source).toContain(`type LmOpLookupResult = ${types.lookup}`);
        expect(source).toContain(`type LmOpNestedArg0 = ${types.outer}`);
        expect(source).toContain(`const (\n\tLmOpLookupResult__Tag_Found uint32 = `);
        expect(source).toContain(
            `func LmOpLookupResult_Found(v0 string) LmOpLookupResult { return ${types.lookup}_Found(v0) }`,
        );
        // The declared-error row carries the union by value.
        expect(source).toContain(`\tC2V0 ${types.lookup} // Rejected`);
    });

    it('emits the same union API with optimization on and off', () => {
        expect(bindingsSource(emitCorpus(false))).toBe(bindingsSource(emitCorpus(true)));
    });
});

describe('Go structural unions: conformance', () => {
    for (const optimize of [false, true])
        it(`converts unions in both directions (optimized=${optimize})`, () => {
            if (!backendAvailable('go')) {
                // Recorded explicitly: without a Go toolchain this proves emission only.
                console.warn('Go toolchain unavailable: go-unions conformance not executed');
                return;
            }
            const emitted = emitCorpus(optimize);
            const root = stage(emitted);
            writeFileSync(join(root, 'main.go'), MAIN(declaredTypes(bindingsSource(emitted))));
            run('go', ['vet', './...'], root);
            run('go', ['build', '-o', join(root, 'program'), '.'], root);
            expect(run(join(root, 'program'), [], root)).toBe('OK\n');
        }, 240000);
});
