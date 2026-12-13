import { laminarCaptures, laminarKeywords } from './highlight-metadata.ts';
/**
 * Yey make a new one
 */

import { readFileSync, writeFileSync } from 'fs';
import { File } from './grammar-lexer.ts';
import { toFile, toHighlightFile } from './toFile.ts';
import { findDeepest, showDeepest, showFailure } from './debugFailures.ts';
import { grammar as self } from './self-lexer.ts';
import { grammarConfig, locLines, readSourceLayout } from './lexer.ts';

const [_, __, infile, outfile, types, lib = './grammar.ts', highlightOut] = process.argv;

if (!infile || !outfile || !types) {
    console.error(`Usage: make.ts grammar infile outfile types`);
    process.exit(1);
}

const text = readFileSync(infile, 'utf-8');
// The grammar is matched where it was written: as the sequences of the source, with the raw
// code of functions, constants and actions captured as slices of them and printed directly.
const { root } = readSourceLayout(text, grammarConfig);
const pos = locLines(text.split('\n'));

const file = self.parseSource<File>('File', root);
if (file.type === 'failure') {
    const locToPos = (loc: number) => {
        const { line, char } = pos(loc);
        return `${line + 1}:${char}`;
    };
    let text = `Failed to parse at ${showFailure(file.failure, locToPos)}`;
    const deepest = findDeepest(file.failure);
    if (deepest) {
        text += '\n' + showDeepest(deepest, self, text, locToPos);
    }
    throw new Error(text);
}
const full = toFile(file.value, { lib, types });
writeFileSync(outfile, full);

if (highlightOut)
    writeFileSync(
        highlightOut,
        toHighlightFile(
            file.value,
            {
                lib,
                metadata: '../../parser-generator/highlight-metadata.ts',
            },
            laminarCaptures,
            laminarKeywords,
        ),
    );
