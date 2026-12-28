// The Go host of `go-hosted-operations.test.ts`: the one of `c-hosted-operations-host.ts`, whose
// program it runs, in a package of its own. What the C host counts, this one compares by address.
export const GO_HOST = String.raw`package main

import (
	"fmt"
	"os"
	"runtime"
	"strconv"

	lm "host/laminar_generated/bindings"
)

func must(ok bool, what string) {
	if !ok {
		panic("FAILED: " + what)
	}
}

type host struct {
	kept *lm.Probe_State
	self *lm.Instance
	// Another instance, which an operation of this one enters.
	other *lm.Instance
}

func makeState(n int64) lm.Probe_State {
	items := lm.List_Int_make_cons(n, lm.List_Int_make_cons(n+1, lm.List_Int_make_nil()))
	return lm.Probe_State_make(lm.Vector_Int{n, n + 1}, n, items, "h", lm.Option_String_make_None(),
		lm.Probe_Tree_make_Node(lm.Probe_Tree_make_Leaf(), n, lm.Probe_Tree_make_Leaf()))
}

func (h *host) ProbeEcho(a0 lm.Probe_State) lm.LmProbeEchoOutcome {
	return lm.LmProbeEchoOutcome{Value: a0}
}
func (h *host) ProbeMake(a0 int64) lm.LmProbeMakeOutcome {
	return lm.LmProbeMakeOutcome{Value: makeState(a0)}
}
func (h *host) ProbeGive(a0 lm.Probe_State) lm.LmProbeGiveOutcome {
	return lm.LmProbeGiveOutcome{Value: a0}
}
func (h *host) ProbeSink(a0 lm.Probe_State, a1 lm.List_Int) lm.LmProbeSinkOutcome {
	return lm.LmProbeSinkOutcome{}
}
func bumpState(s *lm.Probe_State, by int64) {
	*lm.Probe_State_at_count(s) += by
	items := lm.Probe_State_at_items(s)
	*items = lm.List_Int_make_cons(by, *items)
	*lm.Probe_State_at_name(s) = "bumped"
	*lm.Probe_State_at_note(s) = lm.Option_String_make_Some("by host")
	tree := lm.Probe_State_at_tree(s)
	*tree = lm.Probe_Tree_make_Node(*tree, by, lm.Probe_Tree_make_Leaf())
}
func (h *host) ProbeBump(a0 *lm.Probe_State, a1 int64) lm.LmProbeBumpOutcome {
	bumpState(a0, a1)
	return lm.LmProbeBumpOutcome{}
}
func (h *host) ProbeRenew(a0 *lm.Probe_State, a1 int64) lm.LmProbeRenewOutcome {
	*a0 = makeState(a1)
	return lm.LmProbeRenewOutcome{}
}
func joinParts(parts *lm.Tuple_List_Int_String, by int64) {
	parts.Item0 = lm.List_Int_make_cons(by, parts.Item0)
	parts.Item1 = "joined"
}
func (h *host) ProbeJoin(a0 *lm.Tuple_List_Int_String, a1 int64) lm.LmProbeJoinOutcome {
	joinParts(a0, a1)
	return lm.LmProbeJoinOutcome{Value: a1 + 1}
}
func (h *host) ProbeNest(a0 *lm.Tuple_Tuple_List_Int_String_Int, a1 *int64) lm.LmProbeNestOutcome {
	joinParts(&a0.Item0, a0.Item1)
	a0.Item1++
	*a1 = a0.Item1 + 1
	return lm.LmProbeNestOutcome{}
}
func (h *host) ProbeRisky(a0 *lm.Probe_State, a1 lm.Probe_State, a2 lm.Probe_State, a3 int64) lm.LmProbeRiskyOutcome {
	bumpState(a0, a3)
	if a3 > 2 {
		return lm.LmProbeRiskyOutcome{Value: a1}
	}
	out := lm.LmProbeRiskyOutcome{Status: lm.StatusDeclaredError}
	switch a3 {
	case 0:
		out.Error = lm.Union_Full_Probe_State_Named_String_Int_Zero_make_Zero()
	case 1:
		out.Error = lm.Union_Full_Probe_State_Named_String_Int_Zero_make_Full(a2)
	default:
		out.Error = lm.Union_Full_Probe_State_Named_String_Int_Zero_make_Named("two", a3)
	}
	return out
}
func (h *host) ProbeSever(a0 *lm.Tuple_List_Int_String) lm.LmProbeSeverOutcome {
	joinParts(a0, 9)
	return lm.LmProbeSeverOutcome{Status: lm.StatusDeclaredError, Error: lm.Union_Zero_make_Zero()}
}
func (h *host) ProbeMany(a0 int64, a1 bool, a2 float64, a3 uint8, a4 uint32, a5 lm.Unit, a6 string,
	a7 lm.Vector_Int, a8 lm.Probe_Tree) lm.LmProbeManyOutcome {
	must(a1 && len(a7) == 2 && a8.Tag == lm.Probe_Tree_Node, "arguments of many")
	return lm.LmProbeManyOutcome{
		Value: float64(a0+int64(a3)+int64(a4)+a7[1]+a8.Node.Item1) + a2 + float64(len(a6)) - 6,
	}
}
func (h *host) ProbePick(a0 lm.Option_Tuple_Int_String) lm.LmProbePickOutcome {
	if a0.Tag == lm.Option_Tuple_Int_String_None {
		return lm.LmProbePickOutcome{Value: lm.Option_Tuple_Int_String_make_Some(lm.Tuple_Int_String_make(1, "none"))}
	}
	held := a0.Some
	if held.Item0 == 0 {
		return lm.LmProbePickOutcome{Value: lm.Option_Tuple_Int_String_make_None()}
	}
	held.Item0++
	return lm.LmProbePickOutcome{Value: lm.Option_Tuple_Int_String_make_Some(held)}
}
func (h *host) ProbeKeep(a0 lm.Probe_State) lm.LmProbeKeepOutcome {
	h.kept = &a0
	return lm.LmProbeKeepOutcome{}
}
func (h *host) ProbeRecall() lm.LmProbeRecallOutcome {
	return lm.LmProbeRecallOutcome{Value: *h.kept}
}
func (h *host) ProbeFail(a0 int64) lm.LmProbeFailOutcome {
	fatal := func(failure *lm.Fatal) lm.LmProbeFailOutcome {
		return lm.LmProbeFailOutcome{Status: lm.StatusFatal, Failure: failure}
	}
	switch a0 {
	case 0:
		return fatal(&lm.Fatal{Code: "panic", Message: "no luck"})
	case 1:
		return fatal(&lm.Fatal{Code: "mine", Message: "a code of the host"})
	case 2:
		return fatal(nil)
	case 3:
		return lm.LmProbeFailOutcome{Status: lm.StatusDeclaredError}
	case 4:
		return lm.LmProbeFailOutcome{Status: lm.StatusLifecycleError}
	case 5:
		panic("the host's own")
	}
	// The instance is busy. Another one can be entered, and may fail.
	must(h.self.Shapes().Status == lm.StatusLifecycleError, "entered twice")
	must(h.self.Destroy() != nil, "destroyed while it runs")
	must(h.other.Shapes().Status == lm.StatusOk, "another instance")
	failed := h.other.Broke(0)
	must(failed.Status == lm.StatusFatal && failed.Failure.Message == "no luck", "its failure")
	return lm.LmProbeFailOutcome{Value: a0}
}

func create(h *host) *lm.Instance {
	instance, failure := lm.New(h)
	must(failure == nil, "New")
	h.self = instance
	return instance
}

func value[T, E any](out lm.Outcome[T, E]) T {
	must(out.Status == lm.StatusOk, fmt.Sprintf("status %d", out.Status))
	return out.Value
}

func scenario(i *lm.Instance, name string) string {
	switch name {
	case "echoes":
		return value(i.Echoes(3))
	case "writes":
		return value(i.Writes(3))
	case "apart":
		return value(i.Apart(3))
	case "throws":
		return value(i.Throws(3))
	case "shapes":
		return value(i.Shapes())
	}
	panic("no scenario " + name)
}

// A value that the host keeps outlives the entry that made it, and the ones after.
func keeps() {
	h := &host{}
	i := create(h)
	for n := int64(0); n < 2000; n++ {
		value(i.Store(n))
	}
	fmt.Print(value(i.Recalled()), value(i.Recalled()))
	kept := *h.kept
	must(i.Destroy() == nil, "Destroy")
	must(*lm.Probe_State_at_count(&kept) == 1999, "a value after its instance")
}

// The heap is as large after thousands of calls as after a few.
func flat() {
	i := create(&host{})
	size := func() uint64 {
		var stats runtime.MemStats
		runtime.GC()
		runtime.GC()
		runtime.ReadMemStats(&stats)
		return stats.HeapAlloc
	}
	var before uint64
	for n := 0; n < 3000; n++ {
		for _, name := range []string{"echoes", "writes", "apart", "throws", "shapes"} {
			scenario(i, name)
		}
		if n == 100 {
			before = size()
		}
	}
	must(size() < before+100000, "the heap grew")
}

// An entry gives the host the very error that its operation threw, and its variable is whole.
func raises() {
	i := create(&host{})
	state := makeState(6)
	box := state.State
	raised := i.Rethrow(&state, 1)
	must(raised.Status == lm.StatusDeclaredError, "no declared error")
	must(raised.Error.Tag == lm.Union_Full_Probe_State_Named_String_Int_Zero_Full, "another error")
	must(*lm.Probe_State_at_count(&raised.Error.Full) == 2, "its payload")
	must(state.State == box, "the variable was replaced")
	made := value(i.Rethrow(&state, 3))
	fmt.Print(*lm.Probe_State_at_count(&state), *lm.Probe_State_at_count(&made))
}

func fails(how int64) {
	i := create(&host{})
	out := i.Broke(how)
	must(out.Status == lm.StatusFatal, "no failure")
	fmt.Printf("%s: %s", out.Failure.Code, out.Failure.Message)
	must(i.Broke(9).Status == lm.StatusLifecycleError, "entered after a failure")
	must(i.Destroy() == nil, "Destroy")
}

func nests() {
	outer := &host{other: create(&host{})}
	fmt.Print(value(create(outer).Broke(10)))
}

func main() {
	switch name := os.Args[1]; name {
	case "keeps":
		keeps()
	case "flat":
		flat()
	case "raises":
		raises()
	case "nests":
		nests()
	case "fails":
		how, _ := strconv.Atoi(os.Args[2])
		fails(int64(how))
	default:
		fmt.Print(scenario(create(&host{}), name))
	}
}
`;
