type Node = { value: number; next: Node | null };
export function kernel(input: ArrayLike<number>) {
    let head: Node | null = null;
    for (let i = 0; i < input.length; i++) head = { value: input[i], next: head };
    let digest = 0;
    for (let p = head; p; p = p.next) digest = (digest * 131 + p.value + 3) % 1000000007;
    return digest;
}
