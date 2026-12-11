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

func bump(xs Lens_List_Int) Unit {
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

func sum(xs List_Int) int64 {
	var v1 int64
	switch xs.tag {
	case List_Int_nil:
		v1 = int64(0)
	case List_Int_cons:
		v5 := *xs.v1
		head := v5.item0
		tail := v5.item1
		v8 := sum(tail)
		v1 = head + v8
	}
	return v1
}

func entry() Tuple_Int_Int_Int {
	v3 := List_Int{tag: List_Int_nil, v0: Unit{}}
	v27 := new(Tuple_Int_List_Int)
	*v27 = Tuple_Int_List_Int{item0: int64(3), item1: v3}
	v5 := List_Int{tag: List_Int_cons, v1: v27}
	v28 := new(Tuple_Int_List_Int)
	*v28 = Tuple_Int_List_Int{item0: int64(2), item1: v5}
	v7 := List_Int{tag: List_Int_cons, v1: v28}
	v29 := new(Tuple_Int_List_Int)
	*v29 = Tuple_Int_List_Int{item0: int64(1), item1: v7}
	xs := List_Int{tag: List_Int_cons, v1: v29}
	v20 := vector_dup_List_Int(xs)
	var back1 Backing_List_Int_d98167e7da
	back1.read0 = v20
	bump(Lens_List_Int{read: &back1.read0})
	v44 := sum(xs)
	copy_2_2 := back1.read0
	v47 := sum(copy_2_2)
	v60 := sum(xs)
	return Tuple_Int_Int_Int{item0: v44, item1: v47, item2: v60}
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
