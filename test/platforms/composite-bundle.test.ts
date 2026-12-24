// A platform bundle is self-contained, so a composite cannot be packed or opened: the packages its
// `uses` names are not in the bundle. A platform without `uses` still packs and opens as before.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DistributionError, openBundle, packDirectory } from '@/cli/distribution/index.ts';
import { packages } from './composite/files.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const repoRoot = join(import.meta.dir, '../..');

/** A platform directory holding `files`, marked as a platform bundle. */
function platformDirectory(files: Record<string, string>, id: string): string {
    const root = mkdtempSync(join(tmpdir(), 'laminar-bundle-'));
    roots.push(root);
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
    writeFileSync(
        join(root, 'laminar-package.json'),
        JSON.stringify({ schemaVersion: 1, id, version: '1.0.0', kind: 'platform' }),
    );
    return root;
}

/** The composite `shop`, as a directory of its own files. */
const shop = () =>
    platformDirectory(
        Object.fromEntries(
            Object.entries(packages)
                .filter(([path]) => path.startsWith('shop/'))
                .map(([path, text]) => [path.slice('shop/'.length), text]),
        ),
        'local:shop',
    );

/** The code of the error a call throws, or `undefined` if it does not throw. */
function codeOf(run: () => unknown): string | undefined {
    try {
        run();
        return undefined;
    } catch (error) {
        expect(error).toBeInstanceOf(DistributionError);
        return (error as DistributionError).code;
    }
}

test('a composite cannot be packed into a bundle', () => {
    const directory = shop();
    expect(codeOf(() => packDirectory(directory))).toBeUndefined();
    const out = join(mkdtempSync(join(tmpdir(), 'laminar-bundle-out-')), 'shop.lmb');
    roots.push(dirname(out));
    const result = spawnSync(
        process.execPath,
        [join(repoRoot, 'cli/dist.ts'), 'pack', directory, '-o', out],
        { encoding: 'utf8' },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('error [distribution/composite-platform]');
    expect(result.stderr).toContain('a platform bundle must be self-contained');
});

test('a composite bundle is refused when it is opened, whatever its manifest says', () => {
    const bytes = packDirectory(shop());
    expect(codeOf(() => openBundle(bytes, undefined, 'shop.lmb'))).toBe(
        'distribution/composite-platform',
    );
});

test('a platform without uses still packs and opens', () => {
    const directory = platformDirectory(
        {
            'platform.lm':
                'platform "local:plain"\nrequires { main :: () => Int }\nexposes [Log]\n',
            'platform.json': JSON.stringify({
                schemaVersion: 1,
                id: 'local:plain',
                root: '.',
                modules: ['Log'],
                entries: ['main'],
                adapters: [],
            }),
            'Log.lm': 'type Log := []\n',
        },
        'local:plain',
    );
    const bytes = packDirectory(directory);
    expect(openBundle(bytes, undefined, 'plain.lmb').manifest.id).toBe('local:plain');
    expect(codeOf(() => openBundle(bytes, undefined, 'plain.lmb'))).toBeUndefined();
});

test('a bundle of an example that is not composite still opens', () => {
    const walkthrough = join(repoRoot, 'examples/platforms/author-walkthrough/step2');
    const copy = platformDirectory({}, 'local:author-walkthrough');
    cpSync(walkthrough, copy, { recursive: true });
    writeFileSync(
        join(copy, 'laminar-package.json'),
        JSON.stringify({
            schemaVersion: 1,
            id: 'local:author-walkthrough',
            version: '2.0.0',
            kind: 'platform',
        }),
    );
    expect(openBundle(packDirectory(copy), undefined, 'walkthrough.lmb').manifest.kind).toBe(
        'platform',
    );
});
