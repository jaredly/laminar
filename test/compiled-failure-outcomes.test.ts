import { executionEnabled } from './backend/backends.ts';
import { expect, it } from 'bun:test';
import { detectTarget } from '../src/backend/host.ts';
import { runCompiledTests } from '../src/compiled-test-runner.ts';
import { legacyTaskSelection } from './platforms/test-host.ts';

(executionEnabled('go') ? it : it.skip)(
    'reports a failed compiled process without replaying it on the reference',
    () => {
        let replayed = 0;
        const source = `// laminar: dual
test "blocked" {
    let channel = chanNew()
    let _ = chanRecv(channel)
    ()
}`;
        const [report] = runCompiledTests(source, {
            target: detectTarget('go'),
            timeout: 3000,
            platformSelection: legacyTaskSelection(true),
            writeFileSync: () => {
                replayed++;
            },
        });
        expect(report!.failure?.code).toBe('execution-failure');
        expect(report!.failure?.message).toContain('deadlock');
        expect(replayed).toBe(0);
    },
    60000,
);
