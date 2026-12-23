/**
 * Random programs that throw through owned lenses (docs/done/exceptions-plan.md). Every cleanup
 * prints what its lens held, so the output records when each lens ended and with what, on the
 * way out of a throw as much as at a normal exit. There is no expected output: the reference
 * evaluator is the oracle for the compiled backends.
 *
 * A program is determined by its seed. The generator tracks which lenses are alive and what
 * each stretch of code can throw, so what it writes should always type check:
 *
 * - a lens is created, lent, written through, or moved into a function or a closure;
 * - an error is thrown, or not, directly or from a function, with heap or number payloads;
 * - heap values are alive, or half built, at the points that may throw;
 * - a `try` catches some of what its body throws, with or without a `...rest` arm.
 *
 * A lens that a `try` body moves is not used again, whichever way the body leaves.
 */
const labels = ['Bad', 'Worse', 'Odd'] as const;
type Label = (typeof labels)[number];
/** Each label has one payload, so rows from different places always agree. */
const payload: Record<Label, (n: number) => string> = {
    Bad: (n) => `Bad("bad ${n}")`,
    Worse: (n) => `Worse(${n})`,
    Odd: (n) => `Odd([:"odd ${n}", "more":])`,
};
const caught: Record<Label, string> = {
    Bad: 'Bad(why) -> recordOutput("caught \\${why}")',
    Worse: 'Worse(n) -> recordOutput("caught \\${n}")',
    Odd: 'Odd(items) -> recordOutput("caught odd")',
};

type Block = { statements: string[]; throws: Set<Label> };

export function throwsProgram(seed: number): string {
    let state = seed * 7919 + 1;
    const random = (n: number) => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return Math.floor((state / 2147483648) * n);
    };
    // The first values follow the seed too closely.
    for (let i = 0; i < 5; i++) random(2);

    let names = 0,
        made = 0;
    const helpers: string[] = [];
    const flag = () => (random(3) === 0 ? 'true' : 'false');
    const label = () => labels[random(labels.length)]!;
    const connect = () => `~connection("c${made++}")`;
    const bump = (x: string) => `${x} := "\${dup(~${x})}+"`;
    const text = (statements: string[]) => `{\n${[...statements, '()'].join('\n')}\n}`;
    const add = (to: Set<Label>, from: Set<Label>) => from.forEach((v) => to.add(v));

    /** Statements over the lenses in `live`, which loses whatever moves. */
    const block = (live: Set<string>, depth: number, count: number): Block => {
        const out: string[] = [],
            throws = new Set<Label>();
        /** Closures to call before the block ends. */
        const pending: { call: string; throws: Set<Label> }[] = [];
        const pick = () => [...live][random(live.size)]!;
        const taken = () => {
            const x = pick();
            live.delete(x);
            return x;
        };
        /** A statement that throws `of` when its flag is set. */
        const raise = (of: Label) => {
            throws.add(of);
            return `if ${flag()} then throw ${payload[of](made++)} else ()`;
        };
        for (let step = 0; step < count; step++) {
            const choice = random(13);
            const nests = depth < 3;
            if (choice === 0 || !live.size) {
                const x = `l${names++}`;
                out.push(`let ${x} = ${connect()}`);
                live.add(x);
            } else if (choice === 1) out.push(`peek(~${pick()})`);
            else if (choice === 2) out.push(bump(pick()));
            else if (choice === 3) out.push(`end(~${taken()})`);
            else if (choice === 4) out.push(raise(label()));
            else if (choice === 5) {
                // Heap values that a later throw has to free.
                const v = `v${names++}`;
                out.push(`let mut ${v} = [:"kept ${made++}", "also":]`);
                out.push(`${v}[0] := "changed ${made++}"`);
            } else if (choice === 6) {
                // Values half built when the last of them throws.
                const of = label();
                throws.add(of);
                out.push(
                    `let _ = hold("first ${made++}", [:"second ${made++}":], fail${of}(${flag()}))`,
                );
            } else if (choice === 7 && nests) {
                const helper = `helper${names++}`;
                const inner = block(new Set(['c']), depth + 1, 1 + random(4));
                helpers.push(`fn ${helper}(own ~c) ${text(inner.statements)}`);
                add(throws, inner.throws);
                out.push(`${helper}(~${taken()})`);
            } else if (choice === 8 && nests) {
                const captured = new Set<string>();
                for (let k = 0; k <= random(2) && live.size; k++) captured.add(taken());
                // Each captured lens is mentioned first, so the closure does take it.
                const uses = [...captured].map((x) => `peek(~${x})`);
                const inner = block(new Set(captured), depth + 1, 1 + random(4));
                const task = `task${names++}`;
                out.push(`let mut ${task} = fn () ${text([...uses, ...inner.statements])}`);
                // A closure that holds a lens must be called, which a throw before then
                // would prevent, so it is called at once.
                add(throws, inner.throws);
                out.push(random(2) === 0 ? `${task}()` : `run(${task})`);
            } else if ((choice === 9 || choice === 10) && nests) {
                const body = new Set(live);
                const inner = block(body, depth + 1, 1 + random(5));
                // What the body moved is gone, however it left.
                for (const x of [...live]) if (!body.has(x)) live.delete(x);
                if (!inner.throws.size) {
                    out.push(`if true then ${text(inner.statements)} else ()`);
                } else {
                    const arms: string[] = [];
                    const left = new Set(inner.throws);
                    for (const of of inner.throws)
                        if (random(2) === 0) {
                            const handling = block(new Set(), depth + 1, random(3));
                            add(throws, handling.throws);
                            left.delete(of);
                            const [pattern, report] = caught[of].split(' -> ');
                            arms.push(
                                `${pattern} -> ${text([report!, ...handling.statements, ...[...live].map((x) => bump(x))])}`,
                            );
                        }
                    const rest = random(3);
                    if (rest === 0 || !arms.length) arms.push('_ -> recordOutput("caught rest")');
                    else if (rest === 1 && left.size) {
                        arms.push(
                            `...others -> ${text(['recordOutput("passing on")', 'throw others'])}`,
                        );
                        add(throws, left);
                    } else add(throws, left);
                    out.push(`try ${text(inner.statements)} catch {\n${arms.join('\n')}\n}`);
                }
            } else if (choice === 11 && nests) {
                const a = new Set(live),
                    b = new Set(live);
                const yes = block(a, depth + 1, random(4)),
                    no = block(b, depth + 1, random(4));
                add(throws, yes.throws);
                add(throws, no.throws);
                out.push(
                    `if ${random(2) === 1} then ${text(yes.statements)} else ${text(no.statements)}`,
                );
                // Moved by either branch is gone afterwards.
                for (const x of [...live]) if (!a.has(x) || !b.has(x)) live.delete(x);
            } else if (choice === 12) {
                const x = taken(),
                    y = `l${names++}`;
                live.add(y);
                out.push(`let ${y} = ~wrap(~${x})`);
            }
        }
        for (const p of pending) out.push(p.call);
        return { statements: [...out, `recordOutput("-${depth}")`], throws };
    };

    const main = block(new Set(), 0, 5 + random(8));
    // Whatever gets this far is reported by name.
    const top = main.throws.size
        ? `try ${text(main.statements)} catch {\n${[...main.throws]
              .map((of) => caught[of])
              .join('\n')}\n}`
        : text(main.statements);
    const failures = labels.map(
        (of) => `fn fail${of}(now) { if now then throw ${payload[of](0)} else "no ${of}" }`,
    );
    return `// laminar: dual
// Ordering probes are best effort; missing output fails the test oracle.
fn recordOutput(text) {try {print(text)} catch {IoError(_) -> ()}}
fn connection(mut n) ~{
    lens fd <- n
    recordOutput("close \${dup(~fd)}")
}
fn peek(mut ~conn) { recordOutput("peek \${dup(~conn)}") }
fn end(own ~c) { recordOutput("end \${dup(~c)}") }
fn wrap(own ~c) ~{
    c := "\${dup(~c)}w"
    c
}
fn run(mut f) { f() }
fn hold(a, b, c) { () }
${failures.join('\n')}
${helpers.join('\n')}
{
${top}
}
`;
}
