/**
 * Check a benchmark source as an application of the corpus platform. The harness in `build.ts`
 * performs the same steps with modules loaded from `LAMINAR_BENCH_COMPILER_ROOT`; tests call
 * this helper so reference execution uses the same checked program shape.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { goTarget } from '../../src/backend/target.ts';
import { MemoryModuleHost } from '../../src/modules.ts';
import { preparePlatformProject } from '../../src/platform.ts';
import type { TypedProgram } from '../../src/typed-ir/typed-ir.ts';

const directory = new URL('.', import.meta.url).pathname;
const platformRoot = join(directory, 'platform');
const read = (name: string) => readFileSync(join(platformRoot, name), 'utf8');
const contract = {
    id: join(platformRoot, 'platform.lm'),
    path: join(platformRoot, 'platform.lm'),
    text: read('platform.lm'),
};
const config = {
    id: join(platformRoot, 'platform.json'),
    path: join(platformRoot, 'platform.json'),
    text: read('platform.json'),
};
const host = new MemoryModuleHost({
    [contract.path]: contract.text,
    [config.path]: config.text,
    [join(platformRoot, 'Console.lm')]: read('Console.lm'),
});

/** The verified program for a corpus source (concatenated `io.lm` + workload). */
export function checkBenchmarkSource(source: string): TypedProgram {
    const path = join(directory, 'laminar', 'main.lm');
    return preparePlatformProject({
        root: { id: path, path, text: source },
        contract,
        config,
        host,
        profile: 'go-native',
        target: goTarget('test'),
        typeErrors: 'strict',
    }).program;
}
