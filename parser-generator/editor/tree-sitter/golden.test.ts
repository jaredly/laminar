// The golden trees in golden/*.txt (see golden.ts for the layout and for how to update them).
import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { Parser } from 'web-tree-sitter';
import { parseSource } from '../../../src/parse.ts';
import { currentTrees, goldenFiles, parseGolden, printGolden } from './golden.ts';
import { loadGenerated } from './laminar-build.ts';
import { compareNodes } from './laminar-choices.ts';

let parser: Parser;
beforeAll(async () => {
    ({ parser } = await loadGenerated());
}, 60_000);

describe.each(goldenFiles())('golden/$name', ({ path }) => {
    const text = readFileSync(path, 'utf8');
    const cases = parseGolden(text);

    test('the trees are the ones that the parser makes', () => {
        const now = currentTrees(parser, cases);
        // One case at a time gives a readable difference.
        cases.forEach((c, i) => expect(now[i]).toEqual(c));
        expect(printGolden(cases)).toBe(text);
    });

    test('the strict parser accepts every case and takes the same alternatives', () => {
        for (const { name, source } of cases) {
            expect({ name, diagnostics: parseSource(source).diagnostics }).toEqual({
                name,
                diagnostics: [],
            });
            const { missing, extra } = compareNodes(source, parser.parse(source)!.rootNode)!;
            expect({ name, missing, extra }).toEqual({ name, missing: [], extra: [] });
        }
    });
});
