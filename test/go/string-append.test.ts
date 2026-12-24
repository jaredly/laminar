import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goTarget } from '@/src/backend/target.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';
import { checkedEntry } from '../backend/checked-entry.ts';
import { compileSource } from '../backend/checked-source.ts';
import { appendCases, go } from '../backend/string-append-cases.ts';

const execute = test.skipIf(!executionEnabled('go'));
const compile = (source: string) =>
    compileSource(checkedEntry(source), { target: goTarget('test') }).code;

describe('interpolation that starts with', () => {
    // Go appends in place to a string of 256 bytes or more.
    for (const { name, source, expected } of appendCases(300))
        describe(name, () => {
            test('reference', () => expectRun('reference', source, { expected }));
            execute('go', () => expectRun('go', source, { expected }), 60000);
        });
});

test('only an interpolation that starts with a string appends in place', () => {
    const calls = (body: string) =>
        compile(`fn f(s: String, n: Int): String {${body}}\nf("a", 1)`).includes('appendString');
    expect(calls('"${s}${n}"')).toBe(true);
    expect(calls('"${s}"')).toBe(false);
    expect(calls('"-${s}"')).toBe(false);
    expect(calls('"${n}${s}"')).toBe(false);
    expect(calls('"${(s, n)}-"')).toBe(false);
});

/** Run `main` in a Go test, which vets it, and give what it printed and the bytes it allocated. */
function runMeasured(source: string, flags: string[] = []): { output: string; bytes: number } {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-append-'));
    try {
        writeFileSync(join(directory, 'main.go'), compile(source));
        writeFileSync(
            join(directory, 'main_test.go'),
            `package main

import (
	"fmt"
	"runtime"
	"testing"
)

func TestAllocations(t *testing.T) {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	main()
	runtime.ReadMemStats(&after)
	fmt.Println("allocated", after.TotalAlloc-before.TotalAlloc)
}
`,
        );
        const run = spawnSync(
            'go',
            ['test', '-v', '-count=1', '-vet=all', ...flags, 'main.go', 'main_test.go'],
            { cwd: directory, encoding: 'utf8' },
        );
        expect(run.status, run.stdout + run.stderr).toBe(0);
        return { output: run.stdout, bytes: Number(/allocated (\d+)/.exec(run.stdout)![1]) };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}
const bytesAllocated = (source: string) => runMeasured(source).bytes;

// Copying every time would allocate 50 MB for each string.
execute(
    'an append loop allocates in proportion to its result, not its square',
    () => expect(bytesAllocated(`${go}go(10000, "")`)).toBeLessThan(500_000),
    60000,
);

execute(
    'so do loops that append to two strings in turn, and to a string used once between',
    () => {
        const two = `fn two(n: Int, a: String, b: String): (String, String) {
    if n == 0 { (a, b) } else { two(n - 1, "\${a}x", "\${b}y") }
}
two(10000, "", "")`;
        expect(bytesAllocated(two)).toBeLessThan(1_000_000);
        const between = `${go}fn both(n: Int, line: String, s: String): String {
    if n == 0 { s } else {let once = "\${line}\${n}"\n both(n - 1, line, if once == "" { s } else { "\${s}x" })}
}
both(10000, go(300, ""), "")`;
        expect(bytesAllocated(between)).toBeLessThan(6_000_000);
    },
    120000,
);

execute(
    'tasks that append to one string at once do not race, or see the text of another',
    () => {
        const source = `${go}fn grow(n: Int, s: String, own: String): String {
    if n == 0 { s } else { grow(n - 1, "\${s}\${own}", own) }
}
fn check(shared: String, own: String) {
    let right = "-\${grow(2000, shared, own)}" == "-\${shared}\${grow(2000, "", own)}"
    print(if right { "right" } else { "wrong" })
}
{
    let shared = go(300, "")
    ${['a', 'b', 'c'].map((own) => `spawn(fn () {try {check(shared, "${own}")} catch {IoError(_) -> ()}})`).join('\n')}
    check(shared, "d")
    sleep(1000)
}`;
        const { output } = runMeasured(source, ['-race']);
        expect(output.match(/right|wrong/g)?.join(' ')).toBe('right right right right');
    },
    120000,
);
