export function kernel(input: ArrayLike<number>) {
    const records = Array.from(input, (key, i) => [key, i]);
    const scratch = new Array<number[]>(input.length);
    for (let width = 1; width < input.length; width *= 2) {
        for (let start = 0; start < input.length; start += 2 * width) {
            const mid = Math.min(start + width, input.length),
                end = Math.min(mid + width, input.length);
            let left = start,
                right = mid;
            for (let i = start; i < end; i++)
                scratch[i] =
                    left < mid && (right === end || records[left][0] <= records[right][0])
                        ? records[left++]
                        : records[right++];
            for (let i = start; i < end; i++) records[i] = scratch[i];
        }
    }
    return records;
}
