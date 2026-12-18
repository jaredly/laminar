// Text primitives shared across layers, with no dependencies of their own.

/** Compare strings by Unicode scalar value, not UTF-16 code unit. */
export function compareCodePoints(a: string, b: string): number {
    const left = [...a];
    const right = [...b];
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
        const x = left[i]!.codePointAt(0)!;
        const y = right[i]!.codePointAt(0)!;
        if (x !== y) return x < y ? -1 : 1;
    }
    return left.length - right.length;
}
