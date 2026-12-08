// Spike host (Go): see host/c/main.c.
package main

import (
	"fmt"
	"os"
	"strings"

	"spike/laminar_generated/bindings"
)

type dberr = bindings.LmE_62b2775265ee14710f06b09fa2ce4574b1396cb43aae6a14ab00ec08f400dcc3

const (
	errBusy       = 1
	errConstraint = 2
	errIo         = 3
	errMisuse     = 4
	errSyntax     = 5
	tagBase       = uint64(1) << 63
)

type db struct {
	gen           uint32
	rollbackFails bool
	log           strings.Builder
}
type stmt struct {
	gen     uint32
	db      uint32
	stepped bool
}

type Host struct {
	dbs       map[uint32]*db
	stmts     map[uint32]*stmt
	dbGen     map[uint32]uint32
	stmtGen   map[uint32]uint32
	finalized int64
}

func mk(idx, gen uint32) uint64 { return tagBase | uint64(gen)<<32 | uint64(idx) }
func split(h uint64) (uint32, uint32, bool) {
	if h&tagBase == 0 {
		return 0, 0, false
	}
	return uint32(h), uint32((h &^ tagBase) >> 32), true
}

func (h *Host) dbOf(handle uint64) (uint32, *db) {
	idx, gen, ok := split(handle)
	if !ok {
		return 0, nil
	}
	d := h.dbs[idx]
	if d == nil || d.gen != gen {
		return 0, nil
	}
	return idx, d
}
func (h *Host) stmtOf(handle uint64) *stmt {
	idx, gen, ok := split(handle)
	if !ok {
		return nil
	}
	s := h.stmts[idx]
	if s == nil || s.gen != gen {
		return nil
	}
	return s
}

func fatal(message string) *bindings.Fatal {
	return &bindings.Fatal{Code: "invalid-value", Message: message}
}
func misuse(m string) dberr { return dberr{Case: errMisuse, C4V0: m} }

func (h *Host) Line(text string) bindings.LmLineOutcome {
	fmt.Println(text)
	return bindings.LmLineOutcome{Status: bindings.StatusOk}
}

var nextDb uint32

func (h *Host) Open(name string) bindings.LmOpenOutcome {
	if name == "bad" {
		return bindings.LmOpenOutcome{Status: bindings.StatusDeclaredError, Error: dberr{Case: errIo, C3V0: "cannot open: " + name}}
	}
	nextDb++
	idx := nextDb % 8
	gen := h.dbGen[idx] + 0xABCD
	h.dbGen[idx] = gen
	h.dbs[idx] = &db{gen: gen}
	return bindings.LmOpenOutcome{Status: bindings.StatusOk, Value: mk(idx, gen)}
}

func (h *Host) killDb(idx uint32) int64 {
	var n int64
	for k, s := range h.stmts {
		if s.db == idx {
			delete(h.stmts, k)
			h.finalized++
			n++
		}
	}
	delete(h.dbs, idx)
	return n
}

func (h *Host) live(idx uint32) int64 {
	var n int64
	for _, s := range h.stmts {
		if s.db == idx {
			n++
		}
	}
	return n
}

func (h *Host) Close(handle uint64) bindings.LmCloseOutcome {
	idx, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmCloseOutcome{Status: bindings.StatusDeclaredError, Error: misuse("stale database handle")}
	}
	if n := h.live(idx); n > 0 {
		return bindings.LmCloseOutcome{Status: bindings.StatusDeclaredError, Error: misuse(fmt.Sprintf("statements outstanding: %d", n))}
	}
	h.killDb(idx)
	return bindings.LmCloseOutcome{Status: bindings.StatusOk}
}

func (h *Host) CloseForce(handle uint64) bindings.LmCloseForceOutcome {
	idx, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmCloseForceOutcome{Status: bindings.StatusFatal, Failure: fatal("closeForce: stale database handle")}
	}
	return bindings.LmCloseForceOutcome{Status: bindings.StatusOk, Value: h.killDb(idx)}
}

func (h *Host) Exec(handle uint64, sql string) bindings.LmExecOutcome {
	idx, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmExecOutcome{Status: bindings.StatusDeclaredError, Error: misuse("stale database handle")}
	}
	d.log.WriteString(sql + "\n")
	failed := func(e dberr) bindings.LmExecOutcome {
		return bindings.LmExecOutcome{Status: bindings.StatusDeclaredError, Error: e}
	}
	switch {
	case sql == "FATAL":
		return bindings.LmExecOutcome{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "host exploded"}}
	case sql == "PIN-STMT":
		// A host-side statement the program never prepared (models a statement cache).
		nextStmt++
		sidx := nextStmt % 32
		gen := h.stmtGen[sidx] + 0x1357
		h.stmtGen[sidx] = gen
		h.stmts[sidx] = &stmt{gen: gen, db: idx}
	case sql == "SET-ROLLBACK-FAIL":
		d.rollbackFails = true
	case sql == "ROLLBACK" && d.rollbackFails:
		return failed(dberr{Case: errIo, C3V0: "rollback failed"})
	case strings.Contains(sql, "FAIL"):
		return failed(dberr{Case: errConstraint, C2V0: "CHECK constraint failed: " + sql})
	case strings.Contains(sql, "SYNTAX"):
		return failed(dberr{Case: errSyntax, C5V0: "near \"" + sql + "\""})
	case strings.Contains(sql, "BUSY"):
		return failed(dberr{Case: errBusy})
	}
	return bindings.LmExecOutcome{Status: bindings.StatusOk}
}

func (h *Host) Log(handle uint64) bindings.LmLogOutcome {
	_, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmLogOutcome{Status: bindings.StatusFatal, Failure: fatal("log: stale database handle")}
	}
	return bindings.LmLogOutcome{Status: bindings.StatusOk, Value: d.log.String()}
}

func (h *Host) Live(handle uint64) bindings.LmLiveOutcome {
	idx, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmLiveOutcome{Status: bindings.StatusFatal, Failure: fatal("liveStatements: stale database handle")}
	}
	return bindings.LmLiveOutcome{Status: bindings.StatusOk, Value: h.live(idx)}
}

func (h *Host) EchoInt(_ uint64, v int64) bindings.LmEchoIntOutcome {
	return bindings.LmEchoIntOutcome{Status: bindings.StatusOk, Value: v}
}
func (h *Host) EchoU64(_ uint64, v uint64) bindings.LmEchoU64Outcome {
	return bindings.LmEchoU64Outcome{Status: bindings.StatusOk, Value: v}
}
func (h *Host) MaxInt(_ uint64) bindings.LmMaxIntOutcome {
	return bindings.LmMaxIntOutcome{Status: bindings.StatusOk, Value: 9223372036854775807}
}
func (h *Host) MinInt(_ uint64) bindings.LmMinIntOutcome {
	return bindings.LmMinIntOutcome{Status: bindings.StatusOk, Value: -9223372036854775808}
}
func (h *Host) EchoText(_ uint64, v string) bindings.LmEchoTextOutcome {
	return bindings.LmEchoTextOutcome{Status: bindings.StatusOk, Value: v}
}

var nextStmt uint32

func (h *Host) Prepare(handle uint64, sql string) bindings.LmPrepareOutcome {
	idx, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmPrepareOutcome{Status: bindings.StatusDeclaredError, Error: misuse("stale database handle")}
	}
	if strings.Contains(sql, "SYNTAX") {
		return bindings.LmPrepareOutcome{Status: bindings.StatusDeclaredError, Error: dberr{Case: errSyntax, C5V0: "near \"" + sql + "\""}}
	}
	nextStmt++
	sidx := nextStmt % 32
	gen := h.stmtGen[sidx] + 0x1357
	h.stmtGen[sidx] = gen
	h.stmts[sidx] = &stmt{gen: gen, db: idx}
	return bindings.LmPrepareOutcome{Status: bindings.StatusOk, Value: mk(sidx, gen)}
}

func (h *Host) SqlText(handle uint64) bindings.LmSqlTextOutcome {
	if h.stmtOf(handle) == nil {
		return bindings.LmSqlTextOutcome{Status: bindings.StatusFatal, Failure: fatal("sqlText: stale statement handle")}
	}
	return bindings.LmSqlTextOutcome{Status: bindings.StatusOk, Value: "stmt"}
}

func (h *Host) BindInt(handle uint64, i, v int64) bindings.LmBindIntOutcome {
	if h.stmtOf(handle) == nil {
		return bindings.LmBindIntOutcome{Status: bindings.StatusDeclaredError, Error: misuse("stale statement handle")}
	}
	if i < 1 {
		return bindings.LmBindIntOutcome{Status: bindings.StatusDeclaredError, Error: misuse("bind index out of range")}
	}
	return bindings.LmBindIntOutcome{Status: bindings.StatusOk}
}

func (h *Host) Step(handle uint64) bindings.LmStepOutcome {
	s := h.stmtOf(handle)
	if s == nil {
		return bindings.LmStepOutcome{Status: bindings.StatusDeclaredError, Error: misuse("stale statement handle")}
	}
	first := !s.stepped
	s.stepped = true
	return bindings.LmStepOutcome{Status: bindings.StatusOk, Value: first}
}

func (h *Host) Finalize(handle uint64) bindings.LmFinalizeOutcome {
	idx, gen, ok := split(handle)
	if !ok || h.stmts[idx] == nil || h.stmts[idx].gen != gen {
		return bindings.LmFinalizeOutcome{Status: bindings.StatusFatal, Failure: fatal("finalize: stale statement handle")}
	}
	delete(h.stmts, idx)
	h.finalized++
	return bindings.LmFinalizeOutcome{Status: bindings.StatusOk}
}

func run() int {
	host := &Host{dbs: map[uint32]*db{}, stmts: map[uint32]*stmt{}, dbGen: map[uint32]uint32{}, stmtGen: map[uint32]uint32{}}
	instance, f := bindings.New(host)
	if f != nil {
		return 70
	}
	out := instance.Run()
	destroyed := instance.Destroy()
	if out.Status != bindings.StatusOk {
		code, msg := "?", "?"
		if out.Failure != nil {
			code, msg = out.Failure.Code, out.Failure.Message
		}
		fmt.Fprintf(os.Stderr, "fatal: %s: %s\n", code, msg)
		fmt.Fprintf(os.Stderr, "leaks: db=%d stmt=%d\n", len(host.dbs), len(host.stmts))
		return 70
	}
	fmt.Fprintf(os.Stderr, "leaks: db=%d stmt=%d\n", len(host.dbs), len(host.stmts))
	if destroyed != nil {
		return 70
	}
	if (len(host.dbs) > 0 || len(host.stmts) > 0) && out.Value == 0 {
		return 71
	}
	return int(out.Value)
}

func parallel(n int) int {
	done := make(chan string, n)
	for i := 0; i < n; i++ {
		go func() {
			host := &Host{dbs: map[uint32]*db{}, stmts: map[uint32]*stmt{}, dbGen: map[uint32]uint32{}, stmtGen: map[uint32]uint32{}}
			instance, f := bindings.New(host)
			if f != nil {
				done <- "new failed"
				return
			}
			out := instance.Run()
			second := instance.Run()
			instance.Destroy()
			done <- fmt.Sprintf("status=%d value=%d second=%d dbs=%d", out.Status, out.Value, second.Status, len(host.dbs))
		}()
	}
	bad := 0
	for i := 0; i < n; i++ {
		line := <-done
		if line != "status=0 value=0 second=3 dbs=0" {
			bad++
		}
		fmt.Fprintln(os.Stderr, line)
	}
	return bad
}

func main() {
	if os.Getenv("SPIKE_PAR") != "" {
		os.Exit(parallel(8))
	}
	os.Exit(run())
}
