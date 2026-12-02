package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"strconv"
)

type Unit struct{}

type Tuple_String_String_String struct {
	item0 string
	item1 string
	item2 string
}

const Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero uint32 = 0

const Union_DivisionByZero_IoError_Tuple_String_String_String_IoError uint32 = 1

type Union_DivisionByZero_IoError_Tuple_String_String_String struct {
	tag uint32
	v0 Unit
	v1 Tuple_String_String_String
}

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

type Scattered_Lens_int64_Lens_int64_Lens_int64 struct {
	item0 Lens_int64
	item1 Lens_int64
	item2 Lens_int64
	restore Func_Tuple_Int_Int_Int_to_Unit_c32e1819a7
	context any
}

const Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1_Completed uint32 = 0

const Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1_Failed uint32 = 1

type Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1 struct {
	tag uint32
	v0 Tuple_Tuple_Int_Int_Int_Int
	v1 Union_DivisionByZero_IoError_Tuple_String_String_String
}

const Union_DivisionByZero_DivisionByZero uint32 = 0

type Union_DivisionByZero struct {
	tag uint32
	v0 Unit
}

const Union_Higher_Lower_Higher uint32 = 0

const Union_Higher_Lower_Lower uint32 = 1

type Union_Higher_Lower struct {
	tag uint32
	v0 Unit
	v1 Unit
}

const Union_IoError_Tuple_String_String_String_IoError uint32 = 0

type Union_IoError_Tuple_String_String_String struct {
	tag uint32
	v0 Tuple_String_String_String
}

type Func_int64_to_Unit_3a1e92479c func(environment any, arg0 int64) Unit

type Func_Tuple_Int_Int_Int_to_Unit_c32e1819a7 func(environment any, arg0 Tuple_Int_Int_Int) Unit

var checkedStdin *bufio.Reader

type Backing_int64_int64_int64_ea6e6323cb struct {
	read0 int64
	read1 int64
	read2 int64
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_handleResponse(response string, state Scattered_Lens_int64_Lens_int64_Lens_int64) (bool, Union_DivisionByZero_IoError_Tuple_String_String_String, bool) {
	var v5 bool
	switch response {
	case "higher":
		v8 := Union_Higher_Lower{tag: Union_Higher_Lower_Higher, v0: Unit{}}
		raised0_value, raised0_error, raised0_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_nextGuess(v8, state)
		_, _ = raised0_value, raised0_error
		if raised0_failed {
			return false, convertError0(raised0_error), true
		}
		next := raised0_value
		last := *state.item2.read
		v5 = false
		*state.item0.read, *state.item1.read, *state.item2.read = last, *state.item1.read, next
	case "lower":
		v25 := Union_Higher_Lower{tag: Union_Higher_Lower_Lower, v1: Unit{}}
		raised1_value, raised1_error, raised1_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_nextGuess(v25, state)
		_, _ = raised1_value, raised1_error
		if raised1_failed {
			return false, convertError0(raised1_error), true
		}
		next_2 := raised1_value
		last_2 := *state.item2.read
		v5 = false
		*state.item0.read, *state.item1.read, *state.item2.read = *state.item0.read, last_2, next_2
	case "match":
		v5 = true
	default:
		raised2_value, raised2_error, raised2_failed := native1(nil, "I'm sorry, I didn't understand that. Please say 'higher', 'lower', or 'match'")
		_, _ = raised2_value, raised2_error
		if raised2_failed {
			return false, convertError1(raised2_error), true
		}
		v5 = false
	}
	return v5, Union_DivisionByZero_IoError_Tuple_String_String_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_step(steps int64, min_max_lastGuess Scattered_Lens_int64_Lens_int64_Lens_int64) (int64, Union_DivisionByZero_IoError_Tuple_String_String_String, bool) {
	for {
		lastGuess := *min_max_lastGuess.item2.read
		raised3_value, raised3_error, raised3_failed := native2(nil, "My guess is " + strconv.FormatInt(lastGuess, 10) + " (higher/lower/match): ")
		_, _ = raised3_value, raised3_error
		if raised3_failed {
			return int64(0), convertError1(raised3_error), true
		}
		input := raised3_value
		raised4_value, raised4_error, raised4_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_handleResponse(input, min_max_lastGuess)
		_, _ = raised4_value, raised4_error
		if raised4_failed {
			return int64(0), raised4_error, true
		}
		next := raised4_value
		var v28 int64
		if next {
			v28 = steps
		} else {
			steps = steps + int64(1)
			continue
		}
		return v28, Union_DivisionByZero_IoError_Tuple_String_String_String{}, false
	}
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_game() (Tuple_Tuple_Int_Int_Int_Int, Union_DivisionByZero_IoError_Tuple_String_String_String, bool) {
	var back0 Backing_int64_int64_int64_ea6e6323cb
	back0.read1 = int64(100)
	back0.read2 = int64(50)
	raised6_value, raised6_error, raised6_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_step(int64(0), Scattered_Lens_int64_Lens_int64_Lens_int64{item0: Lens_int64{read: &back0.read0}, item1: Lens_int64{read: &back0.read1}, item2: Lens_int64{read: &back0.read2}})
	_, _ = raised6_value, raised6_error
	if raised6_failed {
		return Tuple_Tuple_Int_Int_Int_Int{}, raised6_error, true
	}
	steps := raised6_value
	v15 := back0.read0
	v16 := back0.read1
	v17 := back0.read2
	return Tuple_Tuple_Int_Int_Int_Int{item0: Tuple_Int_Int_Int{item0: v15, item1: v16, item2: v17}, item1: steps}, Union_DivisionByZero_IoError_Tuple_String_String_String{}, false
}

func _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_nextGuess(direction Union_Higher_Lower, min_max_lastGuess Scattered_Lens_int64_Lens_int64_Lens_int64) (int64, Union_DivisionByZero, bool) {
	var v5 int64
	switch direction.tag {
	case Union_Higher_Lower_Higher:
		max := *min_max_lastGuess.item1.read
		lastGuess := *min_max_lastGuess.item2.read
		raised7_value, raised7_error, raised7_failed := native0(nil, max + lastGuess + int64(1), int64(2))
		_, _ = raised7_value, raised7_error
		if raised7_failed {
			return int64(0), raised7_error, true
		}
		v5 = raised7_value
	case Union_Higher_Lower_Lower:
		lastGuess_2 := *min_max_lastGuess.item2.read
		min := *min_max_lastGuess.item0.read
		raised8_value, raised8_error, raised8_failed := native0(nil, lastGuess_2 + min + int64(1), int64(2))
		_, _ = raised8_value, raised8_error
		if raised8_failed {
			return int64(0), raised8_error, true
		}
		v5 = raised8_value
	}
	return v5, Union_DivisionByZero{}, false
}

func entry() Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1 {
	v1 := Union_DivisionByZero_IoError_Tuple_String_String_String{}
	v2 := false
	_ = v1
	var v16 Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1
	caught9: for {
		raised10_value, raised10_error, raised10_failed := _u40__u25_2FUsers_u25_2Fjared_u25_2Fclone_u25_2Fexploration_u25_2Flaminar_u25_2Fts_u25_2Fexamples_u25_2Fguess_u2d_my_u2d_number_u25_2Elm_u40_game()
		_, _ = raised10_value, raised10_error
		if raised10_failed {
			v1 = raised10_error
			v2 = true
			break caught9
		}
		v5 := raised10_value
		v16 = Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1{tag: Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1_Completed, v0: v5}
		break caught9
	}
	if v2 {
		var v10 Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1
		error := v1
		v10 = Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1{tag: Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1_Failed, v1: error}
		v16 = v10
	}
	return v16
}

func printInt(x int64) {
	fmt.Print(x)
}

func laminarDiv(a int64, b int64) int64 {
	return a / b
}

func native0(environment any, arg0 int64, arg1 int64) (int64, Union_DivisionByZero, bool) {
	if arg1 == 0 {
		return int64(0), Union_DivisionByZero{tag: Union_DivisionByZero_DivisionByZero, v0: Unit{}}, true
	}
	return laminarDiv(arg0, arg1), Union_DivisionByZero{}, false
}

func native1(environment any, arg0 string) (Unit, Union_IoError_Tuple_String_String_String, bool) {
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

func native2(environment any, arg0 string) (string, Union_IoError_Tuple_String_String_String, bool) {
	outputText := arg0
	written, err := io.WriteString(os.Stdout, outputText)
	if err == nil && written != len(outputText) {
		err = io.ErrShortWrite
	}
	if err != nil {
		return "", Union_IoError_Tuple_String_String_String{tag: Union_IoError_Tuple_String_String_String_IoError, v0: Tuple_String_String_String{item0: err.Error(), item1: "getInput", item2: "stdout"}}, true
	}
	if checkedStdin == nil {
		checkedStdin = bufio.NewReader(os.Stdin)
	}
	line, err := checkedStdin.ReadString('\n')
	if err != nil && err != io.EOF {
		return "", Union_IoError_Tuple_String_String_String{tag: Union_IoError_Tuple_String_String_String_IoError, v0: Tuple_String_String_String{item0: err.Error(), item1: "getInput", item2: "stdin"}}, true
	}
	if len(line) > 0 && line[len(line)-1] == '\n' {
		line = line[:len(line)-1]
	}
	return line, Union_IoError_Tuple_String_String_String{}, false
}

func convertError0(from Union_DivisionByZero) Union_DivisionByZero_IoError_Tuple_String_String_String {
	if from.tag == Union_DivisionByZero_DivisionByZero {
		return Union_DivisionByZero_IoError_Tuple_String_String_String{tag: Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero, v0: from.v0}
	}
	panic("unmatched case")
}

func convertError1(from Union_IoError_Tuple_String_String_String) Union_DivisionByZero_IoError_Tuple_String_String_String {
	if from.tag == Union_IoError_Tuple_String_String_String_IoError {
		return Union_DivisionByZero_IoError_Tuple_String_String_String{tag: Union_DivisionByZero_IoError_Tuple_String_String_String_IoError, v1: from.v0}
	}
	panic("unmatched case")
}

func print_Union_DivisionByZero_IoError_Tuple_String_String_String(value Union_DivisionByZero_IoError_Tuple_String_String_String) {
	if value.tag == Union_DivisionByZero_IoError_Tuple_String_String_String_DivisionByZero {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"DivisionByZero\",\"items\":[")
		fmt.Print("]}")
	} else if value.tag == Union_DivisionByZero_IoError_Tuple_String_String_String_IoError {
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

func print_Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1(value Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1) {
	if value.tag == Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1_Completed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Completed\",\"items\":[")
		fmt.Print("[")
		fmt.Print("[")
		printInt(value.v0.item0.item0)
		fmt.Print(",")
		printInt(value.v0.item0.item1)
		fmt.Print(",")
		printInt(value.v0.item0.item2)
		fmt.Print("]")
		fmt.Print(",")
		printInt(value.v0.item1)
		fmt.Print("]")
		fmt.Print("]}")
	} else if value.tag == Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1_Failed {
		fmt.Print("{\"kind\":\"variant\",\"name\":\"Failed\",\"items\":[")
		print_Union_DivisionByZero_IoError_Tuple_String_String_String(value.v1)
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
	print_Union_Completed_Failed_Tuple_Tuple_Int_Int_Int_Int_Union_DivisionByZer_b95578b6e1(result0)
	fmt.Println()
}
