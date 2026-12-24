// A dependency with a resource, `kv`, and a composite, `store`, whose own `Store` wraps that
// resource and translates its errors. The composite's host files are written for C and ts-node; the
// dependency's are never used. Every hosted value is an Int or a String argument, so no host
// allocates a result that the Laminar side must free.

export type Files = Record<string, string>;
const json = (value: unknown) => JSON.stringify(value, null, 4);

const KV: Files = {
    'kv/platform.lm': `platform "local:kv"
requires { main :: () => () }
exposes [Db]
`,
    'kv/platform.json': json({
        schemaVersion: 1,
        id: 'local:kv',
        root: '.',
        modules: ['Db'],
        entries: [],
        adapters: [],
    }),
    // A key-value connection. `open` refuses the name `locked`, and `get` of an unknown key is `Missing`.
    'kv/Db.lm': `type resource Db
impl Db {
    type Failure = [Denied(String), Missing]
    type Error = [Kv(Failure)]
    hosted open :: (String) ={Error}> mut Db
    hosted close :: (mut Db) => ()
    hosted put :: (mut ~Db, String, Int) ={Error}> ()
    hosted get :: (mut ~Db, String) ={Error}> Int
}
`,
};

const STORE: Files = {
    'store/platform.lm': `platform "local:store"
uses {
    kv: "../kv" [Db]
}
requires {
    main :: (mut ~Store) ={Store.Error, !Log.Write}> ()
}
exposes [Store, Log]
`,
    'store/platform.json': json({
        schemaVersion: 1,
        id: 'local:store',
        root: '.',
        modules: ['Store', 'Log', 'Driver'],
        entries: ['platformRun'],
        link: { imports: ['Driver'], source: 'entry.lm' },
        adapters: [
            {
                id: 'local:store/c-native',
                profile: 'c-native',
                abiVersion: 2,
                operations: {
                    'Log.line': 'host_log_line',
                    'local:kv/Db.open': 'host_kv_open',
                    'local:kv/Db.close': 'host_kv_close',
                    'local:kv/Db.put': 'host_kv_put',
                    'local:kv/Db.get': 'host_kv_get',
                },
                exports: { platformRun: 'app_run' },
                assembly: { sources: ['host/c/main.c'] },
            },
            {
                id: 'local:store/ts-node',
                profile: 'ts-node',
                abiVersion: 2,
                operations: {
                    'Log.line': 'log_line',
                    'local:kv/Db.open': 'kv_open',
                    'local:kv/Db.close': 'kv_close',
                    'local:kv/Db.put': 'kv_put',
                    'local:kv/Db.get': 'kv_get',
                },
                exports: { platformRun: 'platformRun' },
                assembly: { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
            },
        ],
    }),
    'store/Log.lm': `type Log := []
impl Log {
    effect Write
    hosted line :: (String) ={!Write}> ()
}
`,
    // `Store` is linear and opaque: applications hold it, and only this file can build or take it apart.
    'store/Store.lm': `import kv.Db
import Log

type linear opaque Store := {db: Db}

impl Store {
    type Error = [Failed(String), Missing(String)]
    effect Open

    // Opens the connection and wraps it. The effect is the store's own, so a contract grants it or not.
    open :: (String) ={Error, !Open}> mut Store
    fn open(name) {
        try {
            Store.({db: Db.open(name)})
        } catch {
            Kv(Denied(message)) -> throw Failed(message)
            Kv(Missing) -> throw Missing(name)
        }
    }

    close :: (mut Store) ={!Log.Write}> ()
    fn close(mut Store.({db: db})) {
        Db.close(db)
        Log.line("closed")
    }

    put :: (mut ~Store, String, Int) ={Error}> ()
    fn put(mut ~store, key, value) {
        try {
            Db.put(~store.db, key, value)
        } catch {
            Kv(Missing) -> throw Missing(key)
            Kv(Denied(message)) -> throw Failed(message)
        }
    }

    get :: (mut ~Store, String) ={Error}> Int
    fn get(mut ~store, key) {
        try {
            Db.get(~store.db, key)
        } catch {
            Kv(Missing) -> throw Missing(key)
            Kv(Denied(message)) -> throw Failed(message)
        }
    }
}
`,
    'store/Driver.lm': `import Log
import Store

type Driver := []

impl Driver {
    // Opens the store, lends it to \`entry\`, closes it on every exit, and turns a checked error into an exit status.
    run :: ((mut ~Store) ={Store.Error, !Log.Write}> ()) ={!Store.Open, !Log.Write}> Int
    fn run(entry) {
        try {
            let mut store = Store.open("kv")
            try {
                entry(~store)
            } catch {
                err -> {
                    Store.close(store)
                    throw err
                }
            }
            Store.close(store)
            0
        } catch {
            Missing(_) -> 3
            Failed(_) -> 4
        }
    }
}
`,
    'store/entry.lm': `fn platformRun() { Driver.run(main) }

()
`,
};
export const packages: Files = { ...KV, ...STORE };

const HOSTS: Files = {
    'store/host/c/main.c': `#include "bindings.h"
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

/* A few entries; a key lives as long as the process, so the host copies it. */
#define SLOTS 8
static struct { char key[32]; size_t length; int64_t value; int used; } slots[SLOTS];

static lm_status host_log_line(void *ctx, lm_view text, lm_log_line_outcome *out) {
    (void)ctx;
    printf("%.*s\\n", (int)text.length, (const char *)text.data);
    return out->status = LM_STATUS_OK;
}

typedef __typeof__(((lm_kv_open_outcome *)0)->as.declared.error) kv_error;

/* Tags number a union's cases by name: Denied, Missing; Kv is the only case of Error. */
static lm_status host_kv_open(void *ctx, lm_view name, lm_kv_open_outcome *out) {
    (void)ctx;
    if (name.length == 6 && memcmp(name.data, "locked", 6) == 0) {
        memset(out, 0, sizeof *out);
        kv_error *error = &out->as.declared.error;
        error->tag = 1; /* Kv */
        error->as.c1.v0.tag = 1; /* Denied */
        error->as.c1.v0.as.c1.v0 = (lm_view){(const uint8_t *)"locked", 6};
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    out->as.ok.value = 100;
    return out->status = LM_STATUS_OK;
}
static lm_status host_kv_close(void *ctx, uint64_t db, lm_kv_close_outcome *out) {
    (void)ctx;
    if (db != 100) return out->status = LM_STATUS_FATAL;
    return out->status = LM_STATUS_OK;
}
static int slot_of(lm_view key) {
    for (int i = 0; i < SLOTS; i++)
        if (slots[i].used && slots[i].length == key.length &&
            memcmp(slots[i].key, key.data, key.length) == 0)
            return i;
    return -1;
}
static lm_status host_kv_put(void *ctx, uint64_t db, lm_view key, int64_t value,
                             lm_kv_put_outcome *out) {
    (void)ctx;
    if (db != 100 || key.length >= sizeof slots[0].key) return out->status = LM_STATUS_FATAL;
    int i = slot_of(key);
    if (i < 0)
        for (i = 0; i < SLOTS && slots[i].used; i++) {
        }
    if (i == SLOTS) return out->status = LM_STATUS_FATAL;
    memcpy(slots[i].key, key.data, key.length);
    slots[i].length = key.length;
    slots[i].value = value;
    slots[i].used = 1;
    return out->status = LM_STATUS_OK;
}
static lm_status host_kv_get(void *ctx, uint64_t db, lm_view key, lm_kv_get_outcome *out) {
    (void)ctx;
    if (db != 100) return out->status = LM_STATUS_FATAL;
    int i = slot_of(key);
    if (i < 0) {
        memset(out, 0, sizeof *out);
        kv_error *error = &out->as.declared.error;
        error->tag = 1; /* Kv */
        error->as.c1.v0.tag = 2; /* Missing */
        return out->status = LM_STATUS_DECLARED_ERROR;
    }
    out->as.ok.value = slots[i].value;
    return out->status = LM_STATUS_OK;
}

int main(void) {
    lm_host host = {
        .host_log_line = host_log_line,
        .host_kv_open = host_kv_open,
        .host_kv_close = host_kv_close,
        .host_kv_put = host_kv_put,
        .host_kv_get = host_kv_get,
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
    return (int)out.as.ok.value;
}
`,
    'store/host/ts/driver.ts': `import { platformRun, setHost } from '../../laminar_generated/program.js';

declare const process: { stdout: { write(text: string): void }; exitCode: number };

setHost({ stdout: (text) => process.stdout.write(text) });
process.exitCode = platformRun();
`,
    'store/host/ts/host.ts': `import { LaminarThrow } from '../../laminar_generated/errors.js';

declare const process: { stdout: { write(text: string): void } };
const entries = new Map<string, number>();
const own = (db: bigint) => {
    if (db !== 100n) throw Error(\`not a handle of this package: \${db}\`);
};

export const log_line = (text: string): null => {
    process.stdout.write(\`\${text}\\n\`);
    return null;
};
export function kv_open(name: string): bigint {
    if (name === 'locked') throw new LaminarThrow({ tag: 'Kv', items: [{ tag: 'Denied', items: ['locked'] }] });
    return 100n;
}
export function kv_close(db: bigint): null {
    own(db);
    return null;
}
export function kv_put(db: bigint, key: string, value: number): null {
    own(db);
    entries.set(key, value);
    return null;
}
export function kv_get(db: bigint, key: string): number {
    own(db);
    const value = entries.get(key);
    if (value === undefined) throw new LaminarThrow({ tag: 'Kv', items: [{ tag: 'Missing' }] });
    return value;
}
`,
};

export const composite: Files = { ...packages, ...HOSTS };
