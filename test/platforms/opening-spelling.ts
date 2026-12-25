/**
 * The compiler of the commit that opened phase 6 is run against the sources of this checkout.
 * It predates the dual-mode lens spellings (`~A` read-only, `mut ~A` writable, `own ~A`
 * owned), and reads `~A` as writable and `mut ~A` as owned. This writes a copy of dual-mode
 * sources the way it reads them, so that it still sees the programs these tests mean.
 *
 * It also reads version 1 of `platform.json`, which lists the adapters in an array and states the
 * symbol of every hosted operation and entry, so the copy's manifests are written that way. For a
 * later compiler that reads today's `.lm` files, `version1Manifests` writes only the manifests.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseSource } from '@/src/parse.ts';
import { foreignName } from '@/src/platform/foreign-names.ts';
import { loadPlatformConfig, platformEntryFile } from '@/src/platform/manifest.ts';
import { defaultAssemblyDeclaration, defaultProduct } from '@/src/platform-project.ts';

type Edit = { pos: number; delete: number; insert: string };

const apply = (text: string, edits: Edit[]): string => {
    let out = text;
    for (const e of edits.sort((a, b) => b.pos - a.pos))
        out = out.slice(0, e.pos) + e.insert + out.slice(e.pos + e.delete);
    return out;
};

/** The old spelling of every lens in `text`: `mut ~A` loses its `mut`, and `own ~A` is `mut ~A`. */
export function inOpeningSpelling(text: string): string {
    const edits: Edit[] = [];
    const change = (loc: number, access: 'mut' | 'own' | undefined) => {
        if (access === undefined) return;
        const word = /(mut|own)(\s+)$/.exec(text.slice(0, loc));
        if (!word) throw Error(`No \`${access}\` before the lens at ${loc}`);
        const pos = loc - word[0].length;
        edits.push(
            access === 'mut'
                ? { pos, delete: word[0].length, insert: '' }
                : { pos, delete: 3, insert: 'mut' },
        );
    };
    const walk = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach(walk);
        const n = node as Record<string, any>;
        if (n.type === 'lens' && 'left' in n) change(n.loc, n.access);
        if (n.type === 'fn' && Array.isArray(n.args))
            for (const a of n.args)
                if (a?.pat?.type === 'lens')
                    change(a.pat.loc, a.own ? 'own' : a.mut ? 'mut' : undefined);
        Object.values(n).forEach(walk);
    };
    for (const item of parseSource(text).items) if (item.kind === 'valid') walk(item.value);
    return apply(text, edits);
}

/**
 * The other way: sources from before the dual-mode spellings, written the way today's compiler
 * reads them. Every `~A` was writable, so it is `mut ~A`, and `mut ~A` was owned, so it is `own ~A`.
 */
export function fromOpeningSpelling(text: string): string {
    const edits: Edit[] = [];
    const change = (loc: number) => {
        // `A/B` is a lens without a `~`, and has the same spelling in both.
        if (text[loc] !== '~') return;
        const word = /mut(\s+)$/.exec(text.slice(0, loc));
        edits.push(
            word
                ? { pos: loc - word[0].length, delete: 3, insert: 'own' }
                : { pos: loc, delete: 0, insert: 'mut ' },
        );
    };
    const walk = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach(walk);
        const n = node as Record<string, any>;
        if (n.type === 'lens' && 'left' in n) change(n.loc);
        if (n.type === 'fn' && Array.isArray(n.args))
            for (const a of n.args) if (a?.pat?.type === 'lens') change(a.pat.loc);
        Object.values(n).forEach(walk);
    };
    for (const item of parseSource(text).items) if (item.kind === 'valid') walk(item.value);
    return apply(text, edits);
}

const done = new Set<string>();

/** Rewrites every `.lm` file and manifest under `root`, once, to what the opening commit reads. */
export function openingSpelling(root: string): void {
    if (done.has(root)) return;
    done.add(root);
    respell(root, inOpeningSpelling);
    version1Manifests(root);
}

/** Rewrites every manifest under `root` as version 1, for a compiler that reads today's `.lm`. */
export function version1Manifests(root: string): void {
    for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' }))
        if (basename(path) === 'platform.json') writeVersion1(join(root, path));
}

/** Writes the manifest at `path` as version 1, with symbols from the declarations beside it. */
function writeVersion1(path: string): void {
    const { id, modules, entries, linkImports, adapters } = loadPlatformConfig({
        id: path,
        path,
        text: readFileSync(path, 'utf8'),
    });
    const operations = declaredOperations(dirname(path));
    const manifest = {
        schemaVersion: 1,
        id,
        root: '.',
        modules,
        entries,
        link: { imports: linkImports, source: platformEntryFile },
        adapters: adapters.map((adapter) => {
            const table = (names: readonly string[]) =>
                Object.fromEntries(names.map((name) => [name, foreignName(name, adapter.profile)]));
            // Version 1 has no defaults: the file states every field the compiler of that commit reads.
            return {
                ...adapter,
                product: adapter.product ?? defaultProduct(adapter.profile),
                assembly: defaultAssemblyDeclaration({
                    profile: adapter.profile,
                    abiVersion: adapter.abiVersion,
                    foreignOperations: operations.length > 0,
                    declaration: adapter.assembly,
                }),
                operations: table(operations),
                exports: table(entries ?? []),
            };
        }),
    };
    writeFileSync(path, JSON.stringify(manifest, null, 4));
}

/** The hosted operations of a platform, as `Module.name` from the `Module.lm` files in `dir`. */
export function declaredOperations(dir: string): string[] {
    return readdirSync(dir)
        .filter((file) => file.endsWith('.lm'))
        .flatMap((file) =>
            [...readFileSync(join(dir, file), 'utf8').matchAll(/^\s*hosted (\w+)\s*::/gm)].map(
                (match) => `${basename(file, '.lm')}.${match[1]}`,
            ),
        );
}

/** Rewrites every `.lm` file under `root`. */
export function respell(root: string, spelling: (text: string) => string): void {
    const visit = (dir: string): void => {
        for (const name of readdirSync(dir)) {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) visit(path);
            else if (name.endsWith('.lm')) {
                const text = readFileSync(path, 'utf8');
                const respelled = spelling(text);
                if (respelled !== text) writeFileSync(path, respelled);
            }
        }
    };
    visit(root);
}
