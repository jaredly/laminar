// The Db operations: one SQLite file shared by every connection.
package main

import (
	"database/sql"
	"errors"
	"fmt"
	"unicode/utf8"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"

	"gochat/laminar_generated/bindings"
)

func openDatabase(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	// One connection: statements are short, and it means there is no lock contention to report.
	db.SetMaxOpenConns(1)
	return db, db.Ping()
}

func arguments(params []value) ([]any, error) {
	args := make([]any, len(params))
	for i, p := range params {
		if n, ok := getInteger(p); ok {
			args[i] = n
		} else if s, ok := getText(p); ok {
			args[i] = s
		} else if isNull(p) {
			args[i] = nil
		} else {
			return nil, fmt.Errorf("parameter %d is not a value", i+1)
		}
	}
	return args, nil
}

func cell(v any) (value, error) {
	switch v := v.(type) {
	case nil:
		return newNull(), nil
	case int64:
		return newInteger(v), nil
	case string:
		if utf8.ValidString(v) {
			return newText(v), nil
		}
	}
	return value{}, fmt.Errorf("column holds a %T that is not an integer, UTF-8 text or null", v)
}

// The fields of the checked error `Db.Error`: case 1 is `Constraint`, case 2 is `Failed`.
func classify(err error) (constraint bool, message string) {
	var failure *sqlite.Error
	// The low byte of an extended result code is the primary code.
	constraint = errors.As(err, &failure) && failure.Code()&0xff == sqlite3.SQLITE_CONSTRAINT
	return constraint, err.Error()
}

func (c *client) DbExec(statement string, params []value) (out bindings.LmDbExecOutcome) {
	args, err := arguments(params)
	if err == nil {
		var result sql.Result
		if result, err = c.server.db.Exec(statement, args...); err == nil {
			out.Value, err = result.RowsAffected()
		}
	}
	out.Status = bindings.StatusOk
	if err != nil {
		out.Status = bindings.StatusDeclaredError
		if constraint, message := classify(err); constraint {
			out.Error.Case, out.Error.C1V0 = 1, message
		} else {
			out.Error.Case, out.Error.C2V0 = 2, message
		}
	}
	return out
}

// queryNamed runs one statement and returns its column names (SQL aliases included) and every
// row in result order. Columns is empty only if the driver reports none; a result with no rows
// still carries its column names.
func (c *client) queryNamed(statement string, params []value) ([]string, [][]value, error) {
	args, err := arguments(params)
	if err != nil {
		return nil, nil, err
	}
	rows, err := c.server.db.Query(statement, args...)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	names, err := rows.Columns()
	if err != nil {
		return nil, nil, err
	}
	columns := append([]string{}, names...)
	result := [][]value{}
	for rows.Next() {
		raw := make([]any, len(columns))
		targets := make([]any, len(columns))
		for i := range raw {
			targets[i] = &raw[i]
		}
		if err := rows.Scan(targets...); err != nil {
			return nil, nil, err
		}
		row := make([]value, len(columns))
		for i, v := range raw {
			if row[i], err = cell(v); err != nil {
				return nil, nil, err
			}
		}
		result = append(result, row)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	return columns, result, nil
}

func (c *client) DbQuery(statement string, params []value) (out bindings.LmDbQueryOutcome) {
	_, rows, err := c.queryNamed(statement, params)
	out.Status, out.Value = bindings.StatusOk, rows
	if err != nil {
		out.Status, out.Value = bindings.StatusDeclaredError, nil
		if constraint, message := classify(err); constraint {
			out.Error.Case, out.Error.C1V0 = 1, message
		} else {
			out.Error.Case, out.Error.C2V0 = 2, message
		}
	}
	return out
}

func (c *client) DbQueryNamed(statement string, params []value) (out bindings.LmDbQueryNamedOutcome) {
	columns, rows, err := c.queryNamed(statement, params)
	out.Status = bindings.StatusOk
	if err != nil {
		out.Status = bindings.StatusDeclaredError
		if constraint, message := classify(err); constraint {
			out.Error.Case, out.Error.C1V0 = 1, message
		} else {
			out.Error.Case, out.Error.C2V0 = 2, message
		}
	} else {
		out.Value = newNamedRows(columns, rows)
	}
	return out
}
