type Entry = { word: string; count: number; next: Entry | null };
export function kernel(input: ArrayLike<number>) {
    let head = null as Entry | null;
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
        const word = `item-${input[i] % 32}`;
        let last: Entry | null = null;
        let at: Entry | null = head;
        while (at && at.word !== word) {
            last = at;
            at = at.next;
        }
        if (!at) {
            at = { word, count: 0, next: null };
            if (last) last.next = at;
            else head = at;
        }
        out.push(++at.count);
    }
    return out;
}
