// The single conformance corpus for the `sqlite` platform (docs/plans/platforms-plan-phase6.md,
// stage 3), modeled on `image-draw-corpus.ts`. Every advertised adapter (C on the vendored
// amalgamation, ts-node on `node:sqlite`) consumes this one table: each case names an
// application under `examples/platforms/sqlite/apps`, its arguments, and the exact stdout, exit
// status and stderr every adapter must produce, ordinary and optimized, strict and deferred.
//
// The corpus is deliberately free of engine-version noise: the two adapters embed different
// SQLite versions (the C adapter pins 3.53.3; Node 24 ships its own), so a case compares checked
// error cases and the stable start of the engine's message, never planner output or wording that
// changed between releases. The one table row that differs by adapter on purpose is `int-range`
// (ts-node reads `Int` as a JavaScript number; see the platform-author guide).
import { join } from 'node:path';

export const SQLITE_ROOT = join(import.meta.dir, '../../examples/platforms/sqlite');

export type Adapter = 'c' | 'ts';
export type Expected = string[] | { c: string[]; ts: string[] };

export type CorpusCase = {
    name: string;
    /** A file under `examples/platforms/sqlite/apps`. */
    app: string;
    /** Command-line arguments; `$DB` becomes a fresh database file inside the run directory. */
    args?: string[];
    stdout: Expected;
    status?: number;
    /** Substrings stderr must contain; when absent stderr must be empty. */
    stderr?: string[];
};

export const expectedFor = (expected: Expected, adapter: Adapter): string[] =>
    Array.isArray(expected) ? expected : expected[adapter];

/** The corpus applications whose stdout is the same on every adapter, by name. */
const stdout: Record<string, Expected> = {
    notes: [
        'schema version 1',
        'inserted 1 1 1; last id 3; changes 1',
        'all notes:',
        "  1 | 'Grüße' | 'héllo ✓ 日本語' | 0 | 1.5",
        "  2 | 'empty' | NULL | 1 | NULL",
        "  3 | 'big' | NULL | 0 | NULL",
        'updated 1, removed 0',
        'pinned:',
        "  'Grüße' | 'pinned ✓'",
        "  'empty' | NULL",
        'big as text:',
        '  9223372036854775807 integer 9223372036854775807',
        "  3 | 2 | 1.5 | 'Grüße'",
        'done',
    ],
    types: [
        'count 9',
        'row true',
        '  0 answer: integer',
        '  1 ratio: float',
        '  2 greeting: text',
        '  3 bytes: blob',
        '  4 absent: null',
        '  5 safe: integer',
        '  6 safeNegative: integer',
        '  7 emptyBlob: blob',
        '  8 emptyText: text',
        'int 0: 42',
        'int safe: 9007199254740991 -9007199254740991',
        'float 1: 2.5',
        'float of integer: 42',
        "text 2: 'héllo 😀'",
        "text of integer: '42'",
        'blob 3: blob of 3',
        'blob 7: blob of 0',
        "empty text: ''",
        'int of float: Misuse: column 1 is not an integer',
        'int of text: Misuse: column 2 is not an integer',
        'int of null: Misuse: column 4 is not an integer',
        'text of float: Misuse: column 1 is not text',
        'text of null: Misuse: column 4 is not text',
        'text of blob: Misuse: column 3 is not text',
        'float of text: Misuse: column 2 is not a float',
        'blob of text: Misuse: column 2 is not a blob',
        'column out of range: Misuse: column index out of range',
        'negative column: Misuse: column index out of range',
        'integer after text read: integer',
        'before step: Misuse: no current row',
        'on row: 1',
        'after done: Misuse: no current row',
        'floats 0.5 -0.25 100 1000000000000000 0.30000000000000004',
        "wide true '-9223372036854775808' 'integer'",
        "wide true '9007199254740993' 'integer'",
        "wide true '9223372036854775807' 'integer'",
        'wide false',
    ],
    errors: [
        'syntax: Syntax: near "SELEC": syntax error',
        'missing table: Syntax: no such table: missing',
        'missing column: Syntax: no such column: nope',
        'unique: Constraint: UNIQUE constraint failed: parent.name',
        'primary key: Constraint: UNIQUE constraint failed: parent.id',
        'not null: Constraint: NOT NULL constraint failed: parent.name',
        'check: Constraint: CHECK constraint failed: qty >= 0',
        'foreign key: Constraint: FOREIGN KEY constraint failed',
        'open failure: Io: unable to open database: /nonexistent-directory/laminar.db',
        'after errors: ok',
        'prepare ok: prepared 2 columns',
        'prepare syntax: Syntax: near "FROM": syntax error',
        'prepare empty: Syntax: no SQL statement',
        'prepare comment only: Syntax: no SQL statement',
        'prepare tail ignored: prepared 1 columns',
        'bind 1 of 2: bound 1 of 2',
        'bind 2 of 2: bound 2 of 2',
        'bind 3 of 2: Misuse: bind index out of range',
        'bind 0: Misuse: bind index out of range',
        'bind negative: Misuse: bind index out of range',
        'bind without parameters: Misuse: bind index out of range',
        'step 1: true',
        'bind while running: Misuse: statement must be reset before binding',
        'step 2: false',
        'step after done: Misuse: statement is finished; reset it first',
        'after reset: true 12',
        'states',
        'failing step: Constraint: UNIQUE constraint failed: parent.id',
        'step after failure: Misuse: statement is finished; reset it first',
        'live after: 0',
    ],
    params: [
        'none: 0',
        'one: 1',
        'two: 2',
        'numbered: 3',
        'numbered then plain: 3',
        'same number twice: 1',
        'named: 2',
        'named styles: 3',
        'named and plain: 2',
        'plain and named: 3',
        'large number: 10',
        'in a list: 3',
        'subquery: 2',
        'in a string: 0',
        'in an identifier: 0',
        'in comments: 1',
        'blob literal: 1',
        'named by index: x-y-x',
        'unbound: null integer',
        'after reset: null integer',
        'rebound: real null',
    ],
    bank: [
        'start: alice 100, bob 50, carol 0 (total 150)',
        'in transaction before: false',
        'alice -> bob 30: committed',
        'after: alice 70, bob 80, carol 0 (total 150)',
        'bob -> carol 500: Constraint: CHECK constraint failed: balance >= 0',
        'after overdraw: alice 70, bob 80, carol 0 (total 150)',
        'in transaction after: false',
        '  inner rolled back (Constraint: CHECK constraint failed: balance >= 0); inside: true',
        '  inside outer: alice 60, bob 80, carol 10 (total 150)',
        'nested: outer committed',
        'after nested: alice 61, bob 79, carol 10 (total 150)',
        '  inner done: alice 41, bob 79, carol 30 (total 150)',
        'outer failure: Constraint: UNIQUE constraint failed: accounts.name',
        'after outer failure: alice 61, bob 79, carol 10 (total 150)',
        'runtime error: division by zero',
        'after runtime error: alice 61, bob 79, carol 10 (total 150)',
        'returned 1: alice 59, bob 81, carol 10 (total 150)',
    ],
    query: [
        'every class:',
        "  int 7, real 0.25, text 'héllo', blob, NULL",
        'bound back:',
        "  int 7, real 0.25, text 'héllo', NULL, text ''",
        'copied 1',
        'sizes:',
        "  text 'a', int 4, text '000102FF', text 'blob'",
        "  text 'copy', int 4, text '000102FF', text 'blob'",
        'inserted 3',
        "  int 3, text 'three'",
        "  int 2, text 'two'",
        'empty:',
        'live statements: 0',
    ],
    statements: [
        'start: live 0',
        'together: live 2',
        'count 3',
        'first a',
        'count after insert 4',
        'second b',
        'after pair: live 0',
        'nested: live 2, count 4',
        'outer still on a; live 1',
        'after nesting: live 0',
        'second prepare fails: Syntax: near "FROM": syntax error; live 0',
        'nested failure: Constraint: UNIQUE constraint failed: items.name; live 0',
        'duplicate: Constraint: UNIQUE constraint failed: items.name',
        'after reset: false; last id 5; changes 1',
        'begin: true',
        'deleted 2',
        'rollback: false',
        'rows 5',
        'log sum 3',
        'end: live 0',
    ],
    report: [
        'by region:',
        '  north 333 166833 3 999 501',
        '  south 334 167167 1 1000 500.5',
        '  west 333 166500 2 998 500',
        'scan: sum 10000100000, rows 100000, matching 100000',
    ],
    'int-range': {
        c: [
            '2^53-1:      9007199254740991',
            '2^53:        9007199254740992',
            '-(2^53-1):   -9007199254740991',
            '-(2^53):     -9007199254740992',
            'int64 max:   9223372036854775807',
            'int64 min:   -9223372036854775808',
            'as text:     9223372036854775807 -9223372036854775808',
            'rowid max:   9223372036854775807',
            'rowid small: 12',
            'bound back:  9007199254740991',
        ],
        ts: [
            '2^53-1:      9007199254740991',
            '2^53:        Range: integer out of the safe range: 9007199254740992',
            '-(2^53-1):   -9007199254740991',
            '-(2^53):     Range: integer out of the safe range: -9007199254740992',
            'int64 max:   Range: integer out of the safe range: 9223372036854775807',
            'int64 min:   Range: integer out of the safe range: -9223372036854775808',
            'as text:     9223372036854775807 -9223372036854775808',
            'rowid max:   Range: integer out of the safe range: 9223372036854775807',
            'rowid small: 12',
            'bound back:  9007199254740991',
        ],
    },
};

export const corpus: CorpusCase[] = [
    {
        name: 'notes: migration, parameters, Unicode, NULLs, 64-bit text',
        app: 'notes',
        stdout: stdout.notes!,
    },
    { name: 'types: storage classes and strict typed reads', app: 'types', stdout: stdout.types! },
    { name: 'errors: the checked-error taxonomy', app: 'errors', stdout: stdout.errors! },
    { name: 'params: parameter counts and binding shapes', app: 'params', stdout: stdout.params! },
    { name: 'bank: transactions, savepoints, rollback', app: 'bank', stdout: stdout.bank! },
    { name: 'query: Value round trips', app: 'query', stdout: stdout.query! },
    {
        name: 'statements: scoped lifetimes and nesting',
        app: 'statements',
        stdout: stdout.statements!,
    },
    { name: 'report: aggregates and a 100k-row scan', app: 'report', stdout: stdout.report! },
    {
        name: 'int-range: Int is exact on C, a safe-range number on ts-node',
        app: 'int-range',
        stdout: stdout['int-range']!,
    },
    {
        name: 'busy: a second connection holds the lock',
        app: 'busy',
        args: ['$DB'],
        stdout: [
            'file database: true',
            'write while the other holds the lock: Busy',
            'read while the other holds the lock: Busy',
            'prepare while the other holds the lock: ok',
            'write after the lock is gone: ok',
            'live statements: 0',
        ],
    },
    {
        name: 'escape: an unhandled checked error reaches the driver',
        app: 'escape',
        stdout: ['before'],
        status: 65,
        stderr: ['error: Constraint: NOT NULL constraint failed: t.n'],
    },
    {
        name: 'open failure: the driver reports an unopenable target',
        app: 'hello',
        args: ['/nonexistent-directory/laminar.db'],
        stdout: [],
        status: 65,
        stderr: ['error: Io: unable to open database file'],
    },
    { name: 'hello: the driver opens :memory: by default', app: 'hello', stdout: ['hello'] },
];

/**
 * The build modes every case runs in. Each axis value appears; `FULL_MODES` is the whole
 * product, used for the two applications that exercise the most of the platform.
 */
export type Mode = { optimize: boolean; typeErrors: 'strict' | 'defer' };
export const MODES: Mode[] = [
    { optimize: false, typeErrors: 'strict' },
    { optimize: true, typeErrors: 'defer' },
];
export const FULL_MODES: Mode[] = [
    ...MODES,
    { optimize: false, typeErrors: 'defer' },
    { optimize: true, typeErrors: 'strict' },
];
export const FULL_MODE_APPS = new Set(['notes', 'bank']);
export const modeName = (mode: Mode) =>
    `${mode.optimize ? 'optimized' : 'ordinary'}, ${mode.typeErrors}`;
