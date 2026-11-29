package main

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Unit struct{}

type Tuple_Int_Int struct {
	item0 int64
	item1 int64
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

var hostKeys chan byte

var hostKeysOnce sync.Once

var hostRandomState uint32

func play(body List_Tuple_Int_Int, dir Union_Down_Left_Right_Up, food Tuple_Int_Int, score int64) int64 {
	render(body, food, score)
	key := hostKey(int64(150))
	var v34 int64
	if (key == "q") {
		v34 = score
	} else {
		dir_2 := turn(dir, key)
		var v56 int64
		switch body.tag {
		case List_Tuple_Int_Int_nil:
			v56 = score
		case List_Tuple_Int_Int_cons:
			v62 := *body.v1
			head := v62.item0
			next := step(head, dir_2)
			v85 := crashed(next, body)
			var v88 int64
			if v85 {
				v88 = score
			} else {
				var v106 int64
				if vector_equal_Tuple_Int_Int(next, food) {
					v138 := new(Tuple_Tuple_Int_Int_List_Tuple_Int_Int)
					*v138 = Tuple_Tuple_Int_Int_List_Tuple_Int_Int{item0: next, item1: body}
					grown := List_Tuple_Int_Int{tag: List_Tuple_Int_Int_cons, v1: v138}
					v137 := placeFood(grown)
					v106 = play(grown, dir_2, v137, score + int64(1))
				} else {
					v165 := dropLast(body)
					v182 := new(Tuple_Tuple_Int_Int_List_Tuple_Int_Int)
					*v182 = Tuple_Tuple_Int_Int_List_Tuple_Int_Int{item0: next, item1: v165}
					v167 := List_Tuple_Int_Int{tag: List_Tuple_Int_Int_cons, v1: v182}
					v106 = play(v167, dir_2, food, score)
				}
				v88 = v106
			}
			v56 = v88
		}
		v34 = v56
	}
	return v34
}

func step(spot Tuple_Int_Int, dir Union_Down_Left_Right_Up) Tuple_Int_Int {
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

func placeFood(body List_Tuple_Int_Int) Tuple_Int_Int {
	v3 := width()
	v6 := hostRandom(v3)
	v10 := height()
	v13 := hostRandom(v10)
	v29 := contains(body, Tuple_Int_Int{item0: v6, item1: v13})
	var v32 int64
	var v33 int64
	if v29 {
		v40 := placeFood(body)
		v32 = v40.item0
		v33 = v40.item1
	} else {
		v32 = v6
		v33 = v13
	}
	return Tuple_Int_Int{item0: v32, item1: v33}
}

func rowText(x int64, y int64, body List_Tuple_Int_Int, food Tuple_Int_Int) string {
	v7 := width()
	var v13 string
	if x >= v7 {
		v13 = ""
	} else {
		v35 := cell(Tuple_Int_Int{item0: x, item1: y}, body, food)
		v60 := rowText(x + int64(1), y, body, food)
		v13 = v35 + v60
	}
	return v13
}

func height() int64 {
	return int64(10)
}

func contains(body List_Tuple_Int_Int, spot Tuple_Int_Int) bool {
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
			v23 = contains(rest, spot)
		}
		v5 = v23
	}
	return v5
}

func render(body List_Tuple_Int_Int, food Tuple_Int_Int, score int64) Unit {
	hostWrite_Unit("\x1b[H\x1b[2J")
	hostPrint_Unit("score: " + strconv.FormatInt(score, 10) + "   (w/a/s/d to steer, q to quit)")
	drawRows(int64(0), body, food)
	return Unit{}
}

func game() int64 {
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
	v63 := placeFood(body)
	score := play(body, v40, v63, int64(0))
	hostPrint_Unit("game over, score " + strconv.FormatInt(score, 10))
	return score
}

func crashed(head Tuple_Int_Int, body List_Tuple_Int_Int) bool {
	x := head.item0
	var v16 bool
	if x < int64(0) {
		v16 = true
	} else {
		x_2 := head.item0
		v26 := width()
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
		v57 := height()
		v47 = y_2 >= v57
	}
	var v64 bool
	if v47 {
		v64 = true
	} else {
		v64 = contains(body, head)
	}
	return v64
}

func width() int64 {
	return int64(20)
}

func drawRows(y int64, body List_Tuple_Int_Int, food Tuple_Int_Int) Unit {
	for {
		v7 := height()
		if y >= v7 {
		} else {
			v33 := rowText(int64(0), y, body, food)
			hostPrint_Unit(v33)
			y = y + int64(1)
			continue
		}
		return Unit{}
	}
}

func turn(dir Union_Down_Left_Right_Up, key string) Union_Down_Left_Right_Up {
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

func dropLast(body List_Tuple_Int_Int) List_Tuple_Int_Int {
	var v5 List_Tuple_Int_Int
	if body.tag == List_Tuple_Int_Int_nil {
		v5 = List_Tuple_Int_Int{tag: List_Tuple_Int_Int_nil, v0: Unit{}}
	} else if body.tag == List_Tuple_Int_Int_cons && (*body.v1).item1.tag == List_Tuple_Int_Int_nil {
		v5 = List_Tuple_Int_Int{tag: List_Tuple_Int_Int_nil, v0: Unit{}}
	} else if body.tag == List_Tuple_Int_Int_cons {
		v11 := *body.v1
		segment := v11.item0
		rest := v11.item1
		v22 := dropLast(rest)
		v25 := new(Tuple_Tuple_Int_Int_List_Tuple_Int_Int)
		*v25 = Tuple_Tuple_Int_Int_List_Tuple_Int_Int{item0: segment, item1: v22}
		v5 = List_Tuple_Int_Int{tag: List_Tuple_Int_Int_cons, v1: v25}
	} else {
		panic("unmatched case")
	}
	return v5
}

func cell(spot Tuple_Int_Int, body List_Tuple_Int_Int, food Tuple_Int_Int) string {
	var v5 string
	switch body.tag {
	case List_Tuple_Int_Int_cons:
		v6 := *body.v1
		head := v6.item0
		var v20 string
		if vector_equal_Tuple_Int_Int(spot, head) {
			v20 = "O"
		} else {
			v33 := contains(body, spot)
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

func entry() int64 {
	return game()
}

func printInt(x int64) {
	fmt.Print(x)
}

func hostKey(milliseconds int64) string {
	fmt.Print("")
	hostKeysOnce.Do(func() {
		hostKeys = make(chan byte, 64)
		go func() {
			defer close(hostKeys)
			one := make([]byte, 1)
			for {
				n, err := os.Stdin.Read(one)
				if n == 1 {
					hostKeys <- one[0]
				}
				if err != nil {
					return
				}
			}
		}()
	})
	restore := func() {}
	if info, err := os.Stdin.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {
		query := exec.Command("stty", "-g")
		query.Stdin = os.Stdin
		if saved, err := query.Output(); err == nil {
			raw := exec.Command("stty", "-icanon", "-echo")
			raw.Stdin = os.Stdin
			raw.Run()
			restore = func() {
				back := exec.Command("stty", strings.TrimSpace(string(saved)))
				back.Stdin = os.Stdin
				back.Run()
			}
		}
	}
	defer restore()
	select {
	case b, ok := <-hostKeys:
		if !ok {
			return ""
		}
		return string([]byte{b})
	case <-time.After(time.Duration(milliseconds) * time.Millisecond):
		return ""
	}
}

func vector_equal_Tuple_Int_Int(left Tuple_Int_Int, right Tuple_Int_Int) bool {
	return (left.item0 == right.item0) && (left.item1 == right.item1)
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

func hostWrite_Unit(value string) Unit {
	fmt.Print(value)
	return Unit{}
}

func hostPrint_Unit(value string) Unit {
	fmt.Print(value + "\n")
	return Unit{}
}

func main() {
	result0 := entry()
	fmt.Print("\x1e")
	printInt(result0)
	fmt.Println()
}
