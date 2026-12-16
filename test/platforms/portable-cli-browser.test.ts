// Phase 5 of docs/plans/browser-platform-general.md: the `portable-cli` package runs in the
// playground on both in-process engines. The app checks against the bundled package, the browser
// host maps `Console.line` to stdout on each engine, and the exit status reaches the console
// event exactly as the default console host publishes it.
import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserHost } from '../../examples/platforms/portable-cli/host/browser/host.ts';
import { createBrowserHostAdapter } from '../../src/browser-host-adapter.ts';
import { browserPlatform } from '../../web/browser-platforms.ts';
import { checkPlaygroundSource } from '../../web/platform.ts';
import { compileTsJavaScript } from '../../src/backends/ts/javascript.ts';
import { startTypedProgram } from '../../src/eval-typed.ts';
// Registers the bundled platforms the strict check and the runners resolve.
import '../../web/bundled-platform-files.ts';

const appPath = '/playground/platforms/portable-cli/apps/hello.lm';
const appSource = readFileSync(
    join(import.meta.dir, '../../examples/platforms/portable-cli/apps/hello.lm'),
    'utf8',
);
const greeting = 'hello from Laminar — C and Go\n';

/**
 * A fake worker context over one shared stdout collector. The host's plain operations go through
 * the shared adapter, which derives both engines' bindings.
 */
const contextFor = (
    checked: ReturnType<typeof checkPlaygroundSource>,
    stdout: (text: string) => void,
) => {
    const events: unknown[] = [];
    const run = browserHost.createHost({
        stdout,
        emit: (event) => events.push(event),
        suspend: (kind, payload) => ({ op: 'platform', kind, payload }),
        operations: checked.hosted!.operations,
        snapshot: undefined,
        args: undefined,
    });
    const adapter = createBrowserHostAdapter(run.operations!, {
        hosted: checked.hosted,
        program: checked.program,
    });
    return { run, adapter, events };
};

it('checks the hello app against the bundled portable-cli package', () => {
    const checked = checkPlaygroundSource(appSource, { path: appPath });
    expect(checked.diagnostics).toEqual([]);
    expect(checked.platform).toBe(true);
    expect(checked.linkedEntry).toBe(true);
    expect(checked.hosted?.platform).toBe('local:portable-cli');
});

it('registers the portable-cli host for the Reference and TypeScript engines', () => {
    const host = browserPlatform('local:portable-cli');
    expect(host).toBeDefined();
    expect(host?.engines).toEqual(['reference', 'ts']);
});

it('runs the hello app on the reference evaluator and publishes the exit status', () => {
    const checked = checkPlaygroundSource(appSource, { path: appPath });
    let output = '';
    const { run, adapter, events } = contextFor(checked, (text) => void (output += text));
    const execution = startTypedProgram(checked.program, {
        foreign: adapter.foreign,
        stdout: (text) => void (output += text),
        maxSteps: Infinity,
    });
    const step = execution.next();
    expect(step).toMatchObject({ done: true, value: 0 });
    expect(output).toBe(greeting);
    run.finishDocument!(step.value, true);
    expect(events).toEqual([{ kind: 'exit', status: 0 }]);
});

it('runs the hello app as compiled TypeScript with the same output', () => {
    const checked = checkPlaygroundSource(appSource, { path: appPath });
    let output = '';
    const { run, adapter, events } = contextFor(checked, (text) => void (output += text));
    const compiled = compileTsJavaScript(
        checked.program,
        { suspending: true, hostOperations: checked.hosted!.hostOperations },
        adapter.hostOperations,
    );
    const execution = compiled.program.startProgram({
        stdout: (text: string) => void (output += text),
    });
    const step = execution.next();
    expect(step).toMatchObject({ done: true });
    expect(output).toBe(greeting);
    run.finishDocument!(step.value, true);
    expect(events).toEqual([{ kind: 'exit', status: 0 }]);
});
