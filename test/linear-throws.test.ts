/**
 * Errors on the linear backend. A function that may throw gives `Ok` or `Raised`, both with
 * what its lens parameters hold in the end, and each `Raised` arm does what the way out has
 * to do. Every program must give what the reference evaluator gives, with the same output,
 * which records the order of the cleanups on the way out. The snapshots are documentation,
 * so review a change to them by reading it.
 */
import { describe, expect, it } from 'bun:test';
import { runJs } from '../src/backends/js/emit.ts';
import { checkSource, compileLinear } from './backend/checked-source.ts';
import type { LinearProgram } from '../src/linear-ir/linear-ir.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { normalize } from './backend/backends.ts';
import { checkedEntry } from './backend/checked-entry.ts';
import { lowerDual, throwingHeader, throwingPrograms } from './backend/linear-throws-samples.ts';
import { linearThrowsProgram } from './backend/linear-throws-random.ts';
import { referenceRun } from './backend/reference-run.ts';
import { throwsProgram } from './backend/throws-programs.ts';
import { throwsSamples } from './backend/throws-samples.ts';
import { internalOutputBindings } from './backend/internal-output.ts';
import { definitionDisplayName } from '../src/runtime/fingerprint.ts';

/** Runs lowered IR, and holds it to the reference's result and output, which it returns. */
function differential(program: LinearProgram, source: string): string {
    let output = '';
    const result = runJs(program, { stdout: (text) => (output += text) });
    const dual = /^\s*\/\/\s*laminar: dual/m.test(source);
    const reference = referenceRun(
        checkSource(source, { serviceBindings: internalOutputBindings(dual) }),
    );
    expect(output).toBe(reference.output);
    expect(normalize(result)).toEqual(normalize(reference.result));
    return output;
}

/** The functions of the header, which the snapshots leave out. */
const shared = ['say', 'check', 'logged', 'bump'];

describe('printed linear IR of programs that throw', () => {
    for (const [name, body] of Object.entries(throwingPrograms))
        it(name, () => {
            const source = throwingHeader + body;
            const program = compileLinear(source, {
                pure: true,
                serviceBindings: internalOutputBindings(),
            });
            const used = {
                ...program,
                functions: program.functions.filter(
                    (f) => !shared.includes(definitionDisplayName(f.name)),
                ),
            };
            const output = differential(program, source);
            expect(
                `\n${body}\n---\n${printLinearProgram(used)}\n--- output\n${output}`,
            ).toMatchSnapshot();
        });

    it('the functions they share', () => {
        const program = compileLinear(
            `${throwingHeader}{
    let m = 0
    try {bump(~m, 1)
    let t = ~logged("t", 1)
    check(2)} catch {_ -> say("caught")}
}`,
            { pure: true, serviceBindings: internalOutputBindings() },
        );
        expect(printLinearProgram({ ...program, units: [] })).toMatchSnapshot();
    });
});

describe('the dual-mode throwing fixtures', () => {
    /** What they use that the backend leaves out. */
    const leftOut: Record<string, string> = {
        'errors and dependencies together': 'dependencies',
        'a dependency that lists what it throws': 'dependencies',
    };
    for (const { name, source } of throwsSamples)
        it(name, () => {
            const checked = checkedEntry(source);
            const construct = leftOut[name];
            if (construct === undefined) {
                differential(lowerDual(checked), checked);
                return;
            }
            let thrown: { code?: string; message?: string } | undefined;
            try {
                lowerDual(checked);
            } catch (error) {
                thrown = error as { code?: string; message?: string };
            }
            expect(thrown?.code).toBe('unsupported-linear');
            expect(thrown?.message).toContain(construct);
        });
});

/**
 * Random programs that throw through owned lenses. `LAMINAR_THROW_SEEDS=1000-1400` runs
 * another range, and a failure names its seed.
 */
describe('random programs that throw through owned lenses', () => {
    const requested = /^(\d+)-(\d+)$/.exec(process.env.LAMINAR_THROW_SEEDS ?? '');
    const [first, end] = requested ? [Number(requested[1]), Number(requested[2])] : [0, 300];
    it(`agree with the reference on seeds ${first} to ${end - 1}`, () => {
        let thrown = 0,
            ended = 0;
        for (let seed = first; seed < end; seed++) {
            const source = checkedEntry(throwsProgram(seed));
            try {
                const output = differential(lowerDual(source), source);
                thrown += output.match(/^caught/gm)?.length ?? 0;
                ended += output.match(/^close /gm)?.length ?? 0;
            } catch (error) {
                throw new Error(`Seed ${seed} failed: ${(error as Error).message}\n\n${source}`);
            }
        }
        // Guards against a generator that quietly stops throwing, or stops making lenses.
        if (!requested) {
            expect(thrown).toBeGreaterThan(150);
            expect(ended).toBeGreaterThan(600);
        }
            // A requested range may be of any length.
    }, requested ? 3_600_000 : 240_000); // prettier-ignore
});

/** Random pure-mode programs that throw while computed lenses are open. */
describe('random programs that throw through computed lenses', () => {
    it('agree with the reference on 300 seeds', () => {
        let caught = 0,
            ended = 0;
        for (let seed = 0; seed < 300; seed++) {
            const source = linearThrowsProgram(seed);
            try {
                const output = differential(
                    compileLinear(source, {
                        pure: true,
                        serviceBindings: internalOutputBindings(),
                    }),
                    source,
                );
                caught += output.match(/^caught|caught$/gm)?.length ?? 0;
                ended += output.match(/^end /gm)?.length ?? 0;
            } catch (error) {
                throw new Error(`Seed ${seed} failed: ${(error as Error).message}\n\n${source}`);
            }
        }
        // Guards against a generator that quietly stops throwing, or stops making lenses.
        expect(caught).toBeGreaterThan(100);
        expect(ended).toBeGreaterThan(300);
    }, 240_000);
});

/** Printed IR of owned lenses on the way out, which only dual mode can write. */
describe('printed linear IR of owned lenses that a throw ends', () => {
    const header = `// laminar: dual
fn say(mut text) {try {print(text)} catch {_ -> ()}}
fn connection(mut n) ~{
    lens fd <- n
    say("close \${dup(~fd)}")
}
fn end(mut ~c) { say("end \${dup(~c)}") }
fn check(mut now) { if now then throw Bad else () }
`;
    const programs: Record<string, string> = {
        'an owned parameter is ended on the way out': `fn use(mut ~c, mut now) {
    check(now)
    end(~c)
}
{
    try {use(~connection(1), true)} catch {Bad -> say("caught")}
}`,
        'a lens that only one branch gives away': `fn go(mut flag, mut now) {
    let a = ~connection(1)
    if flag then {
        check(now)
        end(~a)
    } else ()
    say("after")
}
{
    try {go(true, true)} catch {Bad -> say("caught")}
    try {go(false, true)} catch {Bad -> say("caught")}
}`,
        'a try that would have given the lens away ends it instead': `{
    let a = ~connection(1)
    try {
        check(true)
        end(~a)
    } catch {Bad -> say("caught")}
    say("after")
}`,
        'a closure that holds a lens and throws': `{
    let a = ~connection(1)
    let mut task = fn () {
        check(true)
        end(~a)
    }
    try {task()} catch {Bad -> say("caught")}
}`,
    };
    for (const [name, body] of Object.entries(programs))
        it(name, () => {
            const source = header + body;
            const program = lowerDual(source);
            const used = {
                ...program,
                functions: program.functions.filter(
                    (f) =>
                        !['say', 'connection', 'end', 'check'].includes(
                            definitionDisplayName(f.name),
                        ),
                ),
            };
            const output = differential(program, source);
            expect(
                `\n${body}\n---\n${printLinearProgram(used)}\n--- output\n${output}`,
            ).toMatchSnapshot();
        });
});
