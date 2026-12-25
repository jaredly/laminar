export function kernel(input: ArrayLike<number>) {
    let state = { cells: Array<number>(16).fill(0), edits: 0 };
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
        const x = input[i];
        const next = { cells: [...state.cells], edits: state.edits + 1 };
        next.cells[x % 16] = x;
        out.push(state.cells[x % 16] + next.cells[(x + 1) % 16] + next.edits);
        state = next;
    }
    return out;
}
