// Hosted operation implementations for the ts-node adapter. The generated program imports
// these exports directly; a checked error is thrown as the generated runtime's LaminarThrow.

declare const process: { stdout: { write(text: string): void } };

/** `Console.line :: (String) ={OutputError, !Stdout}> ()` */
export function consoleLine(text: string): null {
    process.stdout.write(`${text}\n`);
    return null;
}

let randomState = 2463534242;

/** `Random.nextU32 :: () ={!Draw}> U32`: deterministic xorshift32; a U32 is a JS number. */
export function randomNextU32(): number {
    let x = randomState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    randomState = x >>> 0;
    return randomState;
}
