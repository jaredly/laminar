package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Unit struct{}

type Tuple_String_String_String struct {
	item0 string
	item1 string
	item2 string
}

const Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_InvalidRandomBound uint32 = 0

const Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_IoError uint32 = 1

type Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String struct {
	tag uint32
	v0 int64
	v1 Tuple_String_String_String
}

type Tuple_Int_Int struct {
	item0 int64
	item1 int64
}

const Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Completed uint32 = 0

const Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Failed uint32 = 1

type Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String struct {
	tag uint32
	v0 int64
	v1 Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String
}

const Union_Down_Left_Right_Up_Down uint32 = 0

const Union_Down_Left_Right_Up_Left uint32 = 1

const Union_Down_Left_Right_Up_Right uint32 = 2

const Union_Down_Left_Right_Up_Up uint32 = 3

type Union_Down_Left_Right_Up struct {
	tag uint32
	v0 Unit
	v1 Unit
	v2 Unit
	v3 Unit
}

const Union_InvalidRandomBound_Int_InvalidRandomBound uint32 = 0

type Union_InvalidRandomBound_Int struct {
	tag uint32
	v0 int64
}

const List_Tuple_Int_Int_nil uint32 = 0

const List_Tuple_Int_Int_cons uint32 = 1

type List_Tuple_Int_Int struct {
	tag uint32
	v0 Unit
	v1 *Tuple_Tuple_Int_Int_List_Tuple_Int_Int
}

type Tuple_Tuple_Int_Int_List_Tuple_Int_Int struct {
	item0 Tuple_Int_Int
	item1 List_Tuple_Int_Int
}

const Union_IoError_Tuple_String_String_String_IoError uint32 = 0

type Union_IoError_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_String_String_String
}

var checkedKeys = make(chan byte, 1)

var checkedKeysOnce sync.Once

var checkedKeyFailure error

var hostRandomState uint32

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_rowText(x int64, y int64, body List_Tuple_Int_Int, food Tuple_Int_Int) string {
	v7 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_width()
	var v13 string
	if x >= v7 {
		v13 = ""
	} else {
		v35 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_cell(Tuple_Int_Int{item0: x, item1: y}, body, food)
		v60 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_rowText(x + int64(1), y, body, food)
		v13 = v35 + v60
	}
	return v13
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_step(spot Tuple_Int_Int, dir Union_Down_Left_Right_Up) Tuple_Int_Int {
	var v10 int64
	var v11 int64
	switch dir.tag {
	case Union_Down_Left_Right_Up_Up:
		x := spot.item0
		y := spot.item1
		v10 = x
		v11 = y - int64(1)
	case Union_Down_Left_Right_Up_Down:
		x_2 := spot.item0
		y_2 := spot.item1
		v10 = x_2
		v11 = y_2 + int64(1)
	case Union_Down_Left_Right_Up_Left:
		x_3 := spot.item0
		y_3 := spot.item1
		v10 = x_3 - int64(1)
		v11 = y_3
	case Union_Down_Left_Right_Up_Right:
		x_4 := spot.item0
		y_4 := spot.item1
		v10 = x_4 + int64(1)
		v11 = y_4
	}
	return Tuple_Int_Int{item0: v10, item1: v11}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(body List_Tuple_Int_Int, spot Tuple_Int_Int) bool {
	var v5 bool
	switch body.tag {
	case List_Tuple_Int_Int_nil:
		v5 = false
	case List_Tuple_Int_Int_cons:
		v9 := *body.v1
		segment := v9.item0
		var v23 bool
		if vector_equal_Tuple_Int_Int(segment, spot) {
			v23 = true
		} else {
			rest := v9.item1
			v23 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(rest, spot)
		}
		v5 = v23
	}
	return v5
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_placeFood(body List_Tuple_Int_Int) (Tuple_Int_Int, Union_InvalidRandomBound_Int, bool) {
	for {
		v3 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_width()
		raised0_value, raised0_error, raised0_failed := native1(nil, v3)
		_, _ = raised0_value, raised0_error
		if raised0_failed {
			return Tuple_Int_Int{}, raised0_error, true
		}
		v6 := raised0_value
		v10 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_height()
		raised1_value, raised1_error, raised1_failed := native1(nil, v10)
		_, _ = raised1_value, raised1_error
		if raised1_failed {
			return Tuple_Int_Int{}, raised1_error, true
		}
		v13 := raised1_value
		v29 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(body, Tuple_Int_Int{item0: v6, item1: v13})
		var v32 int64
		var v33 int64
		if v29 {
			continue
		} else {
			v32 = v6
			v33 = v13
		}
		return Tuple_Int_Int{item0: v32, item1: v33}, Union_InvalidRandomBound_Int{}, false
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_render(body List_Tuple_Int_Int, food Tuple_Int_Int, score int64) (Unit, Union_IoError_Tuple_String_String_String, bool) {
	raised3_value, raised3_error, raised3_failed := native2(nil, "\x1b[H\x1b[2J")
	_, _ = raised3_value, raised3_error
	if raised3_failed {
		return Unit{}, raised3_error, true
	}
	raised4_value, raised4_error, raised4_failed := native3(nil, "score: " + strconv.FormatInt(score, 10) + "   (w/a/s/d to steer, q to quit)")
	_, _ = raised4_value, raised4_error
	if raised4_failed {
		return Unit{}, raised4_error, true
	}
	raised5_value, raised5_error, raised5_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_drawRows(int64(0), body, food)
	_, _ = raised5_value, raised5_error
	if raised5_failed {
		return Unit{}, raised5_error, true
	}
	return Unit{}, Union_IoError_Tuple_String_String_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_dropLast(body List_Tuple_Int_Int) List_Tuple_Int_Int {
	var v5 List_Tuple_Int_Int
	if body.tag == List_Tuple_Int_Int_nil {
		v5 = List_Tuple_Int_Int{tag: List_Tuple_Int_Int_nil, v0: Unit{}}
	} else if body.tag == List_Tuple_Int_Int_cons && (*body.v1).item1.tag == List_Tuple_Int_Int_nil {
		v5 = List_Tuple_Int_Int{tag: List_Tuple_Int_Int_nil, v0: Unit{}}
	} else if body.tag == List_Tuple_Int_Int_cons {
		v11 := *body.v1
		segment := v11.item0
		rest := v11.item1
		v22 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_dropLast(rest)
		v25 := new(Tuple_Tuple_Int_Int_List_Tuple_Int_Int)
		*v25 = Tuple_Tuple_Int_Int_List_Tuple_Int_Int{item0: segment, item1: v22}
		v5 = List_Tuple_Int_Int{tag: List_Tuple_Int_Int_cons, v1: v25}
	} else {
		panic("unmatched case")
	}
	return v5
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_play(body List_Tuple_Int_Int, dir Union_Down_Left_Right_Up, food Tuple_Int_Int, score int64) (int64, Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String, bool) {
	raised6_value, raised6_error, raised6_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_render(body, food, score)
	_, _ = raised6_value, raised6_error
	if raised6_failed {
		return int64(0), convertError0(raised6_error), true
	}
	raised7_value, raised7_error, raised7_failed := native0(nil, int64(150))
	_, _ = raised7_value, raised7_error
	if raised7_failed {
		return int64(0), convertError0(raised7_error), true
	}
	key := raised7_value
	var v34 int64
	if (key == "q") {
		v34 = score
	} else {
		dir_2 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_turn(dir, key)
		var v56 int64
		switch body.tag {
		case List_Tuple_Int_Int_nil:
			v56 = score
		case List_Tuple_Int_Int_cons:
			v62 := *body.v1
			head := v62.item0
			next := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_step(head, dir_2)
			v85 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_crashed(next, body)
			var v88 int64
			if v85 {
				v88 = score
			} else {
				var v106 int64
				if vector_equal_Tuple_Int_Int(next, food) {
					v138 := new(Tuple_Tuple_Int_Int_List_Tuple_Int_Int)
					*v138 = Tuple_Tuple_Int_Int_List_Tuple_Int_Int{item0: next, item1: body}
					grown := List_Tuple_Int_Int{tag: List_Tuple_Int_Int_cons, v1: v138}
					raised8_value, raised8_error, raised8_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_placeFood(grown)
					_, _ = raised8_value, raised8_error
					if raised8_failed {
						return int64(0), convertError1(raised8_error), true
					}
					v137 := raised8_value
					raised9_value, raised9_error, raised9_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_play(grown, dir_2, v137, score + int64(1))
					_, _ = raised9_value, raised9_error
					if raised9_failed {
						return int64(0), raised9_error, true
					}
					v106 = raised9_value
				} else {
					v165 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_dropLast(body)
					v182 := new(Tuple_Tuple_Int_Int_List_Tuple_Int_Int)
					*v182 = Tuple_Tuple_Int_Int_List_Tuple_Int_Int{item0: next, item1: v165}
					v167 := List_Tuple_Int_Int{tag: List_Tuple_Int_Int_cons, v1: v182}
					raised10_value, raised10_error, raised10_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_play(v167, dir_2, food, score)
					_, _ = raised10_value, raised10_error
					if raised10_failed {
						return int64(0), raised10_error, true
					}
					v106 = raised10_value
				}
				v88 = v106
			}
			v56 = v88
		}
		v34 = v56
	}
	return v34, Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_turn(dir Union_Down_Left_Right_Up, key string) Union_Down_Left_Right_Up {
	var v10 Union_Down_Left_Right_Up
	if key == "w" && dir.tag == Union_Down_Left_Right_Up_Down {
		v10 = dir
	} else if key == "s" && dir.tag == Union_Down_Left_Right_Up_Up {
		v10 = dir
	} else if key == "a" && dir.tag == Union_Down_Left_Right_Up_Right {
		v10 = dir
	} else if key == "d" && dir.tag == Union_Down_Left_Right_Up_Left {
		v10 = dir
	} else if key == "w" && true {
		v10 = Union_Down_Left_Right_Up{tag: Union_Down_Left_Right_Up_Up, v3: Unit{}}
	} else if key == "s" && true {
		v10 = Union_Down_Left_Right_Up{tag: Union_Down_Left_Right_Up_Down, v0: Unit{}}
	} else if key == "a" && true {
		v10 = Union_Down_Left_Right_Up{tag: Union_Down_Left_Right_Up_Left, v1: Unit{}}
	} else if key == "d" && true {
		v10 = Union_Down_Left_Right_Up{tag: Union_Down_Left_Right_Up_Right, v2: Unit{}}
	} else {
		v10 = dir
	}
	return v10
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_width() int64 {
	return int64(20)
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_game() (int64, Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String, bool) {
	v15 := List_Tuple_Int_Int{tag: List_Tuple_Int_Int_nil, v0: Unit{}}
	v64 := new(Tuple_Tuple_Int_Int_List_Tuple_Int_Int)
	*v64 = Tuple_Tuple_Int_Int_List_Tuple_Int_Int{item0: Tuple_Int_Int{item0: int64(3), item1: int64(5)}, item1: v15}
	v16 := List_Tuple_Int_Int{tag: List_Tuple_Int_Int_cons, v1: v64}
	v65 := new(Tuple_Tuple_Int_Int_List_Tuple_Int_Int)
	*v65 = Tuple_Tuple_Int_Int_List_Tuple_Int_Int{item0: Tuple_Int_Int{item0: int64(4), item1: int64(5)}, item1: v16}
	v17 := List_Tuple_Int_Int{tag: List_Tuple_Int_Int_cons, v1: v65}
	v66 := new(Tuple_Tuple_Int_Int_List_Tuple_Int_Int)
	*v66 = Tuple_Tuple_Int_Int_List_Tuple_Int_Int{item0: Tuple_Int_Int{item0: int64(5), item1: int64(5)}, item1: v17}
	body := List_Tuple_Int_Int{tag: List_Tuple_Int_Int_cons, v1: v66}
	v40 := Union_Down_Left_Right_Up{tag: Union_Down_Left_Right_Up_Right, v2: Unit{}}
	raised11_value, raised11_error, raised11_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_placeFood(body)
	_, _ = raised11_value, raised11_error
	if raised11_failed {
		return int64(0), convertError1(raised11_error), true
	}
	v63 := raised11_value
	raised12_value, raised12_error, raised12_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_play(body, v40, v63, int64(0))
	_, _ = raised12_value, raised12_error
	if raised12_failed {
		return int64(0), raised12_error, true
	}
	score := raised12_value
	raised13_value, raised13_error, raised13_failed := native3(nil, "game over, score " + strconv.FormatInt(score, 10))
	_, _ = raised13_value, raised13_error
	if raised13_failed {
		return int64(0), convertError0(raised13_error), true
	}
	return score, Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_drawRows(y int64, body List_Tuple_Int_Int, food Tuple_Int_Int) (Unit, Union_IoError_Tuple_String_String_String, bool) {
	for {
		v7 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_height()
		if y >= v7 {
		} else {
			v33 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_rowText(int64(0), y, body, food)
			raised14_value, raised14_error, raised14_failed := native3(nil, v33)
			_, _ = raised14_value, raised14_error
			if raised14_failed {
				return Unit{}, raised14_error, true
			}
			y = y + int64(1)
			continue
		}
		return Unit{}, Union_IoError_Tuple_String_String_String{}, false
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_cell(spot Tuple_Int_Int, body List_Tuple_Int_Int, food Tuple_Int_Int) string {
	var v5 string
	switch body.tag {
	case List_Tuple_Int_Int_cons:
		v6 := *body.v1
		head := v6.item0
		var v20 string
		if vector_equal_Tuple_Int_Int(spot, head) {
			v20 = "O"
		} else {
			v33 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(body, spot)
			var v36 string
			if v33 {
				v36 = "o"
			} else {
				var v52 string
				if vector_equal_Tuple_Int_Int(spot, food) {
					v52 = "*"
				} else {
					v52 = "."
				}
				v36 = v52
			}
			v20 = v36
		}
		v5 = v20
	case List_Tuple_Int_Int_nil:
		v5 = "."
	}
	return v5
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_crashed(head Tuple_Int_Int, body List_Tuple_Int_Int) bool {
	x := head.item0
	var v16 bool
	if x < int64(0) {
		v16 = true
	} else {
		x_2 := head.item0
		v26 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_width()
		v16 = x_2 >= v26
	}
	var v33 bool
	if v16 {
		v33 = true
	} else {
		y := head.item1
		v33 = y < int64(0)
	}
	var v47 bool
	if v33 {
		v47 = true
	} else {
		y_2 := head.item1
		v57 := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_height()
		v47 = y_2 >= v57
	}
	var v64 bool
	if v47 {
		v64 = true
	} else {
		v64 = _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_contains(body, head)
	}
	return v64
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_height() int64 {
	return int64(10)
}

func entry() Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String {
	v1 := Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String{}
	v2 := false
	_ = v1
	var v16 Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String
	caught16: for {
		raised17_value, raised17_error, raised17_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fsnake_u25_2Elm_u40_game()
		_, _ = raised17_value, raised17_error
		if raised17_failed {
			v1 = raised17_error
			v2 = true
			break caught16
		}
		v5 := raised17_value
		v16 = Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String{tag: Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Completed, v0: v5}
		break caught16
	}
	if v2 {
		var v10 Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String
		error := v1
		v10 = Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String{tag: Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Failed, v1: error}
		v16 = v10
	}
	return v16
}

func printInt(x int64) {
	fmt.Print(x)
}

func checkedWaitKey(milliseconds int64) (value string, failure error) {
	info, err := os.Stdin.Stat()
	if err != nil {
		return "", err
	}
	if info.Mode()&os.ModeCharDevice != 0 {
		query := exec.Command("stty", "-g")
		query.Stdin = os.Stdin
		saved, err := query.Output()
		if err != nil {
			return "", err
		}
		raw := exec.Command("stty", "-icanon", "-echo")
		raw.Stdin = os.Stdin
		if err := raw.Run(); err != nil {
			return "", err
		}
		defer func() { back := exec.Command("stty", strings.TrimSpace(string(saved))); back.Stdin = os.Stdin; if err := back.Run(); failure == nil { failure = err } }()
	}
	checkedKeysOnce.Do(func() { go func() { defer close(checkedKeys); buffer := make([]byte, 1); for { n, err := os.Stdin.Read(buffer); if n > 0 { checkedKeys <- buffer[0] }; if err != nil { if err != io.EOF { checkedKeyFailure = err }; return } } }() })
	if milliseconds < 0 {
		milliseconds = 0
	}
	if milliseconds > 9223372036854 {
		milliseconds = 9223372036854
	}
	select {
	case keyByte, ok := <-checkedKeys:
		if !ok { return "", checkedKeyFailure }
		return string([]byte{keyByte}), nil
	case <-time.After(time.Duration(milliseconds) * time.Millisecond):
		return "", nil
	}
}

func native0(environment any, arg0 int64) (string, Union_IoError_Tuple_String_String_String, bool) {
	key, err := checkedWaitKey(arg0)
	if err != nil {
		return "", Union_IoError_Tuple_String_String_String{tag: Union_IoError_Tuple_String_String_String_IoError, v0: Tuple_String_String_String{item0: err.Error(), item1: "waitKey", item2: "stdin"}}, true
	}
	return key, Union_IoError_Tuple_String_String_String{}, false
}

func hostRandom(bound int64) int64 {
	if bound < 1 || bound >= 4294967296 {
		panic("random bound must be an integer in [1, 2^32)")
	}
	if hostRandomState == 0 {
		hostRandomState = uint32(time.Now().UnixNano())
		if seed, ok := os.LookupEnv("LAMINAR_SEED"); ok {
			n, _ := strconv.ParseUint(seed, 10, 64)
			hostRandomState = uint32(n)
		}
		if hostRandomState == 0 {
			hostRandomState = 2463534242
		}
	}
	hostRandomState ^= hostRandomState << 13
	hostRandomState ^= hostRandomState >> 17
	hostRandomState ^= hostRandomState << 5
	return int64(hostRandomState % uint32(bound))
}

func native1(environment any, arg0 int64) (int64, Union_InvalidRandomBound_Int, bool) {
	if arg0 < 1 || arg0 >= 4294967296 {
		return int64(0), Union_InvalidRandomBound_Int{tag: Union_InvalidRandomBound_Int_InvalidRandomBound, v0: arg0}, true
	}
	return hostRandom(arg0), Union_InvalidRandomBound_Int{}, false
}

func native2(environment any, arg0 string) (Unit, Union_IoError_Tuple_String_String_String, bool) {
	outputText := arg0
	written, err := io.WriteString(os.Stdout, outputText)
	if err == nil && written != len(outputText) {
		err = io.ErrShortWrite
	}
	if err != nil {
		return Unit{}, Union_IoError_Tuple_String_String_String{tag: Union_IoError_Tuple_String_String_String_IoError, v0: Tuple_String_String_String{item0: err.Error(), item1: "write", item2: "stdout"}}, true
	}
	return Unit{}, Union_IoError_Tuple_String_String_String{}, false
}

func native3(environment any, arg0 string) (Unit, Union_IoError_Tuple_String_String_String, bool) {
	outputText := arg0 + "\n"
	written, err := io.WriteString(os.Stdout, outputText)
	if err == nil && written != len(outputText) {
		err = io.ErrShortWrite
	}
	if err != nil {
		return Unit{}, Union_IoError_Tuple_String_String_String{tag: Union_IoError_Tuple_String_String_String_IoError, v0: Tuple_String_String_String{item0: err.Error(), item1: "print", item2: "stdout"}}, true
	}
	return Unit{}, Union_IoError_Tuple_String_String_String{}, false
}

func vector_equal_Tuple_Int_Int(left Tuple_Int_Int, right Tuple_Int_Int) bool {
	return (left.item0 == right.item0) && (left.item1 == right.item1)
}

func convertError0(from Union_IoError_Tuple_String_String_String) Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String {
	if from.tag == Union_IoError_Tuple_String_String_String_IoError {
		return Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String{tag: Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_IoError, v1: from.v0}
	}
	panic("unmatched case")
}

func convertError1(from Union_InvalidRandomBound_Int) Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String {
	if from.tag == Union_InvalidRandomBound_Int_InvalidRandomBound {
		return Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String{tag: Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_InvalidRandomBound, v0: from.v0}
	}
	panic("unmatched case")
}

func print_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(value Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String) {
	if value.tag == Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_InvalidRandomBound {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"InvalidRandomBound\",\"items\":[")
		printInt(value.v0)
		fmt.Print("]}")
	} else if value.tag == Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_IoError {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"IoError\",\"items\":[")
		fmt.Print("[")
		printString(value.v1.item0)
		fmt.Print(",")
		printString(value.v1.item1)
		fmt.Print(",")
		printString(value.v1.item2)
		fmt.Print("]")
		fmt.Print("]}")
	}
}

func print_Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(value Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String) {
	if value.tag == Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Completed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[")
		printInt(value.v0)
		fmt.Print("]}")
	} else if value.tag == Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String_Failed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[")
		print_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(value.v1)
		fmt.Print("]}")
	}
}

func printString(s string) {
	out := []byte{'"'}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == '"' || c == '\\' {
			out = append(out, '\\', c)
		} else if c < 32 {
			out = append(out, fmt.Sprintf("\\u%04x", c)...)
		} else {
			out = append(out, c)
		}
	}
	out = append(out, '"')
	fmt.Print(string(out))
}

func main() {
	result0 := entry()
	fmt.Print("\x1e")
	print_Union_Completed_Failed_Int_Union_InvalidRandomBound_IoError_Int_Tuple_String_String_String(result0)
	fmt.Println()
}
