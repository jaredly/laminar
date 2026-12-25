class Rejected {
    constructor(readonly value: number) {}
}
class Missing {}
function check(x: number) {
    if (x % 5 === 0) throw new Rejected(x);
    if (x % 7 === 0) throw new Missing();
    return x * 2;
}
function recover(x: number) {
    try {
        return check(x);
    } catch (error) {
        if (error instanceof Missing) return 7;
        throw error;
    }
}
const nested = (x: number) => recover(x) + 1;
function step(x: number) {
    try {
        return nested(x);
    } catch (error) {
        if (error instanceof Rejected) return error.value + 3;
        throw error;
    }
}
export function kernel(input: ArrayLike<number>) {
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) out.push(step(input[i]));
    return out;
}
