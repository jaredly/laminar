export function kernel(input: ArrayLike<number>) {
    const grid = Array.from({ length: input.length + 1 }, () => Array<number>(17).fill(0));
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
        const above = grid[i];
        const row = grid[i + 1];
        for (let j = 0; j < 16; j++)
            row[j + 1] =
                input[i] % 4 === (j * 7 + Math.floor(j / 3)) % 4
                    ? above[j] + 1
                    : Math.max(above[j + 1], row[j]);
        out.push(row[16]);
    }
    return out;
}
