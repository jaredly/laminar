// The Go host of `go-lending.test.ts`: the one of `c-lending-host.ts`, whose program it runs, in a
// package of its own.
export const GO_HOST = String.raw`package main

import (
	"fmt"
	"os"
	"testing"
	"time"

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
	must(out.Status == lm.StatusOk, fmt.Sprintf("status %d", out.Status))
	return out.Value
}
func thrown[T, E any](out lm.Outcome[T, E]) E {
	must(out.Status == lm.StatusDeclaredError, fmt.Sprintf("status %d", out.Status))
	return out.Error
}
func sumOf(xs lm.List_Int) int64 {
	sum := int64(0)
	for ; xs.Tag == lm.List_Int_cons; xs = xs.Cons.Item1 {
		sum += xs.Cons.Item0
	}
	return sum
}
func rangeOf(n int64) lm.List_Int {
	xs := lm.List_Int_make_nil()
	for ; n > 0; n-- {
		xs = lm.List_Int_make_cons(n, xs)
	}
	return xs
}

func updates(i *lm.Instance) {
	s := value(i.Fresh(3))
	box, cell, cells := s.State, lm.State_at_items(&s).Cons, &(*lm.State_at_cells(&s))[0]
	value(i.Step(&s, 4))
	fmt.Print(value(i.Show(s)), ", ")
	value(i.Step(&s, 5))
	fmt.Print(value(i.Show(s)))
	// It is the same value: what it had is where it was, behind what was added.
	must(s.State == box && &(*lm.State_at_cells(&s))[0] == cells, "moved")
	must(lm.State_at_items(&s).Cons.Item1.Cons.Item1.Cons == cell, "another list")
}

func replaces(i *lm.Instance) {
	s := value(i.Fresh(3))
	value(i.Renew(&s, 5))
	fmt.Print(value(i.Show(s)), ", ")
	value(i.Step(&s, 1))
	fmt.Print(value(i.Show(s)))
}

func throws(i *lm.Instance) {
	s := value(i.Fresh(3))
	must(thrown(i.Stop(&s, 0)).Tag == lm.Union_Stop_State_Zero_Zero, "not Zero")
	fmt.Print("zero, ", value(i.Show(s)), ", ")
	err := thrown(i.Stop(&s, -2))
	must(err.Tag == lm.Union_Stop_State_Zero_Stop, "not Stop")
	// What was thrown is apart from what was lent.
	value(i.Step(&s, 1))
	fmt.Print(value(i.Show(err.Stop)), ", ", value(i.Stop(&s, 2)), ", ", value(i.Show(s)))
}

// A variable whose items the program reaches one by one.
func parts(i *lm.Instance) {
	items := rangeOf(2)
	tree := lm.Tree_make_Node(lm.Tree_make_Leaf(), 9, lm.Tree_make_Leaf())
	p := lm.Tuple_List_Int_Tuple_Int_Tuple_String_Tree_make(items,
		lm.Record_at_inner_make(1, lm.Tuple_String_Tree_make("p", tree)))
	value(i.Swapped(&p, 4))
	fmt.Print("4 ", value(i.ShowParts(p)))
	thrown(i.Swapped(&p, 0))
	fmt.Print(", 0 ", value(i.ShowParts(p)))
	must(p.Item0.Cons == items.Cons && *lm.Record_at_inner_at_at(&p.Item1) == 5, "another value")
	value(i.Through(&p))
	fmt.Print(", ", value(i.ShowParts(p)))
}

func several(i *lm.Instance) {
	s := value(i.Fresh(2))
	n, text := int64(40), "t"
	xs, ys := rangeOf(4), rangeOf(2)
	lent, given := xs.Cons, ys.Cons
	// What is refused is not touched, and nothing is taken.
	refused := i.Move(&n, &xs, ys, s, nil)
	must(refused.Status == lm.StatusLifecycleError && refused.Failure.Code == "lifecycle", "nil")
	must(i.Move(nil, &xs, ys, s, &text).Status == lm.StatusLifecycleError, "nil")
	must(n == 40 && xs.Cons == lent && sumOf(ys) == 3, "touched")
	old := value(i.Move(&n, &xs, ys, s, &text))
	must(xs.Cons == given && old.Cons == lent, "copied")
	fmt.Print(n, " ", sumOf(xs), " ", sumOf(old), " ", text)
}

// A trap in the middle of an update ends the instance. What was held apart from it is as it was.
func traps(i *lm.Instance) {
	kept := value(i.Fresh(3))
	s := lm.State_dup(kept)
	out := i.Broken(&s, 5)
	must(out.Status == lm.StatusFatal, "no failure")
	fmt.Print(out.Failure.Code, ": ", out.Failure.Message)
	cells := *lm.State_at_cells(&kept)
	must(*lm.State_at_count(&kept) == 3 && cells[0] == 3 && cells[1] == 4, "what was apart")
	must(sumOf(*lm.State_at_items(&kept)) == 6, "what was apart")
	must(i.Tick(&kept).Status == lm.StatusLifecycleError, "entered after a failure")
	must(*lm.State_at_count(&kept) == 3, "touched")
}

// The best time of a call that writes the same few places in a list of n, and what it allocates.
func ticks(i *lm.Instance, n int64) (time.Duration, float64) {
	s := value(i.Fresh(3))
	*lm.State_at_items(&s) = rangeOf(n)
	best := time.Hour
	for round := 0; round < 20; round++ {
		start := time.Now()
		for call := 0; call < 2000; call++ {
			i.Tick(&s)
		}
		best = min(best, time.Since(start)/2000)
	}
	must(*lm.State_at_count(&s) == 3+40000, "the count")
	must(lm.State_at_items(&s).Cons.Item0 == 1+40000, "the first item")
	return best, testing.AllocsPerRun(100, func() { i.Tick(&s) })
}
func grows(i *lm.Instance) {
	small, few := ticks(i, 10)
	large, many := ticks(i, 100000)
	must(few == many, "it allocates for each item")
	// Ten thousand times the value. A copy, or a walk along it, would be far beyond this.
	must(large < 20*small+time.Microsecond, fmt.Sprint(small, large))
	fmt.Fprint(os.Stdout, few)
}

func main() {
	run := map[string]func(*lm.Instance){
		"updates": updates, "replaces": replaces, "throws": throws, "parts": parts,
		"several": several, "traps": traps, "grows": grows,
	}[os.Args[1]]
	run(create())
}
`;
