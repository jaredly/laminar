// Program text for each input set and build mode. Pure text handling, so the runner can import it
// without loading the compiler.
//
// A set file has three marked parts: the common code, `// SHOW` (the formatting step), and
// `// MAIN` (the entry point). This module swaps the last two:
//   format   the set's own show; the entry is the checksum of `rounds` passes
//   control  show is replaced by a bit test, so the loop runs without formatting
//   check    the set's own show; the entry is every input as display text and as bits

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const setNames = [
    'small-integers',
    'typical-decimals',
    'extreme-magnitudes',
    'random-bits',
] as const;
export type SetName = (typeof setNames)[number];
export type Mode = 'format' | 'control' | 'check';

/** Inputs per pass. Must match the literal `4096` in the set files. */
export const valuesPerRound = 4096;
/** The modulus of the checksum fold, which keeps every Int small. */
export const checksumModulus = 1000000007;

const controlShow = `// SHOW
// Control: the same reads of the input, without any formatting.
fn show(x) {
    Int.fromInteger(bitAnd(Float.toBits(x), U64.fromInteger(127)))
}
`;

const checkMain = `// MAIN
{
    let shown = String.join(displays(0, []), "|")
    let words = String.join(bitWords(0, []), "|")
    "\${shown}\\n\${words}"
}
`;

export function programSource(set: SetName, mode: Mode, rounds: number): string {
    if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error('rounds must be >= 1');
    const text = readFileSync(join(import.meta.dir, 'laminar', `${set}.lm`), 'utf8');
    const showAt = text.indexOf('// SHOW\n');
    const mainAt = text.indexOf('// MAIN\n');
    if (showAt < 0 || mainAt < showAt) throw new Error(`${set}.lm lacks // SHOW or // MAIN`);
    const common = text.slice(0, showAt);
    const show = text.slice(showAt, mainAt);
    const main =
        mode === 'check'
            ? checkMain
            : `// MAIN
rounds(${rounds}, 0)
`;
    return common + (mode === 'control' ? controlShow : show) + main;
}
