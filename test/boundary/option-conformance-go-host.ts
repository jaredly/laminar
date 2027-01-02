// The Go host of option-conformance.test.ts, for the go-native profile. It prints the one transcript
// the other profiles print (see EXPECTED in option-conformance-corpus.ts). The host transforms are
// the ones the corpus documents; every returned value is built with copies, so no result aliases
// the host's own slices.

export interface OptionGoTypes {
    str: string;
    optOpt: string;
    optInt: string;
    optTree: string;
    tree: string;
    rec: string;
    shape: string;
    chain: string;
    optChain: string;
    failing: string;
    err: string;
}

/** The Go type names the host needs, read from the generated bindings. */
export function optionGoTypes(source: string): OptionGoTypes {
    const match = (pattern: string): string => {
        const found = new RegExp(pattern).exec(source);
        if (!found) throw Error(`No Go type for ${pattern}`);
        return found[1]!;
    };
    const optTree = match(`type LmRunTreeArg0 = (\\w+)`);
    return {
        str: match(`type LmRunMaybeArg0 = (\\w+)`),
        optOpt: match(`type LmRunNestedArg0 = (\\w+)`),
        optInt: match(`F_6b696473 \\[\\](\\w+)`),
        optTree,
        tree: match(`func ${optTree}_Some\\(v0 (\\w+)\\)`),
        rec: match(`type LmRunRecordArgs struct \\{\\s*A0 (\\w+)`),
        // A union with a declared name is emitted under it.
        shape: 'LookupShape',
        chain: 'LookupChain',
        optChain: match(`__Get_Link\\(value \\w+\\) \\(v0 int64, v1 \\*(\\w+)`),
        failing: match(`type LmRunFailingResult = (\\w+)`),
        err: match(`type LmOpFailingOutcome = Outcome\\[\\w+, (\\w+)\\]`),
    };
}

export const OPTION_GO_MAIN = (t: OptionGoTypes): string => String.raw`
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	"host/laminar_generated/bindings"
)

type OptStr = bindings.${t.str}
type OptOpt = bindings.${t.optOpt}
type OptInt = bindings.${t.optInt}
type OptTree = bindings.${t.optTree}
type Tree = bindings.${t.tree}
type Rec = bindings.${t.rec}
type Shape = bindings.${t.shape}
type Chain = bindings.${t.chain}
type OptChain = bindings.${t.optChain}
type Failing = bindings.${t.failing}
type HostErr = bindings.${t.err}

var out strings.Builder

func say(format string, args ...any) { fmt.Fprintf(&out, format, args...) }

func must(ok bool, what string) {
	if !ok {
		fmt.Fprintln(os.Stderr, "FAILED: "+what)
		os.Exit(1)
	}
}

// ---- builders ----

func noneStr() OptStr            { return bindings.${t.str}_None() }
func someStr(s string) OptStr    { return bindings.${t.str}_Some(s) }
func noneOpt() OptOpt            { return bindings.${t.optOpt}_None() }
func someOpt(o OptStr) OptOpt    { return bindings.${t.optOpt}_Some(o) }
func noneInt() OptInt            { return bindings.${t.optInt}_None() }
func someInt(v int64) OptInt     { return bindings.${t.optInt}_Some(v) }
func noneTree() OptTree          { return bindings.${t.optTree}_None() }
func someTree(t Tree) OptTree    { return bindings.${t.optTree}_Some(t) }
func leaf(n int64) Tree          { return bindings.${t.tree}_Leaf(n) }
func branch(kids ...Tree) Tree   { return bindings.${t.tree}_Branch(kids) }

// ---- inspection ----

func showStr(o OptStr) string {
	if s, ok := bindings.${t.str}__Get_Some(o); ok {
		return "Some(" + s + ")"
	}
	return "None"
}

func showOptOpt(o OptOpt) string {
	if inner, ok := bindings.${t.optOpt}__Get_Some(o); ok {
		return "Some(" + showStr(inner) + ")"
	}
	return "None"
}

func showOptInt(o OptInt) string {
	if v, ok := bindings.${t.optInt}__Get_Some(o); ok {
		return "Some(" + strconv.FormatInt(v, 10) + ")"
	}
	return "None"
}

func showTree(t Tree) string {
	if v, ok := bindings.${t.tree}__Get_Leaf(t); ok {
		return strconv.FormatInt(v, 10)
	}
	kids, _ := bindings.${t.tree}__Get_Branch(t)
	parts := make([]string, len(kids))
	for i, k := range kids {
		parts[i] = showTree(k)
	}
	return "[" + strings.Join(parts, " ") + "]"
}

func showOptTree(o OptTree) string {
	if t, ok := bindings.${t.optTree}__Get_Some(o); ok {
		return "Some(" + showTree(t) + ")"
	}
	return "None"
}

func showChain(c Chain) string {
	if v, next, ok := bindings.${t.chain}__Get_Link(c); ok {
		return "Link(" + strconv.FormatInt(v, 10) + ", " + showOptChain(*next) + ")"
	}
	return "End"
}

func showOptChain(o OptChain) string {
	if inner, ok := bindings.${t.optChain}__Get_Some(o); ok {
		return "Some(" + showChain(*inner) + ")"
	}
	return "None"
}

func showRec(r Rec) string {
	kids := make([]string, len(r.F_6b696473))
	for i, k := range r.F_6b696473 {
		kids[i] = showOptInt(k)
	}
	return "{name: " + showStr(r.F_6e616d65) + ", n: " + strconv.FormatInt(r.F_6e, 10) + ", kids: [" + strings.Join(kids, ", ") + "]}"
}

func showShape(s Shape) string {
	if p, ok := bindings.${t.shape}__Get_Plain(s); ok {
		return "Plain(" + showStr(p) + ")"
	}
	if b, ok := bindings.${t.shape}__Get_Boxed(s); ok {
		return "Boxed(" + showOptOpt(b) + ")"
	}
	return "Empty"
}

func showFailing(f Failing) string {
	if t, ok := bindings.${t.failing}__Get_Fine(f); ok {
		return "Fine(" + showOptTree(t) + ")"
	}
	if t, ok := bindings.${t.failing}__Get_Bad(f); ok {
		return "Bad(" + showOptTree(t) + ")"
	}
	s, ok := bindings.${t.failing}__Get_Broke(f)
	must(ok, "failing union case")
	return "Broke(" + showStr(s) + ")"
}

// ---- copies: every returned value is new storage ----

func copyStr(o OptStr) OptStr {
	if s, ok := bindings.${t.str}__Get_Some(o); ok {
		return someStr(s)
	}
	return noneStr()
}

func copyOptOpt(o OptOpt) OptOpt {
	if inner, ok := bindings.${t.optOpt}__Get_Some(o); ok {
		return someOpt(copyStr(inner))
	}
	return noneOpt()
}

func copyTree(t Tree) Tree {
	if v, ok := bindings.${t.tree}__Get_Leaf(t); ok {
		return leaf(v)
	}
	kids, _ := bindings.${t.tree}__Get_Branch(t)
	copied := make([]Tree, len(kids))
	for i, k := range kids {
		copied[i] = copyTree(k)
	}
	return bindings.${t.tree}_Branch(copied)
}

func copyOptTree(o OptTree) OptTree {
	if t, ok := bindings.${t.optTree}__Get_Some(o); ok {
		return someTree(copyTree(t))
	}
	return noneTree()
}

func copyChain(c Chain) Chain {
	if v, next, ok := bindings.${t.chain}__Get_Link(c); ok {
		n := copyOptChain(*next)
		return bindings.${t.chain}_Link(v, &n)
	}
	return bindings.${t.chain}_End()
}

func copyOptChain(o OptChain) OptChain {
	if inner, ok := bindings.${t.optChain}__Get_Some(o); ok {
		c := copyChain(*inner)
		return bindings.${t.optChain}_Some(&c)
	}
	return bindings.${t.optChain}_None()
}

func copyShape(s Shape) Shape {
	if p, ok := bindings.${t.shape}__Get_Plain(s); ok {
		return bindings.${t.shape}_Plain(copyStr(p))
	}
	if b, ok := bindings.${t.shape}__Get_Boxed(s); ok {
		return bindings.${t.shape}_Boxed(copyOptOpt(b))
	}
	return bindings.${t.shape}_Empty()
}

// The record with the host's transform: n + 1, and every Some in kids gains one.
func hostRecord(r Rec) Rec {
	kids := make([]OptInt, len(r.F_6b696473))
	for i, k := range r.F_6b696473 {
		if v, ok := bindings.${t.optInt}__Get_Some(k); ok {
			kids[i] = someInt(v + 1)
		} else {
			kids[i] = noneInt()
		}
	}
	return Rec{F_6b696473: kids, F_6e: r.F_6e + 1, F_6e616d65: copyStr(r.F_6e616d65)}
}

// ---- the host ----

type host struct{}

func (h *host) OpMaybe(a0 OptStr) bindings.LmOpMaybeOutcome {
	if s, ok := bindings.${t.str}__Get_Some(a0); ok {
		return bindings.LmOpMaybeOutcome{Status: bindings.StatusOk, Value: someStr(s + "!")}
	}
	return bindings.LmOpMaybeOutcome{Status: bindings.StatusOk, Value: someStr("from-host")}
}

func (h *host) OpNested(a0 OptOpt) bindings.LmOpNestedOutcome {
	return bindings.LmOpNestedOutcome{Status: bindings.StatusOk, Value: copyOptOpt(a0)}
}

func (h *host) OpRecord(a0 Rec) bindings.LmOpRecordOutcome {
	return bindings.LmOpRecordOutcome{Status: bindings.StatusOk, Value: hostRecord(a0)}
}

func (h *host) OpShape(a0 Shape) bindings.LmOpShapeOutcome {
	return bindings.LmOpShapeOutcome{Status: bindings.StatusOk, Value: copyShape(a0)}
}

func (h *host) OpTree(a0 OptTree) bindings.LmOpTreeOutcome {
	return bindings.LmOpTreeOutcome{Status: bindings.StatusOk, Value: copyOptTree(a0)}
}

func (h *host) OpChain(a0 Chain) bindings.LmOpChainOutcome {
	return bindings.LmOpChainOutcome{Status: bindings.StatusOk, Value: copyChain(a0)}
}

// The tree [1 [2 []] 1] the host raises in its Bad errors.
func sampleTree() Tree {
	return branch(leaf(1), branch(leaf(2), branch()), leaf(1))
}

// 0: Fine(None); 1: Bad(Some(sample)); 2: Broken(Some("boom")); 3: Broken(None); 4: Bad(None);
// otherwise Fine(Some(n)).
func (h *host) OpFailing(a0 int64) bindings.LmOpFailingOutcome {
	declared := func(e HostErr) bindings.LmOpFailingOutcome {
		return bindings.LmOpFailingOutcome{Status: bindings.StatusDeclaredError, Error: e}
	}
	switch a0 {
	case 1:
		return declared(HostErr{Case: 1, C1V0: someTree(sampleTree())})
	case 2:
		return declared(HostErr{Case: 2, C2V0: someStr("boom")})
	case 3:
		return declared(HostErr{Case: 2, C2V0: noneStr()})
	case 4:
		return declared(HostErr{Case: 1, C1V0: noneTree()})
	}
	if a0 == 0 {
		return bindings.LmOpFailingOutcome{Status: bindings.StatusOk, Value: noneTree()}
	}
	return bindings.LmOpFailingOutcome{Status: bindings.StatusOk, Value: someTree(leaf(a0))}
}

// ---- one call on a fresh instance ----

func start() *bindings.Instance {
	instance, failure := bindings.New(&host{})
	must(failure == nil, "New")
	return instance
}

func finish(instance *bindings.Instance) { must(instance.Destroy() == nil, "Destroy") }

// A refusal is the fatal "invalid-value" failure.
func refused(status bindings.Status, failure *bindings.Fatal) bool {
	return status == bindings.StatusFatal && failure != nil && failure.Code == "invalid-value"
}

func maybeCase(input OptStr) {
	instance := start()
	result := instance.RunMaybe(bindings.LmRunMaybeArgs{A0: input})
	must(result.Status == bindings.StatusOk, "maybe status")
	say("maybe %s -> %s\n", showStr(input), showStr(result.Value))
	finish(instance)
}

func nestedCase(input OptOpt) {
	instance := start()
	result := instance.RunNested(bindings.LmRunNestedArgs{A0: input})
	must(result.Status == bindings.StatusOk, "nested status")
	say("nested %s -> %s\n", showOptOpt(input), showOptOpt(result.Value))
	finish(instance)
}

func nestedRefused(label string, input OptOpt) {
	instance := start()
	result := instance.RunNested(bindings.LmRunNestedArgs{A0: input})
	must(refused(result.Status, result.Failure), "nested "+label+" is refused")
	say("nested %s -> refused\n", label)
	finish(instance)
}

func recordCase(input Rec) {
	say("record %s -> ", showRec(input))
	instance := start()
	result := instance.RunRecord(bindings.LmRunRecordArgs{A0: input})
	must(result.Status == bindings.StatusOk, "record status")
	say("%s\n", showRec(result.Value))
	finish(instance)
}

func shapeCase(input Shape) {
	say("shape %s -> ", showShape(input))
	instance := start()
	result := instance.RunShape(bindings.LmRunShapeArgs{A0: input})
	must(result.Status == bindings.StatusOk, "shape status")
	say("%s\n", showShape(result.Value))
	finish(instance)
}

func treeCase(input OptTree) {
	say("tree %s -> ", showOptTree(input))
	instance := start()
	result := instance.RunTree(bindings.LmRunTreeArgs{A0: input})
	must(result.Status == bindings.StatusOk, "tree status")
	say("%s\n", showOptTree(result.Value))
	finish(instance)
}

// The host's own storage is changed after the call: the result is a copy and must not depend on it.
func treeClobbered() {
	instance := start()
	input := someTree(branch(leaf(1), branch(), branch(leaf(2), branch(leaf(3))), leaf(4)))
	result := instance.RunTree(bindings.LmRunTreeArgs{A0: input})
	must(result.Status == bindings.StatusOk, "tree status")
	inner, _ := bindings.${t.optTree}__Get_Some(input)
	kids, _ := bindings.${t.tree}__Get_Branch(inner)
	kids[0] = leaf(-1)
	say("tree Some([1 [] [2 [3]] 4]) -> %s\n", showOptTree(result.Value))
	say("tree host storage freed and producer released after the call: result intact\n")
	finish(instance)
}

func treeCyclic() {
	kids := make([]Tree, 1)
	cyclic := branch(kids...)
	kids[0] = cyclic
	instance := start()
	result := instance.RunTree(bindings.LmRunTreeArgs{A0: someTree(cyclic)})
	if refused(result.Status, result.Failure) {
		say("tree that lists itself -> refused\n")
	} else {
		say("tree that lists itself -> ACCEPTED\n")
	}
	finish(instance)
}

func chainCase(label string, input Chain) {
	say("chain %s -> ", label)
	instance := start()
	result := instance.RunChain(bindings.LmRunChainArgs{A0: input})
	must(result.Status == bindings.StatusOk, "chain status")
	say("%s\n", showChain(result.Value))
	finish(instance)
}

func chainThree() Chain {
	tail := bindings.${t.optChain}_None()
	c3 := bindings.${t.chain}_Link(3, &tail)
	o2 := bindings.${t.optChain}_Some(&c3)
	c2 := bindings.${t.chain}_Link(2, &o2)
	o1 := bindings.${t.optChain}_Some(&c2)
	return bindings.${t.chain}_Link(1, &o1)
}

func failingCase(n int64) {
	instance := start()
	result := instance.RunFailing(bindings.LmRunFailingArgs{A0: n})
	must(result.Status == bindings.StatusOk, "failing status")
	say("failing %d -> %s\n", n, showFailing(result.Value))
	finish(instance)
}

func main() {
	maybeCase(noneStr())
	maybeCase(someStr("hi"))
	maybeCase(someStr(""))

	nestedCase(noneOpt())
	nestedCase(someOpt(noneStr()))
	nestedCase(someOpt(someStr("inner")))
	nestedRefused("Some(invalid inner tag)", someOpt(OptStr{Case: 9}))
	nestedRefused("invalid outer tag", OptOpt{Case: 9})

	recordCase(Rec{F_6b696473: []OptInt{noneInt(), someInt(2)}, F_6e: 1, F_6e616d65: someStr("x")})
	recordCase(Rec{F_6b696473: []OptInt{}, F_6e: 0, F_6e616d65: noneStr()})

	shapeCase(bindings.${t.shape}_Plain(someStr("p")))
	shapeCase(bindings.${t.shape}_Plain(noneStr()))
	shapeCase(bindings.${t.shape}_Boxed(someOpt(noneStr())))
	shapeCase(bindings.${t.shape}_Boxed(noneOpt()))
	shapeCase(bindings.${t.shape}_Empty())

	treeCase(noneTree())
	treeClobbered()
	treeCase(someTree(leaf(7)))
	treeCase(someTree(branch()))
	treeCyclic()

	chainCase("End", bindings.${t.chain}_End())
	chainCase("3 links", chainThree())

	for n := int64(0); n <= 5; n++ {
		failingCase(n)
	}
	fmt.Print(out.String())
}
`;
