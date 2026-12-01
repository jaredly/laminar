/**
 * Random pure-mode programs that throw while computed lenses are open: lens results, joined
 * lenses, temporary lenses, borrowed matches, elements of vectors and lens arguments. Every
 * temporary lens prints what it holds as it ends, so the output records when each one was
 * put back, and with what, on the way out of a throw as much as at a normal exit. There is
 * no expected output: the reference evaluator is the oracle. A program is determined by its
 * seed.
 */
const header = `type Pair := [Pair(Int, Int)]
fn say(text) {try {print(text)} catch {_ -> ()}}
fn check(n) { if n > 5 then throw Big(1) else () }
fn value(n) {
    check(n + 0)
    7
}
fn logged(name, v) ~{lens x <- v
    try {print("end \${name} \${x}")} catch {_ -> ()}}
fn bump(~x, n) {
    x := x + 1
    check(n)
    x := x + 1
    ()
}
fn both(~a, ~b, n) {
    a := a + 10
    check(n)
    b := b + 20
    ()
}
fn set(~a, n) {
    a := n
    ()
}
fn choose(flag, n, ~a, ~b) ~{
    check(n)
    match flag {
        true -> a
        false -> b
    }
}
fn nested(flag, n, ~a, ~b) ~{
    match flag {
        true -> {
            check(n)
            a
        }
        false -> b
    }
}
fn wrapped(name, n) ~logged(name, value(n))
`;

export function linearThrowsProgram(seed: number): string {
    let state = seed * 7919 + 1;
    const random = (n: number) => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return Math.floor((state / 2147483648) * n);
    };
    // The first values follow the seed too closely.
    for (let i = 0; i < 5; i++) random(2);
    let names = 0;
    const fresh = (stem: string) => `${stem}${names++}`;
    /** A number that `check` throws for about one time in six. */
    const number = () => (random(6) === 0 ? 6 + random(4) : random(6));
    const flag = () => (random(2) === 0 ? 'true' : 'false');

    /** Statements over the integers that `live` names, which they may borrow. */
    const block = (live: string[], depth: number, count: number, matched = false): string => {
        const out: string[] = [];
        const pick = (from = live) => from[random(from.length)]!;
        /** Two of them, if there are two, and the rest. */
        const two = (): [string, string, string[]] | undefined => {
            if (live.length < 2) return undefined;
            const a = pick(),
                b = pick(live.filter((x) => x !== a));
            return [a, b, live.filter((x) => x !== a && x !== b)];
        };
        const show = (x: string) => `say("${x} \\\${dup(~${x})}")`;
        for (let step = 0; step < count; step++) {
            const nests = depth < 2;
            const choice = random(18);
            if (choice === 0 || !live.length) {
                const x = fresh('v');
                out.push(`let ${x} = ${number()}`);
                live.push(x);
            } else if (choice === 1) out.push(`${pick()} := ${number()}`);
            else if (choice === 2) out.push(`bump(~${pick()}, ${number()})`);
            else if (choice === 3) out.push(`check(${number()})`);
            else if (choice === 4) {
                const x = fresh('l');
                out.push(`let ${x} = ~logged("${x}", ${number()})`);
                live.push(x);
            } else if (choice === 5) out.push(show(pick()));
            else if (choice === 6) out.push(`set(~${pick()}, value(${number()}))`);
            else if (choice === 7)
                out.push(`set(~logged("${fresh('a')}", ${number()}), value(${number()}))`);
            else if (choice >= 8 && choice <= 11 && nests) {
                const found = two();
                if (!found) continue;
                const [a, b, others] = found;
                const x = fresh('j');
                const lens = [
                    `choose(${flag()}, ${number()}, ~${a}, ~${b})`,
                    `nested(${flag()}, ${number()}, ~${a}, ~${b})`,
                    `{match ${flag()} {\ntrue -> {\ncheck(${number()})\n${a}\n}\nfalse -> ${b}\n}}`,
                    `wrapped("${x}", ${number()})`,
                ][choice - 8]!;
                const inner = block([x, ...others], depth + 1, 1 + random(4), matched);
                out.push(`{\nlet ${x} = ~${lens}\n${inner}\n}`, show(a), show(b));
            } else if (choice === 12 && nests) {
                const a = block([...live], depth + 1, random(4), matched),
                    b = block([...live], depth + 1, random(4), matched);
                out.push(`match ${flag()} {\ntrue -> {\n${a}\n}\nfalse -> {\n${b}\n}\n}`);
                // Typed IR rejects a `try` that catches something inside a borrowed match.
            } else if (choice === 13 && nests && !matched) {
                const body = block([...live], depth + 1, random(5), matched);
                const handled = block([...live], depth + 1, random(3), matched);
                out.push(
                    `try {\n${body}\ncheck(${number()})\n()\n} catch {\nBig(_) -> {\n${handled}\n}\n_ -> say("other")\n}`,
                );
            } else if (choice === 14 && nests) {
                const p = fresh('p'),
                    a = fresh('f'),
                    b = fresh('s');
                const inner = block([a, b, ...live], depth + 1, 1 + random(4), true);
                out.push(
                    `let ${p} = Pair(${number()}, ${number()})`,
                    `match ~${p} {\nPair(${a}, ${b}) -> {\n${inner}\n}\n}`,
                    `match ${p} {\nPair(${a}, ${b}) -> say("${p} \\\${${a}} \\\${${b}}")\n}`,
                );
            } else if (choice === 15 && !matched) {
                const v = fresh('w');
                out.push(
                    `let ${v} = [:${number()}, ${number()}:]`,
                    `try {bump(~${v}[${random(3)}], ${number()})} catch {\n_ -> say("${v} caught")\n}`,
                    `say("${v} \\\${dup(~${v}[0])} \\\${dup(~${v}[1])}")`,
                );
            } else if (choice === 16) {
                const found = two();
                if (found) out.push(`both(~${found[0]}, ~${found[1]}, ${number()})`);
            } else if (choice === 17) {
                const found = two();
                if (found)
                    out.push(
                        `choose(${flag()}, ${number()}, ~${found[0]}, ~${found[1]}) := ${number()}`,
                    );
            }
        }
        return [...out, '()'].join('\n');
    };

    const main = block([], 0, 5 + random(10));
    return `${header}{
try {
${main}
check(${number()})
say("through")
} catch {
Big(_) -> say("caught")
_ -> say("caught other")
}
}`;
}
