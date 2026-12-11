// The Go host of recursive-conformance.test.ts. It prints the one transcript the other profiles print.
import { LM_WIRE_MAX_DEPTH } from '../../src/backend/boundary-wire.ts';

export const goTypes = (source: string): { error: string } => {
    const error = /type LmOpFailingOutcome = Outcome\[[^,]+, (\w+)\]/.exec(source)?.[1];
    if (!error) throw Error('no failing error row in the Go bindings');
    return { error };
};

export const GO_MAIN = (t: ReturnType<typeof goTypes>): string => String.raw`
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	"host/laminar_generated/bindings"
)

const maxDepth = ${LM_WIRE_MAX_DEPTH}

type Tree = bindings.LmRunTreeArg0
type Chain = bindings.LmRunChainArg0
type NodeA = bindings.LmRunMutualArg0
type NodeB = bindings.LmRunSideArg0
type Msg = bindings.LmRunMsgArg0
type Node = bindings.LmRunViewArg0
type HostErr = bindings.${t.error}

var out strings.Builder

func say(format string, args ...any) { fmt.Fprintf(&out, format, args...) }

func must(ok bool, what string) {
	if !ok {
		fmt.Fprintln(os.Stderr, "FAILED: "+what)
		os.Exit(1)
	}
}

func leaf(n int64) Tree         { return bindings.LmRunTreeArg0_Leaf(n) }
func branch(kids ...Tree) Tree  { return bindings.LmRunTreeArg0_Branch(kids) }

func showTree(t Tree) string {
	if v, ok := bindings.LmRunTreeArg0__Get_Leaf(t); ok {
		return strconv.FormatInt(v, 10)
	}
	kids, _ := bindings.LmRunTreeArg0__Get_Branch(t)
	parts := make([]string, len(kids))
	for i, k := range kids {
		parts[i] = showTree(k)
	}
	return "[" + strings.Join(parts, " ") + "]"
}

// nestedBranches counts nested single-child branches and returns the leaf under them; -1 when the shape is wrong.
func nestedBranches(t Tree) (int, int64) {
	n := 0
	for {
		kids, ok := bindings.LmRunTreeArg0__Get_Branch(t)
		if !ok {
			v, isLeaf := bindings.LmRunTreeArg0__Get_Leaf(t)
			if !isLeaf {
				return -1, 0
			}
			return n, v
		}
		if len(kids) != 1 {
			return -1, 0
		}
		n++
		t = kids[0]
	}
}

func nested(b int, bottom Tree) Tree {
	t := bottom
	for i := 0; i < b; i++ {
		t = branch(t)
	}
	return t
}

func chainOf(n int) Chain {
	c := bindings.LmRunChainArg0_End()
	for i := n; i >= 1; i-- {
		next := c
		c = bindings.LmRunChainArg0_Link(int64(i), &next)
	}
	return c
}

func chainLinks(c Chain) int {
	n := 0
	for {
		v, next, ok := bindings.LmRunChainArg0__Get_Link(c)
		if !ok {
			if !bindings.LmRunChainArg0__Is_End(c) {
				return -1
			}
			return n
		}
		n++
		if (v != int64(n) && v != int64(n-1)) || next == nil {
			return -1
		}
		c = *next
	}
}

func showA(a NodeA) string {
	if v, ok := bindings.LmRunMutualArg0__Get_X(a); ok {
		return "X(" + strconv.FormatInt(v, 10) + ")"
	}
	b, ok := bindings.LmRunMutualArg0__Get_Y(a)
	must(ok && b != nil, "mutual A case")
	return "Y(" + showB(*b) + ")"
}

func showB(b NodeB) string {
	if bindings.LmRunSideArg0__Is_Z(b) {
		return "Z"
	}
	a, ok := bindings.LmRunSideArg0__Get_W(b)
	must(ok && a != nil, "mutual B case")
	return "W(" + showA(*a) + ")"
}

func showMsg(m Msg) string {
	if s, ok := bindings.LmRunMsgArg0__Get_Add(m); ok {
		return "Add(" + s + ")"
	}
	if n, ok := bindings.LmRunMsgArg0__Get_Remove(m); ok {
		return "Remove(" + strconv.FormatInt(n, 10) + ")"
	}
	return "Done"
}

func showNode(n Node) string {
	if s, ok := bindings.LmRunViewArg0__Get_Text(n); ok {
		return "Text(" + s + ")"
	}
	if kids, ok := bindings.LmRunViewArg0__Get_Column(n); ok {
		parts := make([]string, len(kids))
		for i, k := range kids {
			parts[i] = showNode(k)
		}
		return "Column(" + strings.Join(parts, ", ") + ")"
	}
	label, m, ok := bindings.LmRunViewArg0__Get_Button(n)
	must(ok, "node case")
	return "Button(" + label + ", " + showMsg(m) + ")"
}

// ---- the host: hosted operations ----

type host struct {
	received Tree
	given    Tree
}

func inc(t Tree) Tree {
	if v, ok := bindings.LmRunTreeArg0__Get_Leaf(t); ok {
		return leaf(v + 1)
	}
	kids, _ := bindings.LmRunTreeArg0__Get_Branch(t)
	copied := make([]Tree, len(kids))
	for i, k := range kids {
		copied[i] = inc(k)
	}
	if len(copied) == 0 {
		copied = nil
	}
	return bindings.LmRunTreeArg0_Branch(copied)
}

func (h *host) OpTree(a0 Tree) bindings.LmOpTreeOutcome {
	h.received = a0
	h.given = inc(a0)
	return bindings.LmOpTreeOutcome{Status: bindings.StatusOk, Value: h.given}
}

// Text and button labels gain a "!".
func bang(n Node) Node {
	if s, ok := bindings.LmRunViewArg0__Get_Text(n); ok {
		return bindings.LmRunViewArg0_Text(s + "!")
	}
	if kids, ok := bindings.LmRunViewArg0__Get_Column(n); ok {
		copied := make([]Node, len(kids))
		for i, k := range kids {
			copied[i] = bang(k)
		}
		if len(copied) == 0 {
			copied = nil
		}
		return bindings.LmRunViewArg0_Column(copied)
	}
	label, m, _ := bindings.LmRunViewArg0__Get_Button(n)
	return bindings.LmRunViewArg0_Button(label+"!", m)
}

func (h *host) OpView(a0 Node) bindings.LmOpViewOutcome {
	return bindings.LmOpViewOutcome{Status: bindings.StatusOk, Value: bang(a0)}
}

// 1: Bad([1 [2 []] 1]); 2: Broken("boom"); 3: Bad over the cap; 4: Bad at the cap; else Leaf(n).
func (h *host) OpFailing(a0 int64) bindings.LmOpFailingOutcome {
	declared := func(e HostErr) bindings.LmOpFailingOutcome {
		return bindings.LmOpFailingOutcome{Status: bindings.StatusDeclaredError, Error: e}
	}
	switch a0 {
	case 1:
		return declared(HostErr{Case: 1, C1V0: branch(leaf(1), branch(leaf(2), branch()), leaf(a0))})
	case 2:
		return declared(HostErr{Case: 2, C2V0: "boom"})
	case 3:
		return declared(HostErr{Case: 1, C1V0: nested(maxDepth, leaf(1))})
	case 4:
		return declared(HostErr{Case: 1, C1V0: nested(maxDepth-1, leaf(1))})
	}
	return bindings.LmOpFailingOutcome{Status: bindings.StatusOk, Value: leaf(a0)}
}

func start(h *host) *bindings.Instance {
	instance, failure := bindings.New(h)
	must(failure == nil, "New")
	return instance
}

func finish(instance *bindings.Instance) { must(instance.Destroy() == nil, "Destroy") }

func refused(status bindings.Status, failure *bindings.Fatal) bool {
	return status == bindings.StatusFatal && failure != nil && failure.Code == "invalid-value"
}

// ---- scenarios ----

func treeClobbered() {
	h := &host{}
	instance := start(h)
	input := branch(leaf(1), branch(), branch(leaf(2), branch(leaf(3))), leaf(4))
	result := instance.RunTree(bindings.LmRunTreeArgs{A0: input})
	must(result.Status == bindings.StatusOk, "tree status")
	// The program's argument and the host's result are copies: mutate the host's values.
	kids, _ := bindings.LmRunTreeArg0__Get_Branch(input)
	kids[0] = leaf(-1)
	hostKids, _ := bindings.LmRunTreeArg0__Get_Branch(h.given)
	hostKids[0] = leaf(-2)
	resultKids, _ := bindings.LmRunTreeArg0__Get_Branch(result.Value)
	must(&resultKids[0] != &hostKids[0], "the result does not alias the host's slice")
	say("tree [1 [] [2 [3]] 4] -> %s\n", showTree(result.Value))
	say("tree host storage freed and producer released after the call: result intact\n")
	finish(instance)
}

func treeCase(label string, input Tree) {
	instance := start(&host{})
	result := instance.RunTree(bindings.LmRunTreeArgs{A0: input})
	must(result.Status == bindings.StatusOk, "tree status")
	say("tree %s -> %s\n", label, showTree(result.Value))
	finish(instance)
}

func treeWide() {
	const n = 20000
	kids := make([]Tree, n)
	for i := range kids {
		kids[i] = leaf(int64(i))
	}
	instance := start(&host{})
	result := instance.RunTree(bindings.LmRunTreeArgs{A0: branch(kids...)})
	must(result.Status == bindings.StatusOk, "wide tree status")
	got, _ := bindings.LmRunTreeArg0__Get_Branch(result.Value)
	must(len(got) == n, "wide tree length")
	first, _ := bindings.LmRunTreeArg0__Get_Leaf(got[0])
	last, _ := bindings.LmRunTreeArg0__Get_Leaf(got[n-1])
	say("tree %d leaves -> %d leaves, first %d, last %d\n", n, len(got), first, last)
	finish(instance)
}

func treeNested(branches int) {
	instance := start(&host{})
	result := instance.RunTree(bindings.LmRunTreeArgs{A0: nested(branches, leaf(7))})
	say("tree %d nested branches -> ", branches)
	if refused(result.Status, result.Failure) {
		say("refused\n")
	} else {
		must(result.Status == bindings.StatusOk, "nested tree status")
		n, v := nestedBranches(result.Value)
		say("%d nested branches, leaf %d\n", n, v)
	}
	finish(instance)
}

func treeCyclic() {
	kids := make([]Tree, 1)
	cyclic := bindings.LmRunTreeArg0_Branch(kids)
	kids[0] = cyclic
	instance := start(&host{})
	result := instance.RunTree(bindings.LmRunTreeArgs{A0: cyclic})
	if refused(result.Status, result.Failure) {
		say("tree that lists itself -> refused\n")
	} else {
		say("tree that lists itself -> ACCEPTED\n")
	}
	finish(instance)
}

func chainCase(name string, links int, grow bool) {
	instance := start(&host{})
	say("%s %d links -> ", name, links)
	var value Chain
	var status bindings.Status
	var failure *bindings.Fatal
	if grow {
		r := instance.RunGrow(bindings.LmRunGrowArgs{A0: chainOf(links)})
		value, status, failure = r.Value, r.Status, r.Failure
	} else {
		r := instance.RunChain(bindings.LmRunChainArgs{A0: chainOf(links)})
		value, status, failure = r.Value, r.Status, r.Failure
	}
	if refused(status, failure) {
		say("refused\n")
	} else {
		must(status == bindings.StatusOk, "chain status")
		say("%d links\n", chainLinks(value))
	}
	finish(instance)
}

func chainCyclic() {
	var self Chain
	self = bindings.LmRunChainArg0_Link(1, &self)
	instance := start(&host{})
	result := instance.RunChain(bindings.LmRunChainArgs{A0: self})
	if refused(result.Status, result.Failure) {
		say("chain whose link is itself -> refused\n")
	} else {
		say("chain whose link is itself -> ACCEPTED\n")
	}
	finish(instance)
}

func mutualCase(shape int) {
	var a NodeA
	switch shape {
	case 0:
		a = bindings.LmRunMutualArg0_X(7)
	case 1:
		b := bindings.LmRunSideArg0_Z()
		a = bindings.LmRunMutualArg0_Y(&b)
	case 2:
		x := bindings.LmRunMutualArg0_X(8)
		b := bindings.LmRunSideArg0_W(&x)
		a = bindings.LmRunMutualArg0_Y(&b)
	default:
		x := bindings.LmRunMutualArg0_X(9)
		b1 := bindings.LmRunSideArg0_W(&x)
		a1 := bindings.LmRunMutualArg0_Y(&b1)
		b2 := bindings.LmRunSideArg0_W(&a1)
		a = bindings.LmRunMutualArg0_Y(&b2)
	}
	instance := start(&host{})
	result := instance.RunMutual(bindings.LmRunMutualArgs{A0: a})
	must(result.Status == bindings.StatusOk, "mutual status")
	say("mutual %s -> %s\n", showA(a), showA(result.Value))
	finish(instance)
}

func sideCase(w bool) {
	var b NodeB
	if w {
		x := bindings.LmRunMutualArg0_X(5)
		b = bindings.LmRunSideArg0_W(&x)
	} else {
		b = bindings.LmRunSideArg0_Z()
	}
	instance := start(&host{})
	result := instance.RunSide(bindings.LmRunSideArgs{A0: b})
	must(result.Status == bindings.StatusOk, "side status")
	say("side %s -> %s\n", showB(b), showB(result.Value))
	finish(instance)
}

func msgCase(m Msg) {
	instance := start(&host{})
	result := instance.RunMsg(bindings.LmRunMsgArgs{A0: m})
	must(result.Status == bindings.StatusOk, "msg status")
	say("msg %s -> %s\n", showMsg(m), showMsg(result.Value))
	finish(instance)
}

func viewCase() {
	root := bindings.LmRunViewArg0_Column([]Node{
		bindings.LmRunViewArg0_Text("title"),
		bindings.LmRunViewArg0_Button("add", bindings.LmRunMsgArg0_Add("milk")),
		bindings.LmRunViewArg0_Column([]Node{bindings.LmRunViewArg0_Button("remove", bindings.LmRunMsgArg0_Remove(7))}),
		bindings.LmRunViewArg0_Column(nil),
	})
	instance := start(&host{})
	result := instance.RunView(bindings.LmRunViewArgs{A0: root})
	must(result.Status == bindings.StatusOk, "view status")
	say("view %s\n  -> %s\n", showNode(root), showNode(result.Value))
	finish(instance)
}

func failingCase(n int64) {
	instance := start(&host{})
	result := instance.RunFailing(bindings.LmRunFailingArgs{A0: n})
	say("failing %d -> ", n)
	if refused(result.Status, result.Failure) {
		say("refused")
	} else {
		must(result.Status == bindings.StatusOk, "failing status")
		if t, ok := bindings.LmRunFailingResult__Get_Fine(result.Value); ok {
			say("Fine(%s)", showTree(t))
		} else if t, ok := bindings.LmRunFailingResult__Get_Bad(result.Value); ok {
			if depth, _ := nestedBranches(t); depth >= 0 {
				say("Bad(%d nested branches)", depth)
			} else {
				say("Bad(%s)", showTree(t))
			}
		} else {
			s, ok := bindings.LmRunFailingResult__Get_Broke(result.Value)
			must(ok, "failing union case")
			say("Broke(%s)", s)
		}
	}
	say("\n")
	finish(instance)
}

func main() {
	treeClobbered()
	treeCase("leaf 7", leaf(7))
	treeCase("[]", branch())
	treeWide()
	for shape := 0; shape < 4; shape++ {
		mutualCase(shape)
	}
	sideCase(true)
	sideCase(false)
	msgCase(bindings.LmRunMsgArg0_Add("milk"))
	msgCase(bindings.LmRunMsgArg0_Done())
	msgCase(bindings.LmRunMsgArg0_Remove(7))
	viewCase()
	chainCase("chain", 0, false)
	chainCase("chain", 5, false)
	chainCase("chain", maxDepth-1, false)
	chainCase("chain", maxDepth, false)
	chainCase("chain", 100000, false)
	chainCase("grow", maxDepth-2, true)
	chainCase("grow", maxDepth-1, true)
	treeNested(maxDepth - 1)
	treeNested(maxDepth)
	treeNested(100000)
	treeCyclic()
	chainCyclic()
	for _, n := range []int64{1, 2, 8, 4, 3} {
		failingCase(n)
	}
	fmt.Print(out.String())
}
`;
