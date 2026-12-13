export function kernel(input: ArrayLike<number>) {
    let buffer = new Array<number>(2),
        head = 0,
        count = 0;
    return Array.from(input, (x) => {
        if (x < 0) {
            if (!count) return -1;
            const value = buffer[head];
            head = (head + 1) % buffer.length;
            count--;
            return value;
        }
        if (count === buffer.length) {
            const next = new Array<number>(count * 2);
            for (let i = 0; i < count; i++) next[i] = buffer[(head + i) % count];
            buffer = next;
            head = 0;
        }
        buffer[(head + count++) % buffer.length] = x;
        return -2;
    });
}
