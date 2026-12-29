import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Completion } from '@/src/backend/lens-forward.ts';
import { forwardedErrorCleanup } from '@/src/optimized-ir/errors.ts';
import type { UnwindStep } from '@/src/typed-ir/typed-ir.ts';
import { cBytes } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { unsupported } from './layouts.ts';
import { drop } from './ownership.ts';
import { print } from './print.ts';
import { flushParameters, nothing, ref, spelled, type FunctionState } from './state.ts';
import { converted } from './unions.ts';

/**
 * Leave for the handler with `error`, of the union `from`, after what `before` and
 * the unwind list do, which includes freeing what the scopes left behind hold. This
 * is a path of its own: nothing it does to storage or to the pending lenses is seen
 * by the code that follows.
 */
export function leave(
    f: FunctionState,
    error: Expr,
    from: string,
    steps: readonly UnwindStep[],
    output: Statement[],
    before?: Completion,
    uncaught = false,
    /** Where this raises the error, if it is raised here and not passed on. */
    origin?: string,
): void {
    const saved = f.storage.snapshot(),
        pendingLenses = f.lensMaps.snapshot();
    const way: Statement[] = [],
        exit: Statement[] = [];
    output.push(way, exit);
    before?.(way);
    unwind(f, steps, way);
    recordRaise(f, way, origin);
    if (uncaught) report(f, error, from, exit);
    else passOn(f, error, from, way, exit);
    f.storage.reset(saved);
    f.lensMaps.restore(pendingLenses);
}

/** Keeps `origin` as where the error in flight was raised, in a test build. */
export function raisedHere({ low }: FunctionState, origin: string, output: Statement[]): void {
    if (low.raisedAt === undefined) return;
    output.push(`${low.names.use(low.raisedAt)} = ${cBytes(origin).literal};`);
}

/**
 * After the way out of a failure, in a test build, `way` leaves the recorded origin that of the
 * error in flight: `origin` if it is raised here, and otherwise what it was, as the cleanups may
 * raise and catch errors of their own.
 */
function recordRaise(f: FunctionState, way: Statement[], origin: string | undefined): void {
    const { raisedAt, names, registry } = f.low;
    if (raisedAt === undefined) return;
    if (origin !== undefined) raisedHere(f, origin, way);
    else if (way.length) {
        const before = `raisedBefore${registry.nextRaised()}`;
        way.unshift(`const char *${before} = ${names.use(raisedAt)};`);
        way.push(`${names.use(raisedAt)} = ${before};`);
    }
}

function unwind(f: FunctionState, steps: readonly UnwindStep[], way: Statement[]): void {
    const { low, storage, loans, held } = f;
    for (const step of steps) {
        if (step.kind === 'release') {
            loans.get(step.loan)?.finish(way);
            loans.delete(step.loan);
        } else if (step.kind === 'end') {
            (held.get(step.slot.place) ?? unsupported('Missing owned lens')).finish(way);
            held.delete(step.slot.place);
        } else if (step.kind === 'drop-place') {
            if (!f.places.has(step.slot.place)) continue;
            drop(low, storage.get(ref(f, step.slot)), way);
            storage.put(ref(f, step.slot), nothing(low));
        } else if (step.kind === 'discard') {
            const lens = f.lenses.get(step.value),
                expression = spelled(f, step.value);
            if (lens) lens.finish(way);
            else if (expression !== undefined)
                drop(low, { expression, layout: f.outputLayouts.get(step.value)! }, way);
        }
    }
}

/**
 * Nothing in the program can catch this: report the value after the unwind and stop the
 * process. `exit` works from a dispatch wrapper too, where `return` has no status to give.
 */
function report(f: FunctionState, error: Expr, from: string, exit: Statement[]): void {
    exit.push('fputs("laminar uncaught error: ", stdout);');
    print(f.low, error, from, exit);
    exit.push("putchar('\\n');", 'fflush(stdout);', 'exit(1);');
}

/** Hands `error` to the nearest handler, or to the caller where there is none. */
function passOn(
    f: FunctionState,
    error: Expr,
    from: string,
    way: Statement[],
    exit: Statement[],
): void {
    const { low, handlers } = f;
    const { cc } = low.code;
    const handler = handlers[handlers.length - 1];
    if (!handler) {
        flushParameters(f, way);
        const thrown =
            f.abi.error ?? unsupported('A function that cannot throw has an error to pass on');
        exit.push(
            cc`return (${low.names.returns(
                f.abi,
            )}){.failed = true, .as.error = ${converted(low, error, from, thrown)}};`,
        );
        return;
    }
    // Forwarding skips the handler's `throw`, which a test build records.
    const forwarded =
        low.raisedAt === undefined
            ? forwardedErrorCleanup(
                  handler.forwarding,
                  low.layouts.layout(from).fields.map((field) => field.name),
              )
            : undefined;
    if (forwarded) {
        // Compose source -> caught -> residual -> outer before allocating a
        // caught value. The original payload and ownership move directly.
        handlers.pop();
        leave(f, error, from, forwarded, way);
        handlers.push(handler);
        return;
    }
    way.push(f.locals.assign(handler.error, converted(low, error, from, handler.layout)));
    handler.edges.push({
        nested: way,
        state: f.storage.snapshot(),
        lenses: f.lensMaps.snapshot(),
    });
    exit.push(cText`goto ${handler.label};`);
}
