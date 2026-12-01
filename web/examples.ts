import { createExampleCatalog } from './example-catalog.ts';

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

export const playgroundExamples = createExampleCatalog(examples, benchmarks);
export { exampleGroups } from './example-catalog.ts';
