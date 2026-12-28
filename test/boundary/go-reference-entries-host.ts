// The Go host of `go-reference-entries.test.ts`: the one of `c-reference-entries-host.ts`, whose
// program it runs, in a package of its own.
export const GO_HOST = String.raw`package main

import (
	"fmt"
	"os"
	"runtime"

	lm "host/laminar_generated/bindings"
)

type host struct{}

func must(ok bool, what string) {
	if !ok {
		panic("FAILED: " + what)
	}
}
func create() *lm.Instance {
	instance, failure := lm.New(host{})
	must(failure == nil, "New")
	return instance
}
func value[T, E any](out lm.Outcome[T, E]) T {
	must(out.Status == lm.StatusOk && out.Failure == nil, fmt.Sprintf("status %d", out.Status))
	return out.Value
}
func checkModel(m lm.Shapes_Model, n int64) {
	must(*lm.Shapes_Model_at_count(&m) == n, "count")
	must(*lm.Shapes_Model_at_name(&m) == fmt.Sprint("s", n), "name")
	items := *lm.Shapes_Model_at_items(&m)
	must(len(items) == 2 && items[1] == n+1, "items")
	must(lm.Shapes_Model_at_note(&m).Some == fmt.Sprint("note", n), "note")
}

// What goes in and comes back is the same value: its boxes are where they were.
func unchanged() {
	i := create()
	m := value(i.Made(3))
	checkModel(m, 3)
	must(value(i.Same(m)) == m, "same")
	taken := value(i.Parts(m))
	must(&taken.Item0[0] == &(*lm.Shapes_Model_at_items(&m))[0], "the vector")
	must(taken.Item4.Node == lm.Shapes_Model_at_tree(&m).Node, "the tree")
	back := value(i.SameParts(taken))
	must(&back.Item0[0] == &taken.Item0[0] && back.Item3 == taken.Item3, "the parts")
	must(back.Item4 == taken.Item4, "the tree again")
	// The host's own values too, whether lent or given.
	xs := lm.List_String_make_cons("x", lm.List_String_make_nil())
	must(value(i.SameList(xs)) == xs, "the host's list")
	own := lm.Shapes_Model_dup(m)
	must(own.Model != m.Model && value(i.Through(own)) == own, "a given value")
	checkModel(m, 3)
	must(i.Destroy() == nil, "Destroy")
	// There is no pool: the collector has what the host still holds.
	runtime.GC()
	checkModel(m, 3)
}

func calls() {
	i := create()
	kept := value(i.Made(7))
	for n := int64(0); n < 200; n++ {
		a := value(i.Made(n))
		picked := value(i.Pick(n%2 == 0, a, kept))
		must((n%2 == 0 && picked == a) || (n%2 == 1 && picked == kept), "pick")
		grown := value(i.Fresh(n))
		for k := 0; k < 3; k++ {
			grown = value(i.Grow(grown, 1))
		}
		must(value(i.Sum(*lm.Shapes_Model_at_tree(&grown))) == 2*n+1+3, "sum")
		must(value(i.Constant()).Cons.Item0 == "one", "constant")
		value(i.Nothing(a))
		must(value(i.Check(1, a)) == a, "check")
		bad := i.Check(-1, a)
		must(bad.Status == lm.StatusDeclaredError, "no error")
		must(bad.Error.Tag == lm.Union_Bad_Shapes_Model_Worse_Bad, "Bad")
		checkModel(bad.Error.Bad, n)
		must(i.Check(0, a).Error.Tag == lm.Union_Bad_Shapes_Model_Worse_Worse, "Worse")
		must(i.Divide(0, value(i.Fresh(n))).Status == lm.StatusDeclaredError, "divide")
		checkModel(a, n)
	}
	checkModel(kept, 7)
}

func scalar() {
	i := create()
	out := value(i.Scalars(-5, 1.5, true, 255, lm.Shapes_Color_make_Green()))
	must(out.Item0 == -5 && out.Item1 == 1.5 && out.Item2 && out.Item3 == 255, "scalars")
	must(out.Item4.Tag == lm.Shapes_Color_Green, "color")
	// Entries whose names are those of an entry's own locals.
	must(value(i.Out(9)) == 10 && value(i.Made2(9, 4)) == 6, "names")
}

// An entry that is refused says why where it can.
func lifecycle() {
	i := create()
	m := value(i.Fresh(1))
	var none *lm.Instance
	must(none.Through(m).Status == lm.StatusLifecycleError, "no instance")
	must(i.Destroy() == nil && i.Destroy() == nil, "Destroy")
	out := i.Through(m)
	must(out.Status == lm.StatusLifecycleError && out.Failure.Code == "lifecycle", "destroyed")
	checkModel(m, 1)
	// A value of one instance is as good in another.
	must(value(create().Same(m)) == m, "another instance")
	if _, failure := lm.New(nil); failure == nil {
		panic("FAILED: no host")
	}
}

// Under the policy of a single entry, its result outlives it.
func once() {
	i := create()
	m := value(i.Made(5))
	must(i.Same(m).Status == lm.StatusLifecycleError, "entered twice")
	checkModel(lm.Shapes_Model_dup(m), 5)
}

func main() {
	map[string]func(){
		"unchanged": unchanged, "calls": calls, "scalar": scalar, "lifecycle": lifecycle, "once": once,
	}[os.Args[1]]()
}
`;
