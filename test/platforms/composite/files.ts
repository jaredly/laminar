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
        schemaVersion: 1,
        id: 'local:fs',
        root: '.',
        modules: ['Conn', 'Entry', 'Log', 'Term', 'Extra'],
        entries: [],
        // A dependency's adapters are never used, so the missing host file does not matter.
        adapters: [
            {
                id: 'local:fs/c-native',
                profile: 'c-native',
                abiVersion: 1,
                operations: { 'Log.line': 'never_used' },
                assembly: { sources: ['host/missing.c'] },
            },
        ],
    }),
    'fs/Entry.lm': 'type Entry := {name: String}\n',
    'fs/Conn.lm': `import Entry
type resource Conn
impl Conn {
    type Failure = [NotFound, Denied(String)]
    type Error = [Fs(Failure)]
    hosted open :: (String) ={Error}> mut Conn
    hosted entry :: (mut ~Conn) => Entry
    hosted close :: (mut Conn) => ()
}
`,
    'fs/Log.lm': `type Log := []
impl Log {
    effect Write
    type Level = [Quiet, Loud(Int)]
    hosted line :: (Level, String) ={!Write}> ()
}
`,
    'fs/Term.lm': `type Term := []
impl Term {
    effect Show
    type Error = [IoError({message: String, operation: String, resource: String})]
    hosted show :: (String) ={Error, !Show}> ()
}
`,
    // Hosted, but private, and no composite here lists it.
    'fs/Extra.lm': `type Extra := []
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
        schemaVersion: 1,
        id: 'local:net',
        root: '.',
        modules: ['Conn', 'Entry', 'Log'],
        entries: [],
        adapters: [],
    }),
    'net/Entry.lm': 'type Entry := {port: Int}\n',
    'net/Conn.lm': `import Entry
type resource Conn
impl Conn {
    type Failure = [NotFound, Reset(Int)]
    type Error = [Net(Failure)]
    hosted open :: (Int) ={Error}> mut Conn
    hosted entry :: (mut ~Conn) => Entry
    hosted close :: (mut Conn) => ()
}
`,
    'net/Log.lm': `type Log := []
impl Log {
    effect Write
    type Level = [Quiet, Loud(String)]
    hosted line :: (Level, String) ={!Write}> ()
}
`,
};

/** What each hosted operation is called in a host; Go and C spell the name their own way. */
const names: Record<string, string> = {
    'Log.line': 'own_line',
    'local:fs/Conn.open': 'fs_open',
    'local:fs/Conn.entry': 'fs_entry',
    'local:fs/Conn.close': 'fs_close',
    'local:fs/Log.line': 'fs_line',
    'local:net/Conn.open': 'net_open',
    'local:net/Conn.entry': 'net_entry',
    'local:net/Conn.close': 'net_close',
    'local:net/Log.line': 'net_line',
};
const operations = (spell: (name: string) => string) =>
    Object.fromEntries(Object.entries(names).map(([key, name]) => [key, spell(name)]));
const pascal = (name: string) =>
    name.replace(/(^|_)([a-z])/g, (_, _separator, letter: string) => letter.toUpperCase());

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
        schemaVersion: 1,
        id: 'local:shop',
        root: '.',
        modules: ['Log', 'Driver'],
        entries: ['platformRun'],
        link: { imports: ['Driver'], source: 'entry.lm' },
        adapters: [
            {
                id: 'local:shop/c-native',
                profile: 'c-native',
                abiVersion: 2,
                operations: operations((name) => `host_${name}`),
                runtimeServices: services,
                exports: { platformRun: 'app_run' },
                assembly: { sources: ['host/c/main.c'] },
            },
            {
                id: 'local:shop/ts-node',
                profile: 'ts-node',
                abiVersion: 2,
                operations: operations((name) => name),
                runtimeServices: services,
                exports: { platformRun: 'platformRun' },
                assembly: { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
            },
            {
                id: 'local:shop/go-native',
                profile: 'go-native',
                abiVersion: 2,
                operations: operations(pascal),
                runtimeServices: services,
                exports: { platformRun: 'Run' },
                assembly: { module: 'host/go' },
            },
        ],
    }),
    'shop/Log.lm': `type Log := []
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
type Driver := []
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

/* A type is named after the operation that carries it, as this adapter calls the operation. */
typedef lm_fs_line_arg0 fs_level;
typedef lm_net_line_arg0 net_level;
typedef __typeof__(((lm_fs_open_outcome *)0)->as.declared.error) fs_error;
typedef __typeof__(((lm_net_open_outcome *)0)->as.declared.error) net_error;

typedef struct {
    int files, sockets;
} counts;

static lm_status host_own_line(void *ctx, lm_view text, lm_own_line_outcome *out) {
    (void)ctx;
    printf("own: %.*s\\n", (int)text.length, (const char *)text.data);
    return out->status = LM_STATUS_OK;
}
static lm_status host_fs_line(void *ctx, const fs_level *level, lm_view text, lm_fs_line_outcome *out) {
    (void)ctx;
    int64_t loud = 0;
    lm_fs_line_arg0__get_Loud(level, &loud);
    printf("fs(%" PRId64 "): %.*s\\n", loud, (int)text.length, (const char *)text.data);
    return out->status = LM_STATUS_OK;
}
static lm_status host_net_line(void *ctx, const net_level *level, lm_view text,
                               lm_net_line_outcome *out) {
    (void)ctx;
    lm_view loud = {(const uint8_t *)"-", 1};
    lm_net_line_arg0__get_Loud(level, &loud);
    printf("net(%.*s): %.*s\\n", (int)loud.length, (const char *)loud.data, (int)text.length,
           (const char *)text.data);
    return out->status = LM_STATUS_OK;
}

/* Tags number a union's cases by name. */
static lm_status host_fs_open(void *ctx, lm_view name, lm_fs_open_outcome *out) {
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
static lm_status host_fs_entry(void *ctx, uint64_t file, lm_fs_entry_outcome *out) {
    (void)ctx;
    if (file != 100) return out->status = LM_STATUS_FATAL;
    out->as.ok.value.f_6e616d65 = (lm_view){(const uint8_t *)"file", 4}; /* name */
    return out->status = LM_STATUS_OK;
}
static lm_status host_fs_close(void *ctx, uint64_t file, lm_fs_close_outcome *out) {
    if (file != 100) return out->status = LM_STATUS_FATAL;
    ((counts *)ctx)->files--;
    return out->status = LM_STATUS_OK;
}
static lm_status host_net_open(void *ctx, int64_t port, lm_net_open_outcome *out) {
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
static lm_status host_net_entry(void *ctx, uint64_t socket, lm_net_entry_outcome *out) {
    (void)ctx;
    if (socket != 200) return out->status = LM_STATUS_FATAL;
    out->as.ok.value.f_706f7274 = 80; /* port */
    return out->status = LM_STATUS_OK;
}
static lm_status host_net_close(void *ctx, uint64_t socket, lm_net_close_outcome *out) {
    if (socket != 200) return out->status = LM_STATUS_FATAL;
    ((counts *)ctx)->sockets--;
    return out->status = LM_STATUS_OK;
}

int main(void) {
    counts open = {0, 0};
    lm_host host = {
        .context = &open,
        .host_own_line = host_own_line,
        .host_fs_open = host_fs_open,
        .host_fs_entry = host_fs_entry,
        .host_fs_close = host_fs_close,
        .host_fs_line = host_fs_line,
        .host_net_open = host_net_open,
        .host_net_entry = host_net_entry,
        .host_net_close = host_net_close,
        .host_net_line = host_net_line,
    };
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) return 70;
    lm_run_outcome out = {0};
    lm_status status = app_run(instance, &out);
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
    'shop/host/ts/host.ts': `import type { LmFsLineArg0, LmNetLineArg0 } from '../../laminar_generated/bindings.js';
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

export const own_line = (text: string): null => print(\`own: \${text}\`);
export const fs_line = (level: LmFsLineArg0, text: string): null =>
    print(\`fs(\${level.tag === 'Loud' ? level.items[0] : 0}): \${text}\`);
export const net_line = (level: LmNetLineArg0, text: string): null =>
    print(\`net(\${level.tag === 'Loud' ? level.items[0] : '-'}): \${text}\`);

export function fs_open(name: string): bigint {
    if (!name) throw new LaminarThrow({ tag: 'Fs', items: [{ tag: 'NotFound' }] });
    if (name.length > 1) throw new LaminarThrow({ tag: 'Fs', items: [{ tag: 'Denied', items: [name] }] });
    open.files++;
    return 100n;
}
export function fs_entry(file: bigint): { name: string } {
    own(file, 100n);
    return { name: 'file' };
}
export function fs_close(file: bigint): null {
    own(file, 100n);
    open.files--;
    return null;
}
export function net_open(port: number): bigint {
    if (!port) throw new LaminarThrow({ tag: 'Net', items: [{ tag: 'NotFound' }] });
    if (port < 0) throw new LaminarThrow({ tag: 'Net', items: [{ tag: 'Reset', items: [port] }] });
    open.sockets++;
    return 200n;
}
export function net_entry(socket: bigint): { port: number } {
    own(socket, 200n);
    return { port: 80 };
}
export function net_close(socket: bigint): null {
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

func (h *host) OwnLine(text string) (out bindings.LmOwnLineOutcome) {
	fmt.Println("own: " + text)
	return
}
func (h *host) FsLine(level bindings.LmFsLineArg0, text string) (out bindings.LmFsLineOutcome) {
	loud, _ := bindings.LmFsLineArg0__Get_Loud(level)
	fmt.Printf("fs(%d): %s\\n", loud, text)
	return
}
func (h *host) NetLine(level bindings.LmNetLineArg0, text string) (out bindings.LmNetLineOutcome) {
	loud, ok := bindings.LmNetLineArg0__Get_Loud(level)
	if !ok {
		loud = "-"
	}
	fmt.Printf("net(%s): %s\\n", loud, text)
	return
}

// Cases are numbered by name; an error's type is the one of the outcome that carries it.
func (h *host) FsOpen(name string) (out bindings.LmFsOpenOutcome) {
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
func (h *host) FsEntry(file uint64) (out bindings.LmFsEntryOutcome) {
	if file != 100 {
		out.Status = bindings.StatusFatal
	}
	out.Value.F_6e616d65 = "file" // name
	return
}
func (h *host) FsClose(file uint64) (out bindings.LmFsCloseOutcome) {
	if file != 100 {
		out.Status = bindings.StatusFatal
	}
	h.files--
	return
}
func (h *host) NetOpen(port int64) (out bindings.LmNetOpenOutcome) {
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
func (h *host) NetEntry(socket uint64) (out bindings.LmNetEntryOutcome) {
	if socket != 200 {
		out.Status = bindings.StatusFatal
	}
	out.Value.F_706f7274 = 80 // port
	return
}
func (h *host) NetClose(socket uint64) (out bindings.LmNetCloseOutcome) {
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
	out := instance.Run()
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

/** A second ts-node adapter for `shop`, on the reference interface (ABI 3). */
export const REFERENCE = {
    adapter: {
        id: 'local:shop/ts-reference',
        profile: 'ts-node',
        abiVersion: 3,
        operations: operations((name) => name),
        runtimeServices: services,
        exports: { platformRun: 'platformRun' },
        assembly: { module: 'host/ref', entry: 'driver.ts' },
    },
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
    own_line: (text) => print(\`own: \${text}\`),
    fs_line: (level, text) =>
        print(\`fs(\${level.tag === 'Loud' ? level.items[0] : 0}): \${text}\`),
    net_line: (level, text) =>
        print(\`net(\${level.tag === 'Loud' ? level.items[0] : '-'}): \${text}\`),
    fs_open(name) {
        const why = name ? { tag: 'Denied', items: [name] } : NotFound;
        if (name.length !== 1) throw new LaminarThrow({ tag: 'Fs', items: [why] });
        open.files++;
        return 100n;
    },
    fs_entry: () => Entry_local_fs.of({ name: 'file' }),
    fs_close() {
        open.files--;
        return null;
    },
    net_open(port) {
        const why = port ? { tag: 'Reset', items: [port] } : NotFound;
        if (port <= 0) throw new LaminarThrow({ tag: 'Net', items: [why] });
        open.sockets++;
        return 200n;
    },
    net_entry: () => Entry_local_net.of({ port: 80 }),
    net_close() {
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
        schemaVersion: 1,
        id: 'local:logs',
        root: '.',
        modules: [],
        entries: ['platformRun'],
        link: { imports: [], source: 'entry.lm' },
        adapters: [
            {
                id: 'local:logs/wasm',
                profile: 'wasm-direct-node',
                abiVersion: 1,
                operations: { 'local:fs/Log.line': 'fs_line', 'local:net/Log.line': 'net_line' },
                exports: { platformRun: 'platformRun' },
                assembly: {
                    module: 'host/wasm',
                    entry: 'driver.mjs',
                    operations: 'host.mjs',
                },
            },
        ],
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
export const fs_line = (level, text) => print(\`fs(\${level.items?.[0] ?? 0}): \${text}\`);
export const net_line = (level, text) => print(\`net(\${level.items?.[0] ?? '-'}): \${text}\`);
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
