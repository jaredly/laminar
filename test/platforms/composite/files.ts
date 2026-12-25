// Two small platforms with the same module, type, operation and error names, and composites of
// them with hosts for every backend, as text, so that a test can write them anywhere and change
// one file. Each host tells the two packages apart in what it prints and in its handles.

export type Files = Record<string, string>;
const json = (value: unknown) => JSON.stringify(value, null, 4);

/** Both packages declare `Conn`, `Entry` and `Log.line`, and an error case `NotFound`. */
const FS: Files = {
    'fs/platform.lm': `platform "local:fs"
requires { main :: () => () }
exposes [Conn, Entry, Log, Term]
`,
    'fs/platform.json': json({
        schemaVersion: 2,
        id: 'local:fs',
        modules: ['Conn', 'Entry', 'Log', 'Term', 'Extra'],
        entries: [],
        // A dependency's adapters are never used, so the missing host file does not matter.
        adapters: { 'c-native': { assembly: { sources: ['host/missing.c'] } } },
    }),
    'fs/Entry.lm': 'type Entry = {name: String}\n',
    'fs/Conn.lm': `import Entry
type resource Conn
impl Conn {
    alias Failure = [NotFound, Denied(String)]
    alias Error = [Fs(Failure)]
    hosted open :: (String) ={Error}> mut Conn
    hosted entry :: (mut ~Conn) => Entry
    hosted close :: (mut Conn) => ()
}
`,
    'fs/Log.lm': `type Log = []
impl Log {
    effect Write
    alias Level = [Quiet, Loud(Int)]
    hosted line :: (Level, String) ={!Write}> ()
}
`,
    'fs/Term.lm': `type Term = []
impl Term {
    effect Show
    alias Error = [IoError({message: String, operation: String, resource: String})]
    hosted show :: (String) ={Error, !Show}> ()
}
`,
    // Hosted, but private, and no composite here lists it.
    'fs/Extra.lm': `type Extra = []
impl Extra {
    hosted shred :: () => ()
}
`,
};
const NET: Files = {
    'net/platform.lm': `platform "local:net"
requires { main :: () => () }
exposes [Conn, Entry, Log]
`,
    'net/platform.json': json({
        schemaVersion: 2,
        id: 'local:net',
        modules: ['Conn', 'Entry', 'Log'],
        entries: [],
        adapters: {},
    }),
    'net/Entry.lm': 'type Entry = {port: Int}\n',
    'net/Conn.lm': `import Entry
type resource Conn
impl Conn {
    alias Failure = [NotFound, Reset(Int)]
    alias Error = [Net(Failure)]
    hosted open :: (Int) ={Error}> mut Conn
    hosted entry :: (mut ~Conn) => Entry
    hosted close :: (mut Conn) => ()
}
`,
    'net/Log.lm': `type Log = []
impl Log {
    effect Write
    alias Level = [Quiet, Loud(String)]
    hosted line :: (Level, String) ={!Write}> ()
}
`,
};

/**
 * What the hosts of `shop` call each operation: `Module.name` for its own, and the alias in front for a
 * dependency's. `Term.show` is not here, because a runtime service implements it.
 */
export const OPERATIONS = [
    'Log.line',
    'fs.Conn.open',
    'fs.Conn.entry',
    'fs.Conn.close',
    'fs.Log.line',
    'net.Conn.open',
    'net.Conn.entry',
    'net.Conn.close',
    'net.Log.line',
];

const services = {
    schemaVersion: 1,
    operations: {
        'local:fs/Term.show': {
            service: 'runtime.print',
            version: 1,
            effects: ['local:fs/Term.Show'],
        },
    },
};

const SHOP: Files = {
    'shop/platform.lm': `platform "local:shop"
uses {
    fs: "../fs" [Conn, Entry, Log, Term]
    net: "../net" [Conn, Entry, Log]
}
requires {
    main :: () ={File.Error, Socket.Error, Term.Error, !Log.Write, !FsLog.Write, !NetLog.Write, !Term.Show}> ()
}
exposes [
    Log,
    fs.Conn as File, fs.Log as FsLog, fs.Term,
    net.Conn as Socket, net.Log as NetLog
]
`,
    'shop/platform.json': json({
        schemaVersion: 2,
        id: 'local:shop',
        modules: ['Log', 'Driver'],
        entries: ['platformRun'],
        linkImports: ['Driver'],
        adapters: {
            'c-native': { abiVersion: 2, runtimeServices: services },
            'ts-node': { abiVersion: 2, runtimeServices: services },
            'go-native': { abiVersion: 2, runtimeServices: services },
        },
    }),
    'shop/Log.lm': `type Log = []
impl Log {
    effect Write
    hosted line :: (String) ={!Write}> ()
}
`,
    'shop/entry.lm': 'fn platformRun() { Driver.run(main) }\n()\n',
    'shop/Driver.lm': `import Log
import fs.Conn as File
import fs.Log as FsLog
import fs.Term
import net.Conn as Socket
import net.Log as NetLog
type Driver = []
impl Driver {
    run :: (() ={File.Error, Socket.Error, Term.Error, !Log.Write, !FsLog.Write, !NetLog.Write, !Term.Show}> ()) ={!Log.Write, !FsLog.Write, !NetLog.Write, !Term.Show}> Int
    fn run(main) {
        try {
            main()
            0
        } catch {
            Fs(NotFound) -> 3
            Fs(Denied(_)) -> 4
            Net(NotFound) -> 5
            Net(Reset(_)) -> 6
            IoError(_) -> 74
        }
    }
}
`,
    'shop/host/c/main.c': `#include "bindings.h"
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

/* A type is named after the operation that carries it. */
typedef lm_fs_log_line_arg0 fs_level;
typedef lm_net_log_line_arg0 net_level;
typedef __typeof__(((lm_fs_conn_open_outcome *)0)->as.declared.error) fs_error;
typedef __typeof__(((lm_net_conn_open_outcome *)0)->as.declared.error) net_error;

typedef struct {
    int files, sockets;
} counts;

static lm_status log_line(void *ctx, lm_view text, lm_log_line_outcome *out) {
    (void)ctx;
    printf("own: %.*s\\n", (int)text.length, (const char *)text.data);
    return out->status = LM_STATUS_OK;
}
static lm_status fs_log_line(void *ctx, const fs_level *level, lm_view text, lm_fs_log_line_outcome *out) {
    (void)ctx;
    int64_t loud = 0;
    lm_fs_log_line_arg0__get_Loud(level, &loud);
    printf("fs(%" PRId64 "): %.*s\\n", loud, (int)text.length, (const char *)text.data);
    return out->status = LM_STATUS_OK;
}
static lm_status net_log_line(void *ctx, const net_level *level, lm_view text,
                              lm_net_log_line_outcome *out) {
    (void)ctx;
    lm_view loud = {(const uint8_t *)"-", 1};
    lm_net_log_line_arg0__get_Loud(level, &loud);
    printf("net(%.*s): %.*s\\n", (int)loud.length, (const char *)loud.data, (int)text.length,
           (const char *)text.data);
    return out->status = LM_STATUS_OK;
}

/* Tags number a union's cases by name. */
static lm_status fs_conn_open(void *ctx, lm_view name, lm_fs_conn_open_outcome *out) {
    if (name.length == 1) {
        ((counts *)ctx)->files++;
        out->as.ok.value = 100;
        return out->status = LM_STATUS_OK;
    }
    memset(out, 0, sizeof *out);
    fs_error *error = &out->as.declared.error;
    error->tag = 1; /* Fs */
    if (name.length) {
        error->as.c1.v0.tag = 1; /* Denied */
        /* An argument lives only until the operation returns, so this is not \`name\`. */
        error->as.c1.v0.as.c1.v0 = (lm_view){(const uint8_t *)"no", 2};
    } else {
        error->as.c1.v0.tag = 2; /* NotFound */
    }
    return out->status = LM_STATUS_DECLARED_ERROR;
}
static lm_status fs_conn_entry(void *ctx, uint64_t file, lm_fs_conn_entry_outcome *out) {
    (void)ctx;
    if (file != 100) return out->status = LM_STATUS_FATAL;
    out->as.ok.value.f_6e616d65 = (lm_view){(const uint8_t *)"file", 4}; /* name */
    return out->status = LM_STATUS_OK;
}
static lm_status fs_conn_close(void *ctx, uint64_t file, lm_fs_conn_close_outcome *out) {
    if (file != 100) return out->status = LM_STATUS_FATAL;
    ((counts *)ctx)->files--;
    return out->status = LM_STATUS_OK;
}
static lm_status net_conn_open(void *ctx, int64_t port, lm_net_conn_open_outcome *out) {
    if (port > 0) {
        ((counts *)ctx)->sockets++;
        out->as.ok.value = 200;
        return out->status = LM_STATUS_OK;
    }
    memset(out, 0, sizeof *out);
    net_error *error = &out->as.declared.error;
    error->tag = 1; /* Net */
    error->as.c1.v0.tag = port ? 2 : 1; /* Reset : NotFound */
    if (port) error->as.c1.v0.as.c2.v0 = port;
    return out->status = LM_STATUS_DECLARED_ERROR;
}
static lm_status net_conn_entry(void *ctx, uint64_t socket, lm_net_conn_entry_outcome *out) {
    (void)ctx;
    if (socket != 200) return out->status = LM_STATUS_FATAL;
    out->as.ok.value.f_706f7274 = 80; /* port */
    return out->status = LM_STATUS_OK;
}
static lm_status net_conn_close(void *ctx, uint64_t socket, lm_net_conn_close_outcome *out) {
    if (socket != 200) return out->status = LM_STATUS_FATAL;
    ((counts *)ctx)->sockets--;
    return out->status = LM_STATUS_OK;
}

int main(void) {
    counts open = {0, 0};
    lm_host host = {
        .context = &open,
        .log_line = log_line,
        .fs_conn_open = fs_conn_open,
        .fs_conn_entry = fs_conn_entry,
        .fs_conn_close = fs_conn_close,
        .fs_log_line = fs_log_line,
        .net_conn_open = net_conn_open,
        .net_conn_entry = net_conn_entry,
        .net_conn_close = net_conn_close,
        .net_log_line = net_log_line,
    };
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) return 70;
    lm_platform_run_outcome out = {0};
    lm_status status = platform_run(instance, &out);
    if (out.owner.release) out.owner.release(out.owner.context);
    if (status != LM_STATUS_OK)
        fprintf(stderr, "%s: %s\\n", out.as.failure.code, out.as.failure.message);
    if (lm_destroy(instance) != LM_STATUS_OK || status != LM_STATUS_OK) return 70;
    printf("open: %d %d\\n", open.files, open.sockets);
    return (int)out.as.ok.value;
}
`,
    'shop/host/ts/driver.ts': `import { platformRun, setHost } from '../../laminar_generated/program.js';
import { open } from './host.js';

declare const process: { stdout: { write(text: string): void }; exitCode: number };

setHost({ stdout: (text) => process.stdout.write(text) });
process.exitCode = platformRun();
process.stdout.write(\`open: \${open.files} \${open.sockets}\\n\`);
`,
    'shop/host/ts/host.ts': `import type { LmFsLogLineArg0, LmNetLogLineArg0 } from '../../laminar_generated/bindings.js';
import { LaminarThrow } from '../../laminar_generated/errors.js';

declare const process: { stdout: { write(text: string): void } };
export const open = { files: 0, sockets: 0 };
const print = (text: string): null => {
    process.stdout.write(\`\${text}\\n\`);
    return null;
};
const own = (handle: bigint, expected: bigint) => {
    if (handle !== expected) throw Error(\`not a handle of this package: \${handle}\`);
};

export const logLine = (text: string): null => print(\`own: \${text}\`);
export const fsLogLine = (level: LmFsLogLineArg0, text: string): null =>
    print(\`fs(\${level.tag === 'Loud' ? level.items[0] : 0}): \${text}\`);
export const netLogLine = (level: LmNetLogLineArg0, text: string): null =>
    print(\`net(\${level.tag === 'Loud' ? level.items[0] : '-'}): \${text}\`);

export function fsConnOpen(name: string): bigint {
    if (!name) throw new LaminarThrow({ tag: 'Fs', items: [{ tag: 'NotFound' }] });
    if (name.length > 1) throw new LaminarThrow({ tag: 'Fs', items: [{ tag: 'Denied', items: [name] }] });
    open.files++;
    return 100n;
}
export function fsConnEntry(file: bigint): { name: string } {
    own(file, 100n);
    return { name: 'file' };
}
export function fsConnClose(file: bigint): null {
    own(file, 100n);
    open.files--;
    return null;
}
export function netConnOpen(port: number): bigint {
    if (!port) throw new LaminarThrow({ tag: 'Net', items: [{ tag: 'NotFound' }] });
    if (port < 0) throw new LaminarThrow({ tag: 'Net', items: [{ tag: 'Reset', items: [port] }] });
    open.sockets++;
    return 200n;
}
export function netConnEntry(socket: bigint): { port: number } {
    own(socket, 200n);
    return { port: 80 };
}
export function netConnClose(socket: bigint): null {
    own(socket, 200n);
    open.sockets--;
    return null;
}
`,
    'shop/host/go/go.mod': 'module shop\n\ngo 1.22\n',
    'shop/host/go/go.sum': '',
    'shop/host/go/main.go': `package main

import (
	"fmt"
	"os"

	"shop/laminar_generated/bindings"
)

type host struct{ files, sockets int }

func (h *host) LogLine(text string) (out bindings.LmLogLineOutcome) {
	fmt.Println("own: " + text)
	return
}
func (h *host) FsLogLine(level bindings.LmFsLogLineArg0, text string) (out bindings.LmFsLogLineOutcome) {
	loud, _ := bindings.LmFsLogLineArg0__Get_Loud(level)
	fmt.Printf("fs(%d): %s\\n", loud, text)
	return
}
func (h *host) NetLogLine(level bindings.LmNetLogLineArg0, text string) (out bindings.LmNetLogLineOutcome) {
	loud, ok := bindings.LmNetLogLineArg0__Get_Loud(level)
	if !ok {
		loud = "-"
	}
	fmt.Printf("net(%s): %s\\n", loud, text)
	return
}

// Cases are numbered by name; an error's type is the one of the outcome that carries it.
func (h *host) FsConnOpen(name string) (out bindings.LmFsConnOpenOutcome) {
	if len(name) == 1 {
		h.files++
		out.Value = 100
		return
	}
	out.Status = bindings.StatusDeclaredError
	out.Error.Case = 1 // Fs
	if name == "" {
		out.Error.C1V0.Case = 2 // NotFound
	} else {
		out.Error.C1V0.Case = 1 // Denied
		out.Error.C1V0.C1V0 = name
	}
	return
}
func (h *host) FsConnEntry(file uint64) (out bindings.LmFsConnEntryOutcome) {
	if file != 100 {
		out.Status = bindings.StatusFatal
	}
	out.Value.F_6e616d65 = "file" // name
	return
}
func (h *host) FsConnClose(file uint64) (out bindings.LmFsConnCloseOutcome) {
	if file != 100 {
		out.Status = bindings.StatusFatal
	}
	h.files--
	return
}
func (h *host) NetConnOpen(port int64) (out bindings.LmNetConnOpenOutcome) {
	if port > 0 {
		h.sockets++
		out.Value = 200
		return
	}
	out.Status = bindings.StatusDeclaredError
	out.Error.Case = 1 // Net
	if port == 0 {
		out.Error.C1V0.Case = 1 // NotFound
	} else {
		out.Error.C1V0.Case = 2 // Reset
		out.Error.C1V0.C2V0 = port
	}
	return
}
func (h *host) NetConnEntry(socket uint64) (out bindings.LmNetConnEntryOutcome) {
	if socket != 200 {
		out.Status = bindings.StatusFatal
	}
	out.Value.F_706f7274 = 80 // port
	return
}
func (h *host) NetConnClose(socket uint64) (out bindings.LmNetConnCloseOutcome) {
	if socket != 200 {
		out.Status = bindings.StatusFatal
	}
	h.sockets--
	return
}

func run() int {
	h := &host{}
	instance, fatal := bindings.New(h)
	if fatal != nil {
		return 70
	}
	out := instance.PlatformRun()
	if instance.Destroy() != nil || out.Status != bindings.StatusOk {
		return 70
	}
	fmt.Printf("open: %d %d\\n", h.files, h.sockets)
	return int(out.Value)
}

func main() { os.Exit(run()) }
`,
};

export const packages: Files = { ...FS, ...NET, ...SHOP };
export const APP = `app { pf: platform "../shop" }
import pf.File
import pf.FsLog
import pf.Log
import pf.NetLog
import pf.Socket
import pf.Term

main :: () ={File.Error, Socket.Error, Term.Error, !Log.Write, !FsLog.Write, !NetLog.Write, !Term.Show}> ()
fn main() {
    Log.line("start")
    let mut file = File.open("a")
    let {name} = File.entry(~file)
    File.close(file)
    FsLog.line(Loud(7), name)
    let mut socket = Socket.open(80)
    let {port} = Socket.entry(~socket)
    Socket.close(socket)
    NetLog.line(Loud("!"), "port \${port}")
    Term.show("service")
    try { File.close(File.open("no")) } catch {
        Fs(Denied(why)) -> FsLog.line(Quiet, "denied \${why}")
        Fs(NotFound) -> Log.line("wrong case")
    }
    try { Socket.close(Socket.open(0 - 9)) } catch {
        Net(Reset(code)) -> NetLog.line(Quiet, "reset \${code}")
        Net(NotFound) -> Log.line("wrong case")
    }
    Socket.close(Socket.open(0))
}
`;

/** What `APP` prints on every backend, and its exit status: the last `Socket.open` is not caught. */
export const OUTPUT = `own: start
fs(7): file
net(!): port 80
service
fs(0): denied no
net(-): reset -9
open: 0 0
`;
export const STATUS = 5;

/** Another ts-node adapter for `shop`, on the reference interface (ABI 3). */
export const REFERENCE = {
    adapter: { abiVersion: 3, runtimeServices: services, assembly: { module: 'host/ref' } },
    files: {
        'shop/host/ref/driver.ts': `import { createProgram } from '../../laminar_generated/program.js';
import { Entry_local_fs, Entry_local_net } from '../../laminar_generated/bindings.js';
import type { LmHostOperations } from '../../laminar_generated/bindings.js';
import { LaminarThrow } from '../../laminar_generated/errors.js';

declare const process: { stdout: { write(text: string): void }; exitCode: number };
const open = { files: 0, sockets: 0 };
const print = (text: string): null => {
    process.stdout.write(\`\${text}\\n\`);
    return null;
};
const NotFound = { tag: 'NotFound', items: [] };
const operations: LmHostOperations = {
    logLine: (text) => print(\`own: \${text}\`),
    fsLogLine: (level, text) =>
        print(\`fs(\${level.tag === 'Loud' ? level.items[0] : 0}): \${text}\`),
    netLogLine: (level, text) =>
        print(\`net(\${level.tag === 'Loud' ? level.items[0] : '-'}): \${text}\`),
    fsConnOpen(name) {
        const why = name ? { tag: 'Denied', items: [name] } : NotFound;
        if (name.length !== 1) throw new LaminarThrow({ tag: 'Fs', items: [why] });
        open.files++;
        return 100n;
    },
    fsConnEntry: () => Entry_local_fs.of({ name: 'file' }),
    fsConnClose() {
        open.files--;
        return null;
    },
    netConnOpen(port) {
        const why = port ? { tag: 'Reset', items: [port] } : NotFound;
        if (port <= 0) throw new LaminarThrow({ tag: 'Net', items: [why] });
        open.sockets++;
        return 200n;
    },
    netConnEntry: () => Entry_local_net.of({ port: 80 }),
    netConnClose() {
        open.sockets--;
        return null;
    },
};
const program = createProgram(operations);
program.setHost({ stdout: (text: string) => process.stdout.write(text) });
process.exitCode = program.platformRun();
process.stdout.write(\`open: \${open.files} \${open.sockets}\\n\`);
`,
    },
};

/** A composite of the two `Log` modules alone, for direct Wasm, which carries no resources. */
export const LOGS: Files = {
    ...FS,
    ...NET,
    'logs/platform.lm': `platform "local:logs"
uses {
    fs: "../fs" [Log]
    net: "../net" [Log]
}
requires { main :: () ={!FsLog.Write, !NetLog.Write}> () }
exposes [fs.Log as FsLog, net.Log as NetLog]
`,
    'logs/platform.json': json({
        schemaVersion: 2,
        id: 'local:logs',
        modules: [],
        entries: ['platformRun'],
        adapters: { 'wasm-direct-node': {} },
    }),
    'logs/entry.lm': 'fn platformRun() {\n    main()\n    0\n}\n()\n',
    'logs/host/wasm/driver.mjs': `import { readFileSync } from 'node:fs';
import { createProgram } from '../../laminar_generated/loader.mjs';
import * as operations from './host.mjs';
const bytes = readFileSync(new URL('../../laminar_generated/program.wasm', import.meta.url));
process.exitCode = Number(createProgram(bytes, operations).platformRun());
`,
    'logs/host/wasm/host.mjs': `const print = (text) => {
    process.stdout.write(\`\${text}\\n\`);
    return { status: 'ok', value: null };
};
export const fsLogLine = (level, text) => print(\`fs(\${level.items?.[0] ?? 0}): \${text}\`);
export const netLogLine = (level, text) => print(\`net(\${level.items?.[0] ?? '-'}): \${text}\`);
`,
};
export const LOGS_APP = `app { pf: platform "../logs" }
import pf.FsLog
import pf.NetLog
main :: () ={!FsLog.Write, !NetLog.Write}> ()
fn main() {
    FsLog.line(Loud(7), "a")
    NetLog.line(Loud("!"), "b")
}
`;
