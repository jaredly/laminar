import { readFileSync } from 'node:fs';
const src = readFileSync('input.txt');
const n = Number(process.argv[2]);
const at = (i: number) => (i < src.length ? src[i] : 0);
const A = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 39,
    D = (c: number) => c >= 48 && c <= 57;
function lex() {
    const table = new Map<string, number>();
    let i = 0,
        t = 0,
        d = 0;
    while (i < src.length) {
        const c = at(i);
        if (c === 32 || c === 10 || c === 9 || c === 13) {
            i++;
            continue;
        }
        if (c === 47 && at(i + 1) === 47) {
            while (i < src.length && at(i) !== 10) i++;
            continue;
        }
        t++;
        if (A(c)) {
            const s = i;
            while (A(at(i)) || D(at(i))) i++;
            const k = src.toString('latin1', s, i);
            let id = table.get(k);
            if (id === undefined) {
                id = table.size;
                table.set(k, id);
            }
            d = (d * 131 + id) % 1000000007;
        } else if (D(c)) {
            while (D(at(i))) i++;
            d = (d * 131 + 1) % 1000000007;
        } else if (c === 34) {
            i++;
            while (i < src.length && at(i) !== 34) i += at(i) === 92 ? 2 : 1;
            i++;
            d = (d * 131 + 2) % 1000000007;
        } else {
            i++;
            d = (d * 131 + c) % 1000000007;
        }
    }
    return `${t} ${d} ${table.size}`;
}
let r = '';
for (let k = 0; k < n; k++) r = lex();
console.log(r);
