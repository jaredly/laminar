package main

import "fmt"

type Unit struct{}

const _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa_Leaf uint32 = 0

const _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa_Node uint32 = 1

type _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa struct {
	tag uint32
	v0 int64
	v1 *Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclau_8a8aa75542
}

type Callable_Union_Circle_Square_Int_Int_to_int64_598ac99a85 struct {
	environment any
	dispose Func_to_Unit_90e61a078a
	invoke0 Func_Union_Circle_Square_Int_Int_to_int64_0fb17733cb
}

type Tuple_Int_Int struct {
	item0 int64
	item1 int64
}

const Union_Square_Int_Square uint32 = 0

type Union_Square_Int struct {
	tag uint32
	v0 int64
}

type Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclau_8a8aa75542 struct {
	item0 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa
	item1 _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa
}

const Union_Circle_Rect_Square_Int_Int_Int_Int_Circle uint32 = 0

const Union_Circle_Rect_Square_Int_Int_Int_Int_Rect uint32 = 1

const Union_Circle_Rect_Square_Int_Int_Int_Int_Square uint32 = 2

type Union_Circle_Rect_Square_Int_Int_Int_Int struct {
	tag uint32
	v0 int64
	v1 Tuple_Int_Int
	v2 int64
}

type Tuple_Int_Int_Union_Square_Int_Int struct {
	item0 int64
	item1 int64
	item2 Union_Square_Int
	item3 int64
}

const Union_Circle_Square_Int_Int_Circle uint32 = 0

const Union_Circle_Square_Int_Int_Square uint32 = 1

type Union_Circle_Square_Int_Int struct {
	tag uint32
	v0 int64
	v1 int64
}

type Lens_Union_Square_Int struct {
	read *Union_Square_Int
	restore Func_Union_Square_Int_to_Unit_70559b46b5
	context any
}

const Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Completed uint32 = 0

const Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Failed uint32 = 1

type Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit struct {
	tag uint32
	v0 Tuple_Int_Int_Union_Square_Int_Int
	v1 Unit
}

type Func_Union_Circle_Square_Int_Int_to_int64_0fb17733cb func(environment any, arg0 Union_Circle_Square_Int_Int) int64

type Func_Union_Square_Int_to_Unit_70559b46b5 func(environment any, arg0 Union_Square_Int) Unit

type Func_to_Unit_90e61a078a func(environment any) Unit

type Backing_Union_Square_Int_97cd806d38 struct {
	read0 Union_Square_Int
}

func rectOr(shape Union_Circle_Rect_Square_Int_Int_Int_Int, other Callable_Union_Circle_Square_Int_Int_to_int64_598ac99a85) int64 {
	var v1 int64
	switch shape.tag {
	case Union_Circle_Rect_Square_Int_Int_Int_Int_Rect:
		v2 := shape.v1
		w := v2.item0
		h := v2.item1
		v1 = w * h
	default:
		var v6 Union_Circle_Square_Int_Int
		switch shape.tag {
		case Union_Circle_Rect_Square_Int_Int_Int_Int_Circle:
			v7 := shape.v0
			v6 = Union_Circle_Square_Int_Int{tag: Union_Circle_Square_Int_Int_Circle, v0: v7}
		case Union_Circle_Rect_Square_Int_Int_Int_Int_Square:
			v10 := shape.v2
			v6 = Union_Circle_Square_Int_Int{tag: Union_Circle_Square_Int_Int_Square, v1: v10}
		default:
			panic("unmatched case")
		}
		rest_2 := v6
		v1 = other.invoke0(other.environment, rest_2)
	}
	return v1
}

func area(shape Union_Circle_Square_Int_Int) int64 {
	var v1 int64
	switch shape.tag {
	case Union_Circle_Square_Int_Int_Circle:
		v2 := shape.v0
		v1 = int64(3) * v2 * v2
	case Union_Circle_Square_Int_Int_Square:
		v9 := shape.v1
		v1 = v9 * v9
	}
	return v1
}

func total(tree _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa) int64 {
	var v1 int64
	switch tree.tag {
	case _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa_Leaf:
		v1 = tree.v0
	case _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa_Node:
		v3 := *tree.v1
		l := v3.item0
		v6 := total(l)
		r := v3.item1
		v9 := total(r)
		v1 = v6 + v9
	}
	return v1
}

func leaf(n int64) _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa {
	return _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa{tag: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa_Leaf, v0: n}
}

func double(shape Lens_Union_Square_Int) Unit {
	v4 := *shape.read
	switch v4.tag {
	case Union_Square_Int_Square:
		w := (*shape.read).v0
		(*shape.read).v0 = w * int64(2)
	default:
	}
	return Unit{}
}

func grow(shape Union_Circle_Rect_Square_Int_Int_Int_Int) Union_Circle_Rect_Square_Int_Int_Int_Int {
	var v1 Union_Circle_Rect_Square_Int_Int_Int_Int
	switch shape.tag {
	case Union_Circle_Rect_Square_Int_Int_Int_Int_Circle:
		v2 := shape.v0
		v1 = Union_Circle_Rect_Square_Int_Int_Int_Int{tag: Union_Circle_Rect_Square_Int_Int_Int_Int_Circle, v0: v2 + int64(1)}
	default:
		v1 = shape
	}
	return v1
}

func entry() Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit {
	v6 := Union_Circle_Rect_Square_Int_Int_Int_Int{tag: Union_Circle_Rect_Square_Int_Int_Int_Int_Rect, v1: Tuple_Int_Int{item0: int64(2), item1: int64(5)}}
	rect := rectOr(v6, Callable_Union_Circle_Square_Int_Int_to_int64_598ac99a85{environment: nil, invoke0: area_callable})
	v16 := Union_Circle_Rect_Square_Int_Int_Int_Int{tag: Union_Circle_Rect_Square_Int_Int_Int_Int_Circle, v0: int64(1)}
	v18 := grow(v16)
	circle := rectOr(v18, Callable_Union_Circle_Square_Int_Int_to_int64_598ac99a85{environment: nil, invoke0: area_callable})
	side := Union_Square_Int{tag: Union_Square_Int_Square, v0: int64(3)}
	var back0 Backing_Union_Square_Int_97cd806d38
	back0.read0 = side
	double(Lens_Union_Square_Int{read: &back0.read0})
	v39 := leaf(int64(1))
	v44 := leaf(int64(2))
	v49 := leaf(int64(3))
	v64 := new(Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclau_8a8aa75542)
	*v64 = Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclau_8a8aa75542{item0: v44, item1: v49}
	v52 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa{tag: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa_Node, v1: v64}
	v65 := new(Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclau_8a8aa75542)
	*v65 = Tuple__u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclau_8a8aa75542{item0: v39, item1: v52}
	tree := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa{tag: _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2F_u25_2Eclaude_u25_2Fw_34778eb1fa_Node, v1: v65}
	side_2 := back0.read0
	v63 := total(tree)
	return Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit{tag: Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Completed, v0: Tuple_Int_Int_Union_Square_Int_Int{item0: rect, item1: circle, item2: side_2, item3: v63}}
}

func printInt(x int64) {
	fmt.Print(x)
}

func area_callable(_ any, arg0 Union_Circle_Square_Int_Int) int64 {
	return area(arg0)
}

func print_Union_Square_Int(value Union_Square_Int) {
	if value.tag == Union_Square_Int_Square {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Square\",\"items\":[")
		printInt(value.v0)
		fmt.Print("]}")
	}
}

func print_Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit(value Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit) {
	if value.tag == Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Completed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[")
		fmt.Print("[")
		printInt(value.v0.item0)
		fmt.Print(",")
		printInt(value.v0.item1)
		fmt.Print(",")
		print_Union_Square_Int(value.v0.item2)
		fmt.Print(",")
		printInt(value.v0.item3)
		fmt.Print("]")
		fmt.Print("]}")
	} else if value.tag == Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit_Failed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[")
		fmt.Print("null")
		fmt.Print("]}")
	}
}

func main() {
	result0 := entry()
	print_Union_Completed_Failed_Tuple_Int_Int_Union_Square_Int_Int_Unit(result0)
	fmt.Println()
}
