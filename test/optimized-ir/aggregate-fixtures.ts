import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// `errors` is a platform application now, so it no longer has a single platformless CLI
// artifact or a stable metrics record. Its IR and execution coverage stays below through
// `examplePath('errors')`, the dedicated `errors.test.ts`, and `aggregateSamples`.
export const aggregateNames = ['1-plain-fns', '2-little-lens', 'generic', 'bump', 'deep-update'];
/**
 * These tests inspect the example bodies' IR, not platform wiring. Collapse a migrated
 * example's platform header and module calls back to the former ambient spellings; the
 * test-only compiler wrapper (`test/backend/checked-source.ts`) binds those internally.
 * `errors` predates its `fn main` migration in this fixture, so the IR oracle (its
 * top-level `Completed`/`Failed` entry) stays exactly what these tests were written for.
 */
const platformless = (source: string) =>
    source
        .replace(/^app \{[^\n]*\}\n/m, '')
        .replace(/^import pf\.[^\n]*\n/gm, '')
        .replace(/\bConsole\.(print|write|getInput|waitKey)\(/g, '$1(')
        .replace(/\bFile\.(readBytes|writeFile|writeBytes)\(/g, '$1(')
        .replace(/\bRandom\.below\(/g, 'random(');
/** The platformless file these IR fixtures stand for; the CLI capture uses it directly. */
export const examplePath = (name: string) =>
    name === 'errors'
        ? join(import.meta.dir, 'fixtures/errors.lm')
        : join(
              import.meta.dir,
              '../../examples',
              ['1-plain-fns', '2-little-lens'].includes(name) ? 'pure' : '',
              name + '.lm',
          );
export const exampleSource = (name: string) =>
    platformless(readFileSync(examplePath(name), 'utf8'));
export const errorsOutput =
    "42\n0\nnot a number: x\nclosing the log, read 7\ndone\nclosing the log, reading 'seven'\nstopped at 's'\n18\n3\n3 is odd\n";

// Inject failures into the actual example, keeping the original cleanup and handlers.
// The IO variant fails while closing a log during NotADigit unwinding. The bounds
// variant gives log an empty vector, failing record and then its cleanup read.
export const aggregateSamples = [
    { name: 'bump', source: exampleSource('bump'), expected: [2, 3, 4], output: '' },
    {
        name: 'deep-update',
        source: exampleSource('deep-update'),
        expected: [1, 5, 3, 4],
        output: '',
    },
    {
        name: 'errors',
        source: exampleSource('errors'),
        expected: { tag: 'Completed', items: [null] },
        output: errorsOutput,
    },
    {
        name: 'errors-io',
        source: exampleSource('errors').replace(
            'try {print("closing the log, ${dup(~open[0])}")}',
            'try {let saved = dup(~open[0])\nthrow IoError(("print", saved, "close"))}',
        ),
        expected: { tag: 'Completed', items: [null] },
        output: errorsOutput.replace(/closing the log[^\n]*\n/g, ''),
    },
    {
        name: 'errors-bounds',
        source: exampleSource('errors').replace('log([:"nothing yet":])', 'log([::])'),
        expected: { tag: 'Failed', items: [{ tag: 'IndexOutOfBounds', items: [[0, 0]] }] },
        output: '42\n0\nnot a number: x\n',
    },
];
