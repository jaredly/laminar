// A platform built from others, built and run: every declaration belongs to the package that
// writes it, and the selected platform's adapter implements all of them.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
    buildArtifact,
    emitArtifact,
    emitProject,
    prepareProject,
    runProject,
    type PlatformProjectRequest,
    type PreparedPlatformProject,
} from '@/src/platform-project.ts';
import { foreignName } from '@/src/platform/foreign-names.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { createServiceBinding, freezePlatformSelection } from '@/src/runtime-services.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import { validateBoundary } from '@/src/boundary/validate.ts';
import { backendAvailable } from '../backend/backends.ts';
import { boundNames } from './bound-names.ts';
import {
    APP,
    LOGS,
    LOGS_APP,
    OPERATIONS,
    OUTPUT,
    packages,
    REFERENCE,
    STATUS,
    type Files,
} from './composite/files.ts';

setDefaultTimeout(180_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const cache = { mode: 'disabled' as const };

function workspace(files: Files = packages, app = APP) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-composite-')));
    roots.push(root);
    const write = (more: Files) => {
        for (const [path, text] of Object.entries(more)) {
            mkdirSync(dirname(join(root, path)), { recursive: true });
            writeFileSync(join(root, path), text);
        }
    };
    write({ ...files, 'app/main.lm': app });
    const file = join(root, 'app/main.lm');
    const prepare = (target: string, more: Partial<PlatformProjectRequest> = {}) =>
        prepareProject({
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target,
            typeErrors: 'strict',
            ...more,
        });
    /** As `prepare`, without looking for a toolchain. */
    const check = (target: string) => prepare(target, { resolveTarget: contractCheckTarget });
    return { root, file, write, prepare, check, at: (path: string) => join(root, path) };
}
/** Every file below a directory, by relative path. */
const listing = (root: string) =>
    readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory())
        .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
        .sort();

for (const [target, backend] of [
    ['ts', 'ts'],
    ['native', 'native'],
    ['go', 'go'],
] as const)
    test.skipIf(!backendAvailable(backend))(`a composite builds and runs on ${target}`, () => {
        const w = workspace();
        const before = ['fs', 'net'].map((name) => listing(w.at(name)));
        for (const optimize of [false, true])
            expect(runProject(w.prepare(target), { optimize, cache })).toEqual({
                status: STATUS,
                stdout: OUTPUT,
                stderr: '',
            });
        // Generated files are the selected platform's; what it uses may be shared or read-only.
        expect(['fs', 'net'].map((name) => listing(w.at(name)))).toEqual(before);
        if (target !== 'native')
            expect(listing(w.at('shop')).join()).toContain('laminar_generated/');
    });

test('the reference interface names equally named types after their packages', () => {
    const w = workspace();
    const manifest = JSON.parse(packages['shop/platform.json']!);
    manifest.adapters['ts-node'] = REFERENCE.adapter;
    w.write({ 'shop/platform.json': JSON.stringify(manifest), ...REFERENCE.files });
    const run = runProject(w.prepare('ts'), { cache });
    expect(run).toEqual({ status: STATUS, stdout: OUTPUT, stderr: '' });
});

test('direct Wasm runs a composite without resources and refuses one with them', () => {
    const w = workspace(LOGS, LOGS_APP);
    expect(runProject(w.prepare('wasm'), { cache })).toEqual({
        status: 0,
        stdout: 'fs(7): a\nnet(!): b\n',
        stderr: '',
    });
    w.write({
        'logs/platform.lm': LOGS['logs/platform.lm']!.replace(
            '"../fs" [Log]',
            '"../fs" [Log, Conn, Entry]',
        ),
    });
    expect(() => emitProject(w.check('wasm'))).toThrow('boundary/resource-abi');
});

const bound = (project: PreparedPlatformProject) => boundNames(project.spec.bindings);

test('a host names a dependency operation by the alias, in the style of each language', () => {
    const w = workspace();
    const own = (name: string) =>
        `local:${name.replace(/^(fs|net)\./, '$1/').replace(/^Log/, 'shop/Log')}`;
    for (const [target, profile] of [
        ['native', 'c-native'],
        ['go', 'go-native'],
        ['ts', 'ts-node'],
    ] as const)
        expect(bound(w.check(target))).toEqual(
            Object.fromEntries(OPERATIONS.map((name) => [own(name), foreignName(name, profile)!])),
        );
    // Three modules are called `Log`, and each has a name of its own.
    expect(bound(w.check('native'))).toMatchObject({
        'local:shop/Log.line': 'log_line',
        'local:fs/Log.line': 'fs_log_line',
        'local:net/Log.line': 'net_log_line',
    });
    expect(bound(w.check('go'))['local:fs/Log.line']).toBe('FsLogLine');
    expect(bound(w.check('ts'))['local:fs/Log.line']).toBe('fsLogLine');
    expect(bound(workspace(LOGS, LOGS_APP).check('wasm'))).toEqual({
        'local:fs/Log.line': 'fsLogLine',
        'local:net/Log.line': 'netLogLine',
    });
});

test('a ts-node host that lacks a dependency operation is told its name', () => {
    const w = workspace();
    const host = packages['shop/host/ts/host.ts']!;
    w.write({ 'shop/host/ts/host.ts': host.replace('const fsLogLine =', 'const fsLine =') });
    const run = runProject(w.prepare('ts'), { cache });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('the host does not export `fsLogLine` for `Log.line`');
});

test('declarations keep the owner that declares them, down to the wire', () => {
    const project = workspace().check('native');
    const boundary = project.validate();
    if (!boundary.ok) throw Error(JSON.stringify(boundary.diagnostics));
    const resources = [...boundary.value.wireTypes.nodes.values()].flatMap(({ shape }) =>
        shape.tag === 'resource' ? [shape] : [],
    );
    expect(resources.map((one) => one.ownerId).sort()).toEqual(['local:fs', 'local:net']);
    expect(resources.map((one) => one.identity).sort()).toEqual(project.authorizedResources);
    expect(project.authorizedResources).toHaveLength(2);
    expect(boundary.value.ownerId).toBe('local:shop');
    expect(project.runtimeAuthority.bindings.map((one) => one.ownerId)).toEqual(['local:fs']);

    // Another package's operation cannot pass as one of these, nor a false owner.
    const operations = project.spec.operations.map((one) => ({ ...one, ownerId: 'local:shop' }));
    const relabeled = validateBoundary(project.program, { ...project.spec, operations });
    expect(relabeled.ok || relabeled.diagnostics.map((one) => one.code)).toContain(
        'boundary/invalid-operation',
    );
    const [binding] = project.runtimeAuthority.bindings;
    const service = { service: binding!.service, version: 1 as const, effects: binding!.effects };
    expect(() => createServiceBinding(binding!.signature, 'local:shop', service)).toThrow(
        'another platform',
    );
    expect(() =>
        createServiceBinding(binding!.signature, 'local:fs', service, ['local:shop']),
    ).toThrow('another platform');
    const narrowed = structuredClone(project.program);
    narrowed.runtimeAuthority = {
        ...narrowed.runtimeAuthority!,
        dependencies: ['local:net'],
    };
    expect(() => verifyTypedProgram(narrowed)).toThrow('Invalid runtime operation authority');
    expect(() =>
        freezePlatformSelection({
            ownerId: 'local:shop',
            authority: narrowed.runtimeAuthority!,
            bindings: new Map(),
        }),
    ).toThrow('another platform');
});

test('runtime services of a dependency are named by its package', () => {
    const w = workspace();
    const refusal = (from: string, to: string) => {
        w.write({ 'shop/platform.json': packages['shop/platform.json']!.replaceAll(from, to) });
        return () => w.check('native');
    };
    const quoted = '"local:fs/Term.show"';
    expect(refusal(quoted, '"Term.show"')).toThrow('Unknown platform runtime operation Term.show');
    expect(refusal('"local:fs/Term.Show"', '"fs.Term.Show"')).toThrow(
        'Unknown platform runtime effect fs.Term.Show',
    );
    // An operation is a service or the host's, never both or neither.
    const manifest = JSON.parse(packages['shop/platform.json']!);
    const show = 'local:fs/Term.show';
    w.write({ 'shop/platform.json': JSON.stringify(manifest) });
    expect(bound(w.check('native'))).not.toHaveProperty([show]);
    manifest.adapters['c-native'].runtimeServices.operations = {};
    w.write({ 'shop/platform.json': JSON.stringify(manifest) });
    expect(bound(w.check('native'))).toHaveProperty([show], 'fs_term_show');
});

test('every file of a used package is in the build key, also through a symlink', () => {
    const w = workspace();
    renameSync(w.at('fs'), w.at('elsewhere'));
    symlinkSync('elsewhere', w.at('fs'));
    let count = 0;
    const key = () =>
        emitArtifact(w.check('native'), { destination: w.at(`out${count++}`), cache })
            .assemblyFingerprint;
    const original = key();
    expect(key()).toBe(original);
    const edits: [string, string, string][] = [
        ['fs/platform.lm', 'exposes [Conn', '// edited\nexposes [Conn'],
        ['fs/platform.json', 'host/missing.c', 'host/absent.c'],
        ['fs/Conn.lm', 'impl Conn', '// edited\nimpl Conn'],
        ['fs/Log.lm', 'impl Log', '// edited\nimpl Log'],
        // Nothing lists or loads this one.
        ['fs/Extra.lm', 'hosted shred', 'hosted shredder'],
        ['net/platform.lm', 'exposes [Conn', '// edited\nexposes [Conn'],
        ['net/platform.json', '"entries": []', '"entries": ["main"]'],
        ['net/Log.lm', 'impl Log', '// edited\nimpl Log'],
    ];
    const keys = new Set([original]);
    for (const [path, from, to] of edits) {
        const text = packages[path]!;
        expect(text).toContain(from);
        w.write({ [path]: text.replace(from, to) });
        keys.add(key());
        w.write({ [path]: text });
    }
    expect(keys.size).toBe(edits.length + 1);
    expect(key()).toBe(original);
    // Its host files are never used, and need not exist.
    w.write({ 'fs/host/missing.c': '#error never compiled\n' });
    expect(key()).toBe(original);
    // The link itself does not count, only what is behind it.
    rmSync(w.at('fs'));
    renameSync(w.at('elsewhere'), w.at('fs'));
    expect(key()).toBe(original);
    expect(existsSync(w.at('fs/laminar_generated'))).toBe(false);
});

test('a build is cached until a used package changes', () => {
    const w = workspace();
    const build = (destination: string) =>
        buildArtifact(w.prepare('ts'), {
            destination: w.at(destination),
            cache: { mode: 'enabled', directory: w.at('cache'), salt: '' },
        }).cacheStatus;
    expect(build('one')).not.toBe('hit');
    expect(build('two')).toBe('hit');
    w.write({ 'net/Entry.lm': `// edited\n${packages['net/Entry.lm']}` });
    expect(build('three')).not.toBe('hit');
});

test('the command line builds, runs and tests an application of a composite', () => {
    const w = workspace(packages, `${APP}\ntest "arithmetic" {\n    assertEqual(1 + 1, 2)\n}\n`);
    const cli = (...args: string[]) =>
        spawnSync(process.execPath, [join(import.meta.dir, '../../cli/laminar.ts'), ...args], {
            encoding: 'utf8',
            env: { ...process.env, LAMINAR_BUILD_CACHE: '0' },
        });
    expect(cli('check', w.file)).toMatchObject({ status: 0, stderr: '' });
    expect(cli('run', w.file, '--target', 'ts')).toMatchObject({ status: STATUS, stdout: OUTPUT });
    const built = cli('build', w.file, '--target', 'ts', '-o', w.at('built'));
    expect(built).toMatchObject({ status: 0, stderr: '' });
    // Tests run on the evaluator, without the platform's host.
    const tested = cli('test', w.file);
    expect([tested.status, tested.stderr]).toEqual([0, '']);
    expect(tested.stdout).toContain('arithmetic');
});

test('same-named effects of two packages are named by their package in diagnostics', () => {
    // `fs` and `net` both declare `Log.Write`; the application grants only one of them.
    const w = workspace(
        LOGS,
        `app { pf: platform "../logs" }
import pf.FsLog
import pf.NetLog
main :: () ={!FsLog.Write}> ()
fn main() {
    NetLog.line(Loud("a"), "b")
}
`,
    );
    let diagnostics: { code: string; message: string }[] = [];
    try {
        w.check('wasm');
    } catch (error) {
        diagnostics = (error as { diagnostics: typeof diagnostics }).diagnostics.map(
            ({ code, message }) => ({ code, message }),
        );
    }
    expect(diagnostics).toEqual([
        {
            code: 'undeclared-effect',
            message:
                'This can perform `local:net/Log.Write`, which is not among the effects allowed here: `!local:fs/Log.Write`',
        },
    ]);
});
