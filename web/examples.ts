import gameHost from '../examples/platforms/game-2d/platform/host/browser/host.ts?raw';
import gameHostState from '../examples/platforms/game-2d/platform/host/browser/state.ts?raw';
import { gameHostPath, gameHostPackageName, gameHostStatePath } from './host-draft.ts';
import { bundledPlaygroundFiles } from './bundled-platform-files.ts';
import { generatedBrowserHosts } from './browser-platforms.generated.ts';
import {
    createExampleCatalog,
    examplePlatformManifests,
    readExampleFile,
    type PlaygroundExample,
} from './example-catalog.ts';

// Vite tracks these globs in development and embeds the source in production builds.
const examples = import.meta.glob<string>('../examples/**/*.lm', {
    query: '?raw',
    import: 'default',
    eager: true,
});
const benchmarks = import.meta.glob<string>('../bench/algorithms/laminar/**/*.lm', {
    query: '?raw',
    import: 'default',
    eager: true,
});
export const playgroundExamples = createExampleCatalog(
    examples,
    benchmarks,
    examplePlatformManifests(bundledPlaygroundFiles),
    new Set(generatedBrowserHosts.map(({ id }) => id)),
);

/** The editor's base text for a file in the original project's membership. */
export function exampleFileSource(example: PlaygroundExample, path: string): string | undefined {
    if (example.platform?.name === gameHostPackageName) {
        if (path === gameHostPath) return gameHost;
        if (path === gameHostStatePath) return gameHostState;
    }
    return readExampleFile(bundledPlaygroundFiles, example, path);
}

export { exampleGroups } from './example-catalog.ts';
