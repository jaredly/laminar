export function kernel(input: ArrayLike<number>) {
    let a = 1,
        b = 0;
    for (let i = 0; i < input.length; i++) {
        a = (a + input[i]) % 65521;
        b = (b + a) % 65521;
    }
    return b * 65536 + a;
}
