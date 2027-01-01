// Probes which parts of a `checkPlaygroundSource` result survive `structuredClone` (the
// `postMessage` serialization), and what cloning the whole result costs. Phase 6 of the
// playground perf plan uses it to decide what the checker can hand to a runner.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import '../web/bundled-platform-files.ts';
import { checkPlaygroundSource } from '../web/platform.ts';

const documents = [
    ['/playground/platforms/hello-cli/draw.lm', 'examples/platforms/hello-cli/draw.lm'],
    [
        '/playground/platforms/text-game/apps/snake-game.lm',
        'examples/platforms/text-game/apps/snake-game.lm',
    ],
    ['/playground/platforms/hello-cli/main.lm', 'examples/platforms/hello-cli/main.lm'],
    ['/playground/examples/language/bump.lm', 'examples/language/bump.lm'],
] as const;

function cloneMs(value: unknown): number {
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
        const start = performance.now();
        structuredClone(value);
        times.push(performance.now() - start);
    }
    times.shift();
    times.sort((a, b) => a - b);
    return times[times.length >> 1]!;
}

for (const [path, file] of documents) {
    let source: string;
    try {
        source = readFileSync(join(import.meta.dir, '..', file), 'utf8');
    } catch {
        console.log(`skip ${file}`);
        continue;
    }
    const checked = checkPlaygroundSource(source, { path, typeErrors: 'defer' });
    console.log(
        `\n${file}  platform=${checked.platform} diagnostics=${checked.diagnostics.length}`,
    );
    for (const key of Object.keys(checked) as (keyof typeof checked)[]) {
        const value = checked[key];
        try {
            const copy = structuredClone(value);
            const same = isDeepStrictEqual(copy, value);
            console.log(
                `  ${String(key).padEnd(12)} clones ok, ${cloneMs(value).toFixed(1)}ms, deep-strict-equal=${same}`,
            );
        } catch (error) {
            console.log(`  ${String(key).padEnd(12)} FAILS: ${(error as Error).message}`);
        }
    }
    try {
        const whole = cloneMs(checked);
        console.log(`  whole result clones ok, ${whole.toFixed(1)}ms`);
    } catch (error) {
        console.log(`  whole result FAILS: ${(error as Error).message}`);
    }
}
