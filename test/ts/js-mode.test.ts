// Phase 1 of docs/plans/browser-platform-general.md: JavaScript-mode lowering must produce plain
// JavaScript, because `compileTsJavaScript` evaluates it with `new Function` (no transpiler). A
// hosted operation returning a platform resource (like `Canvas.create`) used to emit the
// TypeScript assertion `as const` into that text, which `new Function` rejects.
import { expect, it } from 'bun:test';
import { lowerTs } from '../../src/backends/ts/lower.ts';
import { compileTsJavaScript } from '../../src/backends/ts/javascript.ts';
import { checkPlaygroundSource } from '../../web/platform.ts';
import { registerBundledPlatform } from '../../web/bundled-platforms.ts';
import '../../web/bundled-platform-files.ts';

// A tiny ABI-2 platform whose one hosted operation returns a resource handle.
registerBundledPlatform('js-mode-test', {
    'platform.json': JSON.stringify({
        schemaVersion: 1,
        id: 'local:js-mode-test',
        root: '.',
        modules: ['Canvas'],
        entries: ['main'],
        adapters: [
            {
                id: 'local:js-mode-test/ts-node',
                profile: 'ts-node',
                abiVersion: 2,
                operations: { 'Canvas.create': 'create', 'Canvas.release': 'release' },
                exports: { main: 'main' },
                assembly: { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
            },
        ],
    }),
    'platform.lm':
        'platform "local:js-mode-test"\nrequires { main :: () => Int }\nexposes [Canvas]\n',
    'host.ts': 'export {};\n',
    'Canvas.lm':
        'type resource Canvas\n\nimpl Canvas {\n    hosted create :: (Int, Int) => mut Canvas\n    hosted release :: (mut Canvas) => ()\n}\n',
});

const APP = `// laminar: dual
app { pf: platform "./platforms/js-mode-test" }
import pf.Canvas

fn main() {
    let mut canvas = Canvas.create(4, 3)
    Canvas.release(canvas)
    0
}
`;

const checked = checkPlaygroundSource(APP);

it('keeps TypeScript assertions out of JavaScript-mode output', () => {
    const hostOperations = checked.hosted!.hostOperations;
    const typed = lowerTs(checked.program, { hostOperations });
    const js = lowerTs(checked.program, { hostOperations, javascript: true });
    // The typed output still pins the resource wrapper's items; the JS output does not.
    expect(typed.code).toContain('as const');
    expect(js.code).not.toContain(' as const');
    expect(js.code).not.toContain(' as any');
});

it('evaluates JavaScript-mode output with new Function and sees the handle', () => {
    const seen: unknown[] = [];
    const compiled = compileTsJavaScript(
        checked.program,
        { suspending: true, hostOperations: checked.hosted!.hostOperations },
        {
            create(width: unknown, height: unknown) {
                seen.push([width, height]);
                return 42n;
            },
            release(handle: unknown) {
                seen.push(handle);
            },
        },
    );
    const result = compiled.program.startProgram({}).next();
    expect(result).toMatchObject({ done: true, value: 0 });
    // The host sees plain arguments and the very handle it returned, back at release.
    expect(seen).toEqual([[4, 3], 42n]);
});
