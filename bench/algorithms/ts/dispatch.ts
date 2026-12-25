const weights = [3, 1, 4, 1, 5, 9, 2, 6];
interface Curve {
    at(x: number): number;
}
class Line implements Curve {
    constructor(
        readonly slope: number,
        readonly base: number,
    ) {}
    at(x: number) {
        return this.slope * x + this.base;
    }
}
class Square implements Curve {
    constructor(readonly k: number) {}
    at(x: number) {
        return x * x + this.k;
    }
}
const sample = (curve: Curve, x: number) => curve.at(x) + curve.at(x + 1);
export function kernel(input: ArrayLike<number>) {
    const n = input.length;
    const rate = (x: number) => x * 11 + n;
    const chain = [(x: number) => x + n, (x: number) => x * 2, (x: number) => x + 13];
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
        const x = input[i];
        let y = x;
        for (const f of chain) y = f(y);
        const curves = sample(new Line(3, 2), x) + sample(new Square(5), x);
        out.push((y * weights[x % 8] + curves + rate(x)) % 1009);
    }
    return out;
}
