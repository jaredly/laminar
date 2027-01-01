// Every playground example, checked: what the item codec's round-trip test and its benchmark run
// over. Platform applications check through the bundled platform assembly the playground uses,
// the rest from their own files.
import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../web/bundled-platform-files.ts';
import {
    createExampleCatalog,
    type ExamplePlatformManifest,
    type PlaygroundExample,
} from '../web/example-catalog.ts';
import { prepareBundledPlatform, selectedBundledPlatform } from '../web/bundled-platforms.ts';
import { programSource, type SourceOptions } from '../src/frontend.ts';
import { analyzeProgram } from '../src/module-check.ts';
import { splitOptions } from '../src/check-options.ts';
import { sessionMemos, sessionOf, type ItemCache } from '../src/item-cache.ts';
import { createFilesystemModuleHost } from '../src/module-filesystem.ts';
import { isPlatformApplication, prepareProject } from '../src/platform-project.ts';
import { contractCheckTarget } from '../src/platform-target.ts';

export type CheckedExample = {
    id: string;
    /** Absent when the example cannot be checked standalone (`error` says why). */
    checked?: ReturnType<typeof analyzeProgram>;
    error?: string;
};

const root = fileURLToPath(new URL('../examples/', import.meta.url));
const benchmarkRoot = fileURLToPath(new URL('../bench/algorithms/laminar/', import.meta.url));

function exampleFiles(): Record<string, string> {
    return Object.fromEntries(
        [...new Glob('**/*.lm').scanSync(root)].map((path) => [
            `../examples/${path}`,
            readFileSync(`${root}${path}`, 'utf8'),
        ]),
    );
}

function benchmarkFiles(): Record<string, string> {
    return Object.fromEntries(
        [...new Glob('**/*.lm').scanSync(benchmarkRoot)].map((path) => [
            `../bench/algorithms/laminar/${path}`,
            readFileSync(`${benchmarkRoot}${path}`, 'utf8'),
        ]),
    );
}

function manifests(): Record<string, ExamplePlatformManifest> {
    return Object.fromEntries(
        [...new Glob('**/platform.json').scanSync(root)].map((path) => [
            `../examples/${path}`,
            JSON.parse(readFileSync(`${root}${path}`, 'utf8')),
        ]),
    );
}

/**
 * The whole picker as the playground builds it (`web/examples.ts`): the starter examples, the
 * repository's examples and the benchmarks, by picker id.
 */
export function pickerCatalog(): Record<string, PlaygroundExample> {
    return createExampleCatalog(exampleFiles(), benchmarkFiles(), manifests());
}

/**
 * The checked program of one picker example, with deferred type errors as the playground has.
 * `itemCache` is the cache of the checks that make it, if the caller wants them cached; each
 * entry is given it as a `session`.
 */
export function checkExample(source: string, path: string, file: string, itemCache?: ItemCache) {
    const session = itemCache === undefined ? undefined : sessionOf(itemCache);
    const bundled = selectedBundledPlatform(source, path);
    if (bundled !== undefined)
        return prepareBundledPlatform({ id: path, path, text: source }, bundled, {
            typeErrors: 'defer',
            session,
        }).checked;
    // Packages the playground does not bundle check as the CLI assembles them.
    if (isPlatformApplication(source)) {
        const prepared = prepareProject({
            file,
            text: source,
            sourceId: file,
            target: 'ts',
            typeErrors: 'defer',
            resolveTarget: contractCheckTarget,
        });
        return analyzeProgram(prepared.root, {
            ...prepared.moduleOptions,
            ...sessionMemos(session),
        });
    }
    const options: SourceOptions = {
        pure: file.includes('/examples/pure/'),
        source: { id: basename(file), path: file },
        host: createFilesystemModuleHost(),
        typeErrors: 'defer',
        session,
    };
    return analyzeProgram(programSource(source, options), splitOptions(options));
}

/** The picker's repository examples (not the benchmarks), checked one at a time. */
export function* checkedExamples(itemCache?: ItemCache): Generator<CheckedExample> {
    const catalog = createExampleCatalog(exampleFiles(), {}, manifests());
    for (const [id, example] of Object.entries(catalog)) {
        if (example.group !== 'Examples') continue;
        try {
            const file = `${root}${id.slice('examples/'.length)}`;
            yield { id, checked: checkExample(example.source, example.path, file, itemCache) };
        } catch (error) {
            yield { id, error: error instanceof Error ? error.message : String(error) };
        }
    }
}
