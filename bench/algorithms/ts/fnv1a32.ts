export function kernel(input: ArrayLike<number>) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input[i], 16777619);
    return hash >>> 0;
}
