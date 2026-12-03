import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const aggregateNames = [
    '1-plain-fns',
    '2-little-lens',
    'generic',
    'bump',
    'deep-update',
    'errors',
];
export const exampleSource = (name: string) =>
    readFileSync(join(import.meta.dir, '../../examples', name + '.lm'), 'utf8');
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
