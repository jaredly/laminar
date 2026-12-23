/**
 * A lens returned by a function borrows every lens passed to it. Run on every selected
 * backend (`LAMINAR_BACKENDS=reference,native,go`).
 */
import { describe, it } from 'bun:test';
import { typedProgram } from './backend/typed-program.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';

const pick = `// laminar: dual
pick :: (mut Bool, mut ~String, mut ~String) => mut ~String
fn pick(mut f, mut ~a, mut ~b) {
    ~{
        match f {
            true -> a
            false -> b
        }
    }
}
`;
/** Writes through a lens from \`call\`, which borrows \`a\` and \`c\`. */
const writes = (call: string) => `{
    let mut a = "a"
    let mut c = "c"
    {
        let m = ~${call}
        m := "z"
        ()
    }
    "\${a} \${c}"
}`;

const samples = [
    ...[true, false].flatMap((first) => [
        {
            name: `lenses in the order declared, taking ${first}`,
            source: pick + writes(`pick(${first}, ~a, ~c)`),
            expected: first ? 'z c' : 'a z',
        },
        {
            name: `lenses in the reverse order, taking ${first}`,
            source: pick + writes(`pick(${first}, ~c, ~a)`),
            expected: first ? 'a z' : 'z c',
        },
    ]),
    {
        name: 'a plain parameter',
        source:
            pick.replaceAll('mut Bool', 'Bool').replace('mut f', 'f') +
            writes('pick(true, ~c, ~a)'),
        expected: 'a z',
    },
    {
        name: 'a returned lens passed on as an argument',
        source: `${pick}{
    let mut a = "a"
    let mut b = "b"
    let mut c = "c"
    {
        let m = ~pick(false, ~c, ~pick(true, ~b, ~a))
        m := "z"
        ()
    }
    "\${a} \${b} \${c}"
}`,
        expected: 'a z c',
    },
    {
        name: 'a returned lens chosen by a match',
        source: `${pick}{
    let mut a = "a"
    let mut b = "b"
    {
        let mut other = true
        let m = ~{
            match other {
                true -> pick(false, ~b, ~a)
                false -> pick(true, ~b, ~a)
            }
        }
        m := "z"
        ()
    }
    "\${a} \${b}"
}`,
        expected: 'z b',
    },
];

describe('a lens returned from several borrowed lenses', () => {
    for (const sample of samples) {
        it(`verifies ${sample.name}`, () => {
            typedProgram(sample.source);
        });
        for (const backend of selectedBackends())
            it.skipIf(!backendAvailable(backend))(
                `${backend} runs ${sample.name}`,
                () => expectRun(backend, sample.source, { expected: sample.expected }),
                120_000,
            );
    }
});
