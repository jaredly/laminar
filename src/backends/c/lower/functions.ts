import type { ConcreteCode } from '@/src/concrete-ir/concrete-ir.ts';
import { isBlock } from '@/src/backend/imperative/statements.ts';
import type { Statement, TranslationUnit } from '../syntax.ts';
import { loopSelfTailCalls } from '../tail-calls.ts';
import type { Constant } from './constants.ts';
import { signature } from './declarations.ts';
import { forwardToCurrent, type CHot } from './hot.ts';
import { lowerBlock } from './instructions.ts';
import { closureLens, forwardsQuietly, runtimeLens } from './lenses.ts';
import type { CLowering } from './module.ts';
import { duplicate, reaches, shareValue } from './ownership.ts';
import { bind, bindInPlace } from './projections.ts';
import {
    declare,
    flushParameters,
    fresh,
    FunctionState,
    mentionDeclared,
    targets,
} from './state.ts';
import { incoming, noFinish } from './storage.ts';
import { suppressUnused } from './unused.ts';

type CFunction = TranslationUnit['functions'][number];

/** Lowers each concrete code to a function, and a constant's code to two. */
export const lowerCodes = (
    low: CLowering,
    constants: ReadonlyMap<string, Constant>,
    optimize: boolean,
    hot?: CHot,
): CFunction[] =>
    low.layouts.program.code.flatMap((c) =>
        low.names.refs.within(low.names.codes.get(c.id)!, () => {
            const lowered = lowerCode(low, c, optimize);
            const forward = hot ? forwardToCurrent(low, hot, c) : [];
            const kept = constants.get(c.id);
            return kept
                ? constantFunctions(low, kept, lowered.fn, forward)
                : [startWith(forward, lowered)];
        }),
    );

/** A function, and whether its body is one loop that its self tail calls start again. */
type Lowered = { fn: CFunction; loops: boolean };

/** The body with `first` before it, or at the start of each pass of a self tail call's loop. */
function startWith(first: Statement[], { fn, loops }: Lowered): CFunction {
    const [loop] = fn.body;
    const body =
        loops && isBlock(loop!)
            ? [{ ...loop, body: [...first, ...loop.body] }]
            : [...first, ...fn.body];
    return { ...fn, body };
}

function lowerCode(low: CLowering, c: ConcreteCode, optimize: boolean): Lowered {
    const { bodies, codes, spelling, type } = low.names;
    const f = new FunctionState(low, c, optimize);
    low.code.activeLocals = f.locals;
    const statements: Statement[] = [];
    bindParameters(f, statements);
    holdOwnedParameters(f);
    bindCaptures(f, statements);
    lowerBody(f, statements);
    const placed = f.locals.place(statements);
    low.code.activeLocals = undefined;
    const name = codes.get(c.id)!;
    const { parameterNames } = bodies.get(c.id)!;
    const straight = mentionDeclared(
        f,
        suppressUnused(f.locals, placed, ['environment', ...parameterNames]),
    );
    const fn = { name, signature: signature(low, c), body: straight };
    const body = loopSelfTailCalls(
        {
            name,
            parameters: c.parameters.map((p, i) => ({
                name: parameterNames[i]!,
                type: type(p.layout),
            })),
            // Spelled here, since asking `zero` for it would keep the type.
            unit: `(${spelling(low.layouts.unit.id)}){0}`,
        },
        straight,
    );
    return { fn: { ...fn, body }, loops: body !== straight };
}

/**
 * Whether parameter `n` is an owned lens. It is not written back for the caller: it ends here,
 * or moves on.
 */
function ownsParameter({ source }: FunctionState, n: number): boolean {
    const argument = source?.type.args[n];
    return argument?.tag === 'flow' && argument.lensMode === 'own';
}

function bindParameters(f: FunctionState, body: Statement[]): void {
    const { storage } = f;
    f.code.parameters.forEach(({ lensPlace, layout, pattern }, i) => {
        const expression = f.sourceNames.parameterNames[i]!;
        if (!lensPlace) {
            const data = { expression, layout };
            // The caller keeps what it lends, so its parts are named where they are.
            return f.abi.borrowed?.includes(i)
                ? bindInPlace(f, pattern, data, body)
                : bind(f, pattern, data, body, true);
        }
        if (ownsParameter(f, i)) return;
        const view = incoming(f.low, storage, expression, layout);
        f.places.set(lensPlace, view);
        const readOnly = f.reading.places.has(lensPlace);
        const released = !!f.source?.type.released?.includes(i);
        const live = storage.get(view);
        f.parameters.push({ expression, layout, view, live, readOnly, released });
        if (!readOnly) f.targets.push(...targets(f, expression, layout, view));
    });
}

function holdOwnedParameters(f: FunctionState): void {
    f.code.parameters.forEach(({ lensPlace, layout }, i) => {
        if (lensPlace && ownsParameter(f, i))
            hold(f, lensPlace, f.sourceNames.parameterNames[i]!, layout);
    });
}

/** Holds the owned lens in the local `name`, at `place`. */
function hold(f: FunctionState, place: string, name: string, layout: string): void {
    const lens = runtimeLens(f, name, layout, noFinish);
    f.held.set(place, lens);
    f.places.set(place, lens.view);
}

/**
 * The sole holder moves its captures out. A holder of a shared environment takes a hold on each, so
 * the others still see theirs: only a function that can be called again is shared, and nothing
 * writes what one captured. A capture that may be written makes its function `once` or `linear`,
 * so such an environment has one holder. A copy keeps that safe if some code gets this wrong.
 */
function bindCaptures(f: FunctionState, body: Statement[]): void {
    const { low, code } = f;
    const { type, use } = low.names;
    const { cc, zero } = low.code;
    const other = f.source?.type.capture ? duplicate : shareValue;
    // Unit captures carry no information or ownership. Keep the concrete ABI and
    // verifier contract intact; reconstruct these values at the C boundary.
    const erased =
        f.optimize && code.captures.every((c) => low.layouts.layout(c.layout).kind === 'unit');
    code.captures.forEach(({ place, layout }, i) => {
        const base = f.sourceNames.bindingName({ place, path: [] });
        const captured = cc`((${type(code.environment)} *)${'environment'})->capture${i}`;
        if (f.source?.captures[i]?.lens) {
            // A closure holding a lens cannot be shared, so it is always moved out.
            hold(f, place, declare(f, layout, captured, body), layout);
            return;
        }
        const name = declare(
            f,
            layout,
            erased
                ? zero(layout)
                : reaches(low.layouts, layout)
                  ? cc`(${use(
                        'unique_context',
                    )}(${'environment'}) ? ${captured} : ${other(low, captured, layout)})`
                  : captured,
            body,
            base ? f.locals.reference(f.sourceNames.versionName(base)) : fresh(f),
        );
        f.places.set(place, f.storage.own({ expression: name, layout }));
    });
    if (code.captures.length && !erased) body.push(cc`${use('release_context')}(environment);`);
}

/** Lowers the body, and what the function returns. */
function lowerBody(f: FunctionState, body: Statement[]): void {
    const { cc, returning } = f.low.code;
    const block = f.code.body;
    const result = lowerBlock(f, block, body);
    const lens = f.lenses.get(block.result);
    // Nothing is left to restore: the struct already restores itself.
    const asIs = lens?.forwarded && forwardsQuietly(f, lens.forwarded.rest);
    if (block.diverges) {
        // Every path has returned already, which the compiler cannot always see.
        body.push('abort();');
        return;
    }
    // The caller has a released argument again as soon as it is given the lens.
    if (lens) flushParameters(f, body, 'released');
    if (asIs) {
        body.push(f.locals.returnValue(returning(f.abi, lens.forwarded!.expression)));
    } else if (lens) {
        const out = closureLens(f, lens, block.layout, body, true);
        body.push(cc`return ${returning(f.abi, out)};`);
    } else {
        flushParameters(f, body);
        body.push(f.locals.returnValue(returning(f.abi, result)));
    }
}

/**
 * The function that was lowered is the builder. The name that readers call is a
 * function that gives the value the loader kept. Only the reader can be replaced.
 */
function constantFunctions(
    low: CLowering,
    kept: Constant,
    lowered: CFunction,
    forward: Statement[],
): CFunction[] {
    const { use } = low.names;
    const reader = low.code.cc`return ${shareValue(low, kept.pool, kept.code.body.layout)};`;
    use(kept.pool);
    use(kept.build);
    return [
        {
            name: kept.build,
            signature: lowered.signature.replace(
                `${kept.reader}(void *environment`,
                `${kept.build}(void *environment`,
            ),
            body: lowered.body,
        },
        { ...lowered, body: [...forward, '(void)environment;', reader] },
    ];
}
