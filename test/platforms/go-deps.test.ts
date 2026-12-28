// Preparing a Go platform's third-party modules: the explicit network step before offline
// assembly. Uses a local file module proxy so the real-Go test needs no network.
import { afterAll, describe, expect, test } from 'bun:test';
import {
    chmodSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompileError } from '@/src/frontend.ts';
import { prepareGoDependencies, type GoToolRunner } from '@/src/go-deps.ts';
import { buildArtifact, prepareProject, runProject } from '@/src/platform-project.ts';
import { backendAvailable } from '../backend/backends.ts';
import { goNativeTarget } from '../boundary/helpers.ts';

const roots: string[] = [];
/** Go's module cache marks directories read-only; make a tree removable before deleting it. */
function removeTree(path: string): void {
    try {
        rmSync(path, { recursive: true, force: true });
    } catch {
        const unlock = (directory: string): void => {
            try {
                chmodSync(directory, 0o755);
            } catch {
                // Ignore entries that vanished or cannot be changed.
            }
            for (const name of readdirSync(directory, { withFileTypes: true })) {
                if (name.isDirectory()) unlock(join(directory, name.name));
            }
        };
        try {
            unlock(path);
        } catch {
            // Already gone or unreadable.
        }
        rmSync(path, { recursive: true, force: true, maxRetries: 5 });
    }
}
afterAll(() => {
    for (const root of roots) removeTree(root);
});

const examples = join(import.meta.dir, '../../examples/platforms');
const hasGo = backendAvailable('go');

/**
 * A copy of the minimal test platform with a Go host that imports an external module. The app
 * is a simple Console.print program.
 */
function goFixture(require = 'example.com/greeting v1.0.0') {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-go-deps-')));
    roots.push(root);
    cpSync(join(examples, 'test-platform'), join(root, 'pf'), { recursive: true });
    mkdirSync(join(root, 'app'));
    const app = join(root, 'app/main.lm');
    writeFileSync(
        app,
        `app { pf: platform "../pf" }
import pf.Console

Console.print("hi")
`,
    );
    const moduleDir = join(root, 'pf/host/go');
    writeFileSync(
        join(moduleDir, 'go.mod'),
        `module testplatform\n\ngo 1.21\n\nrequire ${require}\n`,
    );
    writeFileSync(join(moduleDir, 'go.sum'), '');
    const mainGo = readFileSync(join(moduleDir, 'main.go'), 'utf8');
    writeFileSync(
        join(moduleDir, 'main.go'),
        mainGo
            .replace('"os"\n', '"os"\n\n\t"example.com/greeting"\n')
            .replace(
                'func main() { os.Exit(run()) }',
                'func main() {\n\tfmt.Println(greeting.Text())\n\tos.Exit(run())\n}',
            ),
    );
    return {
        root,
        app,
        text: readFileSync(app, 'utf8'),
        moduleDir,
        at: (name: string) => join(root, name),
    };
}

// ---- A tiny local module proxy (stored zip entries, no compression) -------------------------

const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

function storedZip(entries: readonly { readonly name: string; readonly text: string }[]): Buffer {
    const files = entries.map((entry) => ({
        name: Buffer.from(entry.name),
        data: Buffer.from(entry.text),
    }));
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const file of files) {
        const crc = crc32(file.data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(file.data.length, 18);
        local.writeUInt32LE(file.data.length, 22);
        local.writeUInt16LE(file.name.length, 26);
        locals.push(local, file.name, file.data);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(file.data.length, 20);
        central.writeUInt32LE(file.data.length, 24);
        central.writeUInt16LE(file.name.length, 28);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, file.name);
        offset += local.length + file.name.length + file.data.length;
    }
    const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, ...centrals, end]);
}

function writeProxyModule(root: string, modulePath: string, version: string, text: string) {
    const dir = join(root, ...modulePath.split('/'), '@v');
    mkdirSync(dir, { recursive: true });
    const prefix = `${modulePath}@${version}`;
    writeFileSync(join(dir, `${version}.mod`), `module ${modulePath}\n\ngo 1.21\n`);
    writeFileSync(
        join(dir, `${version}.info`),
        JSON.stringify({ Version: version, Time: '2024-01-01T00:00:00Z' }),
    );
    writeFileSync(
        join(dir, `${version}.zip`),
        storedZip([
            { name: `${prefix}/go.mod`, text: `module ${modulePath}\n\ngo 1.21\n` },
            {
                name: `${prefix}/greeting.go`,
                text: `package greeting\n\nfunc Text() string { return "${text}" }\n`,
            },
        ]),
    );
    const listPath = join(dir, 'list');
    const versions = existsSync(listPath)
        ? new Set(readFileSync(listPath, 'utf8').trim().split('\n').filter(Boolean))
        : new Set<string>();
    versions.add(version);
    writeFileSync(listPath, [...versions].sort().join('\n') + '\n');
}

function proxyWithVersions(): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-go-proxy-')));
    roots.push(root);
    writeProxyModule(root, 'example.com/greeting', 'v1.0.0', 'v1.0.0');
    writeProxyModule(root, 'example.com/greeting', 'v1.0.1', 'v1.0.1');
    return root;
}

const localGoEnv = (proxy: string, moduleCache: string, goCache: string): NodeJS.ProcessEnv => ({
    ...process.env,
    GOPROXY: `file://${proxy}`,
    GOSUMDB: 'off',
    GOMODCACHE: moduleCache,
    GOCACHE: goCache,
});

const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });

describe('Go dependency preparation', () => {
    test('missing vendor names the exact deps command before invoking Go', () => {
        const w = goFixture();
        const project = prepareProject({
            file: w.app,
            text: w.text,
            sourceId: w.app,
            target: 'go',
            typeErrors: 'strict',
            resolveTarget: () => goNativeTarget,
        });
        const command = `laminar deps ${w.app} --target go`;
        expect(() =>
            buildArtifact(project, {
                destination: w.at('out'),
                prepareCommand: command,
                cache: { mode: 'disabled' },
            }),
        ).toThrow(command);
        expect(existsSync(w.at('out'))).toBe(false);
    });

    test('the mocked tool flow downloads, vendors, keeps the network allowed and cleans up', () => {
        const w = goFixture();
        const calls: {
            args: readonly string[];
            env: NodeJS.ProcessEnv;
            stubPresent: boolean;
        }[] = [];
        const run: GoToolRunner = (_command, args, options) => {
            calls.push({
                args,
                env: options.env,
                stubPresent: existsSync(
                    join(w.moduleDir, 'laminar_generated/bindings/bindings.go'),
                ),
            });
            if (args[0] === 'version') return ok('go version go1.24.0 test/arch\n');
            if (args[0] === 'list')
                return { status: 1, stdout: '', stderr: 'inconsistent vendoring' };
            if (args[0] === 'mod' && args[1] === 'download') return ok();
            if (args[0] === 'mod' && args[1] === 'vendor') {
                mkdirSync(join(w.moduleDir, 'vendor'), { recursive: true });
                writeFileSync(join(w.moduleDir, 'vendor/modules.txt'), '# mock\n');
                return ok();
            }
            return { status: 1, stdout: '', stderr: `unexpected go ${args.join(' ')}` };
        };
        const environment = { ...process.env, GOPROXY: 'https://proxy.example.invalid' };
        const first = prepareGoDependencies({
            file: w.app,
            text: w.text,
            environment,
            run,
        });
        expect(first.status).toBe('vendored');
        expect(first.toolchainVersion).toBe('go version go1.24.0 test/arch');
        expect(calls.map((call) => call.args)).toEqual([
            ['version'],
            ['mod', 'download', 'example.com/greeting@v1.0.0'],
            ['mod', 'vendor'],
        ]);
        for (const call of calls) {
            expect(call.env.GOWORK).toBe('off');
            expect(call.env.GOTOOLCHAIN).toBe('local');
            expect(call.env.GOFLAGS).toBe('');
            expect(call.env.GOPROXY).toBe('https://proxy.example.invalid');
        }
        // The package stub is visible to package discovery and removed afterwards.
        expect(calls[1]!.stubPresent).toBe(true);
        expect(calls[2]!.stubPresent).toBe(true);
        expect(existsSync(join(w.moduleDir, 'laminar_generated'))).toBe(false);

        const second = prepareGoDependencies({
            file: w.app,
            text: w.text,
            environment,
            run: (_command, args, options) => {
                calls.push({
                    args,
                    env: options.env,
                    stubPresent: existsSync(
                        join(w.moduleDir, 'laminar_generated/bindings/bindings.go'),
                    ),
                });
                if (args[0] === 'version') return ok('go version go1.24.0 test/arch\n');
                if (args[0] === 'list') return ok();
                throw Error(`unexpected go ${args.join(' ')}`);
            },
        });
        expect(second.status).toBe('current');
        expect(existsSync(join(w.moduleDir, 'laminar_generated'))).toBe(false);
    });

    test('a missing Go toolchain has a clear diagnostic and no stub is left behind', () => {
        const w = goFixture();
        let error: unknown;
        try {
            prepareGoDependencies({
                file: w.app,
                text: w.text,
                run: () => ({ status: null, stdout: '', stderr: '', error: Error('ENOENT') }),
            });
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(CompileError);
        expect((error as CompileError).code).toBe('deps/go-toolchain');
        expect((error as CompileError).message).toContain('Go toolchain is unavailable');
        expect(existsSync(join(w.moduleDir, 'laminar_generated'))).toBe(false);
    });

    test('a checksum failure is reported as a checksum failure', () => {
        const w = goFixture();
        let error: unknown;
        try {
            prepareGoDependencies({
                file: w.app,
                text: w.text,
                run: (_command, args) => {
                    if (args[0] === 'version') return ok('go version go1.24.0 test/arch\n');
                    if (args[0] === 'list') return { status: 1, stdout: '', stderr: 'stale' };
                    return {
                        status: 1,
                        stdout: '',
                        stderr: 'SECURITY ERROR: checksum mismatch for example.com/greeting',
                    };
                },
            });
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(CompileError);
        expect((error as CompileError).code).toBe('deps/checksum');
        expect((error as CompileError).message).toContain('checksum');
        expect(existsSync(join(w.moduleDir, 'laminar_generated'))).toBe(false);
    });

    test.skipIf(!hasGo)(
        'real Go: prepares once, is idempotent, builds offline and keys the cache by vendor',
        () => {
            const w = goFixture();
            const proxy = proxyWithVersions();
            const env = localGoEnv(proxy, w.at('modcache'), w.at('gocache'));
            const prepared = prepareGoDependencies({ file: w.app, text: w.text, environment: env });
            expect(prepared.status).toBe('vendored');
            const modulesTxt = join(w.moduleDir, 'vendor/modules.txt');
            expect(readFileSync(modulesTxt, 'utf8')).toContain('example.com/greeting v1.0.0');
            expect(
                readFileSync(join(w.moduleDir, 'vendor/example.com/greeting/greeting.go'), 'utf8'),
            ).toContain('v1.0.0');
            expect(existsSync(join(w.moduleDir, 'laminar_generated'))).toBe(false);

            const before = statSync(modulesTxt).mtimeMs;
            const current = prepareGoDependencies({ file: w.app, text: w.text, environment: env });
            expect(current.status).toBe('current');
            expect(statSync(modulesTxt).mtimeMs).toBe(before);

            const project = prepareProject({
                file: w.app,
                text: w.text,
                sourceId: w.app,
                target: 'go',
                typeErrors: 'strict',
                resolveTarget: () => goNativeTarget,
            });
            const ran = runProject(project, {
                destination: w.at('run'),
                cache: { mode: 'disabled' },
            });
            expect(ran.status).toBe(0);
            expect(ran.stdout).toContain('v1.0.0');
            expect(ran.stdout).toContain('hi');

            // Changing the required version refreshes vendor and invalidates the build cache.
            const cached = prepareProject({
                file: w.app,
                text: w.text,
                sourceId: w.app,
                target: 'go',
                typeErrors: 'strict',
                resolveTarget: () => goNativeTarget,
            });
            const cache = { mode: 'enabled' as const, directory: w.at('build-cache') };
            const firstBuild = buildArtifact(cached, { destination: w.at('one'), cache });
            expect(firstBuild.cacheStatus).toBe('miss');
            writeFileSync(
                join(w.moduleDir, 'go.mod'),
                'module testplatform\n\ngo 1.21\n\nrequire example.com/greeting v1.0.1\n',
            );
            writeFileSync(join(w.moduleDir, 'go.sum'), '');
            const bumped = prepareGoDependencies({ file: w.app, text: w.text, environment: env });
            expect(bumped.status).toBe('vendored');
            expect(readFileSync(modulesTxt, 'utf8')).toContain('example.com/greeting v1.0.1');
            expect(
                readFileSync(join(w.moduleDir, 'vendor/example.com/greeting/greeting.go'), 'utf8'),
            ).toContain('v1.0.1');
            const bumpedProject = prepareProject({
                file: w.app,
                text: w.text,
                sourceId: w.app,
                target: 'go',
                typeErrors: 'strict',
                resolveTarget: () => goNativeTarget,
            });
            const secondBuild = buildArtifact(bumpedProject, { destination: w.at('two'), cache });
            expect(secondBuild.cacheStatus).toBe('miss');
            expect(secondBuild.assemblyFingerprint).not.toBe(firstBuild.assemblyFingerprint);
            const ranAgain = runProject(bumpedProject, {
                destination: w.at('run-two'),
                cache: { mode: 'disabled' },
            });
            expect(ranAgain.status).toBe(0);
            expect(ranAgain.stdout).toContain('v1.0.1');
        },
    );
});
