import { expect, test } from 'bun:test';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isGeneratedPath } from '@/src/boundary/assemble/path.ts';

const generator = join(import.meta.dir, '../../scripts/generate-platforms.ts');
const fixture = join(import.meta.dir, '../../examples/platforms/test-platform');

function generate(root: string) {
    const { exitCode, stdout, stderr } = Bun.spawnSync(
        [
            process.execPath,
            '--eval',
            `import { generatePlatforms } from ${JSON.stringify(generator)};
            process.exitCode = generatePlatforms(process.argv.at(-1));`,
            root,
        ],
        {
            env: { ...process.env, PATH: '', LAMINAR_ASSEMBLY_CACHE_DIR: join(root, 'cache') },
        },
    );
    return { exitCode, stdout: stdout.toString(), stderr: stderr.toString() };
}

test('the example generator discovers applications and refreshes every local adapter mirror without toolchains', () => {
    const root = mkdtempSync(join(tmpdir(), 'laminar-platform-generator-'));
    try {
        const platform = join(root, 'nested/platform');
        cpSync(fixture, platform, {
            recursive: true,
            filter: (path) =>
                path !== join(fixture, 'apps') && !isGeneratedPath(path.replaceAll('\\', '/')),
        });
        const apps = join(root, 'samples');
        mkdirSync(apps);
        writeFileSync(
            join(apps, 'invalid.lm'),
            'app { pf: platform "../nested/platform" }\nfn main() { missing() }\n',
        );
        writeFileSync(
            join(apps, 'bundled.lm'),
            'app { pf: platform "laminar:default" }\nfn main() {}\n',
        );
        writeFileSync(
            join(apps, 'invalid-import.lm'),
            'app { pf: platform "../nested/platform" }\nimport ./Other\nfn main() {}\n',
        );
        writeFileSync(
            join(apps, 'Other.lm'),
            'app { pf: platform "laminar:default" }\ntype Other = {}\n',
        );
        const locked = join(apps, 'locked');
        mkdirSync(locked);
        writeFileSync(join(locked, 'laminar.lock.json'), '{}');
        writeFileSync(
            join(locked, 'main.lm'),
            'app { pf: platform "../../nested/platform" }\nfn main() {}\n',
        );
        writeFileSync(
            join(apps, 'z-last.lm'),
            'app { pf: platform "../nested/platform" }\nimport pf.Console as C\nfn main() { C.print("last app marker") }\n',
        );
        writeFileSync(join(root, 'a-missing.lm'), 'app { pf: platform "./missing" }\n');
        const result = generate(root);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain('Failed a-missing.lm');
        expect(result.stderr).toContain('Platform directory ./missing does not exist');
        expect(result.stdout).toContain('Skipped samples/invalid.lm (c-native)');
        expect(result.stdout).toContain('Skipped samples/invalid-import.lm (c-native)');
        expect(result.stdout).toContain('Only the application root may select a platform');
        expect(result.stdout).toContain('Skipped samples/bundled.lm: uses the bundled platform');
        expect(result.stdout).toContain('Skipped samples/locked/main.lm: uses a locked platform');
        expect(result.stdout.match(/Generated samples\/z-last\.lm \([^)]+\)/g)).toEqual([
            'Generated samples/z-last.lm (c-native)',
            'Generated samples/z-last.lm (go-native)',
            'Generated samples/z-last.lm (ts-node)',
            'Generated samples/z-last.lm (wasm-direct-node)',
        ]);
        for (const path of [
            'host/c/laminar_generated/bindings.h',
            'host/go/laminar_generated/bindings/bindings.go',
            'host/ts/laminar_generated/program.ts',
            'host/wasm/laminar_generated/loader.mjs',
        ])
            expect(existsSync(join(platform, path))).toBe(true);
        expect(
            readFileSync(join(platform, 'host/ts/laminar_generated/program.ts'), 'utf8'),
        ).toContain('last app marker');
        expect(existsSync(join(platform, 'laminar_generated'))).toBe(false);
        expect(existsSync(join(root, 'cache'))).toBe(false);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 120_000);
