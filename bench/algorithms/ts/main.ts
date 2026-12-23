import { readFileSync } from 'node:fs';
type Result = number | number[] | number[][] | Uint8Array;
// Appended with a call to run() by bench/algorithms/build.ts, which tsc never sees.
// @ts-ignore
function run(kernel: (input: number[] | Uint8Array) => Result, packed: boolean) {
    const [n, batches, ...values] = readFileSync(0, 'utf8').trim().split('\n').map(Number);
    if (values.length !== n || !(batches > 0)) throw Error('invalid input');
    const input = packed ? Uint8Array.from(values) : values;
    let total = 0,
        result: Result = 0;
    for (let b = 0; b < batches; b++) {
        result = kernel(input);
        let digest = 0;
        if (typeof result === 'number') digest = result;
        else
            for (const item of result) {
                const term = typeof item === 'number' ? item + 3 : item[0] * 17 + item[1];
                digest = (digest * 131 + term) % 1000000007;
            }
        total = (total + digest) % 1000000007;
    }
    console.log(JSON.stringify([result instanceof Uint8Array ? [...result] : result, total]));
}
