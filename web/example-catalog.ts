import { checkedEntry } from '../src/entry-boundary.ts';
import { starterExamples } from './starter-examples.ts';

export const exampleGroups = ['Getting started', 'Examples', 'Benchmarks'] as const;
export type PlaygroundExample = {
    name: string;
    source: string;
    filename: string;
    group: (typeof exampleGroups)[number];
};

/** Paths form stable IDs, including subdirectories so duplicate basenames stay distinct. */
export function createExampleCatalog(
    examples: Record<string, string>,
    benchmarks: Record<string, string>,
): Record<string, PlaygroundExample> {
    const catalog: Record<string, PlaygroundExample> = {};
    for (const [id, example] of Object.entries(starterExamples)) {
        catalog[id] = { ...example, filename: 'main.lm', group: 'Getting started' };
    }
    const add = (files: Record<string, string>, root: string, group: 'Examples' | 'Benchmarks') => {
        for (const path of Object.keys(files).sort()) {
            if (group === 'Benchmarks' && path === `${root}io.lm`) continue;
            const filename = path.slice(root.length);
            const source =
                group === 'Benchmarks'
                    ? `// laminar: dual\n// Benchmark: ${filename}\n// Input: length, batches (at least 1), then values; one integer per line.\n${checkedEntry(`${benchmarks[`${root}io.lm`]}\n${files[path]}`)}`
                    : files[path];
            catalog[`${group.toLowerCase()}/${filename}`] = {
                name: filename,
                filename,
                source,
                group,
            };
        }
    };
    add(examples, '../examples/', 'Examples');
    add(benchmarks, '../bench/algorithms/laminar/', 'Benchmarks');
    return catalog;
}
