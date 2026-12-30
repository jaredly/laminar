// Saying why two types had to be the same, which only whoever asked for that knows.
import { decodeDeclarationIdentity } from './identity.ts';
import { TypeDiagnostic, type Mismatch, type PathStep, type Solver, type Ty } from './types.ts';

/** Some source, which a node is. */
export type Spot = { loc: number; end?: number };

export type Reason = {
    /** What had to be of a certain type, such as "the left side of `+`". */
    subject: string;
    /** Which of the two types given to `unify` it had to be. */
    expected: 0 | 1;
    /** What to say instead of "`subject` must be `expected`, but it is `found`". */
    sentence?: (expected: string, found: string) => string;
    /** Where the mistake is, if not where the checker was. */
    at?: Spot;
    /** The places that say why that type was expected. */
    related?: { at: Spot; label: string }[];
    /** When the subject already says how the path begins: the types at that point. */
    within?: { whole: [Ty, Ty]; steps: number };
    /** What to do about it, given how `found` is written. */
    help?: (found: string) => string;
};

/** The way into a type, in words, from the innermost step outward. */
export function describePath(path: readonly PathStep[]): string {
    const parts: string[] = [];
    for (let i = 0; i < path.length; i++) {
        const step = path[i]!;
        switch (step.kind) {
            case 'field': {
                const fields = [step.name];
                for (let next = path[i + 1]; next?.kind === 'field'; next = path[++i + 1])
                    fields.push(next.name);
                parts.push(`field \`${fields.join('.')}\``);
                break;
            }
            case 'case': {
                const next = path[i + 1];
                if (next?.kind === 'item') {
                    parts.push(`argument ${next.index + 1} of \`${step.name}\``);
                    i++;
                } else parts.push(`case \`${step.name}\``);
                break;
            }
            case 'item':
                parts.push(`element ${step.index + 1}`);
                break;
            case 'parameter':
                parts.push(`parameter ${step.index + 1}`);
                break;
            case 'result':
                parts.push('the result');
                break;
            case 'dependency':
                parts.push(`the dependency \`${step.name}\``);
                break;
            case 'argument':
                parts.push(`what the \`${step.of}\` holds`);
                break;
        }
    }
    return parts.reverse().join(' of ');
}

/** Rewrite `error`, which says that two types differ, to say why they could not. */
export function explainMismatch(
    solver: Solver,
    error: unknown,
    why: (mismatch: Mismatch) => Reason | undefined,
): unknown {
    // The first to explain is the closest to the mistake.
    if (!(error instanceof TypeDiagnostic) || !error.mismatch || error.reasoned) return error;
    const mismatch = error.mismatch,
        reason = why(mismatch);
    if (!reason) return error;
    const whole = reason.within?.whole ?? mismatch.whole,
        path = mismatch.path.slice(reason.within?.steps ?? 0),
        print = solver.printer();
    const pick = ([a, b]: [Ty, Ty]) => (reason.expected === 0 ? [a, b] : [b, a]) as [Ty, Ty];
    const [expected, found] = pick(whole).map(print) as [string, string];
    let message =
        reason.sentence?.(expected, found) ??
        `${reason.subject} must be \`${expected}\`, but it is \`${found}\``;
    if (path.length) {
        const [wanted, got] = pick(mismatch.leaf).map(print);
        message += `. They differ in ${describePath(path)}, where \`${wanted}\` is expected and \`${got}\` is found`;
    }
    if (mismatch.note) message += `: ${mismatch.note(print).replace(/^\. /, '')}`;
    error.message = message;
    error.reasoned = true;
    if (reason.help) error.help.push(reason.help(found));
    // Where the two types differ deep down, the whole of them says too much to repeat.
    // (A declared type is measured by the name it is written with, not its identity.)
    const written = found.replace(
        /@[^@\s,()[\]{}|]+@[\w.%]+/g,
        (identity) => decodeDeclarationIdentity(identity)?.path.join('.') ?? identity,
    );
    if (!path.length && written.length <= 40) error.label = `\`${found}\``;
    if (reason.at) {
        error.loc = reason.at.loc;
        error.end = reason.at.end;
    }
    for (const { at, label } of reason.related ?? [])
        error.related.push({ loc: at.loc, end: at.end, label });
    return error;
}
