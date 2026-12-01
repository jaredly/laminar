import { executionEnabled } from './backend/backends.ts';
import {expect, it} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {detectTarget} from '../src/backend/host.ts';
import {runCompiledTests} from '../src/compiled-test-runner.ts';

(executionEnabled('go') ? it : it.skip)('reports a failed process without replaying its side effects on the reference', () => {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-no-replay-'));
    const path = join(directory, 'written');
    let replayed = 0;
    try {
        const source = `// laminar: dual
test "blocked" {
    writeFile(${JSON.stringify(path)}, [:0:])
    let channel = chanNew()
    let _ = chanRecv(channel)
    ()
}`;
        const [report] = runCompiledTests(source, {
            target: detectTarget('go'), timeout: 3000,
            writeFileSync: () => {replayed++;},
        });
        expect([...readFileSync(path)]).toEqual([0]);
        expect(report!.failure?.code).toBe('execution-failure');
        expect(report!.failure?.message).toContain('deadlock');
        expect(replayed).toBe(0);
    } finally {rmSync(directory, {recursive: true, force: true});}
}, 60000);
