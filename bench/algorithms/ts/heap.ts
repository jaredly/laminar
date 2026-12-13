export function kernel(input: ArrayLike<number>) {
    const heap = new Array<number>(input.length);
    let count = 0;
    function swap(i: number, j: number) {
        const tmp = heap[i];
        heap[i] = heap[j];
        heap[j] = tmp;
    }
    return Array.from(input, (x) => {
        if (x >= 0) {
            let i = count++;
            heap[i] = x;
            while (i > 0) {
                const parent = (i - 1) >> 1;
                if (heap[parent] <= heap[i]) break;
                swap(parent, i);
                i = parent;
            }
            return -2;
        }
        if (!count) return -1;
        const top = heap[0];
        heap[0] = heap[--count];
        let i = 0;
        while (2 * i + 1 < count) {
            let child = 2 * i + 1;
            if (child + 1 < count && heap[child + 1] < heap[child]) child++;
            if (heap[i] <= heap[child]) break;
            swap(i, child);
            i = child;
        }
        return top;
    });
}
