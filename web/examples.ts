import { createExampleCatalog, type ExamplePlatformManifest } from './example-catalog.ts';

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
// Manifest metadata only decides which source files are picker entries.
const platformManifests = import.meta.glob<ExamplePlatformManifest>(
    '../examples/**/platform.json',
    {
        import: 'default',
        eager: true,
    },
);

export const playgroundExamples = createExampleCatalog(examples, benchmarks, platformManifests);
export { exampleGroups } from './example-catalog.ts';
