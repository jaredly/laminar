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

type Func_List_Int_to_Unit_56dc7d61c2 func(environment any, arg0 List_Int) Unit

type Backing_List_Int_d98167e7da struct {
	read0 List_Int
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fbump_u25_2Elm_u40_bump(xs Lens_List_Int) Unit {
	for {
		v4 := *xs.read
		switch v4.tag {
		case List_Int_nil:
		case List_Int_cons:
			v8 := v4.v1
			head := ((*v8)).item0
			(*v8).item0 = head + int64(1)
			xs = Lens_List_Int{read: &(*v8).item1}
			continue
		}
		return Unit{}
	}
}

func entry() List_Int {
	v3 := List_Int{tag: List_Int_nil, v0: Unit{}}
	v15 := new(Tuple_Int_List_Int)
	*v15 = Tuple_Int_List_Int{item0: int64(3), item1: v3}
	v5 := List_Int{tag: List_Int_cons, v1: v15}
	v16 := new(Tuple_Int_List_Int)
	*v16 = Tuple_Int_List_Int{item0: int64(2), item1: v5}
	v7 := List_Int{tag: List_Int_cons, v1: v16}
	v17 := new(Tuple_Int_List_Int)
	*v17 = Tuple_Int_List_Int{item0: int64(1), item1: v7}
	x := List_Int{tag: List_Int_cons, v1: v17}
	var back1 Backing_List_Int_d98167e7da
	back1.read0 = x
	_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fbump_u25_2Elm_u40_bump(Lens_List_Int{read: &back1.read0})
	return back1.read0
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
