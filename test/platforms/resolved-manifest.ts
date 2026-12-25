/**
 * The adapters of a manifest as the build sees them: the loader's values with the coordinator's
 * defaults filled in (`product`, and every omitted `assembly` field). Tests that check what a
 * manifest selects read this, not the raw JSON, which now omits every default.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { defaultAssemblyDeclaration, defaultProduct } from '@/src/platform-project.ts';
import { loadPlatformConfig } from '@/src/platform/manifest.ts';

export type ResolvedAdapter = {
    product: 'executable' | 'embedded';
    abiVersion: number;
    entryPolicy: 'single' | 'repeatable' | undefined;
    assembly: Record<string, unknown>;
};

/** The resolved adapters of the manifest at `path`, keyed by profile. */
export function resolvedAdapters(path: string): Record<string, ResolvedAdapter> {
    const config = loadPlatformConfig({ id: path, path, text: readFileSync(path, 'utf8') });
    const foreignOperations = declaredOperations(dirname(path)).length > 0;
    return Object.fromEntries(
        config.adapters.map((adapter) => [
            adapter.profile,
            {
                product: adapter.product ?? defaultProduct(adapter.profile),
                abiVersion: adapter.abiVersion,
                entryPolicy: adapter.entryPolicy,
                assembly: defaultAssemblyDeclaration({
                    profile: adapter.profile,
                    abiVersion: adapter.abiVersion,
                    foreignOperations,
                    declaration: adapter.assembly,
                }),
            },
        ]),
    );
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
