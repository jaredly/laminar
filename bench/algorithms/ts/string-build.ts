export function kernel(input: ArrayLike<number>) {
    let text = '';
    for (let i = 0; i < input.length; i++) text += `${input[i]},`;
    let digest = 0;
    for (let i = 0; i < text.length; i++)
        digest = (digest * 131 + text.charCodeAt(i) + 3) % 1000000007;
    return digest;
}
