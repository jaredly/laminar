// The Go side of `host-invariants-c-host.ts`: a host in a package of its own, which has only the
// published types, functions and entries.

/**
 * Functions do not cross yet. The program's are locals of one Go function, so what calls them is put
 * at the end of that function.
 */
export const GO_PROBE = String.raw`
	HostFunctions = func() string {
		f := adder(made(3))
		g := once(4)
		number := func(n int64) string { return strconv.FormatInt(n, 10) }
		return number(f.invoke0(f.environment, 1)) + " " + number(f.invoke0(f.environment, 2)) + " " + g.invoke0(g.environment)
	}
`;

export const GO_MAIN = String.raw`package main

import (
	"encoding/json"
	"fmt"

	lm "host/laminar_generated/bindings"
)

type host struct{}

func (host) ProbeCheck(int64) lm.LmProbeCheckOutcome {
	return lm.LmProbeCheckOutcome{Status: lm.StatusFatal, Failure: &lm.Fatal{Code: "host-fault", Message: "the host gave up"}}
}

func must(ok bool, what string) {
	if !ok {
		panic("FAILED: " + what)
	}
}
func value[T, E any](out lm.Outcome[T, E]) T {
	must(out.Status == lm.StatusOk, fmt.Sprintf("status %d", out.Status))
	return out.Value
}
func create() *lm.Instance {
	instance, failure := lm.New(host{})
	must(failure == nil, "New")
	return instance
}

func total(xs lm.List_Int) int64 {
	if xs.Tag == lm.List_Int_nil {
		return 0
	}
	return xs.Cons.Item0 + total(xs.Cons.Item1)
}
func sum(tree lm.Tree) int64 {
	if tree.Tag == lm.Tree_Leaf {
		return 0
	}
	return sum(tree.Node.Item0) + tree.Node.Item1 + sum(tree.Node.Item2)
}
func text(s lm.State) string {
	return fmt.Sprint(*lm.State_at_count(&s), " ", total(*lm.State_at_items(&s)), " ",
		*lm.State_at_name(&s), " ", sum(*lm.State_at_tree(&s)))
}

func main() {
	i := create()
	out := map[string]string{"functions": lm.HostFunctions()}

	// Keeping a pointer is a hold.
	a := value(i.Made(3))
	b := value(i.SameState(a))
	out["holds"] = text(a) + ", " + text(b)

	s := value(i.Fresh(3))
	s = value(i.Prepend(s, 10))
	out["gives"] = text(s)

	before := value(i.Made(3))
	s = lm.State_dup(before)
	*lm.State_at_count(&s) = 100
	value(i.Step(&s, 5))
	value(i.Step(&s, 5))
	out["writes"] = text(before) + ", " + text(s)

	shared := value(i.Constant())
	xs := lm.List_Int_dup(shared)
	value(i.BumpList(&xs))
	out["constants"] = fmt.Sprint(total(shared), total(xs))

	s = value(i.Fresh(3))
	value(i.Renew(&s, 20))
	value(i.Step(&s, 1))
	out["replaces"] = text(s)

	s = value(i.Fresh(3))
	stopped := i.Stop(&s, 5)
	must(stopped.Status == lm.StatusDeclaredError, "stop did not throw")
	value(i.Step(&s, 1))
	out["throws"] = fmt.Sprint(stopped.Error.Stop, " ", text(s))

	out["instances"] = text(value(i.Made(1))) + ", " + text(value(create().Made(2)))

	kept := value(i.Made(3))
	s = lm.State_dup(kept)
	failing := create()
	must(failing.Fault(&s, 5).Status == lm.StatusFatal, "the host's fault did not stop the entry")
	must(failing.Step(&s, 5).Status == lm.StatusLifecycleError, "entered after a fault")
	out["faults"] = text(kept)

	ended := create()
	last := value(ended.Made(6))
	must(ended.Destroy() == nil, "Destroy")
	out["ends"] = *lm.State_at_name(&last)

	// Lends a value that something else holds: the write reaches that holder too.
	s = value(i.Fresh(3))
	other := s
	value(i.Step(&s, 5))
	out["lends_shared"] = text(other)

	printed, err := json.Marshal(out)
	if err != nil {
		panic(err)
	}
	fmt.Println(string(printed))
}
`;
