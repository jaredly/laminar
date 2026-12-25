export function kernel(input: ArrayLike<number>) {
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
        let h = 0;
        for (const c of String(input[i] / 7)) h = (h * 31 + c.codePointAt(0)!) % 1000003;
        out.push(h);
    }
    return out;
}
