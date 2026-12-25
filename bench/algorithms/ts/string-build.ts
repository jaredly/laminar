export function kernel(input: ArrayLike<number>) {
    let text = '';
    for (let i = 0; i < input.length; i++) text += `${input[i]},`;
    let h = 0;
    for (const c of text) h = (h * 131 + c.codePointAt(0)!) % 1000000007;
    return h;
}
