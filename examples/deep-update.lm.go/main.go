package main

import "fmt"

type Unit struct{}

const List_Int_nil uint32 = 0

const List_Int_cons uint32 = 1

type List_Int struct {
	tag uint32
	v0 Unit
	v1 *Tuple_Int_List_Int
}

type Tuple_Int_List_Int struct {
	item0 int64
	item1 List_Int
}

type Lens_List_Int struct {
	read *List_Int
	restore Func_List_Int_to_Unit_56dc7d61c2
	context any
}

const Option_Int_Some uint32 = 0

const Option_Int_None uint32 = 1

type Option_Int struct {
	tag uint32
	v0 int64
	v1 Unit
}

type Fields_Option_Int struct {
	tag uint32
	v0 *int64
	restore Func_Option_Int_to_Unit_d0033fb4ba
	context any
}

type Func_List_Int_to_Unit_56dc7d61c2 func(environment any, arg0 List_Int) Unit

type Func_Option_Int_to_Unit_d0033fb4ba func(environment any, arg0 Option_Int) Unit

type Backing_List_Int_d98167e7da struct {
	read0 List_Int
}

func replace(needle int64, repl int64, lst Lens_List_Int) Unit {
	for {
		v2 := *lst.read
		switch v2.tag {
		case List_Int_cons:
			v5 := v2.v1
			one := ((*v5)).item0
			if (one == needle) {
				(*v5).item0 = repl
			} else {
				lst = Lens_List_Int{read: &(*v5).item1}
				continue
			}
		case List_Int_nil:
			v44 := List_Int{tag: List_Int_nil, v0: Unit{}}
			*lst.read = v44
		}
		return Unit{}
	}
}

func find(needle int64, lst Lens_List_Int) Fields_Option_Int {
	v2 := *lst.read
	v48 := Fields_Option_Int{}
	switch v2.tag {
	case List_Int_cons:
		v6 := v2.v1
		one := ((*v6)).item0
		v36 := Fields_Option_Int{}
		if (one == needle) {
			v36 = Fields_Option_Int{tag: Option_Int_Some, v0: &(*v6).item0}
		} else {
			v36 = find(needle, Lens_List_Int{read: &(*v6).item1})
		}
		v48 = v36
	case List_Int_nil:
		v49 := Option_Int{tag: Option_Int_None, v1: Unit{}}
		v50 := Fields_Option_Int{tag: v49.tag, v0: &v49.v0}
		v50.restore = func(_ any, replacement Option_Int) Unit {
			if replacement.tag != Option_Int_None {
				panic("constructor lens tag mismatch")
			}
			v53 := List_Int{tag: List_Int_nil, v0: Unit{}}
			*lst.read = v53
			return Unit{}
		}
		v48 = v50
	}
	return v48
}

func entry() List_Int {
	v4 := List_Int{tag: List_Int_nil, v0: Unit{}}
	v22 := new(Tuple_Int_List_Int)
	*v22 = Tuple_Int_List_Int{item0: int64(4), item1: v4}
	v6 := List_Int{tag: List_Int_cons, v1: v22}
	v23 := new(Tuple_Int_List_Int)
	*v23 = Tuple_Int_List_Int{item0: int64(3), item1: v6}
	v8 := List_Int{tag: List_Int_cons, v1: v23}
	v24 := new(Tuple_Int_List_Int)
	*v24 = Tuple_Int_List_Int{item0: int64(2), item1: v8}
	v10 := List_Int{tag: List_Int_cons, v1: v24}
	v25 := new(Tuple_Int_List_Int)
	*v25 = Tuple_Int_List_Int{item0: int64(1), item1: v10}
	x := List_Int{tag: List_Int_cons, v1: v25}
	var back2 Backing_List_Int_d98167e7da
	back2.read0 = x
	replace(int64(2), int64(5), Lens_List_Int{read: &back2.read0})
	back3 := new(Backing_List_Int_d98167e7da)
	back3.read0 = back2.read0
	v35 := Lens_List_Int{read: &back3.read0}
	v34 := find(int64(3), v35)
	switch v34.tag {
	case Option_Int_Some:
		*v34.v0 = int64(3)
	case Option_Int_None:
	}
	if v34.restore != nil {
		var v65 Option_Int
		switch v34.tag {
		case Option_Int_Some:
			v65 = Option_Int{tag: Option_Int_Some, v0: *v34.v0}
		case Option_Int_None:
			v65 = Option_Int{tag: Option_Int_None, v1: Unit{}}
		}
		v34.restore(v34.context, v65)
	}
	return *v35.read
}

func printInt(x int64) {
	fmt.Print(x)
}

func print_List_Int(value List_Int) {
	first := true
	fmt.Print("[")
	for value.tag == List_Int_cons {
		if !first {
			fmt.Print(",")
		}
		first = false
		printInt((*value.v1).item0)
		value = (*value.v1).item1
	}
	fmt.Print("]")
}

func main() {
	result0 := entry()
	print_List_Int(result0)
	fmt.Println()
}
