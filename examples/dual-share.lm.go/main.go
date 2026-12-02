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

type Tuple_Int_Int_Int struct {
	item0 int64
	item1 int64
	item2 int64
}

type Func_List_Int_to_Unit_56dc7d61c2 func(environment any, arg0 List_Int) Unit

type Backing_List_Int_d98167e7da struct {
	read0 List_Int
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdual_u2d_share_u25_2Elm_u40_bump(xs Lens_List_Int) Unit {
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

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdual_u2d_share_u25_2Elm_u40_sum(xs List_Int) int64 {
	var v5 int64
	switch xs.tag {
	case List_Int_nil:
		v5 = int64(0)
	case List_Int_cons:
		v9 := *xs.v1
		head := v9.item0
		tail := v9.item1
		v21 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdual_u2d_share_u25_2Elm_u40_sum(tail)
		v5 = head + v21
	}
	return v5
}

func entry() Tuple_Int_Int_Int {
	v3 := List_Int{tag: List_Int_nil, v0: Unit{}}
	v31 := new(Tuple_Int_List_Int)
	*v31 = Tuple_Int_List_Int{item0: int64(3), item1: v3}
	v5 := List_Int{tag: List_Int_cons, v1: v31}
	v32 := new(Tuple_Int_List_Int)
	*v32 = Tuple_Int_List_Int{item0: int64(2), item1: v5}
	v7 := List_Int{tag: List_Int_cons, v1: v32}
	v33 := new(Tuple_Int_List_Int)
	*v33 = Tuple_Int_List_Int{item0: int64(1), item1: v7}
	xs := List_Int{tag: List_Int_cons, v1: v33}
	v24 := vector_dup_List_Int(xs)
	var back1 Backing_List_Int_d98167e7da
	back1.read0 = v24
	_u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdual_u2d_share_u25_2Elm_u40_bump(Lens_List_Int{read: &back1.read0})
	v52 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdual_u2d_share_u25_2Elm_u40_sum(xs)
	copy_2 := back1.read0
	v55 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdual_u2d_share_u25_2Elm_u40_sum(copy_2)
	v72 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fdual_u2d_share_u25_2Elm_u40_sum(xs)
	return Tuple_Int_Int_Int{item0: v52, item1: v55, item2: v72}
}

func printInt(x int64) {
	fmt.Print(x)
}

func vector_dup_List_Int(value List_Int) List_Int {
	if value.tag == List_Int_cons {
		box := new(Tuple_Int_List_Int)
		*box = Tuple_Int_List_Int{item0: ((*value.v1)).item0, item1: vector_dup_List_Int(((*value.v1)).item1)}
		value.v1 = box
	}
	return value
}

func main() {
	result0 := entry()
	fmt.Print("[")
	printInt(result0.item0)
	fmt.Print(",")
	printInt(result0.item1)
	fmt.Print(",")
	printInt(result0.item2)
	fmt.Print("]")
	fmt.Println()
}
