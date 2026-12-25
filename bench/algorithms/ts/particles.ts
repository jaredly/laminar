type Particle = { x: number; y: number; vx: number; vy: number };
function advance(p: Particle): Particle {
    const x = p.x + p.vx * 0.25;
    const y = p.y + p.vy * 0.25;
    const moved = x < 0 || x > 1000 ? { ...p, vx: -p.vx } : { ...p, x };
    return y < 0 || y > 1000 ? { ...moved, vy: -p.vy } : { ...moved, y };
}
export function kernel(input: ArrayLike<number>) {
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
        const x = input[i];
        let p: Particle = { x, y: x * 0.5, vx: (x % 7) - 3, vy: (x % 5) - 2 };
        for (let step = 0; step < 16; step++) p = advance(p);
        out.push(Math.floor(p.x + p.y));
    }
    return out;
}
