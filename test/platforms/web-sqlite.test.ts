// A composite of the real `go-http` and `sqlite` platforms, checked against a stub adapter. The
// two platforms are used by relative path, so their own host files are never copied here.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareProject } from '@/src/platform-project.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { boundNames } from './bound-names.ts';

const fixture = join(import.meta.dir, 'web-sqlite');

const prepare = (file: string) =>
    prepareProject({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target: 'native',
        typeErrors: 'strict',
        resolveTarget: contractCheckTarget,
    });

/** The diagnostic codes of checking the application at `file` against the composite. */
function codes(file: string): string[] {
    try {
        prepare(file);
        return [];
    } catch (error) {
        const diagnostics = (error as { diagnostics?: { code: string }[] }).diagnostics;
        if (!diagnostics) throw error;
        return diagnostics.map((one) => one.code);
    }
}

test('an application of the composite uses Http, Db and Query and checks', () => {
    expect(codes(join(fixture, 'apps/ok/main.lm'))).toEqual([]);
});

test('the contract does not grant the open effect, so an application cannot open a database', () => {
    expect(codes(join(fixture, 'apps/open/main.lm'))).toEqual(['undeclared-effect']);
});

test('the host implements every operation of both platforms, by the alias of each', () => {
    const { spec } = prepare(join(fixture, 'apps/ok/main.lm'));
    expect(boundNames(spec.bindings)).toEqual({
        'local:go-http/Log.line': 'http_log_line',
        'local:sqlite/Db.changes': 'sql_db_changes',
        'local:sqlite/Db.close': 'sql_db_close',
        'local:sqlite/Db.exec': 'sql_db_exec',
        'local:sqlite/Db.inTransaction': 'sql_db_in_transaction',
        'local:sqlite/Db.lastInsertId': 'sql_db_last_insert_id',
        'local:sqlite/Db.liveStatements': 'sql_db_live_statements',
        'local:sqlite/Db.open': 'sql_db_open',
        'local:sqlite/Stmt.bindBlob': 'sql_stmt_bind_blob',
        'local:sqlite/Stmt.bindFloat': 'sql_stmt_bind_float',
        'local:sqlite/Stmt.bindInt': 'sql_stmt_bind_int',
        'local:sqlite/Stmt.bindNull': 'sql_stmt_bind_null',
        'local:sqlite/Stmt.bindText': 'sql_stmt_bind_text',
        'local:sqlite/Stmt.columnBlob': 'sql_stmt_column_blob',
        'local:sqlite/Stmt.columnCount': 'sql_stmt_column_count',
        'local:sqlite/Stmt.columnFloat': 'sql_stmt_column_float',
        'local:sqlite/Stmt.columnInt': 'sql_stmt_column_int',
        'local:sqlite/Stmt.columnName': 'sql_stmt_column_name',
        'local:sqlite/Stmt.columnText': 'sql_stmt_column_text',
        'local:sqlite/Stmt.columnType': 'sql_stmt_column_type',
        'local:sqlite/Stmt.finalize': 'sql_stmt_finalize',
        'local:sqlite/Stmt.parameterCount': 'sql_stmt_parameter_count',
        'local:sqlite/Stmt.prepareRaw': 'sql_stmt_prepare_raw',
        'local:sqlite/Stmt.reset': 'sql_stmt_reset',
        'local:sqlite/Stmt.step': 'sql_stmt_step',
    });
});
