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

func (h *Host) ConsoleLine(text string) bindings.LmConsoleLineOutcome {
	fmt.Println(text)
	return bindings.LmConsoleLineOutcome{Status: bindings.StatusOk}
}

var nextDb uint32

func (h *Host) DbOpen(name string) bindings.LmDbOpenOutcome {
	if name == "bad" {
		return bindings.LmDbOpenOutcome{Status: bindings.StatusDeclaredError, Error: dberr{Case: errIo, C3V0: "cannot open: " + name}}
	}
	nextDb++
	idx := nextDb % 8
	gen := h.dbGen[idx] + 0xABCD
	h.dbGen[idx] = gen
	h.dbs[idx] = &db{gen: gen}
	return bindings.LmDbOpenOutcome{Status: bindings.StatusOk, Value: mk(idx, gen)}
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

func (h *Host) DbClose(handle uint64) bindings.LmDbCloseOutcome {
	idx, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmDbCloseOutcome{Status: bindings.StatusDeclaredError, Error: misuse("stale database handle")}
	}
	if n := h.live(idx); n > 0 {
		return bindings.LmDbCloseOutcome{Status: bindings.StatusDeclaredError, Error: misuse(fmt.Sprintf("statements outstanding: %d", n))}
	}
	h.killDb(idx)
	return bindings.LmDbCloseOutcome{Status: bindings.StatusOk}
}

func (h *Host) DbCloseForce(handle uint64) bindings.LmDbCloseForceOutcome {
	idx, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmDbCloseForceOutcome{Status: bindings.StatusFatal, Failure: fatal("closeForce: stale database handle")}
	}
	return bindings.LmDbCloseForceOutcome{Status: bindings.StatusOk, Value: h.killDb(idx)}
}

func (h *Host) DbExec(handle uint64, sql string) bindings.LmDbExecOutcome {
	idx, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmDbExecOutcome{Status: bindings.StatusDeclaredError, Error: misuse("stale database handle")}
	}
	d.log.WriteString(sql + "\n")
	failed := func(e dberr) bindings.LmDbExecOutcome {
		return bindings.LmDbExecOutcome{Status: bindings.StatusDeclaredError, Error: e}
	}
	switch {
	case sql == "FATAL":
		return bindings.LmDbExecOutcome{Status: bindings.StatusFatal, Failure: &bindings.Fatal{Code: "host-fault", Message: "host exploded"}}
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
	return bindings.LmDbExecOutcome{Status: bindings.StatusOk}
}

func (h *Host) DbLog(handle uint64) bindings.LmDbLogOutcome {
	_, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmDbLogOutcome{Status: bindings.StatusFatal, Failure: fatal("log: stale database handle")}
	}
	return bindings.LmDbLogOutcome{Status: bindings.StatusOk, Value: d.log.String()}
}

func (h *Host) DbLiveStatements(handle uint64) bindings.LmDbLiveStatementsOutcome {
	idx, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmDbLiveStatementsOutcome{Status: bindings.StatusFatal, Failure: fatal("liveStatements: stale database handle")}
	}
	return bindings.LmDbLiveStatementsOutcome{Status: bindings.StatusOk, Value: h.live(idx)}
}

func (h *Host) DbEchoInt(_ uint64, v int64) bindings.LmDbEchoIntOutcome {
	return bindings.LmDbEchoIntOutcome{Status: bindings.StatusOk, Value: v}
}
func (h *Host) DbEchoU64(_ uint64, v uint64) bindings.LmDbEchoU64Outcome {
	return bindings.LmDbEchoU64Outcome{Status: bindings.StatusOk, Value: v}
}
func (h *Host) DbMaxInt(_ uint64) bindings.LmDbMaxIntOutcome {
	return bindings.LmDbMaxIntOutcome{Status: bindings.StatusOk, Value: 9223372036854775807}
}
func (h *Host) DbMinInt(_ uint64) bindings.LmDbMinIntOutcome {
	return bindings.LmDbMinIntOutcome{Status: bindings.StatusOk, Value: -9223372036854775808}
}
func (h *Host) DbEchoText(_ uint64, v string) bindings.LmDbEchoTextOutcome {
	return bindings.LmDbEchoTextOutcome{Status: bindings.StatusOk, Value: v}
}

var nextStmt uint32

func (h *Host) StmtPrepare(handle uint64, sql string) bindings.LmStmtPrepareOutcome {
	idx, d := h.dbOf(handle)
	if d == nil {
		return bindings.LmStmtPrepareOutcome{Status: bindings.StatusDeclaredError, Error: misuse("stale database handle")}
	}
	if strings.Contains(sql, "SYNTAX") {
		return bindings.LmStmtPrepareOutcome{Status: bindings.StatusDeclaredError, Error: dberr{Case: errSyntax, C5V0: "near \"" + sql + "\""}}
	}
	nextStmt++
	sidx := nextStmt % 32
	gen := h.stmtGen[sidx] + 0x1357
	h.stmtGen[sidx] = gen
	h.stmts[sidx] = &stmt{gen: gen, db: idx}
	return bindings.LmStmtPrepareOutcome{Status: bindings.StatusOk, Value: mk(sidx, gen)}
}

func (h *Host) StmtSqlText(handle uint64) bindings.LmStmtSqlTextOutcome {
	if h.stmtOf(handle) == nil {
		return bindings.LmStmtSqlTextOutcome{Status: bindings.StatusFatal, Failure: fatal("sqlText: stale statement handle")}
	}
	return bindings.LmStmtSqlTextOutcome{Status: bindings.StatusOk, Value: "stmt"}
}

func (h *Host) StmtBindInt(handle uint64, i, v int64) bindings.LmStmtBindIntOutcome {
	if h.stmtOf(handle) == nil {
		return bindings.LmStmtBindIntOutcome{Status: bindings.StatusDeclaredError, Error: misuse("stale statement handle")}
	}
	if i < 1 {
		return bindings.LmStmtBindIntOutcome{Status: bindings.StatusDeclaredError, Error: misuse("bind index out of range")}
	}
	return bindings.LmStmtBindIntOutcome{Status: bindings.StatusOk}
}

func (h *Host) StmtStep(handle uint64) bindings.LmStmtStepOutcome {
	s := h.stmtOf(handle)
	if s == nil {
		return bindings.LmStmtStepOutcome{Status: bindings.StatusDeclaredError, Error: misuse("stale statement handle")}
	}
	first := !s.stepped
	s.stepped = true
	return bindings.LmStmtStepOutcome{Status: bindings.StatusOk, Value: first}
}

func (h *Host) StmtFinalize(handle uint64) bindings.LmStmtFinalizeOutcome {
	idx, gen, ok := split(handle)
	if !ok || h.stmts[idx] == nil || h.stmts[idx].gen != gen {
		return bindings.LmStmtFinalizeOutcome{Status: bindings.StatusFatal, Failure: fatal("finalize: stale statement handle")}
	}
	delete(h.stmts, idx)
	h.finalized++
	return bindings.LmStmtFinalizeOutcome{Status: bindings.StatusOk}
}

func run() int {
	host := &Host{dbs: map[uint32]*db{}, stmts: map[uint32]*stmt{}, dbGen: map[uint32]uint32{}, stmtGen: map[uint32]uint32{}}
	instance, f := bindings.New(host)
	if f != nil {
		return 70
	}
	out := instance.PlatformRun()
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
			out := instance.PlatformRun()
			second := instance.PlatformRun()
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
