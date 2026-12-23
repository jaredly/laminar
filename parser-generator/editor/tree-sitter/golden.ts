#!/usr/bin/env bun
// Golden trees of the generated Laminar parser, in golden/*.txt. A file holds cases in the layout of
// tree-sitter's own corpus files:
//
//   ===
//   name of the case
//   ===
//   source text
//   ---
//   (source_file ...)
//
// The tree is what `treeText` prints: one node per line, with the text of the leaves. To add a case,
// write it with an empty tree. After a change to the grammar or its labels, update every tree with
//
//   bun parser-generator/editor/tree-sitter/golden.ts --update
//
// and read the diff: a golden tree is only worth what the reading of it was. Without `--update` the
// command names the cases that differ, as golden.test.ts does.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Parser } from 'web-tree-sitter';
import { loadGenerated } from './laminar-build.ts';
import { treeText } from './tree-text.ts';

export type GoldenCase = { name: string; source: string; tree: string };

const directory = join(import.meta.dir, 'golden');

export const goldenFiles = () =>
    readdirSync(directory)
        .filter((name) => name.endsWith('.txt'))
        .sort()
        .map((name) => ({ name, path: join(directory, name) }));

/** Read the cases of a file. */
export function parseGolden(text: string): GoldenCase[] {
    const cases: GoldenCase[] = [];
    const parts = text.split(/^===\n(.+)\n===\n/m);
    if (parts[0].trim()) throw new Error('text before the first case');
    for (let i = 1; i < parts.length; i += 2) {
        const [source, tree, ...more] = parts[i + 1].split(/^---$/m);
        if (tree === undefined || more.length)
            throw new Error(`case ${JSON.stringify(parts[i])} needs one line of ---`);
        cases.push({ name: parts[i], source: source.replace(/\n$/, ''), tree: tree.trim() });
    }
    return cases;
}

export const printGolden = (cases: readonly GoldenCase[]) =>
    cases
        .map(({ name, source, tree }) => `===\n${name}\n===\n${source}\n---\n${tree}\n`)
        .join('\n');

/** The cases of a file with the trees that the parser makes now. */
export const currentTrees = (parser: Parser, cases: readonly GoldenCase[]): GoldenCase[] =>
    cases.map((c) => ({ ...c, tree: treeText(parser.parse(c.source)!.rootNode) }));

if (import.meta.main) {
    const update = process.argv.includes('--update');
    const { parser } = await loadGenerated();
    for (const { name, path } of goldenFiles()) {
        const cases = parseGolden(readFileSync(path, 'utf8'));
        const now = currentTrees(parser, cases);
        const changed = cases.filter((c, i) => c.tree !== now[i].tree).map((c) => c.name);
        if (!changed.length) continue;
        console.log(`${name}: ${changed.join(', ')}`);
        if (update) writeFileSync(path, printGolden(now));
        else process.exitCode = 1;
    }
}
