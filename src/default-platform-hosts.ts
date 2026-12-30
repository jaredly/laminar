// Host startup files for the bundled package's assembled products. They are staged through
// the ordinary boundary materializer and work without a checkout or generated sample assets.
import { stackGuardSource } from './backends/c/stack-guard.ts';
import type { AssemblyFile } from './boundary/index.ts';

const cDriver = `#include "./laminar_generated/bindings.h"

static int run(lm_host host) {
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) return 70;
    lm_platform_run_outcome out = {0};
    lm_status status = platform_run(instance, &out);
    int code = status == LM_STATUS_OK ? (int)out.as.ok.value : 70;
    if (out.owner.release) out.owner.release(out.owner.context);
    if (lm_destroy(instance) != LM_STATUS_OK) return 70;
    return code;
}
`;

const files: Record<string, string> = {
    'host/c/main.c': cDriver + 'int main(void) { return run((lm_host){0}); }\n',
    // This `main` is the compiler's own, so its process may take a signal handler.
    'host/c/stack-guard.c': stackGuardSource,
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
    out := instance.PlatformRun()
    destroyed := instance.Destroy()
    if out.Status != bindings.StatusOk || destroyed != nil { return 70 }
    return int(out.Value)
}

func main() { os.Exit(run()) }
`,
    'host/ts-node/index.ts': `import { platformRun, setHost } from './laminar_generated/program.js';

declare const process: {
    stdout: { write(text: string): void };
    stderr: { write(text: string): void };
    exitCode: number;
};

setHost({ stdout: (text) => process.stdout.write(text) });
try {
    process.exitCode = Number(platformRun());
} catch (error) {
    process.stderr.write(String(error) + '\\n');
    process.exitCode = 70;
}
`,
    'host/ts-browser/index.ts': `import { platformRun, setHost } from './laminar_generated/program.js';

export function run(stdout: (text: string) => void): number {
    setHost({ stdout });
    return Number(platformRun());
}
`,
    // The page appends output with textContent, never innerHTML.
    'host/ts-browser/index.html': `<!doctype html>
<meta charset="utf-8">
<title>Laminar</title>
<pre id="output"></pre>
<script type="module">
import { run } from './index.js';

const output = document.getElementById('output');
const append = (text) => {
    output.textContent += text;
};
try {
    await run(append);
} catch (error) {
    append('\\nError: ' + String(error) + '\\n');
}
</script>
`,
};

export const defaultPlatformHostFiles: readonly AssemblyFile[] = Object.entries(files).map(
    ([path, text]) => ({ path, bytes: new TextEncoder().encode(text) }),
);
