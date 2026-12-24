import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executionEnabled } from '../backend/backends.ts';

// A boundary entry prints its error union through a printer that prints a String. That printer
// is kept only if the string runtime it calls is defined, so the program builds and prints.
const source = `fn fill(i, mut ~v) { if i == Vector.size(~v) then () else {
  v[i] := dup(i)
  fill(i + 1, ~v)
} }
fn sum(i, mut ~v, acc) { if i == Vector.size(~v) then acc else sum(i + 1, ~v, acc + dup(~v[i])) }
{
    let mut v = Vector.array(100, 0)
    fill(0, ~v)
    let s = sum(0, ~v, 0)
    Console.print("\${s}")
}
`;

describe.skipIf(!executionEnabled('go'))('Go string runtime for boundary prints', () => {
    it('builds and prints a program whose boundary error union prints a String', () => {
        const dir = mkdtempSync(join(tmpdir(), 'laminar-go-string-'));
        try {
            const file = join(dir, 'vector-sum.lm');
            writeFileSync(file, source);
            const run = (target: string) => {
                const result = spawnSync(
                    process.execPath,
                    [
                        join(import.meta.dir, '../../cli/laminar.ts'),
                        'run',
                        file,
                        '--target',
                        target,
                    ],
                    { encoding: 'utf8', timeout: 110_000 },
                );
                expect(result.status, `${target}\n${result.stderr}`).toBe(0);
                return result.stdout;
            };
            expect(run('reference')).toBe('4950\n');
            expect(run('go')).toBe('4950\n');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
        // Two CLI processes and a Go build, which can take over the default 5 s on a busy machine.
    }, 120_000);
});
