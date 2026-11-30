package main

import (
	"bufio"
	"fmt"
	"os"
	"strconv"
)

type Tuple_Int_Int_Int struct {
	item0 int64
	item1 int64
	item2 int64
}

type Tuple_Tuple_Int_Int_Int_Int struct {
	item0 Tuple_Int_Int_Int
	item1 int64
}

type Lens_int64 struct {
	read *int64
	restore Func_int64_to_Unit_3a1e92479c
	context any
}

type Unit struct{}

type Scattered_Lens_int64_Lens_int64_Lens_int64 struct {
	item0 Lens_int64
	item1 Lens_int64
	item2 Lens_int64
	restore Func_Tuple_Int_Int_Int_to_Unit_c32e1819a7
	context any
}

const Union_Higher_Lower_Higher uint32 = 0

const Union_Higher_Lower_Lower uint32 = 1

type Union_Higher_Lower struct {
	tag uint32
	v0 Unit
	v1 Unit
}

type Func_int64_to_Unit_3a1e92479c func(environment any, arg0 int64) Unit

type Func_Tuple_Int_Int_Int_to_Unit_c32e1819a7 func(environment any, arg0 Tuple_Int_Int_Int) Unit

type Backing_int64_int64_int64_ea6e6323cb struct {
	read0 int64
	read1 int64
	read2 int64
}

var stdin *bufio.Reader

func nextGuess(direction Union_Higher_Lower, min_max_lastGuess Scattered_Lens_int64_Lens_int64_Lens_int64) int64 {
	var v5 int64
	switch direction.tag {
	case Union_Higher_Lower_Higher:
		max := *min_max_lastGuess.item1.read
		lastGuess := *min_max_lastGuess.item2.read
		v5 = laminarDiv(max + lastGuess + int64(1), int64(2))
	case Union_Higher_Lower_Lower:
		lastGuess_2 := *min_max_lastGuess.item2.read
		min := *min_max_lastGuess.item0.read
		v5 = laminarDiv(lastGuess_2 + min + int64(1), int64(2))
	}
	return v5
}

func game() Tuple_Tuple_Int_Int_Int_Int {
	var back0 Backing_int64_int64_int64_ea6e6323cb
	back0.read1 = int64(100)
	back0.read2 = int64(50)
	steps := step(int64(0), Scattered_Lens_int64_Lens_int64_Lens_int64{item0: Lens_int64{read: &back0.read0}, item1: Lens_int64{read: &back0.read1}, item2: Lens_int64{read: &back0.read2}})
	return Tuple_Tuple_Int_Int_Int_Int{item0: Tuple_Int_Int_Int{item0: back0.read0, item1: back0.read1, item2: back0.read2}, item1: steps}
}

func handleResponse(response string, state Scattered_Lens_int64_Lens_int64_Lens_int64) bool {
	var v5 bool
	switch response {
	case "higher":
		v8 := Union_Higher_Lower{tag: Union_Higher_Lower_Higher, v0: Unit{}}
		next := nextGuess(v8, state)
		last := *state.item2.read
		v5 = false
		*state.item0.read, *state.item1.read, *state.item2.read = last, *state.item1.read, next
	case "lower":
		v25 := Union_Higher_Lower{tag: Union_Higher_Lower_Lower, v1: Unit{}}
		next_2 := nextGuess(v25, state)
		last_2 := *state.item2.read
		v5 = false
		*state.item0.read, *state.item1.read, *state.item2.read = *state.item0.read, last_2, next_2
	case "match":
		v5 = true
	default:
		hostPrint_Unit("I'm sorry, I didn't understand that. Please say 'higher', 'lower', or 'match'")
		v5 = false
	}
	return v5
}

func step(steps int64, min_max_lastGuess Scattered_Lens_int64_Lens_int64_Lens_int64) int64 {
	for {
		lastGuess := *min_max_lastGuess.item2.read
		input := hostInput("My guess is " + strconv.FormatInt(lastGuess, 10) + " (higher/lower/match): ")
		next := handleResponse(input, min_max_lastGuess)
		var v28 int64
		if next {
			v28 = steps
		} else {
			steps = steps + int64(1)
			continue
		}
		return v28
	}
}

func entry() Tuple_Tuple_Int_Int_Int_Int {
	return game()
}

func printInt(x int64) {
	fmt.Print(x)
}

func laminarDiv(a int64, b int64) int64 {
	return a / b
}

func hostPrint_Unit(value string) Unit {
	fmt.Print(value + "\n")
	return Unit{}
}

func hostInput(prompt string) string {
	fmt.Print(prompt)
	if stdin == nil {
		stdin = bufio.NewReader(os.Stdin)
	}
	line, _ := stdin.ReadString('\n')
	if len(line) > 0 && line[len(line)-1] == '\n' {
		line = line[:len(line)-1]
	}
	return line
}

func main() {
	result0 := entry()
	fmt.Print("\x1e")
	fmt.Print("[")
	fmt.Print("[")
	printInt(result0.item0.item0)
	fmt.Print(",")
	printInt(result0.item0.item1)
	fmt.Print(",")
	printInt(result0.item0.item2)
	fmt.Print("]")
	fmt.Print(",")
	printInt(result0.item1)
	fmt.Print("]")
	fmt.Println()
}
