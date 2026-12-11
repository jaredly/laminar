// A fixed seed makes `random` repeatable, and every backend runs the same xorshift32.
process.env.LAMINAR_SEED = '7';

/** Phase 7 runtime imports: registry-driven natives and host I/O adapters. */
export const runtimeImportSamples = [
    {
        name: 'round halves up',
        source: '(Float.round(2.5), Float.round(0 - 2.5), Float.round(1.4))',
        expected: [3, -2, 1],
    },
    {
        name: 'round to zero',
        source: '(Float.round(0.0 - 0.4), Float.round(0.0 - 0.5), Float.round(0.4))',
        expected: [0, 0, 0],
    },
    {
        name: 'round near a half',
        source: 'Float.round(0.49999999999999994)',
        expected: 0,
    },
    { name: 'round as a value', source: '{let r = Float.round\n r(1.6)}', expected: 2 },
    { name: 'heapsize', source: 'heapsize()', expected: 0 },
    {
        name: 'round through a runtime join',
        source: '{let f = match false {true -> fn (x) {Float.floor(x) + 1}; false -> Float.round}\n f(2.5)}',
        expected: 3,
    },
    { name: 'print', source: 'print("hi")', expected: null, output: 'hi\n' },
    {
        name: 'print sequence',
        source: '{print("a")\n print("b${1}")\n 3}',
        expected: 3,
        output: 'a\nb1\n',
    },
    { name: 'print empty', source: 'print("")', expected: null, output: '\n' },
    {
        name: 'print text with newlines',
        source: '{print("x\\ny")\n "done"}',
        expected: 'done',
        output: 'x\ny\n',
    },
    { name: 'print as a value', source: '{let p = print\n p("x")}', expected: null, output: 'x\n' },
    {
        name: 'write has no newline',
        source: '{write("a")\n write("b${1}")\n 3}',
        expected: 3,
        output: 'ab1',
    },
    {
        name: 'string escape e is ESC',
        source: '{write("\\e[2J")\n 1}',
        expected: 1,
        output: '\x1b[2J',
    },
    {
        name: 'random is repeatable under a seed',
        source: '(random(10), random(10), random(10))',
        expected: [3, 5, 7],
    },
    { name: 'random of one', source: '(random(1), random(1))', expected: [0, 0] },
];
