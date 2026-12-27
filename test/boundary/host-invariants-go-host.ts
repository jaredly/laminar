// The Go side of `host-invariants-c-host.ts`. The program's functions are locals of one Go function
// and its fields are not exported, so this is put at the end of that function and run from there.
export const GO_PROBE = String.raw`
	HostInvariants = func() map[string]string {
		var totalOf func(xs List_Int) int64
		totalOf = func(xs List_Int) int64 {
			if xs.tag == List_Int_nil {
				return 0
			}
			return xs.v1.item0 + totalOf(xs.v1.item1)
		}
		var sumOf func(tree Tree) int64
		sumOf = func(tree Tree) int64 {
			if tree.tag == Tree_Leaf {
				return 0
			}
			return sumOf(tree.v1.item0) + tree.v1.item1 + sumOf(tree.v1.item2)
		}
		number := func(n int64) string { return strconv.FormatInt(n, 10) }
		text := func(s State) string {
			return number(s.v0.item1) + " " + number(totalOf(s.v0.item2)) + " " + s.v0.item3 + " " + number(sumOf(s.v0.item4))
		}
		out := map[string]string{}

		// Keeping a pointer is a hold.
		a := made(3)
		b := sameState(a)
		out["holds"] = text(a) + ", " + text(b)

		s := fresh(3)
		s = prepend(s, 10)
		out["gives"] = text(s)

		before := made(3)
		s = vector_dup_State(before)
		s.v0.item1 = 100
		step(Lens_State{read: &s}, 5)
		step(Lens_State{read: &s}, 5)
		out["writes"] = text(before) + ", " + text(s)

		shared := constant()
		xs := vector_dup_List_Int(shared)
		bumpList(Lens_List_Int{read: &xs})
		out["constants"] = number(totalOf(shared)) + " " + number(totalOf(xs))

		s = fresh(3)
		renew(Lens_State{read: &s}, 20)
		step(Lens_State{read: &s}, 1)
		out["replaces"] = text(s)

		s = fresh(3)
		_, thrown, failed := stop(Lens_State{read: &s}, 5)
		if !failed {
			panic("stop did not throw")
		}
		step(Lens_State{read: &s}, 1)
		out["throws"] = number(thrown.v0) + " " + text(s)

		out["instances"] = text(made(1)) + ", " + text(made(2))

		kept := made(3)
		s = vector_dup_State(kept)
		func() {
			defer func() {
				if recover() == nil {
					panic("the host's fault did not stop the entry")
				}
			}()
			fault(Lens_State{read: &s}, 5)
		}()
		out["faults"] = text(kept)
		out["ends"] = made(6).v0.item3

		f := adder(made(3))
		g := once(4)
		out["functions"] = number(f.invoke0(f.environment, 1)) + " " + number(f.invoke0(f.environment, 2)) + " " + g.invoke0(g.environment)

		// Lends a value that something else holds: the write reaches that holder too.
		s = fresh(3)
		other := s
		step(Lens_State{read: &s}, 5)
		out["lends_shared"] = text(other)
		return out
	}
`;

export const GO_MAIN = String.raw`package main

import (
	"encoding/json"
	"fmt"

	"host/laminar_generated/bindings"
)

type host struct{}

func (host) HOSTED(int64) bindings.OUTCOME {
	return bindings.OUTCOME{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "the host gave up"}}
}

func main() {
	if _, failure := bindings.New(host{}); failure != nil {
		panic(failure.Message)
	}
	out, err := json.Marshal(bindings.HostInvariants())
	if err != nil {
		panic(err)
	}
	fmt.Println(string(out))
}
`;
