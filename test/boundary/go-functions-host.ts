// The Go host of `go-functions.test.ts`: the one of `c-functions-host.ts`, whose program it runs, in
// a package of its own.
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

type (
	numbers = lm.Fn_Int_to_Int
	number  = lm.Fn_Int_to_Int_outcome
	handler = lm.Fn_ref_Probe_State_to_Unit
	handled = lm.Fn_ref_Probe_State_to_Unit_outcome
	merged  = lm.Fn_mut_Probe_State_Probe_State_to_mut_Probe_State_outcome
	pushed  = lm.Fn_ref_Tuple_List_Int_String_Int_to_Int_outcome
	offered = lm.Fn_ref_Tuple_String_Int_to_Unit_outcome
	wrapped = lm.Fn_Fn_Int_to_Int_to_Fn_Int_to_Int_outcome
)

type host struct {
	self *lm.Instance
}

func value[T, E any](out lm.Outcome[T, E]) T {
	if out.Status != lm.StatusOk {
		panic(fmt.Sprintf("FAILED: status %d, %v", out.Status, out.Failure))
	}
	return out.Value
}

func (h *host) call(f numbers, n int64) int64 {
	return value(lm.Fn_Int_to_Int_call(h.self, f, n))
}

func adds(self *lm.Instance, n int64) numbers {
	return lm.Fn_Int_to_Int_make(self, func(a0 int64) number { return number{Value: a0 + n} })
}

func (h *host) ProbeEach(a0 lm.Fn_Int_to_String, a1 int64) lm.LmProbeEachOutcome {
	all := ""
	for n := range a1 {
		all += value(lm.Fn_Int_to_String_call(h.self, a0, n)) + ","
	}
	return lm.LmProbeEachOutcome{Value: all}
}
func (h *host) ProbeEdit(a0 handler, a1 *lm.Probe_State) lm.LmProbeEditOutcome {
	value(lm.Fn_ref_Probe_State_to_Unit_call(h.self, a0, a1))
	value(lm.Fn_ref_Probe_State_to_Unit_call(h.self, a0, a1))
	return lm.LmProbeEditOutcome{}
}
func (h *host) ProbeAdding(a0 int64) lm.LmProbeAddingOutcome {
	return lm.LmProbeAddingOutcome{Value: adds(h.self, a0)}
}
func (h *host) ProbeSwap(a0 numbers) lm.LmProbeSwapOutcome {
	return lm.LmProbeSwapOutcome{Value: a0}
}
func (h *host) ProbeStop(a0 int64) lm.LmProbeStopOutcome {
	switch a0 {
	case 0:
		return lm.LmProbeStopOutcome{Status: lm.StatusFatal, Failure: &lm.Fatal{Code: "panic", Message: "stopped"}}
	case -1:
		panic("a panic of the host")
	}
	return lm.LmProbeStopOutcome{Value: a0}
}
func (h *host) ProbeFault(a0 numbers, a1 int64) lm.LmProbeFaultOutcome {
	sum := h.call(a0, 1) + h.call(a0, 2)
	if a1 == 0 {
		return lm.LmProbeFaultOutcome{Value: sum}
	}
	stop, why := int64(0), "stopped"
	if a1 == 3 {
		stop, why = -1, "host or runtime panic"
	}
	failed := lm.Fn_Int_to_Int_call(h.self, a0, stop)
	must(failed.Status == lm.StatusFatal && failed.Failure.Message == why, "a fault stops at the call")
	// This frame goes on, but no function can be called now.
	must(lm.Fn_Int_to_Int_call(h.self, a0, 1).Status == lm.StatusLifecycleError, "nothing goes on")
	if a1 == 1 {
		return lm.LmProbeFaultOutcome{Value: sum}
	}
	return lm.LmProbeFaultOutcome{Status: lm.StatusFatal, Failure: &lm.Fatal{Code: "host-fault", Message: "another reason"}}
}

func create() (*host, *lm.Instance) {
	h := &host{}
	instance, failure := lm.New(h)
	must(failure == nil, "New")
	h.self = instance
	return h, instance
}

func after(h *host, i *lm.Instance) string {
	greet := value(i.Greeter("a"))
	said := ""
	for n := range int64(3) {
		said += value(lm.Fn_Int_to_String_call(i, greet, n)) + " "
	}
	return fmt.Sprint(said, h.call(value(i.Adder(5)), 6), " ", h.call(value(i.Plain()), 4))
}

func given(h *host, i *lm.Instance) string {
	calls := 0
	f := lm.Fn_Int_to_Int_make(i, func(a0 int64) number {
		calls++
		return number{Value: a0 + 10}
	})
	applied, ignored := value(i.Apply(f, 1)), value(i.Ignore(f))
	must(calls == 3, "calls of the host's function")
	must(h.call(f, 1) == 11 && calls == 4, "the host calls its own")
	return fmt.Sprint(applied, " ", ignored, " ", value(i.Apply(value(i.Adder(3)), 1)))
}

// The handler of the button with this label.
func button(tree lm.Probe_View_Probe_State, label string) *handler {
	switch tree.Tag {
	case lm.Probe_View_Probe_State_Button:
		if tree.Button.Item0 == label {
			return &tree.Button.Item1
		}
	case lm.Probe_View_Probe_State_Column:
		for at := *tree.Column; at.Tag == lm.List_Probe_View_Probe_State_cons; at = at.Cons.Item1 {
			if found := button(at.Cons.Item0, label); found != nil {
				return found
			}
		}
	}
	return nil
}

func tree(_ *host, i *lm.Instance) string {
	state := value(i.Start(0))
	for range 2 {
		shown := value(i.View(state))
		for _, label := range []string{"add", "log"} {
			value(lm.Fn_ref_Probe_State_to_Unit_call(i, *button(shown, label), &state))
		}
	}
	return value(i.Describe(state))
}

func shelf(_ *host, i *lm.Instance) string {
	shelf := value(i.Empty())
	value(i.Put(&shelf, value(i.Adder(2))))
	value(i.Put(&shelf, lm.Fn_Int_to_Int_make(i, func(a0 int64) number { return number{Value: a0 * 10} })))
	// A copy of a value shares its functions.
	copied := lm.Probe_Shelf_dup(shelf)
	value(i.Put(&copied, value(i.Plain())))
	return fmt.Sprint(value(i.Work(copied, 3)))
}

func once(_ *host, i *lm.Instance) string {
	said := value(lm.Once_Int_to_String_call(i, value(i.Ending("one")), 3))
	said += " " + value(i.Finish(value(i.Ending("two"))))
	called := 0
	last := lm.Once_Int_to_String_make(i, func(a0 int64) lm.Once_Int_to_String_outcome {
		called++
		return lm.Once_Int_to_String_outcome{Value: fmt.Sprint("host ", a0)}
	})
	value(i.Abandon(last))
	must(called == 0, "abandoned")
	return said + " " + value(i.Finish(last))
}

func merges(_ *host, i *lm.Instance) string {
	from := value(i.Start(3))
	made := value(lm.Fn_mut_Probe_State_Probe_State_to_mut_Probe_State_call(i, value(i.Merger("m")), value(i.Start(2)), from))
	grow := lm.Fn_mut_Probe_State_Probe_State_to_mut_Probe_State_make(i, func(a0, a1 lm.Probe_State) merged {
		*lm.Probe_State_at_count(&a0) *= 10
		return merged{Value: a0}
	})
	return value(i.Describe(made)) + " " + value(i.Merge(value(i.Merger("p")), 4)) + " " + value(i.Merge(grow, 5))
}

func parts(_ *host, i *lm.Instance) string {
	pair := lm.Tuple_List_Int_String_make(lm.List_Int_make_cons(1, lm.List_Int_make_nil()), "x")
	made := value(lm.Fn_ref_Tuple_List_Int_String_Int_to_Int_call(i, value(i.Pusher(2)), &pair, 5))
	total := int64(0)
	for at := pair.Item0; at.Tag == lm.List_Int_cons; at = at.Cons.Item1 {
		total += at.Cons.Item0
	}
	mine := lm.Fn_ref_Tuple_List_Int_String_Int_to_Int_make(i, func(a0 *lm.Tuple_List_Int_String, a1 int64) pushed {
		a0.Item0 = lm.List_Int_make_cons(a1, a0.Item0)
		return pushed{Value: a1 * 2}
	})
	return fmt.Sprint(made, " ", total, " ", pair.Item1, " ", value(i.Push(value(i.Pusher(1)))), " ", value(i.Push(mine)))
}

func offers(_ *host, i *lm.Instance) string {
	mine := lm.Fn_ref_Tuple_String_Int_to_Unit_make(i, func(a0 *lm.Tuple_String_Int) offered {
		a0.Item0 += "!"
		a0.Item1 *= 2
		return offered{}
	})
	pair := lm.Tuple_String_Int_make("own", 4)
	value(lm.Fn_ref_Tuple_String_Int_to_Unit_call(i, mine, &pair))
	must(pair.Item0 == "own!" && pair.Item1 == 8, "a tuple that the host lends")
	must(lm.Fn_ref_Tuple_String_Int_to_Unit_call(i, mine, nil).Status == lm.StatusLifecycleError, "nil is refused")
	return value(i.Offer(mine))
}

func higher(h *host, i *lm.Instance) string {
	wrap := value(i.Twice())
	twenty := value(lm.Fn_Fn_Int_to_Int_to_Fn_Int_to_Int_call(i, wrap, value(i.Adder(10))))
	mine := lm.Fn_Fn_Int_to_Int_to_Fn_Int_to_Int_make(i, func(a0 numbers) wrapped {
		return wrapped{Value: adds(i, h.call(a0, 0))}
	})
	return fmt.Sprint(h.call(twenty, 1), " ", value(i.Over(wrap, 3)), " ", value(i.Over(mine, 3)))
}

func natives(_ *host, i *lm.Instance) string {
	native := value(i.Floating())
	mine := lm.Fn_Int_to_Float_make(i, func(int64) lm.Fn_Int_to_Float_outcome {
		return lm.Fn_Int_to_Float_outcome{Value: 4.25}
	})
	return fmt.Sprint(value(lm.Fn_Int_to_Float_call(i, native, 2)), " ", value(i.Floats(native, 3)), " ", value(i.Floats(mine, 3)))
}

func hidden(_ *host, i *lm.Instance) string {
	secret := value(i.Hide(3))
	return value(i.Reveal(secret, 3)) + " " + value(i.Reveal(secret, 4))
}

var scenarios = map[string]func(*host, *lm.Instance) string{
	"after": after, "given": given, "tree": tree, "shelf": shelf, "once": once, "merges": merges,
	"parts": parts, "offers": offers, "higher": higher, "natives": natives, "hidden": hidden,
	"inside": func(_ *host, i *lm.Instance) string { return value(i.Inside("i")) },
	"edits":  func(_ *host, i *lm.Instance) string { return value(i.Edits(3)) },
	"adds":   func(_ *host, i *lm.Instance) string { return fmt.Sprint(value(i.Adds(4))) },
}

func why(failure *lm.Fatal) string { return failure.Code + ": " + failure.Message }

// A fault in a call that an operation makes stops there, and ends the entry once it returned.
func faults(how int64) string {
	_, i := create()
	out := i.Faulting(1, how)
	if how == 0 {
		return fmt.Sprint(value(out))
	}
	must(out.Status == lm.StatusFatal, "the entry fails")
	must(i.Faulting(1, 0).Status == lm.StatusLifecycleError, "the instance has failed")
	must(i.Destroy() == nil, "Destroy")
	return why(out.Failure)
}

// A fault in a call between entries ends the instance.
func breaks() string {
	h, i := create()
	stop := value(i.Stopper(1))
	must(h.call(stop, 4) == 5, "the function works")
	must(lm.Fn_Int_to_Int_call(nil, stop, 4).Status == lm.StatusLifecycleError, "no instance")
	out := lm.Fn_Int_to_Int_call(i, stop, 0)
	must(out.Status == lm.StatusFatal, "the call fails")
	must(lm.Fn_Int_to_Int_call(i, stop, 4).Status == lm.StatusLifecycleError, "no function works")
	must(i.Adder(1).Status == lm.StatusLifecycleError, "no entry works")
	return why(out.Failure)
}

// The host's own function fails.
func refuses(how int64) string {
	_, i := create()
	f := lm.Fn_Int_to_Int_make(i, func(a0 int64) number {
		if a0 < 5 {
			return number{Value: a0 + 4}
		}
		switch how {
		case 0:
			return number{Status: lm.StatusFatal, Failure: &lm.Fatal{Code: "mine", Message: "no more"}}
		case 1:
			return number{Status: lm.StatusDeclaredError}
		}
		panic("own panic")
	})
	out := i.Apply(f, 1)
	must(out.Status == lm.StatusFatal, "the entry fails")
	return why(out.Failure)
}

// Host in program in host, 200 deep.
func chains() string {
	h, i := create()
	f := value(i.Adder(1))
	for range 200 {
		inner := f
		f = lm.Fn_Int_to_Int_make(i, func(a0 int64) number { return number{Value: h.call(inner, a0)} })
	}
	return fmt.Sprint(value(i.Apply(f, 1)))
}

// The program calls a handler of the host on what the host lent, which calls the program's.
func crosses() string {
	_, i := create()
	state := value(i.Start(1))
	inner := button(value(i.View(state)), "add")
	both := lm.Fn_ref_Probe_State_to_Unit_make(i, func(a0 *lm.Probe_State) handled {
		*lm.Probe_State_at_count(a0) += 100
		return lm.Fn_ref_Probe_State_to_Unit_call(i, *inner, a0)
	})
	return fmt.Sprint(value(i.Crossing(&state, both)), " ", *lm.Probe_State_at_count(&state))
}

// A call of a function allocates nothing of its own.
func steady() string {
	h, i := create()
	f := value(i.Adder(1))
	var before, now runtime.MemStats
	h.call(f, 1)
	runtime.ReadMemStats(&before)
	for n := range int64(1000) {
		h.call(f, n)
	}
	runtime.ReadMemStats(&now)
	return fmt.Sprint((now.Mallocs - before.Mallocs) / 1000)
}

func main() {
	name := os.Args[1]
	how := int64(0)
	if len(os.Args) > 2 {
		how, _ = strconv.ParseInt(os.Args[2], 10, 64)
	}
	switch name {
	case "all":
		h, i := create()
		for name, scenario := range scenarios {
			first := scenario(h, i)
			for range 20 {
				must(scenario(h, i) == first, name)
			}
		}
		must(i.Destroy() == nil, "Destroy")
	case "faults":
		fmt.Print(faults(how))
	case "breaks":
		fmt.Print(breaks())
	case "refuses":
		fmt.Print(refuses(how))
	case "chains":
		fmt.Print(chains())
	case "crosses":
		fmt.Print(crosses())
	case "steady":
		fmt.Print(steady())
	default:
		fmt.Print(scenarios[name](create()))
	}
}
`;
