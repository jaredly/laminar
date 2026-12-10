// Stage 0 of docs/plans/no-builtin-effects.md. Pins which ambient effectful globals exist and
// which examples still call them, so later stages cannot forget a user. Deleted in Stage 5.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { compatibilityOperationEffects } from '../../src/compatibility-platform.ts';
import { builtinSourceInventory } from '../../src/frontend/builtin-modules.ts';

const examplesDir = new URL('../../examples/', import.meta.url);

// `heapsize` is a compatibility operation but is not part of this removal.
const ambientEffectful = builtinSourceInventory
    .filter((entry) => entry.visibility === 'global' && entry.native in compatibilityOperationEffects)
    .map((entry) => entry.native)
    .filter((name) => name !== 'heapsize')
    .sort();

/** Examples without an `app` header that call the name as a bare function. */
function usersOf(name: string): string[] {
    const call = new RegExp(`(^|[^A-Za-z0-9_.])${name}\\(`);
    return readdirSync(examplesDir)
        .filter((file) => file.endsWith('.lm'))
        .filter((file) => {
            const text = readFileSync(new URL(file, examplesDir), 'utf8');
            return !/^app\b/m.test(text) && call.test(text);
        })
        .sort();
}

const servers = ['server-bounded.lm', 'server-pool.lm', 'server-workers.lm', 'server.lm'];
const expected: Record<string, string[]> = {
    accept: servers,
    chanNew: servers,
    chanRecv: servers,
    chanSend: servers,
    closeHandle: servers,
    getInput: ['guess-my-number.lm', 'tic-tac-toe-pure.lm', 'tic-tac-toe.lm'],
    listen: servers,
    print: [
        'errors.lm',
        'flow.lm',
        'guess-my-number.lm',
        'mandelbrot-pure.lm',
        'mandelbrot.lm',
        ...servers,
        'snake.lm',
        'tic-tac-toe-pure.lm',
        'tic-tac-toe.lm',
    ].sort(),
    random: ['snake.lm'],
    readBytes: [],
    recv: servers,
    send: servers,
    sleep: servers,
    spawn: servers,
    waitKey: ['snake.lm'],
    write: ['snake.lm'],
    writeBytes: [],
    writeFile: ['mandelbrot-pure.lm', 'mandelbrot.lm'],
};

test('the ambient effectful globals are exactly the documented set', () => {
    expect(ambientEffectful).toEqual(Object.keys(expected).sort());
});

test('platformless examples use exactly the documented effectful globals', () => {
    const actual = Object.fromEntries(ambientEffectful.map((name) => [name, usersOf(name)]));
    expect(actual).toEqual(expected);
});
