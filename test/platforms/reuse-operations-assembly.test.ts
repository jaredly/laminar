import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildArtifact, emitArtifact, prepareProject, runProject } from '@/src/platform-project.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';

setDefaultTimeout(60_000);
const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const app = `app { pf: platform "../consumer" }
import pf.LeftLog
import pf.RightLog
main :: () ={!LeftLog.Write, !RightLog.Write, RightLog.Failure}> ()
fn main() {
    LeftLog.line(Loud(3))
    RightLog.line(Loud("hi"))
}
`;
const helperPath = 'consumer/host/ts/laminar_generated/operations/left.ts';
const hostPath = 'left/custom/server/api/ops.ts';
const hostText = (name: string, error: boolean) => `
import { LaminarThrow, LifecycleError } from '../laminar_generated/program.js';
import { LmLogLineArg0__is, type LmLogLineArg0 } from '../laminar_generated/bindings.js';

// Accessing a runtime export at initialization must not depend on the program finishing first.
export const checkedError = LaminarThrow;
export const lifecycleError = LifecycleError;
export const name = ${JSON.stringify(name)};
declare const process: { stdout: { write(text: string): void } };
export function logLine(level: LmLogLineArg0): null {
    process.stdout.write(name + ':' + (LmLogLineArg0__is.Loud(level) ? level.items[0] : JSON.stringify(level)) + '\\n');
    ${error ? "throw new checkedError({ tag: 'Disconnected' });" : 'return null;'}
}
`;

function workspace(abiVersion = 2) {
    const root = mkdtempSync(join(tmpdir(), 'laminar-operations-assembly-'));
    roots.push(root);
    const at = (path: string) => join(root, path);
    const write = (path: string, content: string) => {
        mkdirSync(dirname(at(path)), { recursive: true });
        writeFileSync(at(path), content);
    };
    for (const provider of ['left', 'right']) {
        const left = provider === 'left';
        write(
            `${provider}/platform.json`,
            JSON.stringify({
                schemaVersion: 2,
                id: `local:${provider}-provider`,
                modules: ['Log'],
                entries: [],
                adapters: {
                    'ts-node': {
                        abiVersion,
                        ...(left
                            ? {
                                  assembly: {
                                      module: 'custom/server',
                                      entry: 'entry.ts',
                                      operations: 'api/ops.ts',
                                  },
                              }
                            : {}),
                    },
                },
            }),
        );
        write(
            `${provider}/platform.lm`,
            `platform "local:${provider}-provider"
requires { main :: () => () }
exposes [Log]
`,
        );
        write(
            `${provider}/Log.lm`,
            `type Log = []
impl Log {
    effect Write
    alias Level = [Quiet, Loud(${left ? 'Int' : 'String'})]
    ${left ? 'hosted line :: (Level) ={!Write}> ()' : 'alias Failure = [Disconnected]\n    hosted line :: (Level) ={!Write, Failure}> ()'}
}
`,
        );
        // An authored entry and the provider's prior generated output must not get staged.
        if (left) {
            write(hostPath, hostText(provider, false));
            write(
                'left/custom/server/entry.ts',
                "export const entry = 0; throw Error('provider entry ran');",
            );
            write('left/custom/server/laminar_generated/program.ts', 'export const stale = true;');
        } else {
            write(
                'right/host/ts/host.ts',
                hostText(provider, true).replaceAll('../laminar_generated', './laminar_generated'),
            );
            write('right/host/ts/driver.ts', "throw Error('provider entry ran');");
        }
    }
    write(
        'consumer/platform.json',
        JSON.stringify({
            schemaVersion: 2,
            id: 'local:consumer',
            modules: [],
            entries: ['platformRun'],
            adapters: { 'ts-node': { abiVersion, reuseOperations: ['left', 'right'] } },
        }),
    );
    write(
        'consumer/platform.lm',
        `platform "local:consumer"
uses {
    left: "../left" [Log]
    right: "../right" [Log]
}
requires { main :: () ={!LeftLog.Write, !RightLog.Write, RightLog.Failure}> () }
exposes [left.Log as LeftLog, right.Log as RightLog]
`,
    );
    write(
        'consumer/entry.lm',
        `fn platformRun() {
    try {
        main()
        0
    } catch {
        Disconnected -> 7
    }
}
()
`,
    );
    write(
        'consumer/host/ts/driver.ts',
        `
import { LaminarThrow, LifecycleError, platformRun } from './laminar_generated/program.js';
import { checkedError, lifecycleError, name } from './laminar_generated/operations/left.js';
import { checkedError as rightError } from './laminar_generated/operations/right.js';
if (name !== 'left' || checkedError !== LaminarThrow || rightError !== LaminarThrow || lifecycleError !== LifecycleError) throw Error('wrong provider runtime');
declare const process: { exitCode: number };
process.exitCode = platformRun();
`,
    );
    const file = at('app/main.lm');
    write('app/main.lm', app);
    const project = () =>
        prepareProject({
            file,
            text: app,
            sourceId: file,
            target: 'ts',
            typeErrors: 'strict',
            resolveTarget: contractCheckTarget,
        });
    const build = (name: string) =>
        buildArtifact(project(), { destination: at(name), cache: { mode: 'disabled' } });
    return { at, write, project, build };
}

test.each([1, 2])('reuses two operations modules with shared generated values on ABI %i', (abi) => {
    const w = workspace(abi);
    expect(
        runProject(w.project(), { destination: w.at('dist'), cache: { mode: 'disabled' } }),
    ).toEqual({
        status: 7,
        stdout: 'left:3\nright:hi\n',
        stderr: '',
    });
    expect(readFileSync(w.at(helperPath), 'utf8')).toContain(
        '../providers/left/custom/server/api/ops.js',
    );
    const staged = 'host/ts/laminar_generated/providers/left/custom/server/';
    expect(readFileSync(w.at(`dist/${staged}api/ops.ts`), 'utf8')).toBe(hostText('left', false));
    expect(existsSync(w.at(`dist/${staged}entry.ts`))).toBe(false);
    expect(readFileSync(w.at(`dist/${staged}laminar_generated/program.ts`), 'utf8')).not.toContain(
        'stale',
    );
    expect(existsSync(w.at('right/host/ts/laminar_generated'))).toBe(false);
});

test('reused source bytes affect the build key while the provider entry does not', () => {
    const w = workspace();
    const original = w.build('original').assemblyFingerprint;
    w.write('left/custom/server/entry.ts', "throw Error('different excluded entry');");
    expect(w.build('entry-edited').assemblyFingerprint).toBe(original);
    w.write(hostPath, `${hostText('left', false)}\nexport const extra = true;\n`);
    expect(w.build('provider-edited').assemblyFingerprint).not.toBe(original);
});

test('refreshes the editor mirror when a provider source or reuse is removed', () => {
    const w = workspace();
    const emit = (name: string) => emitArtifact(w.project(), { destination: w.at(name) });
    const extra = 'custom/server/api/extra.ts';
    const copy = `consumer/host/ts/laminar_generated/providers/left/${extra}`;
    w.write(`left/${extra}`, 'export const extra = true;');
    emit('original');
    expect(existsSync(w.at(copy))).toBe(true);
    const unrelated = 'consumer/host/ts/laminar_generated/operations/untracked.ts';
    w.write(unrelated, 'export {};');
    rmSync(w.at(`left/${extra}`));
    emit('source-removed');
    expect(existsSync(w.at(copy))).toBe(false);
    expect(existsSync(w.at(helperPath))).toBe(true);

    const manifest = 'consumer/platform.json';
    const config = JSON.parse(readFileSync(w.at(manifest), 'utf8'));
    delete config.adapters['ts-node'].reuseOperations;
    w.write(manifest, JSON.stringify(config));
    w.write(
        'consumer/host/ts/host.ts',
        'export const leftLogLine = () => null, rightLogLine = () => null;',
    );
    emit('reuse-removed');
    expect(existsSync(w.at(helperPath))).toBe(false);
    expect(existsSync(w.at(unrelated))).toBe(true);
    expect(existsSync(w.at('consumer/host/ts/laminar_generated/program.ts'))).toBe(true);
    expect(existsSync(w.at('consumer/host/ts/laminar_generated/operations.ts'))).toBe(false);
    expect(existsSync(w.at('consumer/host/ts/laminar_generated/runtime.ts'))).toBe(false);
});

test('reports missing and duplicate implementations with the provider owner and alias', () => {
    const missing = workspace();
    missing.write(
        hostPath,
        hostText('left', false).replace('function logLine', 'function wrongName'),
    );
    expect(() => missing.build('missing')).toThrow(
        /local:left-provider \(uses alias left\).*does not export logLine/,
    );
    const duplicate = workspace();
    duplicate.write('consumer/host/ts/host.ts', 'export const leftLogLine = () => null;');
    expect(() => duplicate.build('duplicate')).toThrow(
        /Duplicate operation leftLogLine.*local:left-provider \(uses alias left\).*local:consumer/,
    );
});

test.each([
    "export { entry } from '../entry.js';",
    "export { platformRun } from '../laminar_generated/program.js';",
])('rejects a provider dependency on its entry: %s', (line) => {
    const w = workspace();
    w.write(hostPath, `${hostText('left', false)}\n${line}\n`);
    expect(() => w.build('invalid')).toThrow(
        /Cannot find module '\.\.\/entry\.js'|no exported member 'platformRun'/,
    );
});
