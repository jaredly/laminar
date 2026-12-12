// Host startup files for the bundled package's assembled products. They are staged through
// the ordinary boundary materializer and work without a checkout or generated sample assets.
import type { AssemblyFile } from './boundary/index.ts';

const cDriver = `#include "bindings.h"

static int run(lm_host host) {
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) return 70;
    lm_run_outcome out = {0};
    lm_status status = app_run(instance, &out);
    int code = status == LM_STATUS_OK ? (int)out.as.ok.value : 70;
    if (out.owner.release) out.owner.release(out.owner.context);
    if (lm_destroy(instance) != LM_STATUS_OK) return 70;
    return code;
}
`;

// Emscripten's default TTY is line-oriented and changes writes without a newline. These
// adapters pass each UTF-8 view directly to Node or the embedding page instead.
const wasmDriver = (browser: boolean) =>
    cDriver +
    String.raw`#include <emscripten.h>

EM_JS(int, emit_stdout, (const uint8_t *data, size_t length, int newline), {
    try {
        const bytes = HEAPU8.subarray(data, data + length);
        ${
            browser
                ? `Module['laminarWrite'](bytes, newline);`
                : String.raw`const fs = require('node:fs');
        let offset = 0;
        while (offset < bytes.length) {
            const count = fs.writeSync(1, bytes.subarray(offset));
            if (!count) return 0;
            offset += count;
        }
        if (newline && fs.writeSync(1, '\n') !== 1) return 0;`
        }
        return 1;
    } catch { return 0; }
});

#define LM_TEXT(s) ((lm_view){(const uint8_t *)(s), sizeof(s) - 1})
#define CONSOLE_OP(name, newline)                                                                \
    static lm_status name(void *context, lm_view text, lm_##name##_outcome *out) {               \
        (void)context;                                                                           \
        *out = (lm_##name##_outcome){0};                                                          \
        if (emit_stdout(text.data, text.length, newline)) return out->status = LM_STATUS_OK;      \
        out->as.declared.error.tag = 1; /* IoError */                                             \
        out->as.declared.error.as.c1.v0.f_6d657373616765 = LM_TEXT("stdout write failed");         \
        out->as.declared.error.as.c1.v0.f_6f7065726174696f6e = LM_TEXT(#name);                       \
        out->as.declared.error.as.c1.v0.f_7265736f75726365 = LM_TEXT("stdout");                    \
        return out->status = LM_STATUS_DECLARED_ERROR;                                            \
    }

CONSOLE_OP(print, 1)
CONSOLE_OP(write, 0)

${browser ? 'EMSCRIPTEN_KEEPALIVE int laminar_default_start(void)' : 'int main(void)'} {
    return run((lm_host){.host_print = print, .host_write = write});
}
`;

const files: Record<string, string> = {
    'host/c/main.c': cDriver + 'int main(void) { return run((lm_host){0}); }\n',
    'host/c/wasm32.c': wasmDriver(false),
    'host/c/wasm-browser.c': wasmDriver(true),
    'host/go/go.mod': `module laminar_default

go 1.24
`,
    'host/go/go.sum': '',
    'host/go/main.go': `package main

import (
    "os"

    "laminar_default/laminar_generated/bindings"
)

func run() int {
    instance, fatal := bindings.New(struct{}{})
    if fatal != nil { return 70 }
    out := instance.Run()
    destroyed := instance.Destroy()
    if out.Status != bindings.StatusOk || destroyed != nil { return 70 }
    return int(out.Value)
}

func main() { os.Exit(run()) }
`,
    'host/ts-node/index.ts': `import { run, setHost } from '../../laminar_generated/program.js';

declare const process: {
    stdout: { write(text: string): void };
    stderr: { write(text: string): void };
    exitCode: number;
};

setHost({ stdout: (text) => process.stdout.write(text) });
try {
    process.exitCode = Number(run());
} catch (error) {
    process.stderr.write(String(error) + '\\n');
    process.exitCode = 70;
}
`,
    'host/ts-browser/index.ts': `import { run as entry, setHost } from '../../laminar_generated/program.js';

export function run(stdout: (text: string) => void): number {
    setHost({ stdout });
    return Number(entry());
}
`,
    'host/wasm-browser/index.js': String.raw`import createLaminarModule from './program.js';

export async function run(stdout, options = {}) {
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const module = await createLaminarModule({
        ...options,
        laminarWrite: (bytes, newline) => stdout(decoder.decode(bytes) + (newline ? '\n' : '')),
    });
    return module._laminar_default_start();
}
`,
};

export const defaultPlatformHostFiles: readonly AssemblyFile[] = Object.entries(files).map(
    ([path, text]) => ({ path, bytes: new TextEncoder().encode(text) }),
);
