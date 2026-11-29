package main

import (
	"fmt"
	"net"
	"strconv"
	"sync"
	"time"
)

const Conn_Conn uint32 = 0

type Conn struct {
	tag uint32
	v0 int64
}

type Callable_Value_28c65e294d struct {
	environment any
	dispose Func_to_Unit_90e61a078a
}

type Unit struct{}

const List_Char_nil uint32 = 0

const List_Char_cons uint32 = 1

type List_Char struct {
	tag uint32
	v0 Unit
	v1 *Tuple_Char_List_Char
}

type Tuple_Char_List_Char struct {
	item0 rune
	item1 List_Char
}

type Environment_int64_int64_49ca9de879 struct {
	capture0 int64
	capture1 int64
}

type Tuple_String_String struct {
	item0 string
	item1 string
}

type Lens_Conn struct {
	read *Conn
	restore Func_Conn_to_Unit_1e3839a219
	context any
}

type Environment_Lens_Conn_int64_int64_int64_d09545eb9d struct {
	capture0 Lens_Conn
	capture1 int64
	capture2 int64
	capture3 int64
}

type Environment_int64_f78d4ec1e1 struct {
	capture0 int64
}

type Func_Conn_to_Unit_1e3839a219 func(environment any, arg0 Conn) Unit

type Func_to_Unit_90e61a078a func(environment any) Unit

var hostMu sync.Mutex

var hostObjects = map[int64]any{}

var hostNext int64

func openSlots_closure(environment any) Unit {
	v0 := environment.(*Environment_int64_int64_49ca9de879).capture0
	v1 := environment.(*Environment_int64_int64_49ca9de879).capture1
	hostChanSend(v1, v0)
	return Unit{}
}

func afterMethod(chars List_Char) List_Char {
	for {
		var v5 List_Char
		if chars.tag == List_Char_nil {
			v5 = List_Char{tag: List_Char_nil, v0: Unit{}}
		} else if chars.tag == List_Char_cons && (*chars.v1).item0 == ' ' {
			v8 := *chars.v1
			v5 = v8.item1
		} else if chars.tag == List_Char_cons {
			v13 := *chars.v1
			rest_2 := v13.item1
			chars = rest_2
			continue
		} else {
			panic("unmatched case")
		}
		return v5
	}
}

func connection(listener int64) Lens_Conn {
	v6 := hostAccept(listener)
	v8 := Conn{tag: Conn_Conn, v0: v6}
	v10 := v8
	v11 := Lens_Conn{read: &v10}
	v11.restore = func(_ any, replacement Conn) Unit {
		conn := replacement
		switch conn.tag {
		case Conn_Conn:
			v14 := conn.v0
			hostClose(v14)
		}
		return Unit{}
	}
	return v11
}

func sendTo(text string, conn Lens_Conn) Unit {
	v2 := *conn.read
	switch v2.tag {
	case Conn_Conn:
		v5 := v2.v0
		hostSend(v5, text)
		v23 := Conn{tag: Conn_Conn, v0: v5}
		*conn.read = v23
	}
	return Unit{}
}

func artRow(x int64, y int64) string {
	var v11 string
	if x >= int64(64) {
		v11 = ""
	} else {
		steps := escape((laminarFloat(x)) * 0.046875 - 2.2, 1.2 - (laminarFloat(y)) * 0.1, 0.0, 0.0, int64(0))
		v74 := glyph(steps)
		v91 := artRow(x + int64(1), y)
		v11 = v74 + v91
	}
	return v11
}

func recvFrom(conn Lens_Conn) string {
	v2 := *conn.read
	var v4 string
	switch v2.tag {
	case Conn_Conn:
		v5 := v2.v0
		v15 := hostRecv(v5)
		v19 := Conn{tag: Conn_Conn, v0: v5}
		v4 = v15
		*conn.read = v19
	}
	return v4
}

func page(path string, requests int64) Tuple_String_String {
	var v5 string
	var v6 string
	switch path {
	case "/":
		v5 = "200 OK"
		v6 = "hello from laminar\x0a"
	case "/count":
		v19 := nextRequest(requests)
		v5 = "200 OK"
		v6 = "request number " + strconv.FormatInt(v19, 10) + "\x0a"
	case "/mandelbrot":
		v30 := art(int64(0))
		v5 = "200 OK"
		v6 = v30
	case "/slow":
		hostSleep(int64(1000))
		v5 = "200 OK"
		v6 = "that took a second, and nobody waited for it\x0a"
	default:
		v5 = "404 Not Found"
		v6 = "no page at " + path + "\x0a"
	}
	return Tuple_String_String{item0: v5, item1: v6}
}

func pathOf(request string) string {
	v11 := afterMethod(char_list_List_Char(request))
	return untilSpace(v11)
}

func openSlots(limit int64, slots int64) Unit {
	for {
		if (limit == int64(0)) {
		} else {
			v26 := Callable_Value_28c65e294d{environment: &Environment_int64_int64_49ca9de879{capture0: limit, capture1: slots }}
			go func() { openSlots_closure(v26.environment) }()
			limit = limit - int64(1)
			continue
		}
		return Unit{}
	}
}

func art(y int64) string {
	var v11 string
	if y >= int64(24) {
		v11 = ""
	} else {
		v22 := artRow(int64(0), y)
		v35 := art(y + int64(1))
		v11 = v22 + "\x0a" + v35
	}
	return v11
}

func handle(requests int64, conn Lens_Conn) Unit {
	v6 := recvFrom(Lens_Conn{read: conn.read})
	v9 := pathOf(v6)
	v16 := page(v9, requests)
	status := v16.item0
	body := v16.item1
	sendTo("HTTP/1.1 " + status + "\x0d\x0aContent-Type: text/plain\x0d\x0aConnection: close\x0d\x0a\x0d\x0a" + body, Lens_Conn{read: conn.read})
	v34 := *conn.read
	if conn.restore != nil {
		conn.restore(conn.context, v34)
	} else {
	}
	return Unit{}
}

func glyph(steps int64) string {
	var v11 string
	if steps >= int64(30) {
		v11 = "#"
	} else {
		var v25 string
		if steps >= int64(12) {
			v25 = "+"
		} else {
			var v39 string
			if steps >= int64(5) {
				v39 = "."
			} else {
				v39 = " "
			}
			v25 = v39
		}
		v11 = v25
	}
	return v11
}

func escape(cr float64, ci float64, zr float64, zi float64, n int64) int64 {
	for {
		var v11 bool
		if n >= int64(40) {
			v11 = true
		} else {
			v11 = zr * zr + zi * zi > 4.0
		}
		var v50 int64
		if v11 {
			v50 = n
		} else {
			zr, zi, n = zr * zr - zi * zi + cr, 2.0 * zr * zi + ci, n + int64(1)
			continue
		}
		return v50
	}
}

func serve(listener int64, requests int64, slots int64) Unit {
	for {
		slot := hostChanRecv[int64](slots)
		v14 := connection(listener)
		v36 := *v14.read
		v37 := Lens_Conn{read: &v36}
		v37.restore = func(_ any, replacement Conn) Unit {
			v38 := replacement
			if v14.restore != nil {
				v14.restore(v14.context, v38)
			} else {
				*v14.read = replacement
			}
			return Unit{}
		}
		v35 := Callable_Value_28c65e294d{environment: &Environment_Lens_Conn_int64_int64_int64_d09545eb9d{capture0: v37, capture1: slot, capture2: slots, capture3: requests }}
		go func() { serve_closure(v35.environment) }()
		continue
		return Unit{}
	}
}

func serve_closure(environment any) Unit {
	v0 := environment.(*Environment_Lens_Conn_int64_int64_int64_d09545eb9d).capture0
	v1 := environment.(*Environment_Lens_Conn_int64_int64_int64_d09545eb9d).capture1
	v2 := environment.(*Environment_Lens_Conn_int64_int64_int64_d09545eb9d).capture2
	v3 := environment.(*Environment_Lens_Conn_int64_int64_int64_d09545eb9d).capture3
	v15 := *v0.read
	v16 := Lens_Conn{read: &v15}
	v16.restore = func(_ any, replacement Conn) Unit {
		v17 := replacement
		if v0.restore != nil {
			v0.restore(v0.context, v17)
		} else {
			*v0.read = replacement
		}
		return Unit{}
	}
	handle(v3, v16)
	hostChanSend(v2, v1)
	return Unit{}
}

func closure(environment any) Unit {
	v0 := environment.(*Environment_int64_f78d4ec1e1).capture0
	counter(v0, int64(0))
	return Unit{}
}

func nextRequest(requests int64) int64 {
	reply := hostChanNew()
	hostChanSend(requests, reply)
	return hostChanRecv[int64](reply)
}

func counter(requests int64, count int64) Unit {
	for {
		reply := hostChanRecv[int64](requests)
		hostChanSend(reply, count + int64(1))
		count = count + int64(1)
		continue
		return Unit{}
	}
}

func untilSpace(chars List_Char) string {
	var v5 string
	if chars.tag == List_Char_nil {
		v5 = ""
	} else if chars.tag == List_Char_cons && (*chars.v1).item0 == ' ' {
		v5 = ""
	} else if chars.tag == List_Char_cons && (*chars.v1).item0 == rune(0xD) {
		v5 = ""
	} else if chars.tag == List_Char_cons && (*chars.v1).item0 == rune(0xA) {
		v5 = ""
	} else if chars.tag == List_Char_cons {
		v18 := *chars.v1
		c := v18.item0
		rest := v18.item1
		v29 := untilSpace(rest)
		v5 = string(c) + v29
	} else {
		panic("unmatched case")
	}
	return v5
}

func entry() Unit {
	listener := hostListen(int64(8080))
	requests := hostChanNew()
	slots := hostChanNew()
	hostPrint_Unit("listening on http://localhost:8080, with at most 8 connections open")
	v27 := Callable_Value_28c65e294d{environment: &Environment_int64_f78d4ec1e1{capture0: requests }}
	go func() { closure(v27.environment) }()
	openSlots(int64(8), slots)
	serve(listener, requests, slots)
	return Unit{}
}

func hostRegister(object any) int64 {
	hostMu.Lock()
	defer hostMu.Unlock()
	hostNext++
	hostObjects[hostNext] = object
	return hostNext
}

func hostLookup(handle int64) any {
	hostMu.Lock()
	defer hostMu.Unlock()
	return hostObjects[handle]
}

func hostChanSend(handle int64, value any) Unit {
	channel, ok := hostLookup(handle).(chan any)
	if !ok {
		panic("not a channel handle")
	}
	channel <- value
	return Unit{}
}

func hostAccept(handle int64) int64 {
	listener, ok := hostLookup(handle).(net.Listener)
	if !ok {
		panic("not a listener handle")
	}
	connection, err := listener.Accept()
	if err != nil {
		panic(err)
	}
	return hostRegister(connection)
}

func hostClose(handle int64) Unit {
	hostMu.Lock()
	object := hostObjects[handle]
	delete(hostObjects, handle)
	hostMu.Unlock()
	switch object := object.(type) {
		case net.Conn:
			object.Close()
		case net.Listener:
			object.Close()
	}
	return Unit{}
}

func hostSend(handle int64, text string) Unit {
	connection, ok := hostLookup(handle).(net.Conn)
	if ok {
		connection.Write([]byte(text))
	}
	return Unit{}
}

func laminarFloat(x int64) float64 {
	return float64(x)
}

func hostRecv(handle int64) string {
	connection, ok := hostLookup(handle).(net.Conn)
	if !ok {
		return ""
	}
	buffer := make([]byte, 8192)
	n, _ := connection.Read(buffer)
	return string(buffer[:n])
}

func hostSleep(milliseconds int64) Unit {
	time.Sleep(time.Duration(milliseconds) * time.Millisecond)
	return Unit{}
}

func char_list_List_Char(value string) List_Char {
	points := []rune(value)
	out := List_Char{tag: List_Char_nil}
	for n := len(points) - 1; n >= 0; n-- {
		cell := new(Tuple_Char_List_Char)
		*cell = Tuple_Char_List_Char{item0: points[n], item1: out}
		out = List_Char{tag: List_Char_cons, v1: cell}
	}
	return out
}

func hostChanRecv[T any](handle int64) T {
	channel, ok := hostLookup(handle).(chan any)
	if !ok {
		panic("not a channel handle")
	}
	return (<-channel).(T)
}

func hostChanNew() int64 {
	return hostRegister(make(chan any))
}

func hostListen(port int64) int64 {
	if port < 0 || port >= 65536 {
		panic("listen needs a port from 0 to 65535")
	}
	listener, err := net.Listen("tcp", ":"+strconv.Itoa(int(port)))
	if err != nil {
		panic(err)
	}
	return hostRegister(listener)
}

func hostPrint_Unit(value string) Unit {
	fmt.Print(value + "\n")
	return Unit{}
}

func main() {
	entry()
	fmt.Print("\x1e")
	fmt.Print("null")
	fmt.Println()
}
