// Platform unions 07 stage 4: `Option(t)` across the Go boundary. A real Go host passes and
// receives the ordinary generated nominal-sum union (`LmU_<fp>`, with `_Some`/`_None` and the
// `__Get_`/`__Is_` helpers). `Option(String)` and `Option(Option(String))` are boxed by value; an
// `Option` of a recursive type is `Some(*Chain)` or `Some(Tree)` by value, and a recursive link
// holds its `Option(Chain)` by pointer. The converters must copy in both directions, check for nil
// pointer holes, count recursion against `lmWireMaxDepth`, and refuse invalid tags and payloads
// with the existing classifications. Nothing here is an `Option`-specific path.
import { afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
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
    if (process.env.LAMINAR_REQUIRE_GO_OPTION)
        throw Error(`LAMINAR_REQUIRE_GO_OPTION: go-native is unavailable (${unavailable})`);
    console.warn(
        `[go-options] UNAVAILABLE go-native: ${unavailable}. The conformance cases did not run.`,
    );
}

// The checked-error alias carries an Option payload in one case and an Option(Tree) in the other.
const HOST_MODULE = `alias HostError = [Broken(Option(String)), Bad(Option(Lookup.Tree))]
type Lookup = {}
impl Lookup {
    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Chain = [End, Link(Int, Option(Chain))]
    type Rec = {name: Option(String), kids: List(Option(Int))}
    type Choice = [Fine(Int), Broke(Option(String))]
    maybe :: (Option(String)) => Option(String)
    fn maybe(o) { o }
    nest :: (Option(Option(String))) => Option(Option(String))
    fn nest(o) { o }
    rec :: (Rec) => Rec
    fn rec(r) { r }
    listOpt :: (List(Option(Int))) => List(Option(Int))
    fn listOpt(xs) { xs }
    tree :: (Option(Tree)) => Option(Tree)
    fn tree(t) { t }
    chain :: (Chain) => Chain
    fn chain(c) { c }
    failing :: (Int) ={HostError}> Option(Tree)
    fn failing(n) { Some(Leaf(n)) }
}
echoMaybe :: (Option(String)) => Option(String)
fn echoMaybe(o) { o }
echoNest :: (Option(Option(String))) => Option(Option(String))
fn echoNest(o) { o }
echoRec :: (Lookup.Rec) => Lookup.Rec
fn echoRec(r) { r }
echoListOpt :: (List(Option(Int))) => List(Option(Int))
fn echoListOpt(xs) { xs }
echoTree :: (Option(Lookup.Tree)) => Option(Lookup.Tree)
fn echoTree(t) { t }
echoChain :: (Lookup.Chain) => Lookup.Chain
fn echoChain(c) { c }
echoChoice :: (Lookup.Choice) => Lookup.Choice
fn echoChoice(c) { c }
runMaybe :: (Option(String)) => Option(String)
fn runMaybe(o) { Lookup.maybe(o) }
runNest :: (Option(Option(String))) => Option(Option(String))
fn runNest(o) { Lookup.nest(o) }
runRec :: (Lookup.Rec) => Lookup.Rec
fn runRec(r) { Lookup.rec(r) }
runListOpt :: (List(Option(Int))) => List(Option(Int))
fn runListOpt(xs) { Lookup.listOpt(xs) }
runTree :: (Option(Lookup.Tree)) => Option(Lookup.Tree)
fn runTree(t) { Lookup.tree(t) }
runChain :: (Lookup.Chain) => Lookup.Chain
fn runChain(c) { Lookup.chain(c) }
runFailing :: (Int) ={HostError}> Option(Lookup.Tree)
fn runFailing(n) { Lookup.failing(n) }
`;

const HOSTED = ['maybe', 'nest', 'rec', 'listOpt', 'tree', 'chain', 'failing'] as const;
const EXPORTS = [
    'echoMaybe',
    'echoNest',
    'echoRec',
    'echoListOpt',
    'echoTree',
    'echoChain',
    'echoChoice',
    'runMaybe',
    'runNest',
    'runRec',
    'runListOpt',
    'runTree',
    'runChain',
    'runFailing',
];

const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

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
                symbol: pascal(EXPORTS[n]!),
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}

const file = (emitted: EmittedBoundary, name: 'bindings' | 'program'): string =>
    emitted.files.find((f) => f.path === `laminar_generated/bindings/${name}.go`)!.text;

function stage(emitted: EmittedBoundary): string {
    const root = mkdtempSync(join(tmpdir(), 'boundary-go-options-'));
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

/**
 * The generated names the host needs but the aliases do not give it: the Tree union, the record,
 * Option(Int), Option(Chain) (the pointer a link holds) and the checked-error type.
 */
function declaredTypes(source: string) {
    const tree = /func (LmU_[0-9a-f]+)_Branch\(v0 \[\]\1\)/.exec(source)?.[1];
    const rec = /LmOpRecOutcome = Outcome\[(Lm_[0-9a-f]+), /.exec(source)?.[1];
    const optInt = /LmOpListOptOutcome = Outcome\[\[\](LmU_[0-9a-f]+), /.exec(source)?.[1];
    const optChain = /func LmEchoChainArg0_Link\(v0 int64, v1 \*(LmU_[0-9a-f]+)\)/.exec(
        source,
    )?.[1];
    const error = /LmOpFailingOutcome = Outcome\[\w+, (\w+)\]/.exec(source)?.[1];
    if (!tree || !rec || !optInt || !optChain || !error)
        throw Error('generated declarations not found');
    return { tree, rec, optInt, optChain, error };
}

type Declared = ReturnType<typeof declaredTypes>;

const MAX = LM_WIRE_MAX_DEPTH;

const MAIN = (t: Declared) => String.raw`
package main

import (
	"fmt"
	"os"
	"reflect"
	"runtime/debug"
	"strconv"

	"host/laminar_generated/bindings"
)

const maxDepth = ${MAX}

type Tree = bindings.${t.tree}
type OptTree = bindings.LmEchoTreeArg0
type OptStr = bindings.LmEchoMaybeArg0
type OptOptStr = bindings.LmEchoNestArg0
type OptInt = bindings.${t.optInt}
type Rec = bindings.${t.rec}
type Choice = bindings.LmEchoChoiceArg0
type Chain = bindings.LmEchoChainArg0
type OptChain = bindings.${t.optChain}
type HostErr = bindings.${t.error}

func must(ok bool, what string) {
	if !ok {
		fmt.Fprintln(os.Stderr, "FAILED: "+what)
		os.Exit(1)
	}
}

var bad = string([]byte{0xC3, 0x28})

func same(a, b any) bool { return reflect.DeepEqual(a, b) }

// ---- builders ----

func some(s string) OptStr { return bindings.LmEchoMaybeArg0_Some(s) }
func none() OptStr         { return bindings.LmEchoMaybeArg0_None() }
func nestSome(o OptStr) OptOptStr { return bindings.LmEchoNestArg0_Some(o) }
func nestNone() OptOptStr         { return bindings.LmEchoNestArg0_None() }
func intSome(n int64) OptInt { return bindings.${t.optInt}_Some(n) }
func intNone() OptInt        { return bindings.${t.optInt}_None() }

func leaf(n int64) Tree { return bindings.${t.tree}_Leaf(n) }
func branch(kids ...Tree) Tree { return bindings.${t.tree}_Branch(kids) }
func someTree(t Tree) OptTree { return bindings.LmEchoTreeArg0_Some(t) }
func noTree() OptTree { return bindings.LmEchoTreeArg0_None() }

// treeOf returns the tree inside a Some, or a Leaf(-1000) marker when the option is None.
func treeOf(o OptTree) Tree {
	t, ok := bindings.LmEchoTreeArg0__Get_Some(o)
	if !ok {
		return leaf(-1000)
	}
	return t
}

func end() Chain { return bindings.LmEchoChainArg0_End() }

// linkTo is a link whose option holds next.
func linkTo(v int64, next Chain) Chain {
	n := next
	opt := bindings.${t.optChain}_Some(&n)
	return bindings.LmEchoChainArg0_Link(v, &opt)
}

// chainOf builds n links (1..n from the outside in) above a bottom value: n+1 chain values in all.
func chainOf(n int, bottom Chain) Chain {
	c := bottom
	for i := n; i >= 1; i-- {
		c = linkTo(int64(i), c)
	}
	return c
}

// links counts the links of a chain and checks their values; -1 when malformed. A link whose option
// is None ends the chain, as End does.
func links(c Chain) int {
	n := 0
	for {
		if bindings.LmEchoChainArg0__Is_End(c) {
			return n
		}
		v, opt, ok := bindings.LmEchoChainArg0__Get_Link(c)
		if !ok {
			return -1
		}
		n++
		if v != int64(n) || opt == nil {
			return -1
		}
		next, isSome := bindings.${t.optChain}__Get_Some(*opt)
		if !isSome {
			return n
		}
		if next == nil {
			return -1
		}
		c = *next
	}
}

// nested wraps a bottom tree in b branches with one child each: b+1 levels over a Leaf.
func nested(b int, bottom Tree) Tree {
	t := bottom
	for i := 0; i < b; i++ {
		t = branch(t)
	}
	return t
}

// depthOf follows the only child of each branch; the number of branches, or -1.
func depthOf(t Tree) int {
	n := 0
	for {
		kids, ok := bindings.${t.tree}__Get_Branch(t)
		if !ok {
			if _, isLeaf := bindings.${t.tree}__Get_Leaf(t); !isLeaf {
				return -1
			}
			return n
		}
		if len(kids) != 1 {
			return -1
		}
		n++
		t = kids[0]
	}
}

func leaves(t Tree) int {
	if _, ok := bindings.${t.tree}__Get_Leaf(t); ok {
		return 1
	}
	kids, _ := bindings.${t.tree}__Get_Branch(t)
	n := 0
	for _, k := range kids {
		n += leaves(k)
	}
	return n
}

// ---- the host ----

type host struct {
	mode        string
	calls       int
	panicked    bool
	gotMaybe    OptStr
	gotNest     OptOptStr
	gotRec      Rec
	gotList     []OptInt
	gotTree     OptTree
	gotChain    Chain
	givenTree   OptTree
	givenChain  Chain
	presetMaybe OptStr
	presetNest  OptOptStr
	presetRec   Rec
	presetList  []OptInt
	presetTree  OptTree
	presetChain Chain
	failMode    string
	failTree    OptTree
}

func (h *host) enter() {
	h.calls++
	if h.mode == "panic" {
		h.panicked = true
		panic("host exploded")
	}
}

func fault[T any]() bindings.Outcome[T, struct{}] {
	return bindings.Outcome[T, struct{}]{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "tree unavailable"}}
}

func (h *host) OpMaybe(a0 OptStr) bindings.LmOpMaybeOutcome {
	h.enter()
	h.gotMaybe = a0
	switch h.mode {
	case "zero":
		return bindings.LmOpMaybeOutcome{Status: bindings.StatusOk}
	case "preset":
		return bindings.LmOpMaybeOutcome{Status: bindings.StatusOk, Value: h.presetMaybe}
	}
	return bindings.LmOpMaybeOutcome{Status: bindings.StatusOk, Value: a0}
}

func (h *host) OpNest(a0 OptOptStr) bindings.LmOpNestOutcome {
	h.enter()
	h.gotNest = a0
	if h.mode == "preset" {
		return bindings.LmOpNestOutcome{Status: bindings.StatusOk, Value: h.presetNest}
	}
	return bindings.LmOpNestOutcome{Status: bindings.StatusOk, Value: a0}
}

func (h *host) OpRec(a0 Rec) bindings.LmOpRecOutcome {
	h.enter()
	h.gotRec = a0
	if h.mode == "preset" {
		return bindings.LmOpRecOutcome{Status: bindings.StatusOk, Value: h.presetRec}
	}
	return bindings.LmOpRecOutcome{Status: bindings.StatusOk, Value: a0}
}

func (h *host) OpListOpt(a0 []OptInt) bindings.LmOpListOptOutcome {
	h.enter()
	h.gotList = a0
	if h.mode == "preset" {
		return bindings.LmOpListOptOutcome{Status: bindings.StatusOk, Value: h.presetList}
	}
	return bindings.LmOpListOptOutcome{Status: bindings.StatusOk, Value: a0}
}

func (h *host) OpTree(a0 OptTree) bindings.LmOpTreeOutcome {
	if h.mode == "fault" {
		h.calls++
		return fault[OptTree]()
	}
	h.enter()
	h.gotTree = a0
	if h.mode == "preset" {
		return bindings.LmOpTreeOutcome{Status: bindings.StatusOk, Value: h.presetTree}
	}
	if h.mode == "zero" {
		return bindings.LmOpTreeOutcome{Status: bindings.StatusOk}
	}
	// The host builds its own copy of the value it was given.
	if t, ok := bindings.LmEchoTreeArg0__Get_Some(a0); ok {
		h.givenTree = someTree(t)
	} else {
		h.givenTree = noTree()
	}
	return bindings.LmOpTreeOutcome{Status: bindings.StatusOk, Value: h.givenTree}
}

func (h *host) OpChain(a0 Chain) bindings.LmOpChainOutcome {
	h.enter()
	h.gotChain = a0
	if h.mode == "preset" {
		return bindings.LmOpChainOutcome{Status: bindings.StatusOk, Value: h.presetChain}
	}
	h.givenChain = chainOf(links(a0), end())
	return bindings.LmOpChainOutcome{Status: bindings.StatusOk, Value: h.givenChain}
}

func (h *host) OpFailing(a0 int64) bindings.LmOpFailingOutcome {
	h.enter()
	switch h.failMode {
	case "broken":
		return bindings.LmOpFailingOutcome{Status: bindings.StatusDeclaredError, Error: HostErr{Case: 2, C2V0: some("boom")}}
	case "bad":
		return bindings.LmOpFailingOutcome{Status: bindings.StatusDeclaredError, Error: HostErr{Case: 1, C1V0: h.failTree}}
	}
	return bindings.LmOpFailingOutcome{Status: bindings.StatusOk, Value: someTree(leaf(a0))}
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

func invalid(status bindings.Status, failure *bindings.Fatal, what string) {
	fatal(status, failure, "invalid-value", what)
}

// Each echo runs an exported function that returns what it is given, on a fresh instance.
func echoMaybe(o OptStr) bindings.LmEchoMaybeOutcome {
	instance := start(&host{})
	defer finish(instance)
	return instance.EchoMaybe(bindings.LmEchoMaybeArgs{A0: o})
}

func echoNest(o OptOptStr) bindings.LmEchoNestOutcome {
	instance := start(&host{})
	defer finish(instance)
	return instance.EchoNest(bindings.LmEchoNestArgs{A0: o})
}

func echoTree(o OptTree) bindings.LmEchoTreeOutcome {
	instance := start(&host{})
	defer finish(instance)
	return instance.EchoTree(bindings.LmEchoTreeArgs{A0: o})
}

func echoChain(c Chain) bindings.LmEchoChainOutcome {
	instance := start(&host{})
	defer finish(instance)
	return instance.EchoChain(bindings.LmEchoChainArgs{A0: c})
}

func main() {
	// A converter that did not stop at the cap would overflow this.
	debug.SetMaxStack(16 << 20)

	// ---- Some and None round trip, directly and through a host ----
	for _, o := range []OptStr{none(), some(""), some("héllo ✓")} {
		out := echoMaybe(o)
		must(out.Status == bindings.StatusOk && same(out.Value, o), "Option(String) echo "+strconv.Itoa(int(out.Value.Case)))
	}
	{
		h := &host{}
		instance := start(h)
		out := instance.RunMaybe(bindings.LmRunMaybeArgs{A0: some("hi")})
		must(out.Status == bindings.StatusOk && same(out.Value, some("hi")) && same(h.gotMaybe, some("hi")) && h.calls == 1, "Some through a host")
		finish(instance)
		h = &host{}
		instance = start(h)
		out = instance.RunMaybe(bindings.LmRunMaybeArgs{A0: none()})
		must(out.Status == bindings.StatusOk && same(out.Value, none()) && same(h.gotMaybe, none()) && h.calls == 1, "None through a host")
		finish(instance)

		// The host's result comes back as the host made it, not as the program passed it in.
		h = &host{mode: "preset", presetMaybe: none()}
		instance = start(h)
		out = instance.RunMaybe(bindings.LmRunMaybeArgs{A0: some("x")})
		must(out.Status == bindings.StatusOk && same(out.Value, none()) && same(h.gotMaybe, some("x")), "a host that answers None")
		finish(instance)
	}

	// ---- nested options: Some(None) and None stay distinct ----
	{
		for _, o := range []OptOptStr{nestNone(), nestSome(none()), nestSome(some("inner"))} {
			instance := start(&host{})
			out := instance.EchoNest(bindings.LmEchoNestArgs{A0: o})
			must(out.Status == bindings.StatusOk && same(out.Value, o), "Option(Option(String)) echo")
			finish(instance)
		}
		must(!same(nestSome(none()), nestNone()), "Some(None) differs from None")
		h := &host{}
		instance := start(h)
		out := instance.RunNest(bindings.LmRunNestArgs{A0: nestSome(none())})
		must(out.Status == bindings.StatusOk && same(out.Value, nestSome(none())) && same(h.gotNest, nestSome(none())), "Some(None) through a host")
		must(bindings.LmEchoNestArg0__Is_Some(out.Value) && !same(out.Value, nestNone()), "Some(None) is not None on the way back")
		finish(instance)
		h = &host{}
		instance = start(h)
		out = instance.RunNest(bindings.LmRunNestArgs{A0: nestNone()})
		must(out.Status == bindings.StatusOk && same(out.Value, nestNone()) && same(h.gotNest, nestNone()), "None through a host")
		finish(instance)
		h = &host{mode: "preset", presetNest: nestSome(none())}
		instance = start(h)
		out = instance.RunNest(bindings.LmRunNestArgs{A0: nestNone()})
		must(out.Status == bindings.StatusOk && same(out.Value, nestSome(none())) && same(h.gotNest, nestNone()), "a host that answers Some(None)")
		finish(instance)
	}

	// ---- options in a record and in a list ----
	{
		rec := Rec{F_6e616d65: some("x"), F_6b696473: []OptInt{intNone(), intSome(2)}}
		empty := Rec{F_6e616d65: none()}
		for _, r := range []Rec{rec, empty} {
			instance := start(&host{})
			out := instance.EchoRec(bindings.LmEchoRecArgs{A0: r})
			must(out.Status == bindings.StatusOk && same(out.Value, r), "record with options")
			finish(instance)
		}
		h := &host{}
		instance := start(h)
		out := instance.RunRec(bindings.LmRunRecArgs{A0: rec})
		must(out.Status == bindings.StatusOk && same(out.Value, rec) && same(h.gotRec, rec), "record with options through a host")
		finish(instance)

		xs := []OptInt{intNone(), intSome(1), intSome(-1)}
		instance = start(&host{})
		listOut := instance.EchoListOpt(bindings.LmEchoListOptArgs{A0: xs})
		must(listOut.Status == bindings.StatusOk && same(listOut.Value, xs), "list of options")
		finish(instance)
		instance = start(&host{})
		listOut = instance.EchoListOpt(bindings.LmEchoListOptArgs{A0: []OptInt{}})
		must(listOut.Status == bindings.StatusOk && len(listOut.Value) == 0, "empty list of options")
		finish(instance)
		h = &host{}
		instance = start(h)
		listOut = instance.RunListOpt(bindings.LmRunListOptArgs{A0: xs})
		must(listOut.Status == bindings.StatusOk && same(listOut.Value, xs) && same(h.gotList, xs), "list of options through a host")
		finish(instance)
	}

	// ---- an option in a union payload ----
	{
		for _, c := range []Choice{bindings.LmEchoChoiceArg0_Broke(none()), bindings.LmEchoChoiceArg0_Broke(some("x")), bindings.LmEchoChoiceArg0_Fine(3)} {
			instance := start(&host{})
			out := instance.EchoChoice(bindings.LmEchoChoiceArgs{A0: c})
			must(out.Status == bindings.StatusOk && same(out.Value, c), "union with an option payload")
			finish(instance)
		}
	}

	// ---- an option in a checked-error payload, beside the other declared error ----
	{
		instance := start(&host{failMode: "broken"})
		out := instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 2 && same(out.Error.C2V0, some("boom")), "Broke(Some) error payload")
		finish(instance)
		instance = start(&host{failMode: "bad", failTree: someTree(branch(leaf(1), branch(leaf(2), branch()))) })
		out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 1 && same(out.Error.C1V0, someTree(branch(leaf(1), branch(leaf(2), branch()))) ), "Bad(Some(tree)) error payload")
		finish(instance)
		instance = start(&host{failMode: "bad", failTree: noTree()})
		out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 1 && same(out.Error.C1V0, noTree()), "Bad(None) error payload")
		finish(instance)
		instance = start(&host{})
		out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 8})
		must(out.Status == bindings.StatusOk && same(out.Value, someTree(leaf(8))), "no error, Some(Leaf(8))")
		finish(instance)
		instance = start(&host{failMode: "bad", failTree: someTree(nested(maxDepth-1, leaf(1)))})
		out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 1 && depthOf(treeOf(out.Error.C1V0)) == maxDepth-1, "an error payload option at the cap")
		finish(instance)
		instance = start(&host{failMode: "bad", failTree: someTree(nested(maxDepth, leaf(1)))})
		out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
		invalid(out.Status, out.Failure, "an error payload option over the cap")
		finish(instance)
		instance = start(&host{failMode: "bad", failTree: OptTree{Case: 88}})
		out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
		invalid(out.Status, out.Failure, "an error payload with a bad option tag")
		finish(instance)
	}

	// ---- Option(Tree): round trips ----
	{
		trees := []OptTree{noTree(), someTree(branch()), someTree(branch(leaf(5))), someTree(leaf(0)), someTree(branch(leaf(1), branch(), branch(leaf(2), branch(leaf(3))), leaf(4)))}
		for _, o := range trees {
			out := echoTree(o)
			must(out.Status == bindings.StatusOk && same(out.Value, o), "Option(Tree) echo")
		}
		next := int64(0)
		full := func(height int) Tree {
			var build func(int) Tree
			build = func(h int) Tree {
				if h == 0 {
					next++
					return leaf(next)
				}
				return branch(build(h-1), build(h-1))
			}
			return build(height)
		}
		big := someTree(full(12))
		out := echoTree(big)
		must(out.Status == bindings.StatusOk && leaves(treeOf(out.Value)) == 4096 && same(out.Value, big), "a complete binary tree in Some")

		h := &host{}
		instance := start(h)
		hosted := instance.RunTree(bindings.LmRunTreeArgs{A0: someTree(leaf(1))})
		must(hosted.Status == bindings.StatusOk && same(hosted.Value, someTree(leaf(1))) && same(h.gotTree, someTree(leaf(1))), "Some(tree) through a host")
		finish(instance)
		h = &host{}
		instance = start(h)
		hosted = instance.RunTree(bindings.LmRunTreeArgs{A0: noTree()})
		must(hosted.Status == bindings.StatusOk && same(hosted.Value, noTree()) && same(h.gotTree, noTree()), "None through a host")
		finish(instance)
	}

	// ---- Option(Tree) at and over the depth cap: levels, outermost recursive value is 1 ----
	for _, b := range []int{maxDepth - 2, maxDepth - 1} {
		out := echoTree(someTree(nested(b, leaf(7))))
		must(out.Status == bindings.StatusOk && depthOf(treeOf(out.Value)) == b, "Option(Tree) of "+strconv.Itoa(b)+" nested branches")
		h := &host{mode: "preset", presetTree: someTree(nested(b, leaf(1)))}
		instance := start(h)
		hosted := instance.RunTree(bindings.LmRunTreeArgs{A0: someTree(nested(b, leaf(7)))})
		must(hosted.Status == bindings.StatusOk && depthOf(treeOf(hosted.Value)) == b && depthOf(treeOf(h.gotTree)) == b, "hosted Option(Tree) of "+strconv.Itoa(b)+" nested branches")
		finish(instance)
	}
	for _, b := range []int{maxDepth, maxDepth + 1, 5000} {
		out := echoTree(someTree(nested(b, leaf(7))))
		invalid(out.Status, out.Failure, "Option(Tree) of "+strconv.Itoa(b)+" nested branches")
	}
	for _, b := range []int{maxDepth, maxDepth + 1} {
		h := &host{mode: "preset", presetTree: someTree(nested(b, leaf(1)))}
		instance := start(h)
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: noTree()})
		invalid(out.Status, out.Failure, "a hosted Option(Tree) result of "+strconv.Itoa(b)+" nested branches")
		must(out.Failure.Message == "invalid host result", "the host result conversion refused it: "+out.Failure.Message)
		finish(instance)
	}
	{
		// A hosted argument at the cap is accepted; the host was entered once.
		h := &host{}
		instance := start(h)
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: someTree(nested(maxDepth-1, leaf(7)))})
		must(out.Status == bindings.StatusOk && depthOf(treeOf(out.Value)) == maxDepth-1 && h.calls == 1, "hosted Option(Tree) argument and result at the cap")
		finish(instance)
	}
	// Far over the cap: the host never runs.
	{
		h := &host{}
		instance := start(h)
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: someTree(nested(300000, leaf(1)))})
		invalid(out.Status, out.Failure, "an Option(Tree) argument far over the cap")
		must(h.calls == 0, "the host never ran for an option over the cap")
		finish(instance)
	}

	// ---- an option wrapping a recursive type, and an option inside a recursive link ----
	for n := 0; n <= 12; n++ {
		out := echoChain(chainOf(n, end()))
		must(out.Status == bindings.StatusOk && links(out.Value) == n, "chain of "+strconv.Itoa(n)+" options")
	}
	{
		// A link whose option is None ends the chain on its own.
		opt := bindings.${t.optChain}_None()
		tail := bindings.LmEchoChainArg0_Link(1, &opt)
		out := echoChain(tail)
		must(out.Status == bindings.StatusOk && links(out.Value) == 1, "a None link ends the chain")
		h := &host{}
		instance := start(h)
		hosted := instance.RunChain(bindings.LmRunChainArgs{A0: chainOf(5, end())})
		must(hosted.Status == bindings.StatusOk && links(hosted.Value) == 5 && links(h.gotChain) == 5, "chain of options through a host")
		finish(instance)
	}
	// The option at each link is one level and the recursive value under it another: the cap is
	// reached after LM_WIRE_MAX_DEPTH/2 links (see the generated depth checks).
	for _, n := range []int{maxDepth/2 - 2, maxDepth/2 - 1} {
		out := echoChain(chainOf(n, end()))
		must(out.Status == bindings.StatusOk && links(out.Value) == n, "chain of "+strconv.Itoa(n)+" option links")
	}
	for _, n := range []int{maxDepth / 2, maxDepth/2 + 1, 5000} {
		out := echoChain(chainOf(n, end()))
		invalid(out.Status, out.Failure, "chain of "+strconv.Itoa(n)+" option links")
	}

	// ---- aliasing: no storage is shared with the host in either direction ----
	{
		h := &host{}
		instance := start(h)
		input := someTree(branch(leaf(1), branch(leaf(2), leaf(3)), leaf(4)))
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: input})
		must(out.Status == bindings.StatusOk, "alias status")
		want := someTree(branch(leaf(1), branch(leaf(2), leaf(3)), leaf(4)))
		must(same(out.Value, want), "the host echoes its copy back")
		// The program's argument is a copy of the caller's, and the result a copy of the host's.
		inKids, _ := bindings.${t.tree}__Get_Branch(treeOf(input))
		gotKids, _ := bindings.${t.tree}__Get_Branch(treeOf(h.gotTree))
		must(&inKids[0] != &gotKids[0], "the host's argument does not alias the caller's option")
		givenKids, _ := bindings.${t.tree}__Get_Branch(treeOf(h.givenTree))
		outKids, _ := bindings.${t.tree}__Get_Branch(treeOf(out.Value))
		must(&outKids[0] != &givenKids[0], "the result does not alias the host's option")
		// Mutate everything the host owns; the result is unchanged.
		inKids[0], inKids[1], inKids[2] = leaf(-1), leaf(-1), leaf(-1)
		givenKids[0], givenKids[1] = leaf(-2), leaf(-2)
		must(same(out.Value, want), "mutating the host's values leaves the result alone")
		finish(instance)
	}
	{
		// A chain under options: pointers are fresh on both sides.
		h := &host{}
		instance := start(h)
		input := chainOf(6, end())
		out := instance.RunChain(bindings.LmRunChainArgs{A0: input})
		must(out.Status == bindings.StatusOk && links(out.Value) == 6, "chain alias status")
		_, inOpt, _ := bindings.LmEchoChainArg0__Get_Link(input)
		_, gotOpt, _ := bindings.LmEchoChainArg0__Get_Link(h.gotChain)
		_, givenOpt, _ := bindings.LmEchoChainArg0__Get_Link(h.givenChain)
		_, outOpt, _ := bindings.LmEchoChainArg0__Get_Link(out.Value)
		must(inOpt != gotOpt, "the host's option is not the caller's")
		must(givenOpt != outOpt, "the result's option is not the host's")
		// Walk and overwrite every link the host owns, then compare.
		for c := input; ; {
			if bindings.LmEchoChainArg0__Is_End(c) {
				break
			}
			_, opt, _ := bindings.LmEchoChainArg0__Get_Link(c)
			next, _ := bindings.${t.optChain}__Get_Some(*opt)
			*opt = bindings.${t.optChain}_None()
			c = *next
		}
		must(links(out.Value) == 6, "cutting the caller's chain leaves the result whole")
		finish(instance)
	}
	{
		// The returned value after another call: results of separate calls share nothing.
		input := someTree(branch(leaf(1), branch(leaf(2))))
		first := echoTree(input)
		second := echoTree(input)
		firstKids, _ := bindings.${t.tree}__Get_Branch(treeOf(first.Value))
		secondKids, _ := bindings.${t.tree}__Get_Branch(treeOf(second.Value))
		must(&firstKids[0] != &secondKids[0], "separate result slices")
		firstKids[0], firstKids[1] = leaf(-5), leaf(-5)
		must(same(second.Value, input), "mutating the first result leaves the second alone")
		third := echoTree(input)
		must(same(third.Value, input), "a later call is unaffected")
		must(same(input, someTree(branch(leaf(1), branch(leaf(2))))), "the input was never touched")
	}
	{
		// A result outlives the instance that made it.
		instance := start(&host{})
		out := instance.EchoTree(bindings.LmEchoTreeArgs{A0: someTree(nested(50, leaf(3)))})
		finish(instance)
		must(out.Status == bindings.StatusOk && depthOf(treeOf(out.Value)) == 50, "an option result is readable after Destroy")
	}

	// ---- invalid values: validation failures, the host is not entered ----
	{
		badTag := []struct {
			name string
			opt  OptStr
		}{
			{"a bad option tag", OptStr{Case: 99}},
			{"a zero option tag", OptStr{}},
			{"a Some with an invalid string", some(bad)},
		}
		for _, c := range badTag {
			h := &host{}
			instance := start(h)
			out := instance.RunMaybe(bindings.LmRunMaybeArgs{A0: c.opt})
			invalid(out.Status, out.Failure, c.name)
			must(h.calls == 0, "the host never ran: "+c.name)
			again := instance.RunMaybe(bindings.LmRunMaybeArgs{A0: none()})
			must(again.Status == bindings.StatusLifecycleError, "lifecycle after a validation failure: "+c.name)
			finish(instance)
		}
		nestBad := []struct {
			name string
			o    OptOptStr
		}{
			{"an invalid inner option", OptOptStr{Case: 2, C2V0: OptStr{Case: 42}}},
			{"an invalid outer option", OptOptStr{Case: 77}},
		}
		for _, c := range nestBad {
			instance := start(&host{})
			out := instance.EchoNest(bindings.LmEchoNestArgs{A0: c.o})
			invalid(out.Status, out.Failure, c.name)
			finish(instance)
		}
		recBad := []Rec{
			{F_6e616d65: OptStr{Case: 5}},
			{F_6e616d65: none(), F_6b696473: []OptInt{intSome(1), {Case: 9}}},
			{F_6e616d65: some(bad)},
		}
		for _, r := range recBad {
			h := &host{}
			instance := start(h)
			out := instance.RunRec(bindings.LmRunRecArgs{A0: r})
			invalid(out.Status, out.Failure, "a bad record field")
			must(h.calls == 0, "the host never ran for a bad record field")
			finish(instance)
		}
		instance := start(&host{})
		out := instance.EchoListOpt(bindings.LmEchoListOptArgs{A0: []OptInt{intSome(1), {Case: 77}}})
		invalid(out.Status, out.Failure, "a bad element in a list of options")
		finish(instance)
		instance = start(&host{})
		choice := instance.EchoChoice(bindings.LmEchoChoiceArgs{A0: bindings.LmEchoChoiceArg0_Broke(OptStr{Case: 3})})
		invalid(choice.Status, choice.Failure, "a bad option in a union payload")
		finish(instance)

		// A bad tag at the bottom of a deep option tree, and a malformed link in a chain.
		deep := someTree(branch(leaf(1), nested(20, Tree{Case: 7})))
		instance = start(&host{})
		deepOut := instance.EchoTree(bindings.LmEchoTreeArgs{A0: deep})
		invalid(deepOut.Status, deepOut.Failure, "a bad tag 20 levels under an option")
		finish(instance)

		h := &host{}
		instance = start(h)
		hole := instance.RunTree(bindings.LmRunTreeArgs{A0: OptTree{Case: 0}})
		invalid(hole.Status, hole.Failure, "a zero option tree")
		must(h.calls == 0, "the host never ran for a zero option tree")
		finish(instance)

		var badLink Chain
		opt := bindings.${t.optChain}_Some(nil)
		badLink = bindings.LmEchoChainArg0_Link(1, &opt)
		instance = start(&host{})
		chainOut := instance.EchoChain(bindings.LmEchoChainArgs{A0: badLink})
		invalid(chainOut.Status, chainOut.Failure, "a Some with a nil pointer under a link")
		finish(instance)
		instance = start(&host{})
		nilLink := instance.EchoChain(bindings.LmEchoChainArgs{A0: bindings.LmEchoChainArg0_Link(1, nil)})
		invalid(nilLink.Status, nilLink.Failure, "a link with a nil option")
		finish(instance)
		instance = start(&host{})
		deepChain := instance.EchoChain(bindings.LmEchoChainArgs{A0: chainOf(40, bindings.LmEchoChainArg0_Link(41, nil))})
		invalid(deepChain.Status, deepChain.Failure, "a nil option 40 links down")
		finish(instance)
	}

	// ---- nil and zero values returned by the host where a value is required ----
	{
		h := &host{mode: "zero"}
		instance := start(h)
		out := instance.RunMaybe(bindings.LmRunMaybeArgs{A0: some("x")})
		invalid(out.Status, out.Failure, "a zero Option(String) from the host")
		must(out.Failure.Message == "invalid host result", "the zero value is an invalid host result: "+out.Failure.Message)
		finish(instance)

		h = &host{mode: "zero"}
		instance = start(h)
		tree := instance.RunTree(bindings.LmRunTreeArgs{A0: noTree()})
		invalid(tree.Status, tree.Failure, "a zero Option(Tree) from the host")
		finish(instance)

		h = &host{mode: "preset", presetMaybe: OptStr{Case: 99}}
		instance = start(h)
		badOut := instance.RunMaybe(bindings.LmRunMaybeArgs{A0: some("x")})
		invalid(badOut.Status, badOut.Failure, "a host option with a bad tag")
		finish(instance)

		h = &host{mode: "preset", presetChain: bindings.LmEchoChainArg0_Link(1, nil)}
		instance = start(h)
		chain := instance.RunChain(bindings.LmRunChainArgs{A0: end()})
		invalid(chain.Status, chain.Failure, "a host chain with a nil option")
		finish(instance)

		deep := someTree(branch(leaf(1), nested(20, Tree{Case: 9})))
		h = &host{mode: "preset", presetTree: deep}
		instance = start(h)
		hostDeep := instance.RunTree(bindings.LmRunTreeArgs{A0: noTree()})
		invalid(hostDeep.Status, hostDeep.Failure, "a host option with a bad tag 20 levels down")
		finish(instance)
	}

	// ---- host faults and panics keep their own classification, with options in flight ----
	{
		instance := start(&host{mode: "fault"})
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: someTree(nested(500, leaf(1)))})
		fatal(out.Status, out.Failure, "host-fault", "host fault")
		must(out.Failure.Message == "tree unavailable", "host fault message")
		finish(instance)
	}
	{
		h := &host{mode: "panic"}
		instance := start(h)
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: someTree(nested(500, leaf(1)))})
		must(h.panicked && out.Status == bindings.StatusFatal && out.Failure != nil && out.Failure.Code != "invalid-value", "host panic keeps its own classification")
		again := instance.RunTree(bindings.LmRunTreeArgs{A0: noTree()})
		must(again.Status == bindings.StatusLifecycleError, "lifecycle after a panic")
		finish(instance)
	}
	fmt.Println("OK")
}
`;

describe('Go options: generated declarations', () => {
    it('keeps Option as the ordinary union, with the recursive link held by pointer', () => {
        const emitted = emitCorpus(true);
        const bindings = file(emitted, 'bindings');
        const program = file(emitted, 'program');
        const declared = declaredTypes(bindings);
        // A link holds its Option(Chain) by pointer, and the Some payload is a pointer to Chain.
        const chain = /type LmEchoChainArg0 = (LmU_[0-9a-f]+)/.exec(bindings)![1]!;
        expect(bindings).toContain(`v1 *${declared.optChain}`);
        expect(bindings).toContain(`C2V0 *${chain}`);
        // Option(Tree) holds Tree by value: the recursion inside Tree is a slice.
        expect(bindings).toContain(`C2V0 ${declared.tree}`);
        expect(bindings).not.toContain(`*${declared.tree}`);
        // The generated comments name the cases, not an Option declaration.
        expect(bindings).toContain('// cases: 1=None, 2=Some');
        expect(bindings).not.toMatch(/^type Option\b/m);
        expect(program).toContain(`const lmWireMaxDepth = ${LM_WIRE_MAX_DEPTH}`);
    });

    it('emits the same API with optimization on and off', () => {
        expect(file(emitCorpus(false), 'bindings')).toBe(file(emitCorpus(true), 'bindings'));
    });
});

describe('Go options: conformance', () => {
    for (const optimize of [false, true])
        it(`converts options in both directions (optimized=${optimize})`, () => {
            if (unavailable) {
                console.warn(`[go-options] UNAVAILABLE optimized=${optimize}: ${unavailable}`);
                return;
            }
            const emitted = emitCorpus(optimize);
            const root = stage(emitted);
            writeFileSync(join(root, 'main.go'), MAIN(declaredTypes(file(emitted, 'bindings'))));
            run('go', ['vet', './...'], root);
            run('go', ['build', '-o', join(root, 'program'), '.'], root);
            expect(run(join(root, 'program'), [], root)).toBe('OK\n');
        });
});
