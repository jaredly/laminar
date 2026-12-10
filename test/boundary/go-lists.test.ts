// Platform unions 03 stage 4: Go list and vector conversions in both directions, executed by a
// real Go host against the generated `bindings` package. The corpus mirrors the C stage-3 test
// plus Go-specific checks: slices are copied and never alias either side's storage, nil and empty
// are both the empty list, an invalid element is a fatal invalid-value (host panics and host
// faults keep their own classification). Everything is skipped (explicitly, not counted as
// parity) when the Go toolchain is missing.
//
// Lists are only reachable through the internal `BoundarySpec.allowBoundaryLists` gate until the
// TypeScript emitter lands, so the fixture sets it directly. A checked-error payload uses
// `Vector(String)` because `List` is not nameable inside a `type` alias (a language limitation
// unrelated to the boundary); the wire form is the same list.
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    buildBoundaryFixture,
    emitBoundary,
    type EmittedBoundary,
} from '../../src/boundary/index.ts';
import { backendAvailable } from '../backend/backends.ts';
import { goNativeTarget } from './helpers.ts';

const roots: string[] = [];
let goCache: string | undefined;
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    goCache = undefined;
});

const ROW = '{id: Int, name: String}';
const FOUND = '[Found(String), Missing]';
const HOST_MODULE = `type HostError = [Broken(String), Listed(Vector(String))]
type Lookup := {}
impl Lookup {
    rows :: (List(${ROW})) => List(${ROW})
    fn rows(value) { value }
    scores :: (Vector(Float)) => Vector(Float)
    fn scores(value) { value }
    found :: (List(${FOUND})) => List(${FOUND})
    fn found(value) { value }
    failing :: (Int) ={HostError}> List(Int)
    fn failing(n) { [] }
    mixed :: (Vector(U8), List(U8)) => List(Vector(U8))
    fn mixed(a, b) { [] }
    carry :: ([Items(List(String)), Empty]) => [Items(List(String)), Empty]
    fn carry(value) { value }
    grid :: (List(List(Int))) => List(List(Int))
    fn grid(value) { value }
    ints :: (List(Int)) => List(Int)
    fn ints(value) { value }
    vints :: (Vector(Int)) => Vector(Int)
    fn vints(value) { value }
}

run_rows :: (List(${ROW})) => List(${ROW})
fn run_rows(value) { Lookup.rows(value) }
run_scores :: (Vector(Float)) => Vector(Float)
fn run_scores(value) { Lookup.scores(value) }
run_found :: (List(${FOUND})) => List(${FOUND})
fn run_found(value) { Lookup.found(value) }
run_failing :: (Int) ={HostError}> List(Int)
fn run_failing(n) { Lookup.failing(n) }
run_mixed :: (Vector(U8), List(U8)) => List(Vector(U8))
fn run_mixed(a, b) { Lookup.mixed(a, b) }
run_carry :: ([Items(List(String)), Empty]) => [Items(List(String)), Empty]
fn run_carry(value) { Lookup.carry(value) }
run_grid :: (List(List(Int))) => List(List(Int))
fn run_grid(value) { Lookup.grid(value) }
run_ints :: (List(Int)) => List(Int)
fn run_ints(value) { Lookup.ints(value) }
run_vints :: (Vector(Int)) => Vector(Int)
fn run_vints(value) { Lookup.vints(value) }
echo_rows :: (List(${ROW})) => List(${ROW})
fn echo_rows(value) { value }
echo_scores :: (Vector(Float)) => Vector(Float)
fn echo_scores(value) { value }
echo_grid :: (List(List(String))) => List(List(String))
fn echo_grid(value) { value }
`;

const HOSTED = [
    'rows',
    'scores',
    'found',
    'failing',
    'mixed',
    'carry',
    'grid',
    'ints',
    'vints',
] as const;
const EXPORTS = [...HOSTED.map((name) => `run_${name}`), 'echo_rows', 'echo_scores', 'echo_grid'];

const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/** Emit the corpus for the Go profile. */
function emitCorpus(optimize: boolean): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': HOST_MODULE },
        operations: HOSTED.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name })),
        profile: 'go-native',
        target: goNativeTarget,
    });
    fixture.spec.allowBoundaryLists = true;
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: `Op${pascal(HOSTED[n]!)}`,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: `Run${pascal(EXPORTS[n]!.replace(/^run_/, ''))}`,
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, { optimization: { optimize } });
}

const bindingsSource = (emitted: EmittedBoundary): string =>
    emitted.files.find((f) => f.path === 'laminar_generated/bindings/bindings.go')!.text;

function stage(emitted: EmittedBoundary): string {
    const root = mkdtempSync(join(tmpdir(), 'boundary-go-lists-'));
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

/** The Go type names the host needs, read from the generated bindings. */
function declaredTypes(source: string) {
    const unions = new Map<string, string>();
    for (const match of source.matchAll(/\/\/ wire union ([0-9a-f]+)\n\/\/ cases: ([^\n]*)\n/g))
        unions.set(match[2]!, `LmU_${match[1]}`);
    const found = unions.get('1=Found, 2=Missing');
    if (!found) throw Error('No Found/Missing union');
    let row: string | undefined;
    for (const match of source.matchAll(/type (Lm_[0-9a-f]+) struct \{\n([^}]*)\}/g))
        if (
            match[2]!
                .trim()
                .split('\n')
                .map((line) => line.trim().split(/\s+/)[0])
                .join(',') === 'F_6964,F_6e616d65'
        )
            row = match[1]!;
    if (!row) throw Error('No row record');
    const error = /type LmOpFailingOutcome = Outcome\[\[\]int64, (\w+)\]/.exec(source)?.[1];
    if (!error) throw Error('No failing outcome');
    const carry = /OpCarry\(a0 (\w+)\)/.exec(source)?.[1];
    if (!carry) throw Error('No carry argument');
    return { row, found, error, carry };
}

const MAIN = (t: ReturnType<typeof declaredTypes>) => String.raw`
package main

import (
	"fmt"
	"os"
	"strconv"

	"host/laminar_generated/bindings"
)

type Row = bindings.${t.row}
type Found = bindings.${t.found}
type LookupErr = bindings.${t.error}

func found(s string) Found { return bindings.${t.found}_Found(s) }
func missing() Found       { return bindings.${t.found}_Missing() }

func must(ok bool, what string) {
	if !ok {
		fmt.Fprintln(os.Stderr, "FAILED: "+what)
		os.Exit(1)
	}
}

var bad = string([]byte{0xC3, 0x28})

func makeRows(n int) []Row {
	rows := make([]Row, n)
	for i := range rows {
		rows[i] = Row{F_6964: int64(i) * 10, F_6e616d65: "row-" + strconv.Itoa(i)}
	}
	return rows
}

func checkRows(rows []Row, n int, suffix string, bump int64) bool {
	if len(rows) != n {
		return false
	}
	for i, row := range rows {
		if row.F_6964 != int64(i)*10+bump || row.F_6e616d65 != "row-"+strconv.Itoa(i)+suffix {
			return false
		}
	}
	return true
}

type host struct {
	mode     string
	calls    int
	rows     []Row
	given    []Row
	ints     []int64
	panicked bool
}

func (h *host) OpRows(a0 []Row) bindings.LmOpRowsOutcome {
	h.calls++
	h.rows = a0
	ok := func(v []Row) bindings.LmOpRowsOutcome {
		return bindings.LmOpRowsOutcome{Status: bindings.StatusOk, Value: v}
	}
	switch h.mode {
	case "nil":
		return ok(nil)
	case "empty":
		return ok([]Row{})
	case "fault":
		return bindings.LmOpRowsOutcome{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "rows unavailable"}}
	case "panic":
		h.panicked = true
		panic("host exploded")
	}
	out := make([]Row, len(a0))
	for i, row := range a0 {
		out[i] = Row{F_6964: row.F_6964 + 1, F_6e616d65: row.F_6e616d65 + "!"}
	}
	if h.mode == "badrow" && len(out) > 2 {
		out[2].F_6e616d65 = bad
	}
	h.given = out
	return ok(out)
}

func (h *host) OpScores(a0 []float64) bindings.LmOpScoresOutcome {
	h.calls++
	out := make([]float64, len(a0))
	for i, v := range a0 {
		out[i] = v * 2
	}
	return bindings.LmOpScoresOutcome{Status: bindings.StatusOk, Value: out}
}

// Found becomes Missing and Missing becomes Found("filled").
func (h *host) OpFound(a0 []Found) bindings.LmOpFoundOutcome {
	h.calls++
	out := make([]Found, len(a0))
	for i, v := range a0 {
		if bindings.${t.found}__Is_Found(v) {
			out[i] = missing()
		} else {
			out[i] = found("filled")
		}
	}
	if h.mode == "badtag" && len(out) > 1 {
		out[1].Case = 9
	}
	return bindings.LmOpFoundOutcome{Status: bindings.StatusOk, Value: out}
}

func (h *host) OpFailing(a0 int64) bindings.LmOpFailingOutcome {
	h.calls++
	declared := func(e LookupErr) bindings.LmOpFailingOutcome {
		return bindings.LmOpFailingOutcome{Status: bindings.StatusDeclaredError, Error: e}
	}
	switch h.mode {
	case "broken":
		return declared(LookupErr{Case: 1, C1V0: "boom"})
	case "listed":
		return declared(LookupErr{Case: 2, C2V0: []string{"one", "two", "three"}})
	case "listedbad":
		return declared(LookupErr{Case: 2, C2V0: []string{"fine", bad}})
	}
	out := make([]int64, a0)
	for i := range out {
		out[i] = a0 + int64(i)
	}
	return bindings.LmOpFailingOutcome{Status: bindings.StatusOk, Value: out}
}

func (h *host) OpMixed(a0 []byte, a1 []uint8) bindings.LmOpMixedOutcome {
	h.calls++
	return bindings.LmOpMixedOutcome{Status: bindings.StatusOk, Value: [][]byte{append([]byte(nil), a0...), append([]byte(nil), a1...), nil}}
}

func (h *host) OpCarry(a0 bindings.${t.carry}) bindings.LmOpCarryOutcome {
	h.calls++
	if items, ok := bindings.LmOpCarryArg0__Get_Items(a0); ok {
		out := make([]string, len(items))
		for i, s := range items {
			out[len(items)-1-i] = s
		}
		return bindings.LmOpCarryOutcome{Status: bindings.StatusOk, Value: bindings.LmOpCarryResult_Items(out)}
	}
	must(bindings.LmOpCarryArg0__Is_Empty(a0), "carry Empty argument")
	return bindings.LmOpCarryOutcome{Status: bindings.StatusOk, Value: bindings.LmOpCarryResult_Items(nil)}
}

// Reverses the outer list and adds one to every inner element.
func (h *host) OpGrid(a0 [][]int64) bindings.LmOpGridOutcome {
	h.calls++
	out := make([][]int64, len(a0))
	for i, inner := range a0 {
		row := make([]int64, len(inner))
		for j, v := range inner {
			row[j] = v + 1
		}
		out[len(a0)-1-i] = row
	}
	return bindings.LmOpGridOutcome{Status: bindings.StatusOk, Value: out}
}

func (h *host) OpInts(a0 []int64) bindings.LmOpIntsOutcome {
	h.calls++
	h.ints = a0
	out := make([]int64, len(a0))
	for i, v := range a0 {
		out[i] = v + 1
	}
	return bindings.LmOpIntsOutcome{Status: bindings.StatusOk, Value: out}
}

func (h *host) OpVints(a0 []int64) bindings.LmOpVintsOutcome {
	h.calls++
	out := make([]int64, len(a0))
	for i, v := range a0 {
		out[i] = -v
	}
	return bindings.LmOpVintsOutcome{Status: bindings.StatusOk, Value: out}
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
	// A list of records through a host that returns a new list: both directions.
	for n := 0; n <= 3; n++ {
		h := &host{}
		instance := start(h)
		out := instance.RunRows(bindings.LmRunRowsArgs{A0: makeRows(n)})
		must(out.Status == bindings.StatusOk && checkRows(out.Value, n, "!", 1), "rows round trip "+strconv.Itoa(n))
		must(h.calls == 1 && checkRows(h.rows, n, "", 0), "the host saw the input list")
		finish(instance)
	}
	// Many elements, far past any recursion limit, through both a cons chain and back.
	for _, n := range []int{1000, 8001, 100000} {
		h := &host{}
		instance := start(h)
		out := instance.RunRows(bindings.LmRunRowsArgs{A0: makeRows(n)})
		must(out.Status == bindings.StatusOk && checkRows(out.Value, n, "!", 1), "large rows "+strconv.Itoa(n))
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunEcho_rows(bindings.LmRunEchoRowsArgs{A0: makeRows(50000)})
		must(out.Status == bindings.StatusOk && checkRows(out.Value, 50000, "", 0), "large echo")
		finish(instance)
	}

	// nil and empty are both the empty list, in both directions.
	for _, mode := range []string{"nil", "empty"} {
		instance := start(&host{mode: mode})
		out := instance.RunRows(bindings.LmRunRowsArgs{A0: []Row{}})
		must(out.Status == bindings.StatusOk && len(out.Value) == 0, "host "+mode+" result")
		finish(instance)
	}
	{
		h := &host{}
		instance := start(h)
		out := instance.RunRows(bindings.LmRunRowsArgs{A0: nil})
		must(out.Status == bindings.StatusOk && len(out.Value) == 0 && len(h.rows) == 0, "nil argument")
		finish(instance)
		instance = start(h)
		out = instance.RunRows(bindings.LmRunRowsArgs{A0: []Row{}})
		must(out.Status == bindings.StatusOk && len(out.Value) == 0, "empty argument")
		finish(instance)
	}

	// Aliasing: the program's list never shares storage with either side's slice.
	{
		h := &host{}
		instance := start(h)
		input := makeRows(4)
		out := instance.RunRows(bindings.LmRunRowsArgs{A0: input})
		must(out.Status == bindings.StatusOk, "alias status")
		must(&h.rows[0] != &input[0], "the program's argument does not alias the caller's slice")
		must(&out.Value[0] != &h.given[0], "the result does not alias the host's slice")
		for i := range input {
			input[i] = Row{F_6964: -1, F_6e616d65: "mutated"}
		}
		for i := range h.given {
			h.given[i] = Row{F_6964: -2, F_6e616d65: "mutated"}
		}
		must(checkRows(out.Value, 4, "!", 1), "mutating either source leaves the result alone")
		finish(instance)
	}
	{
		// Two results from one instance do not share storage either.
		input := makeRows(3)
		instance := start(&host{})
		first := instance.RunEcho_rows(bindings.LmRunEchoRowsArgs{A0: input})
		finish(instance)
		instance = start(&host{})
		second := instance.RunEcho_rows(bindings.LmRunEchoRowsArgs{A0: input})
		must(first.Status == bindings.StatusOk && second.Status == bindings.StatusOk, "echo twice")
		must(&first.Value[0] != &second.Value[0], "separate result slices")
		first.Value[1] = Row{F_6964: 999, F_6e616d65: "changed"}
		must(checkRows(second.Value, 3, "", 0), "mutating the first result leaves the second alone")
		finish(instance)
		instance = start(&host{})
		again := instance.RunEcho_rows(bindings.LmRunEchoRowsArgs{A0: input})
		must(checkRows(again.Value, 3, "", 0), "a later call is unaffected")
		finish(instance)
	}

	// Invalid input: a bad string at element k is a fatal invalid-value and the host never runs.
	for _, k := range []int{0, 3, 4} {
		h := &host{}
		instance := start(h)
		rows := makeRows(5)
		rows[k].F_6e616d65 = bad
		out := instance.RunRows(bindings.LmRunRowsArgs{A0: rows})
		fatal(out.Status, out.Failure, "invalid-value", "bad input element "+strconv.Itoa(k))
		must(h.calls == 0, "the host never ran")
		again := instance.RunRows(bindings.LmRunRowsArgs{A0: makeRows(1)})
		must(again.Status == bindings.StatusLifecycleError, "lifecycle after validation failure")
		finish(instance)
	}
	{
		instance := start(&host{mode: "badrow"})
		out := instance.RunRows(bindings.LmRunRowsArgs{A0: makeRows(5)})
		fatal(out.Status, out.Failure, "invalid-value", "bad host element")
		finish(instance)
	}
	// Host faults and panics keep their own classification.
	{
		instance := start(&host{mode: "fault"})
		out := instance.RunRows(bindings.LmRunRowsArgs{A0: makeRows(2)})
		fatal(out.Status, out.Failure, "host-fault", "host fault")
		must(out.Failure.Message == "rows unavailable", "host fault message")
		finish(instance)
	}
	{
		h := &host{mode: "panic"}
		instance := start(h)
		out := instance.RunRows(bindings.LmRunRowsArgs{A0: makeRows(2)})
		must(h.panicked && out.Status == bindings.StatusFatal && out.Failure != nil && out.Failure.Code != "invalid-value", "host panic keeps its own classification")
		again := instance.RunRows(bindings.LmRunRowsArgs{A0: nil})
		must(again.Status == bindings.StatusLifecycleError, "lifecycle after failure")
		finish(instance)
	}

	// Vector(Float).
	{
		instance := start(&host{})
		out := instance.RunScores(bindings.LmRunScoresArgs{A0: []float64{1.5, -2, 0.25}})
		must(out.Status == bindings.StatusOk && len(out.Value) == 3 && out.Value[0] == 3 && out.Value[1] == -4 && out.Value[2] == 0.5, "scores")
		finish(instance)
		instance = start(&host{})
		out = instance.RunScores(bindings.LmRunScoresArgs{A0: nil})
		must(out.Status == bindings.StatusOk && len(out.Value) == 0, "empty scores")
		finish(instance)
		instance = start(&host{})
		echoed := instance.RunEcho_scores(bindings.LmRunEchoScoresArgs{A0: []float64{1, 2}})
		must(echoed.Status == bindings.StatusOk && len(echoed.Value) == 2 && echoed.Value[1] == 2, "echoed scores")
		finish(instance)
	}
	// List(Int) and Vector(Int) share a wire form but not a container.
	{
		h := &host{}
		instance := start(h)
		input := []int64{5, 6, 7}
		out := instance.RunInts(bindings.LmRunIntsArgs{A0: input})
		must(out.Status == bindings.StatusOk && len(out.Value) == 3 && out.Value[0] == 6 && out.Value[2] == 8, "List(Int)")
		must(&h.ints[0] != &input[0], "List(Int) argument does not alias")
		finish(instance)
		instance = start(h)
		vout := instance.RunVints(bindings.LmRunVintsArgs{A0: input})
		must(vout.Status == bindings.StatusOk && len(vout.Value) == 3 && vout.Value[0] == -5 && vout.Value[2] == -7, "Vector(Int)")
		finish(instance)
	}

	// A list of unions in both directions, including an invalid case at element k.
	{
		instance := start(&host{})
		out := instance.RunFound(bindings.LmRunFoundArgs{A0: []Found{found("a"), missing(), found("b")}})
		must(out.Status == bindings.StatusOk && len(out.Value) == 3, "found status")
		must(bindings.${t.found}__Is_Missing(out.Value[0]), "first becomes Missing")
		s, ok := bindings.${t.found}__Get_Found(out.Value[1])
		must(ok && s == "filled", "Missing becomes Found")
		must(bindings.${t.found}__Is_Missing(out.Value[2]), "third becomes Missing")
		finish(instance)
	}
	for _, k := range []int{0, 1, 2, 3} {
		h := &host{}
		instance := start(h)
		input := []Found{found("a"), found("b"), found("c"), found("d")}
		input[k].Case = 99
		out := instance.RunFound(bindings.LmRunFoundArgs{A0: input})
		fatal(out.Status, out.Failure, "invalid-value", "union list with an invalid case at "+strconv.Itoa(k))
		must(h.calls == 0, "the host never ran")
		finish(instance)
	}
	{
		instance := start(&host{})
		input := []Found{found("a"), found(bad), found("c")}
		out := instance.RunFound(bindings.LmRunFoundArgs{A0: input})
		fatal(out.Status, out.Failure, "invalid-value", "union list with an invalid payload")
		finish(instance)
	}
	{
		instance := start(&host{mode: "badtag"})
		out := instance.RunFound(bindings.LmRunFoundArgs{A0: []Found{missing(), missing(), missing()}})
		fatal(out.Status, out.Failure, "invalid-value", "host union list with a bad case")
		finish(instance)
	}

	// A list inside a checked-error payload next to a real declared error.
	{
		instance := start(&host{mode: "broken"})
		out := instance.RunFailing(bindings.LmRunFailingArgs{A0: 2})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 1 && out.Error.C1V0 == "boom", "declared Broken")
		must(out.Error.C2V0 == nil, "inactive list payload is nil")
		finish(instance)
	}
	{
		instance := start(&host{mode: "listed"})
		out := instance.RunFailing(bindings.LmRunFailingArgs{A0: 2})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 2, "declared Listed")
		must(len(out.Error.C2V0) == 3 && out.Error.C2V0[0] == "one" && out.Error.C2V0[2] == "three", "list in an error payload")
		finish(instance)
	}
	{
		instance := start(&host{mode: "listedbad"})
		out := instance.RunFailing(bindings.LmRunFailingArgs{A0: 2})
		fatal(out.Status, out.Failure, "invalid-value", "error payload list with an invalid element")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunFailing(bindings.LmRunFailingArgs{A0: 3})
		must(out.Status == bindings.StatusOk && len(out.Value) == 3 && out.Value[0] == 3 && out.Value[2] == 5, "failing ok result")
		finish(instance)
	}

	// Vector(U8) beside List(U8), and a list of byte vectors.
	{
		instance := start(&host{})
		out := instance.RunMixed(bindings.LmRunMixedArgs{A0: []byte{1, 2, 3}, A1: []uint8{4, 5}})
		must(out.Status == bindings.StatusOk && len(out.Value) == 3, "mixed status")
		must(string(out.Value[0]) == string([]byte{1, 2, 3}) && string(out.Value[1]) == string([]byte{4, 5}) && len(out.Value[2]) == 0, "mixed values")
		finish(instance)
	}

	// A union that carries a list.
	{
		instance := start(&host{})
		out := instance.RunCarry(bindings.LmRunCarryArgs{A0: bindings.LmRunCarryArg0_Items([]string{"a", "b", "c"})})
		items, ok := bindings.LmRunCarryResult__Get_Items(out.Value)
		must(out.Status == bindings.StatusOk && ok && len(items) == 3 && items[0] == "c" && items[2] == "a", "union carrying a list")
		finish(instance)
		instance = start(&host{})
		out = instance.RunCarry(bindings.LmRunCarryArgs{A0: bindings.LmRunCarryArg0_Empty()})
		items, ok = bindings.LmRunCarryResult__Get_Items(out.Value)
		must(out.Status == bindings.StatusOk && ok && len(items) == 0, "Empty carries an empty list")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunCarry(bindings.LmRunCarryArgs{A0: bindings.LmRunCarryArg0_Items([]string{"a", bad})})
		fatal(out.Status, out.Failure, "invalid-value", "union carrying an invalid list element")
		finish(instance)
	}

	// Lists of lists.
	{
		instance := start(&host{})
		out := instance.RunGrid(bindings.LmRunGridArgs{A0: [][]int64{{1, 2}, nil, {3}}})
		must(out.Status == bindings.StatusOk && len(out.Value) == 3, "grid status")
		must(len(out.Value[0]) == 1 && out.Value[0][0] == 4 && len(out.Value[1]) == 0 && len(out.Value[2]) == 2 && out.Value[2][1] == 3, "grid values")
		finish(instance)
		instance = start(&host{})
		echoed := instance.RunEcho_grid(bindings.LmRunEchoGridArgs{A0: [][]string{{"x"}, {}, {"y", "z"}}})
		must(echoed.Status == bindings.StatusOk && len(echoed.Value) == 3 && echoed.Value[2][1] == "z" && len(echoed.Value[1]) == 0, "echoed grid")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.RunEcho_grid(bindings.LmRunEchoGridArgs{A0: [][]string{{"x"}, {"y", bad}}})
		fatal(out.Status, out.Failure, "invalid-value", "nested list with an invalid element")
		finish(instance)
	}
	fmt.Println("OK")
}
`;

describe('Go lists: generated bindings', () => {
    it('spells lists as plain slices and declares no list type', () => {
        const source = bindingsSource(emitCorpus(true));
        const types = declaredTypes(source);
        expect(source).toContain(`OpRows(a0 []${types.row}) LmOpRowsOutcome`);
        expect(source).toContain('OpScores(a0 []float64) LmOpScoresOutcome');
        expect(source).toContain(`OpFound(a0 []${types.found}) LmOpFoundOutcome`);
        expect(source).toContain('OpGrid(a0 [][]int64) LmOpGridOutcome');
        expect(source).toContain('OpMixed(a0 []byte, a1 []uint8) LmOpMixedOutcome');
        expect(source).toContain(`A0 []${types.row} // parameter 0`);
        expect(source).toContain('C2V0 []string // Listed');
        expect(source).not.toMatch(/type Lm_[0-9a-f]+ \[\]/);
    });

    it('emits the same API with optimization on and off', () => {
        expect(bindingsSource(emitCorpus(false))).toBe(bindingsSource(emitCorpus(true)));
    });
});

describe('Go lists: conformance', () => {
    for (const optimize of [false, true])
        it(`converts lists in both directions (optimized=${optimize})`, () => {
            if (!backendAvailable('go')) {
                // Recorded explicitly: without a Go toolchain this proves emission only.
                console.warn('Go toolchain unavailable: go-lists conformance not executed');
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
