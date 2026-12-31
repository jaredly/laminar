// CLI `check` resolves a file in its project context: platform modules, contracts, entry
// fragments and free modules owned by applications are checked without weakening authority.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkProject, contractCheckTarget } from '@/src/platform-project.ts';
import { CompileError } from '@/src/frontend.ts';
import { toModulePath } from '@/src/module-path.ts';

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const examples = join(repoRoot, 'examples/platforms');
const cliPath = join(repoRoot, 'cli/laminar.ts');
const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(prefix = 'laminar-check-context-'): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
}

function write(root: string, relative: string, text: string): string {
    const path = join(root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
}

function cli(...args: string[]) {
    return spawnSync(process.execPath, [cliPath, ...args], {
        cwd: repoRoot,
        encoding: 'utf8',
    });
}

function writePlatform(
    root: string,
    directory: string,
    id: string,
    options: {
        modules?: readonly string[];
        entries?: readonly string[];
        linkImports?: readonly string[];
        requires?: string;
    } = {},
) {
    const modules = options.modules ?? ['Support'];
    const entries = options.entries ?? [];
    const platform = directory;
    write(
        root,
        `${platform}/platform.lm`,
        `platform "${id}"
requires { ${options.requires ?? 'main :: () => ()'} }
exposes [${modules.join(', ')}]
`,
    );
    write(
        root,
        `${platform}/platform.json`,
        JSON.stringify({
            schemaVersion: 2,
            id,
            modules,
            entries,
            ...(options.linkImports ? { linkImports: options.linkImports } : {}),
            adapters: { 'ts-node': {} },
        }),
    );
    for (const name of modules) write(root, `${platform}/${name}.lm`, `type ${name} = {}\n`);
    return platform;
}

function appSource(platformPath: string, imports: readonly string[] = [], main = '()'): string {
    return `app { pf: platform ${JSON.stringify(platformPath)} }
${imports.map((path) => `import ${path}\n`).join('')}
fn main() { ${main} }
`;
}

describe('CLI check context dispatch', () => {
    test('checks platform modules, contracts and owning applications', () => {
        const files = [
            'game-2d/platform/Draw.lm',
            'game-2d/platform/Input.lm',
            'game-2d/platform/Driver.lm',
            'game-2d/platform/platform.lm',
            'game-2d/apps/pong.lm',
            'game-2d/apps/empty.lm',
            'image-draw/Cli.lm',
            'tea-ui/platform/Driver.lm',
            'tea-ui/platform/Snapshot.lm',
            'go-chat/apps/Wire.lm',
            'image-draw-panel/Settings.lm',
        ];
        for (const relative of files) {
            const file = join(examples, relative);
            const result = cli('check', file);
            expect({ relative, status: result.status, stderr: result.stderr }).toEqual({
                relative,
                status: 0,
                stderr: '',
            });
        }
    }, 180_000);

    test('checks every example entry fragment through a selecting application', () => {
        for (const relative of [
            'image-draw/entry.lm',
            'game-2d/platform/entry.lm',
            'go-chat/platform/entry.lm',
            'tea-ui/platform/entry.lm',
        ]) {
            const file = join(examples, relative);
            const result = cli('check', file);
            expect({ relative, status: result.status, stderr: result.stderr }).toEqual({
                relative,
                status: 0,
                stderr: '',
            });
        }
    }, 180_000);

    test('reports an entry fragment error in entry.lm, not the linked application root', () => {
        const root = workspace();
        writePlatform(root, 'pf', 'local:entry', {
            entries: ['platformRun'],
        });
        write(root, 'pf/entry.lm', 'fn platformRun() { () }\nfn broken() { 1 + true }\n');
        const app = write(root, 'apps/main.lm', appSource('../pf'));
        const entry = join(root, 'pf/entry.lm');
        const result = cli('check', entry, '--error-format', 'short');
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(`${toModulePath(entry)}:2:19: type error [type-mismatch]:`);
        expect(result.stderr).not.toContain(`--> ${toModulePath(app)}`);
        // Checked projects and errors carry the same origin map for adapter rendering.
        let origins: CompileError['sourceOrigins'];
        try {
            checkProject({
                file: app,
                text: readFileSync(app, 'utf8'),
                sourceId: toModulePath(realpathSync(app)),
                target: 'ts',
                typeErrors: 'strict',
                resolveTarget: contractCheckTarget,
            });
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            origins = (error as CompileError).sourceOrigins;
        }
        expect(
            origins?.regions.some(
                (region) =>
                    region.kind === 'source' &&
                    region.source.id === toModulePath(entry) &&
                    region.sourceStart === 0,
            ),
        ).toBe(true);
    });

    test('an entry fragment with no selecting application explains how to check it', () => {
        const root = workspace();
        writePlatform(root, 'pf', 'local:orphan', { entries: ['platformRun'] });
        const entry = write(root, 'pf/entry.lm', 'fn platformRun() { () }\n');
        const result = cli('check', entry, '--error-format', 'short');
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('platform/no-application');
        expect(result.stderr).toContain('needs an application selecting its platform');
    });

    test('checks free modules through every owning application and deduplicates diagnostics', () => {
        const root = workspace();
        writePlatform(root, 'pf', 'local:shared', { modules: ['Support'] });
        const good = write(root, 'shared/Good.lm', 'type Good = {}\n');
        const bad = write(
            root,
            'shared/Bad.lm',
            'type Bad = {}\nimpl Bad {\n    fn broken() { 1 + true }\n}\n',
        );
        write(root, 'a.lm', appSource('./pf', ['./shared/Good', './shared/Bad']));
        write(root, 'b.lm', appSource('./pf', ['./shared/Good', './shared/Bad']));
        expect(cli('check', good).status).toBe(0);
        const result = cli('check', bad, '--error-format', 'short');
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(`${toModulePath(bad)}:3:23: type error [type-mismatch]:`);
        expect(result.stderr.match(/type error \[type-mismatch\]/g)).toHaveLength(1);
    });

    test('explicit --application pins a shared module to one consumer', () => {
        const root = workspace();
        writePlatform(root, 'platform-a', 'local:platform-a', {
            modules: ['Console'],
        });
        write(
            root,
            'platform-a/Console.lm',
            'type Console = {}\nimpl Console {\n    fn line(text: String) { () }\n}\n',
        );
        write(
            root,
            'platform-b/platform.lm',
            'platform "local:platform-b"\nrequires { main :: () => () }\nexposes [Console]\n',
        );
        write(
            root,
            'platform-b/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'local:platform-b',
                modules: ['Console'],
                entries: [],
                adapters: { 'ts-node': {} },
            }),
        );
        write(
            root,
            'platform-b/Console.lm',
            'type Console = {}\nimpl Console {\n    fn line(text: Int) { () }\n}\n',
        );
        const shared = write(
            root,
            'shared/Special.lm',
            'import pf.Console\ntype Special = {}\nimpl Special {\n    fn use() { Console.line("ok") }\n}\n',
        );
        const a = write(root, 'a.lm', appSource('./platform-a', ['./shared/Special']));
        write(root, 'b.lm', appSource('./platform-b', ['./shared/Special']));
        expect(cli('check', shared).status).toBe(1);
        const pinned = cli('check', shared, '--application', a, '--error-format', 'short');
        expect({ status: pinned.status, stderr: pinned.stderr }).toEqual({
            status: 0,
            stderr: '',
        });
    });

    test('a hostile fixture still fails when checked through its owning app', () => {
        const lib = join(examples, 'restricted/hostile/lib-private-import/Lib.lm');
        const result = cli('check', lib, '--error-format', 'short');
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('import-path');
        expect(result.stderr).toContain('Private platform module Privileged');
        const app = join(examples, 'restricted/hostile/lib-private-import/main.lm');
        expect(cli('check', app).status).toBe(1);
    });

    test('an explicit application that does not select the entry package is refused', () => {
        const root = workspace();
        writePlatform(root, 'pf', 'local:entry-app', { entries: ['platformRun'] });
        write(root, 'pf/entry.lm', 'fn platformRun() { () }\n');
        writePlatform(root, 'other', 'local:other-app');
        const app = write(root, 'apps/main.lm', appSource('../other'));
        const entry = join(root, 'pf/entry.lm');
        const result = cli('check', entry, '--application', app, '--error-format', 'short');
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('platform/no-application');
    });

    test('a copied platform entry is checked through a selecting application', () => {
        const root = workspace();
        const platform = join(root, 'pf');
        cpSync(join(examples, 'portable-cli'), platform, { recursive: true });
        const app = write(root, 'app/main.lm', appSource('../pf', ['pf.Console']));
        const entry = write(
            root,
            'pf/entry.lm',
            `${readFileSync(join(platform, 'entry.lm'), 'utf8')}\nfn broken() { 1 + true }\n`,
        );
        const result = cli('check', entry, '--error-format', 'short');
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(`${toModulePath(entry)}:8:19: type error [type-mismatch]`);
        expect(result.stderr).not.toContain(toModulePath(app));
    });
});
