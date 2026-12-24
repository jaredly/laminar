// Platform unions 04 stage 8: recursive types and nominal sums across the Go boundary. A real Go
// host passes and receives tagged structs whose recursive members are pointers (a `Chain` link, a
// mutually recursive pair) or slice elements (a `Tree`'s children, a `Node(Msg)`'s children), and
// the generated converters walk them with a depth counter against `lmWireMaxDepth` (1000 levels,
// the outermost recursive value being level 1, both directions), copy into fresh storage so no
// pointer or slice is shared with the host, and report a failure as a fatal `invalid-value`.
//
// The host also lowers the Go stack limit to 16 MiB, so a converter that did not stop at the cap
// (a million-deep chain, a cyclic pointer graph) would die of a stack overflow instead of being
// refused. A missing Go toolchain is reported as UNAVAILABLE (a visible skip), never as a pass;
// set `LAMINAR_REQUIRE_GO_RECURSIVE` to turn it into a failure.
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
    if (process.env.LAMINAR_REQUIRE_GO_RECURSIVE)
        throw Error(`LAMINAR_REQUIRE_GO_RECURSIVE: go-native is unavailable (${unavailable})`);
    console.warn(
        `[go-recursive] UNAVAILABLE go-native: ${unavailable}. The conformance cases did not run.`,
    );
}

// Types declared in an impl are public. The checked-error alias names `Lookup.Tree`.
const HOST_MODULE = `alias HostError = [Broken(String), Bad(Lookup.Tree)]
type Lookup := {}
impl Lookup {
    type Tree := [Leaf(Int), Branch(List(Tree))]
    type Chain := [End, Link(Int, Chain)]
    type Named := [Done, Then(String, Named)]
    type Dir := {name: String, kids: List(Dir)}
    type A := [X(Int), Y(B)]
    type B := [Z, W(A)]
    type Msg := [Add(String), Done, Remove(Int)]
    type Node(m) := [Text(String), Column(List(Node(m))), Button(String, m)]
    tree :: (Tree) => Tree
    fn tree(t) { t }
    chain :: (Chain) => Chain
    fn chain(c) { c }
    dir :: (Dir) => Dir
    fn dir(d) { d }
    mutual :: (A) => A
    fn mutual(a) { a }
    view :: (Node(Msg)) => Node(Msg)
    fn view(n) { n }
    failing :: (Int) ={HostError}> Tree
    fn failing(n) { Leaf(n) }
}

runTree :: (Lookup.Tree) => Lookup.Tree
fn runTree(t) { Lookup.tree(t) }
runChain :: (Lookup.Chain) => Lookup.Chain
fn runChain(c) { Lookup.chain(c) }
runDir :: (Lookup.Dir) => Lookup.Dir
fn runDir(d) { Lookup.dir(d) }
runMutual :: (Lookup.A) => Lookup.A
fn runMutual(a) { Lookup.mutual(a) }
runView :: (Lookup.Node(Lookup.Msg)) => Lookup.Node(Lookup.Msg)
fn runView(n) { Lookup.view(n) }
runFailing :: (Int) ={HostError}> Lookup.Tree
fn runFailing(n) { Lookup.failing(n) }
echoTree :: (Lookup.Tree) => Lookup.Tree
fn echoTree(t) { t }
echoChain :: (Lookup.Chain) => Lookup.Chain
fn echoChain(c) { c }
echoDir :: (Lookup.Dir) => Lookup.Dir
fn echoDir(d) { d }
echoMutual :: (Lookup.A) => Lookup.A
fn echoMutual(a) { a }
echoB :: (Lookup.B) => Lookup.B
fn echoB(b) { b }
echoNamed :: (Lookup.Named) => Lookup.Named
fn echoNamed(n) { n }
echoMsg :: (Lookup.Msg) => Lookup.Msg
fn echoMsg(m) { m }
echoView :: (Lookup.Node(Lookup.Msg)) => Lookup.Node(Lookup.Msg)
fn echoView(n) { n }
grow :: (Lookup.Chain) => Lookup.Chain
fn grow(c) { Lookup.Chain.Link(0, c) }
`;

const HOSTED = ['tree', 'chain', 'dir', 'mutual', 'view', 'failing'] as const;
const EXPORTS = [
    'runTree',
    'runChain',
    'runDir',
    'runMutual',
    'runView',
    'runFailing',
    'echoTree',
    'echoChain',
    'echoDir',
    'echoMutual',
    'echoB',
    'echoNamed',
    'echoMsg',
    'echoView',
    'grow',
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
    const root = mkdtempSync(join(tmpdir(), 'boundary-go-recursive-'));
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

/** The Go type names the host needs but the generated aliases do not give it. */
function declaredTypes(source: string) {
    const dir = /type (Lm_[0-9a-f]+) struct \{\n\tF_6b696473 \[\]Lm_[0-9a-f]+ \/\/ kids\n/.exec(
        source,
    )?.[1];
    if (!dir) throw Error('No Dir record');
    const error = /type LmOpFailingOutcome = Outcome\[\w+, (\w+)\]/.exec(source)?.[1];
    if (!error) throw Error('No failing outcome');
    return { dir, error };
}

const MAX = LM_WIRE_MAX_DEPTH;

const MAIN = (t: ReturnType<typeof declaredTypes>) => String.raw`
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

type Tree = bindings.LmEchoTreeArg0
type Chain = bindings.LmEchoChainArg0
type Named = bindings.LmEchoNamedArg0
type NodeA = bindings.LmEchoMutualArg0
type NodeB = bindings.LmEchoBArg0
type Node = bindings.LmEchoViewArg0
type Msg = bindings.LmEchoMsgArg0
type Dir = bindings.${t.dir}
type HostErr = bindings.${t.error}

func must(ok bool, what string) {
	if !ok {
		fmt.Fprintln(os.Stderr, "FAILED: "+what)
		os.Exit(1)
	}
}

var bad = string([]byte{0xC3, 0x28})

func same(a, b any) bool { return reflect.DeepEqual(a, b) }

// ---- builders (all iterative, so a deep value never costs the host a deep stack) ----

func leaf(n int64) Tree { return bindings.LmEchoTreeArg0_Leaf(n) }
func branch(kids ...Tree) Tree { return bindings.LmEchoTreeArg0_Branch(kids) }
func end() Chain { return bindings.LmEchoChainArg0_End() }
func link(v int64, next Chain) Chain {
	n := next
	return bindings.LmEchoChainArg0_Link(v, &n)
}

// chainOf builds n links (1..n from the outside in) above a bottom value: n+1 levels over an End.
func chainOf(n int, bottom Chain) Chain {
	c := bottom
	for i := n; i >= 1; i-- {
		c = link(int64(i), c)
	}
	return c
}

// links counts the links of a chain and checks their values; -1 when malformed or not ending in End.
func links(c Chain) int {
	n := 0
	for {
		v, next, ok := bindings.LmEchoChainArg0__Get_Link(c)
		if !ok {
			if !bindings.LmEchoChainArg0__Is_End(c) {
				return -1
			}
			return n
		}
		n++
		if v != int64(n) || next == nil {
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
		kids, ok := bindings.LmEchoTreeArg0__Get_Branch(t)
		if !ok {
			if _, isLeaf := bindings.LmEchoTreeArg0__Get_Leaf(t); !isLeaf {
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

func inc(t Tree) Tree {
	if v, ok := bindings.LmEchoTreeArg0__Get_Leaf(t); ok {
		return leaf(v + 1)
	}
	kids, _ := bindings.LmEchoTreeArg0__Get_Branch(t)
	out := make([]Tree, len(kids))
	for i, k := range kids {
		out[i] = inc(k)
	}
	if len(out) == 0 {
		out = nil
	}
	return bindings.LmEchoTreeArg0_Branch(out)
}

// full is a complete binary tree of the given height; leaves are numbered from *next.
func full(height int, next *int64) Tree {
	if height == 0 {
		*next++
		return leaf(*next)
	}
	return branch(full(height-1, next), full(height-1, next))
}

func leaves(t Tree) int {
	if _, ok := bindings.LmEchoTreeArg0__Get_Leaf(t); ok {
		return 1
	}
	kids, _ := bindings.LmEchoTreeArg0__Get_Branch(t)
	n := 0
	for _, k := range kids {
		n += leaves(k)
	}
	return n
}

// mutual alternates A and B n times over X(1): n+1 levels, an A on top for even n.
func mutual(n int) (NodeA, NodeB, bool) {
	a := bindings.LmEchoMutualArg0_X(1)
	var b NodeB
	topA := true
	for i := 0; i < n; i++ {
		if topA {
			held := a
			b = bindings.LmEchoBArg0_W(&held)
		} else {
			held := b
			a = bindings.LmEchoMutualArg0_Y(&held)
		}
		topA = !topA
	}
	return a, b, topA
}

func mutualHops(a NodeA, b NodeB, topA bool) int {
	n := 0
	for {
		if topA {
			if _, ok := bindings.LmEchoMutualArg0__Get_X(a); ok {
				return n
			}
			next, ok := bindings.LmEchoMutualArg0__Get_Y(a)
			if !ok || next == nil {
				return -1
			}
			b = *next
		} else {
			if bindings.LmEchoBArg0__Is_Z(b) {
				return n
			}
			next, ok := bindings.LmEchoBArg0__Get_W(b)
			if !ok || next == nil {
				return -1
			}
			a = *next
		}
		topA = !topA
		n++
	}
}

func dirOf(n int) Dir {
	d := Dir{F_6e616d65: "d0"}
	for i := 1; i <= n; i++ {
		d = Dir{F_6e616d65: "d" + strconv.Itoa(i), F_6b696473: []Dir{d}}
	}
	return d
}

func dirDepth(d Dir) int {
	n := 0
	for len(d.F_6b696473) == 1 {
		d = d.F_6b696473[0]
		n++
	}
	if len(d.F_6b696473) != 0 {
		return -1
	}
	return n
}

// ---- the host ----

type host struct {
	mode        string
	calls       int
	panicked    bool
	gotTree     Tree
	givenTree   Tree
	gotChain    Chain
	givenChain  Chain
	presetTree  Tree
	presetChain Chain
	presetDir   Dir
	presetA     NodeA
	presetNode  Node
	failMode    string
	failTree    Tree
}

func (h *host) misbehave() (bool, string) {
	h.calls++
	switch h.mode {
	case "panic":
		h.panicked = true
		panic("host exploded")
	}
	return h.mode == "fault", h.mode
}

func fault() bindings.Outcome[Tree, struct{}] {
	return bindings.Outcome[Tree, struct{}]{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "tree unavailable"}}
}

func (h *host) OpTree(a0 Tree) bindings.LmOpTreeOutcome {
	if f, _ := h.misbehave(); f {
		return fault()
	}
	h.gotTree = a0
	if h.mode == "preset" {
		return bindings.LmOpTreeOutcome{Status: bindings.StatusOk, Value: h.presetTree}
	}
	h.givenTree = inc(a0)
	return bindings.LmOpTreeOutcome{Status: bindings.StatusOk, Value: h.givenTree}
}

func (h *host) OpChain(a0 Chain) bindings.LmOpChainOutcome {
	h.calls++
	h.gotChain = a0
	if h.mode == "preset" {
		return bindings.LmOpChainOutcome{Status: bindings.StatusOk, Value: h.presetChain}
	}
	h.givenChain = chainOf(links(a0), end())
	return bindings.LmOpChainOutcome{Status: bindings.StatusOk, Value: h.givenChain}
}

func (h *host) OpDir(a0 Dir) bindings.LmOpDirOutcome {
	h.calls++
	if h.mode == "preset" {
		return bindings.LmOpDirOutcome{Status: bindings.StatusOk, Value: h.presetDir}
	}
	return bindings.LmOpDirOutcome{Status: bindings.StatusOk, Value: a0}
}

func (h *host) OpMutual(a0 NodeA) bindings.LmOpMutualOutcome {
	h.calls++
	if h.mode == "preset" {
		return bindings.LmOpMutualOutcome{Status: bindings.StatusOk, Value: h.presetA}
	}
	return bindings.LmOpMutualOutcome{Status: bindings.StatusOk, Value: a0}
}

func (h *host) OpView(a0 Node) bindings.LmOpViewOutcome {
	h.calls++
	if h.mode == "preset" {
		return bindings.LmOpViewOutcome{Status: bindings.StatusOk, Value: h.presetNode}
	}
	return bindings.LmOpViewOutcome{Status: bindings.StatusOk, Value: a0}
}

func (h *host) OpFailing(a0 int64) bindings.LmOpFailingOutcome {
	h.calls++
	declared := func(e HostErr) bindings.LmOpFailingOutcome {
		return bindings.LmOpFailingOutcome{Status: bindings.StatusDeclaredError, Error: e}
	}
	switch h.failMode {
	case "broken":
		return declared(HostErr{Case: 2, C2V0: "boom"})
	case "bad":
		return declared(HostErr{Case: 1, C1V0: h.failTree})
	}
	return bindings.LmOpFailingOutcome{Status: bindings.StatusOk, Value: leaf(a0)}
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

// echo runs an exported function that returns what it is given, on a fresh instance.
func echoTree(t Tree) bindings.LmEchoTreeOutcome {
	instance := start(&host{})
	defer finish(instance)
	return instance.EchoTree(bindings.LmEchoTreeArgs{A0: t})
}

func echoChain(c Chain) bindings.LmEchoChainOutcome {
	instance := start(&host{})
	defer finish(instance)
	return instance.EchoChain(bindings.LmEchoChainArgs{A0: c})
}

func main() {
	// A converter that did not stop at the cap would overflow this.
	debug.SetMaxStack(16 << 20)

	// ---- Tree through a list: round trips in both directions ----
	{
		h := &host{}
		instance := start(h)
		tree := branch(leaf(1), branch(), branch(leaf(2), branch(leaf(3))), leaf(4))
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: tree})
		must(out.Status == bindings.StatusOk, "tree status")
		must(same(h.gotTree, tree), "the host saw the input tree")
		must(same(out.Value, inc(tree)), "tree round trip through a host that rebuilds it")
		finish(instance)
	}
	for _, tree := range []Tree{leaf(0), branch(), branch(branch()), branch(leaf(5))} {
		out := echoTree(tree)
		must(out.Status == bindings.StatusOk && same(out.Value, tree), "small tree echo")
	}
	{
		next := int64(0)
		tree := full(12, &next)
		out := echoTree(tree)
		must(out.Status == bindings.StatusOk && leaves(out.Value) == 4096 && same(out.Value, tree), "complete binary tree")
	}
	{
		wide := make([]Tree, 20000)
		for i := range wide {
			wide[i] = leaf(int64(i))
		}
		out := echoTree(branch(wide...))
		kids, ok := bindings.LmEchoTreeArg0__Get_Branch(out.Value)
		must(out.Status == bindings.StatusOk && ok && len(kids) == 20000, "wide tree")
		for i, k := range kids {
			v, isLeaf := bindings.LmEchoTreeArg0__Get_Leaf(k)
			must(isLeaf && v == int64(i), "wide tree element "+strconv.Itoa(i))
		}
	}

	// ---- Chain: direct recursion through a pointer field ----
	for n := 0; n <= 12; n++ {
		out := echoChain(chainOf(n, end()))
		must(out.Status == bindings.StatusOk && links(out.Value) == n, "chain of "+strconv.Itoa(n))
	}
	{
		h := &host{}
		instance := start(h)
		out := instance.RunChain(bindings.LmRunChainArgs{A0: chainOf(5, end())})
		must(out.Status == bindings.StatusOk && links(out.Value) == 5 && links(h.gotChain) == 5, "chain through a host")
		finish(instance)
	}

	// ---- Named: a string before the recursive item ----
	{
		name := func(parts ...string) Named {
			n := bindings.LmEchoNamedArg0_Done()
			for i := len(parts) - 1; i >= 0; i-- {
				held := n
				n = bindings.LmEchoNamedArg0_Then(parts[i], &held)
			}
			return n
		}
		for _, n := range []Named{name(), name("a"), name("a", "bb", "ccc")} {
			instance := start(&host{})
			out := instance.EchoNamed(bindings.LmEchoNamedArgs{A0: n})
			must(out.Status == bindings.StatusOk && same(out.Value, n), "named")
			finish(instance)
		}
		instance := start(&host{})
		out := instance.EchoNamed(bindings.LmEchoNamedArgs{A0: name("a", "b", bad)})
		invalid(out.Status, out.Failure, "a bad string after two good ones")
		finish(instance)
	}

	// ---- Dir: a recursive record with a list of itself ----
	{
		d := Dir{F_6e616d65: "root", F_6b696473: []Dir{{F_6e616d65: "a"}, {F_6e616d65: "b", F_6b696473: []Dir{{F_6e616d65: "c"}}}}}
		instance := start(&host{})
		out := instance.EchoDir(bindings.LmEchoDirArgs{A0: d})
		must(out.Status == bindings.StatusOk && same(out.Value, d), "dir round trip")
		finish(instance)
		h := &host{}
		instance = start(h)
		hosted := instance.RunDir(bindings.LmRunDirArgs{A0: d})
		must(hosted.Status == bindings.StatusOk && same(hosted.Value, d) && h.calls == 1, "dir through a host")
		finish(instance)
	}

	// ---- mutual recursion ----
	for _, n := range []int{0, 1, 2, 3, 6, 7} {
		a, b, topA := mutual(n)
		instance := start(&host{})
		if topA {
			out := instance.EchoMutual(bindings.LmEchoMutualArgs{A0: a})
			must(out.Status == bindings.StatusOk && mutualHops(out.Value, b, true) == n && same(out.Value, a), "mutual A of "+strconv.Itoa(n))
		} else {
			out := instance.EchoB(bindings.LmEchoBArgs{A0: b})
			must(out.Status == bindings.StatusOk && mutualHops(a, out.Value, false) == n && same(out.Value, b), "mutual B of "+strconv.Itoa(n))
		}
		finish(instance)
	}

	// ---- Node(Msg): a generic recursive sum with a nominal sum payload ----
	{
		button := func(label string, m Msg) Node { return bindings.LmEchoViewArg0_Button(label, m) }
		view := bindings.LmEchoViewArg0_Column([]Node{
			bindings.LmEchoViewArg0_Text("title"),
			button("add", bindings.LmEchoMsgArg0_Add("x")),
			bindings.LmEchoViewArg0_Column([]Node{button("done", bindings.LmEchoMsgArg0_Done()), button("rm", bindings.LmEchoMsgArg0_Remove(3))}),
			bindings.LmEchoViewArg0_Column(nil),
		})
		instance := start(&host{})
		out := instance.EchoView(bindings.LmEchoViewArgs{A0: view})
		must(out.Status == bindings.StatusOk && same(out.Value, view), "Node(Msg) round trip")
		finish(instance)
		instance = start(&host{})
		hosted := instance.RunView(bindings.LmRunViewArgs{A0: view})
		must(hosted.Status == bindings.StatusOk && same(hosted.Value, view), "Node(Msg) through a host")
		finish(instance)
		for _, m := range []Msg{bindings.LmEchoMsgArg0_Add("hello"), bindings.LmEchoMsgArg0_Done(), bindings.LmEchoMsgArg0_Remove(-9)} {
			instance = start(&host{})
			echoed := instance.EchoMsg(bindings.LmEchoMsgArgs{A0: m})
			must(echoed.Status == bindings.StatusOk && same(echoed.Value, m), "a plain nominal sum")
			finish(instance)
		}
		// A bad message deep inside the view.
		broken := bindings.LmEchoViewArg0_Column([]Node{bindings.LmEchoViewArg0_Column([]Node{button("x", Msg{Case: 99})})})
		instance = start(&host{})
		refused := instance.EchoView(bindings.LmEchoViewArgs{A0: broken})
		invalid(refused.Status, refused.Failure, "an unknown Msg case in a nested button")
		finish(instance)
	}

	// ---- the depth cap: levels, outermost recursive value is 1; 1000 pass, 1001 fail ----
	for _, links_ := range []int{maxDepth - 2, maxDepth - 1} {
		out := echoChain(chainOf(links_, end()))
		must(out.Status == bindings.StatusOk && links(out.Value) == links_, "chain of "+strconv.Itoa(links_)+" links is "+strconv.Itoa(links_+1)+" levels")
	}
	for _, links_ := range []int{maxDepth, maxDepth + 1, 5000} {
		out := echoChain(chainOf(links_, end()))
		invalid(out.Status, out.Failure, "chain of "+strconv.Itoa(links_)+" links")
	}
	for _, b := range []int{maxDepth - 2, maxDepth - 1} {
		out := echoTree(nested(b, leaf(7)))
		must(out.Status == bindings.StatusOk && depthOf(out.Value) == b, "tree of "+strconv.Itoa(b)+" nested branches")
	}
	for _, b := range []int{maxDepth, maxDepth + 1, 5000} {
		out := echoTree(nested(b, leaf(7)))
		invalid(out.Status, out.Failure, "tree of "+strconv.Itoa(b)+" nested branches")
	}
	// A recursive record and a mutual pair obey the same cap.
	for _, n := range []int{maxDepth - 2, maxDepth - 1} {
		instance := start(&host{})
		out := instance.EchoDir(bindings.LmEchoDirArgs{A0: dirOf(n)})
		must(out.Status == bindings.StatusOk && dirDepth(out.Value) == n, "dir nested "+strconv.Itoa(n))
		finish(instance)
	}
	for _, n := range []int{maxDepth, maxDepth + 1} {
		instance := start(&host{})
		out := instance.EchoDir(bindings.LmEchoDirArgs{A0: dirOf(n)})
		invalid(out.Status, out.Failure, "dir nested "+strconv.Itoa(n))
		finish(instance)
	}
	for _, n := range []int{maxDepth - 2, maxDepth - 1} {
		a, b, topA := mutual(n)
		instance := start(&host{})
		if topA {
			out := instance.EchoMutual(bindings.LmEchoMutualArgs{A0: a})
			must(out.Status == bindings.StatusOk && mutualHops(out.Value, b, true) == n, "mutual A "+strconv.Itoa(n))
		} else {
			out := instance.EchoB(bindings.LmEchoBArgs{A0: b})
			must(out.Status == bindings.StatusOk && mutualHops(a, out.Value, false) == n, "mutual B "+strconv.Itoa(n))
		}
		finish(instance)
	}
	for _, n := range []int{maxDepth, maxDepth + 1} {
		a, b, topA := mutual(n)
		instance := start(&host{})
		if topA {
			out := instance.EchoMutual(bindings.LmEchoMutualArgs{A0: a})
			invalid(out.Status, out.Failure, "mutual A "+strconv.Itoa(n))
		} else {
			out := instance.EchoB(bindings.LmEchoBArgs{A0: b})
			invalid(out.Status, out.Failure, "mutual B "+strconv.Itoa(n))
		}
		finish(instance)
	}
	// The cap holds on the way out of the program too: the program itself makes a deeper chain.
	for _, n := range []int{maxDepth - 3, maxDepth - 2} {
		instance := start(&host{})
		out := instance.Grow(bindings.LmGrowArgs{A0: chainOf(n, end())})
		_, next, isLink := bindings.LmGrowResult__Get_Link(out.Value)
		must(out.Status == bindings.StatusOk && isLink && next != nil && links(*next) == n, "grow "+strconv.Itoa(n)+" to "+strconv.Itoa(n+2)+" levels")
		finish(instance)
	}
	{
		instance := start(&host{})
		out := instance.Grow(bindings.LmGrowArgs{A0: chainOf(maxDepth-1, end())})
		invalid(out.Status, out.Failure, "a result the program grew past the cap")
		must(out.Failure.Message == "invalid entry result", "the result conversion refused it: "+out.Failure.Message)
		finish(instance)
	}
	// Hosted results at and over the cap, and hosted arguments at the cap.
	for _, n := range []int{maxDepth - 2, maxDepth - 1} {
		h := &host{mode: "preset", presetChain: chainOf(n, end())}
		instance := start(h)
		out := instance.RunChain(bindings.LmRunChainArgs{A0: end()})
		must(out.Status == bindings.StatusOk && links(out.Value) == n, "hosted chain result of "+strconv.Itoa(n))
		finish(instance)
		h = &host{mode: "preset", presetTree: nested(n, leaf(1))}
		instance = start(h)
		tree := instance.RunTree(bindings.LmRunTreeArgs{A0: leaf(1)})
		must(tree.Status == bindings.StatusOk && depthOf(tree.Value) == n, "hosted tree result of "+strconv.Itoa(n))
		finish(instance)
	}
	for _, n := range []int{maxDepth, maxDepth + 1} {
		h := &host{mode: "preset", presetChain: chainOf(n, end())}
		instance := start(h)
		out := instance.RunChain(bindings.LmRunChainArgs{A0: end()})
		invalid(out.Status, out.Failure, "hosted chain result of "+strconv.Itoa(n))
		must(out.Failure.Message == "invalid host result", "the host result conversion refused it: "+out.Failure.Message)
		finish(instance)
		h = &host{mode: "preset", presetTree: nested(n, leaf(1))}
		instance = start(h)
		tree := instance.RunTree(bindings.LmRunTreeArgs{A0: leaf(1)})
		invalid(tree.Status, tree.Failure, "hosted tree result of "+strconv.Itoa(n))
		finish(instance)
	}
	{
		// A hosted call whose argument is at the cap: both conversions of one value agree.
		h := &host{}
		instance := start(h)
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: nested(maxDepth-1, leaf(7))})
		must(out.Status == bindings.StatusOk && depthOf(out.Value) == maxDepth-1 && h.calls == 1, "hosted argument and result at the cap")
		finish(instance)
	}
	// Far over the cap: nothing recurses without a limit, so the 16 MiB stack limit is not reached.
	for _, n := range []int{300000, 1000000} {
		h := &host{}
		instance := start(h)
		out := instance.RunChain(bindings.LmRunChainArgs{A0: chainOf(n, end())})
		invalid(out.Status, out.Failure, "chain of "+strconv.Itoa(n))
		must(h.calls == 0, "the host never ran for a chain of "+strconv.Itoa(n))
		finish(instance)
		out2 := echoTree(nested(n, leaf(1)))
		invalid(out2.Status, out2.Failure, "tree of "+strconv.Itoa(n))
	}

	// ---- cyclic Go pointer graphs are refused, never looped on ----
	{
		var selfLoop Chain
		selfLoop = bindings.LmEchoChainArg0_Link(1, &selfLoop)
		h := &host{}
		instance := start(h)
		out := instance.RunChain(bindings.LmRunChainArgs{A0: selfLoop})
		invalid(out.Status, out.Failure, "a chain whose link is itself")
		must(h.calls == 0, "the host never ran for a cyclic chain")
		finish(instance)

		// A longer loop: three links around.
		var l1, l2, l3 Chain
		l1 = bindings.LmEchoChainArg0_Link(1, &l2)
		l2 = bindings.LmEchoChainArg0_Link(2, &l3)
		l3 = bindings.LmEchoChainArg0_Link(3, &l1)
		out = echoChain(l1)
		invalid(out.Status, out.Failure, "a three-link loop")

		kids := make([]Tree, 1)
		cyclic := bindings.LmEchoTreeArg0_Branch(kids)
		kids[0] = cyclic
		treeOut := echoTree(cyclic)
		invalid(treeOut.Status, treeOut.Failure, "a tree that lists itself")

		dkids := make([]Dir, 1)
		dir := Dir{F_6e616d65: "loop", F_6b696473: dkids}
		dkids[0] = dir
		instance = start(&host{})
		dirOut := instance.EchoDir(bindings.LmEchoDirArgs{A0: dir})
		invalid(dirOut.Status, dirOut.Failure, "a directory that contains itself")
		finish(instance)

		var a NodeA
		var b NodeB
		a = bindings.LmEchoMutualArg0_Y(&b)
		b = bindings.LmEchoBArg0_W(&a)
		instance = start(&host{})
		mutOut := instance.EchoMutual(bindings.LmEchoMutualArgs{A0: a})
		invalid(mutOut.Status, mutOut.Failure, "a mutual pair that points back")
		finish(instance)

		// A cyclic result from the host.
		var hostLoop Chain
		hostLoop = bindings.LmEchoChainArg0_Link(1, &hostLoop)
		instance = start(&host{mode: "preset", presetChain: hostLoop})
		hostOut := instance.RunChain(bindings.LmRunChainArgs{A0: end()})
		invalid(hostOut.Status, hostOut.Failure, "a cyclic hosted result")
		finish(instance)
	}

	// ---- shared substructure (a DAG, not a cycle) is accepted and comes back as independent copies ----
	{
		shared := branch(leaf(1), leaf(2))
		tree := branch(shared, shared, branch(shared))
		out := echoTree(tree)
		must(out.Status == bindings.StatusOk && same(out.Value, tree), "a shared subtree")
		kids, _ := bindings.LmEchoTreeArg0__Get_Branch(out.Value)
		first, _ := bindings.LmEchoTreeArg0__Get_Branch(kids[0])
		second, _ := bindings.LmEchoTreeArg0__Get_Branch(kids[1])
		must(&first[0] != &second[0], "the copies of a shared subtree are separate")
		first[0] = leaf(99)
		must(same(second, []Tree{leaf(1), leaf(2)}), "changing one copy leaves the other alone")
	}

	// ---- aliasing: no storage is shared with the host in either direction ----
	{
		h := &host{}
		instance := start(h)
		input := branch(leaf(1), branch(leaf(2), leaf(3)), leaf(4))
		expected := inc(input)
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: input})
		must(out.Status == bindings.StatusOk && same(out.Value, expected), "alias status")
		// The program's argument is a copy of the caller's, and the result a copy of the host's.
		inKids, _ := bindings.LmEchoTreeArg0__Get_Branch(input)
		gotKids, _ := bindings.LmEchoTreeArg0__Get_Branch(h.gotTree)
		must(&inKids[0] != &gotKids[0], "the host's argument does not alias the caller's slice")
		givenKids, _ := bindings.LmEchoTreeArg0__Get_Branch(h.givenTree)
		outKids, _ := bindings.LmEchoTreeArg0__Get_Branch(out.Value)
		must(&outKids[0] != &givenKids[0], "the result does not alias the host's slice")
		innerIn, _ := bindings.LmEchoTreeArg0__Get_Branch(inKids[1])
		innerGot, _ := bindings.LmEchoTreeArg0__Get_Branch(gotKids[1])
		innerGiven, _ := bindings.LmEchoTreeArg0__Get_Branch(givenKids[1])
		innerOut, _ := bindings.LmEchoTreeArg0__Get_Branch(outKids[1])
		must(&innerIn[0] != &innerGot[0] && &innerGiven[0] != &innerOut[0], "nested slices are copied too")
		// Mutate everything the host owns; the result is unchanged.
		inKids[0], inKids[1], inKids[2] = leaf(-1), leaf(-1), leaf(-1)
		innerIn[0] = leaf(-1)
		givenKids[0], givenKids[1], givenKids[2] = leaf(-2), leaf(-2), leaf(-2)
		innerGiven[0] = leaf(-2)
		must(same(out.Value, expected), "mutating the host's values leaves the result alone")
		finish(instance)
	}
	{
		// A chain: pointers are fresh on both sides.
		h := &host{}
		instance := start(h)
		input := chainOf(6, end())
		out := instance.RunChain(bindings.LmRunChainArgs{A0: input})
		_, inNext, _ := bindings.LmEchoChainArg0__Get_Link(input)
		_, gotNext, _ := bindings.LmEchoChainArg0__Get_Link(h.gotChain)
		_, givenNext, _ := bindings.LmEchoChainArg0__Get_Link(h.givenChain)
		_, outNext, _ := bindings.LmEchoChainArg0__Get_Link(out.Value)
		must(out.Status == bindings.StatusOk && links(out.Value) == 6, "chain alias status")
		must(inNext != gotNext, "the host's link is not the caller's")
		must(givenNext != outNext, "the result's link is not the host's")
		// Walk and overwrite every link the host owns, then compare.
		for c := input; ; {
			_, next, ok := bindings.LmEchoChainArg0__Get_Link(c)
			if !ok {
				break
			}
			c = *next
			*next = bindings.LmEchoChainArg0_End()
		}
		must(links(out.Value) == 6, "cutting the caller's chain leaves the result whole")
		finish(instance)
	}
	{
		// The returned value after another call: results of separate calls share nothing.
		input := branch(leaf(1), branch(leaf(2)))
		first := echoTree(input)
		second := echoTree(input)
		firstKids, _ := bindings.LmEchoTreeArg0__Get_Branch(first.Value)
		secondKids, _ := bindings.LmEchoTreeArg0__Get_Branch(second.Value)
		must(&firstKids[0] != &secondKids[0], "separate result slices")
		firstKids[0], firstKids[1] = leaf(-5), leaf(-5)
		must(same(second.Value, input), "mutating the first result leaves the second alone")
		third := echoTree(input)
		must(same(third.Value, input), "a later call is unaffected")
		must(same(input, branch(leaf(1), branch(leaf(2)))), "the input was never touched")

		c1 := echoChain(chainOf(4, end()))
		c2 := echoChain(chainOf(4, end()))
		_, n1, _ := bindings.LmEchoChainArg0__Get_Link(c1.Value)
		_, n2, _ := bindings.LmEchoChainArg0__Get_Link(c2.Value)
		must(n1 != n2, "separate result links")
		*n1 = end()
		must(links(c2.Value) == 4, "cutting one result's chain leaves the other whole")
	}
	{
		// A result outlives the instance that made it.
		instance := start(&host{})
		out := instance.EchoTree(bindings.LmEchoTreeArgs{A0: nested(50, leaf(3))})
		finish(instance)
		must(out.Status == bindings.StatusOk && depthOf(out.Value) == 50, "a result is readable after Destroy")
	}

	// ---- nil versus empty lists inside a tree ----
	{
		withNil := branch(bindings.LmEchoTreeArg0_Branch(nil), leaf(1))
		withEmpty := branch(bindings.LmEchoTreeArg0_Branch([]Tree{}), leaf(1))
		for _, tree := range []Tree{withNil, withEmpty} {
			out := echoTree(tree)
			must(out.Status == bindings.StatusOk, "empty list status")
			kids, _ := bindings.LmEchoTreeArg0__Get_Branch(out.Value)
			inner, ok := bindings.LmEchoTreeArg0__Get_Branch(kids[0])
			must(ok && len(inner) == 0, "a nil or empty list in is an empty list out")
			must(inner == nil, "an empty list comes out as nil")
			must(same(out.Value, withNil), "both inputs give the same result")
		}
		// Empty lists produced by the host.
		emptyBranch := bindings.LmEchoTreeArg0_Branch(nil)
		for _, empty := range []Tree{bindings.LmEchoTreeArg0_Branch(nil), bindings.LmEchoTreeArg0_Branch([]Tree{})} {
			h := &host{mode: "preset", presetTree: branch(empty, branch(empty))}
			instance := start(h)
			out := instance.RunTree(bindings.LmRunTreeArgs{A0: leaf(0)})
			must(out.Status == bindings.StatusOk && same(out.Value, branch(emptyBranch, branch(emptyBranch))), "empty lists from the host")
			finish(instance)
		}
		d1 := Dir{F_6e616d65: "p", F_6b696473: []Dir{{F_6e616d65: "q", F_6b696473: nil}, {F_6e616d65: "r", F_6b696473: []Dir{}}}}
		instance := start(&host{})
		out := instance.EchoDir(bindings.LmEchoDirArgs{A0: d1})
		must(out.Status == bindings.StatusOk && len(out.Value.F_6b696473) == 2, "dir with empty kids")
		must(out.Value.F_6b696473[0].F_6b696473 == nil && out.Value.F_6b696473[1].F_6b696473 == nil, "empty kids come out nil")
		finish(instance)
	}

	// ---- invalid values at depth: the host is not entered, the program is not run ----
	{
		badTagBottom := Chain{Case: 99}
		cases := []struct {
			name  string
			chain Chain
		}{
			{"a bad tag after 50 links", chainOf(50, badTagBottom)},
			{"a zero tag after 50 links", chainOf(50, Chain{})},
			{"a nil link at depth 40", chainOf(40, bindings.LmEchoChainArg0_Link(41, nil))},
			{"a nil link at once", bindings.LmEchoChainArg0_Link(1, nil)},
			{"a bad tag at once", badTagBottom},
		}
		for _, c := range cases {
			h := &host{}
			instance := start(h)
			out := instance.RunChain(bindings.LmRunChainArgs{A0: c.chain})
			invalid(out.Status, out.Failure, c.name)
			must(h.calls == 0, "the host never ran: "+c.name)
			again := instance.RunChain(bindings.LmRunChainArgs{A0: end()})
			must(again.Status == bindings.StatusLifecycleError, "lifecycle after a validation failure: "+c.name)
			finish(instance)
		}
		trees := []struct {
			name string
			tree Tree
		}{
			{"a bad tag in the third child under good siblings", branch(leaf(1), leaf(2), branch(leaf(3), Tree{Case: 99}))},
			{"a zero tag deep inside", nested(30, branch(leaf(1), Tree{}))},
			{"a bad tag 20 levels down in the last child", branch(leaf(1), nested(20, branch(leaf(2), Tree{Case: 7})))},
		}
		for _, c := range trees {
			h := &host{}
			instance := start(h)
			out := instance.RunTree(bindings.LmRunTreeArgs{A0: c.tree})
			invalid(out.Status, out.Failure, c.name)
			must(h.calls == 0, "the host never ran: "+c.name)
			finish(instance)
		}
		d := Dir{F_6e616d65: "a", F_6b696473: []Dir{{F_6e616d65: "b", F_6b696473: []Dir{{F_6e616d65: "c", F_6b696473: []Dir{{F_6e616d65: bad}}}}}}}
		instance := start(&host{})
		out := instance.EchoDir(bindings.LmEchoDirArgs{A0: d})
		invalid(out.Status, out.Failure, "a bad string in a nested record")
		finish(instance)
		var bBad NodeB = bindings.LmEchoBArg0_Z()
		bBad.Case = 42
		held := bBad
		instance = start(&host{})
		mutOut := instance.EchoMutual(bindings.LmEchoMutualArgs{A0: bindings.LmEchoMutualArg0_Y(&held)})
		invalid(mutOut.Status, mutOut.Failure, "a mutual pair invalid at its far end")
		finish(instance)
		instance = start(&host{})
		button := bindings.LmEchoViewArg0_Button(bad, bindings.LmEchoMsgArg0_Done())
		viewOut := instance.EchoView(bindings.LmEchoViewArgs{A0: bindings.LmEchoViewArg0_Column([]Node{button})})
		invalid(viewOut.Status, viewOut.Failure, "a bad string in a nested button")
		finish(instance)
	}
	// Invalid values from the host, at depths 0, 1 and 2.
	{
		badLeaf := Tree{Case: 99}
		for name, tree := range map[string]Tree{
			"at depth 0": badLeaf,
			"at depth 1": branch(badLeaf),
			"at depth 2": branch(leaf(1), branch(leaf(2), badLeaf)),
		} {
			instance := start(&host{mode: "preset", presetTree: tree})
			out := instance.RunTree(bindings.LmRunTreeArgs{A0: leaf(0)})
			invalid(out.Status, out.Failure, "hosted tree result with a bad tag "+name)
			finish(instance)
		}
		instance := start(&host{mode: "preset", presetChain: chainOf(5, bindings.LmEchoChainArg0_Link(6, nil))})
		out := instance.RunChain(bindings.LmRunChainArgs{A0: end()})
		invalid(out.Status, out.Failure, "hosted chain result with a nil link")
		finish(instance)
	}

	// ---- host faults and panics keep their own classification, with deep values in flight ----
	{
		instance := start(&host{mode: "fault"})
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: nested(500, leaf(1))})
		fatal(out.Status, out.Failure, "host-fault", "host fault")
		must(out.Failure.Message == "tree unavailable", "host fault message")
		finish(instance)
	}
	{
		h := &host{mode: "panic"}
		instance := start(h)
		out := instance.RunTree(bindings.LmRunTreeArgs{A0: nested(500, leaf(1))})
		must(h.panicked && out.Status == bindings.StatusFatal && out.Failure != nil && out.Failure.Code != "invalid-value", "host panic keeps its own classification")
		again := instance.RunTree(bindings.LmRunTreeArgs{A0: leaf(1)})
		must(again.Status == bindings.StatusLifecycleError, "lifecycle after a panic")
		finish(instance)
	}

	// ---- a recursive value in a checked-error payload, beside a real declared error ----
	{
		payload := branch(leaf(1), branch(leaf(2), branch()))
		instance := start(&host{failMode: "bad", failTree: payload})
		out := instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 1 && same(out.Error.C1V0, payload), "a recursive error payload")
		finish(instance)
		instance = start(&host{failMode: "broken"})
		out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
		must(out.Status == bindings.StatusDeclaredError && out.Error.Case == 2 && out.Error.C2V0 == "boom", "the other declared error")
		finish(instance)
		instance = start(&host{})
		out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 8})
		must(out.Status == bindings.StatusOk && same(out.Value, leaf(8)), "no error")
		finish(instance)
		// At the cap, over it, malformed, and cyclic.
		instance = start(&host{failMode: "bad", failTree: nested(maxDepth-1, leaf(1))})
		out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
		must(out.Status == bindings.StatusDeclaredError && depthOf(out.Error.C1V0) == maxDepth-1, "an error payload at the cap")
		finish(instance)
		for name, tree := range map[string]Tree{
			"over the cap": nested(maxDepth, leaf(1)),
			"malformed":    branch(leaf(1), branch(Tree{Case: 77})),
		} {
			instance = start(&host{failMode: "bad", failTree: tree})
			out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
			invalid(out.Status, out.Failure, "an error payload "+name)
			finish(instance)
		}
		kids := make([]Tree, 1)
		cyclic := bindings.LmEchoTreeArg0_Branch(kids)
		kids[0] = cyclic
		instance = start(&host{failMode: "bad", failTree: cyclic})
		out = instance.RunFailing(bindings.LmRunFailingArgs{A0: 1})
		invalid(out.Status, out.Failure, "a cyclic error payload")
		finish(instance)
	}
	fmt.Println("OK")
}
`;

describe('Go recursive types: generated declarations', () => {
    it('spells a direct recursion as a pointer and a list recursion as a slice, with a depth cap', () => {
        const emitted = emitCorpus(true);
        const bindings = file(emitted, 'bindings');
        const program = file(emitted, 'program');
        const alias = (name: string) =>
            new RegExp(`type ${name} = (LmU_[0-9a-f]+)`).exec(bindings)![1]!;
        const chain = alias('LmEchoChainArg0');
        const tree = alias('LmEchoTreeArg0');
        expect(bindings).toContain(`v1 *${chain}`);
        expect(bindings).toContain(`C2V1 *${chain}`);
        expect(bindings).toContain(`C1V0 []${tree}`);
        expect(bindings).not.toContain(`*${tree}`);
        expect(program).toContain(`const lmWireMaxDepth = ${LM_WIRE_MAX_DEPTH}`);
        expect(program).toContain('if depth >= lmWireMaxDepth');
        expect(program).toContain('depth+1');
    });

    it('emits the same API with optimization on and off', () => {
        expect(file(emitCorpus(false), 'bindings')).toBe(file(emitCorpus(true), 'bindings'));
    });

    it('a boundary without recursion carries no depth machinery', () => {
        const fixture = buildBoundaryFixture({
            root: '/main.lm',
            modules: {
                '/main.lm': 'import Lookup\n()',
                '/Lookup.lm': `type Lookup := {}
impl Lookup {
    step :: (Int) => Int
    fn step(n) { n }
}
run :: (Int) => Int
fn run(n) { Lookup.step(n) }
`,
            },
            operations: [{ module: '/Lookup.lm', name: 'Lookup.step', ownerId: 'fixture' }],
            exports: [{ name: 'run' }],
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
                    symbol: 'OpStep',
                })),
                exports: fixture.exports.map((entry) => ({
                    definition: entry.definition,
                    symbol: 'Run',
                })),
            },
        };
        const checked = fixture.validate();
        if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
        const program = file(emitBoundary(checked.value, defaultBoundaryTargets), 'program');
        expect(program).not.toContain('lmWireMaxDepth');
        expect(program).not.toContain('depth int');
    });
});

describe('Go recursive types: conformance', () => {
    for (const optimize of [false, true])
        it(`converts recursive values in both directions (optimized=${optimize})`, () => {
            if (unavailable) {
                console.warn(`[go-recursive] UNAVAILABLE optimized=${optimize}: ${unavailable}`);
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
