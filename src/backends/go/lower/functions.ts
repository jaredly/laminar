import { isExpr, type Expr } from '@/src/backend/imperative/code.ts';
import { isLocal, mapScope } from '@/src/backend/imperative/statements.ts';
import type { ConcreteCode } from '@/src/concrete-ir/concrete-ir.ts';
import { expression as code } from '../storage.ts';
import type { GoFunction, Statement } from '../syntax.ts';
import { loopSelfTailCalls } from '../tail-calls.ts';
import { lowerWritebacks } from '../writeback.ts';
import { constantCodes, constantFunctions } from './constants.ts';
import { forwardToCurrent } from './hot.ts';
import { lowerBlock } from './instructions.ts';
import { closureLens, forwardsQuietly, runtimeLens } from './lenses.ts';
import type { GoLowering } from './module.ts';
import { bind } from './projections.ts';
import { defer, flushParameters, fresh, FunctionState } from './state.ts';
import { incoming, noFinish, read } from './storage.ts';

/** Lowers each concrete code to a function, and a constant's code to two. */
export function lowerCodes(low: GoLowering): GoFunction[] {
    const { program } = low.layouts;
    const constants = constantCodes(program);
    return program.code.flatMap((c) =>
        low.names.refs.within(low.names.codes.get(c.id)!, () => {
            const lowered = lowerCode(low, c);
            const forward = forwardToCurrent(low, c.id, lowered.fn.signature);
            return constants.has(c)
                ? constantFunctions(low, c, lowered.fn, forward)
                : [startWith(forward, lowered)];
        }),
    );
}

/** A function, and whether its body is one loop that its self tail calls start again. */
type LoweredCode = { fn: GoFunction; loops: boolean };

/** The function with `first` before its body, or at the start of each pass of its loop. */
function startWith(first: Statement[], { fn, loops }: LoweredCode): GoFunction {
    if (!first.length) return fn;
    if (!loops) return { ...fn, body: [...first, ...fn.body] };
    const [loop] = fn.body as [{ head: string; body: Statement[] }];
    return { ...fn, body: [{ ...loop, body: [...first, ...loop.body] }] };
}

function lowerCode(low: GoLowering, c: ConcreteCode): LoweredCode {
    const f = new FunctionState(low, c);
    low.code.activeLocals = f.locals;
    const body: Statement[] = [];
    bindParameters(f, body);
    holdOwnedParameters(f);
    bindCaptures(f, body);
    lowerBody(f, body);
    const lowered = { signature: signature(f), body: placeLocals(f, body) };
    low.code.activeLocals = undefined;
    const fn = loopSelfTailCalls(lowered);
    return { fn, loops: fn !== lowered };
}

/** The signature of the function that a concrete code becomes. */
function signature({ code, low, sourceNames, abi }: FunctionState): string {
    const { codes, returns, taskParameters, type } = low.names;
    const parameters = [
        ...(low.layouts.usesEnvironment(code.id) ? ['environment any'] : []),
        ...taskParameters(abi),
        ...code.parameters.map((p, i) => `${sourceNames.parameterNames[i]} ${type(p.layout)}`),
    ];
    return `func ${codes.get(code.id)}(${parameters.join(', ')}) ${returns(abi)}`;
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
        if (!lensPlace) return bind(f, pattern, { expression, layout }, body);
        if (ownsParameter(f, i)) return;
        const view = incoming(f.low, storage, expression, layout);
        f.places.set(lensPlace, view);
        const readOnly = f.reading.places.has(lensPlace);
        const released = !!f.source?.type.released?.includes(i);
        f.parameters.push({ expression, layout, view, readOnly, released });
        f.physicalLenses.push({ expression, layout, data: storage.get(view) });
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

function bindCaptures(f: FunctionState, body: Statement[]): void {
    const { code, locals, low } = f;
    const { bindingName, versionName } = f.sourceNames;
    const { type } = low.names;
    code.captures.forEach(({ place, layout }, n) => {
        const captured = () => low.code.go`environment.(*${type(code.environment)}).capture${n}`;
        if (f.source?.captures[n]?.lens) {
            const name = fresh(f);
            body.push(locals.declaration(name, type(layout), captured()));
            hold(f, place, name, layout);
            return;
        }
        const base = bindingName({ place, path: [] });
        const name = base ? versionName(base) : fresh(f);
        f.places.set(place, f.storage.own(defer(f, layout, captured, body, name)));
    });
}

/** Lowers the body, and what the function returns. */
function lowerBody(f: FunctionState, body: Statement[]): void {
    const { returning } = f.low.code;
    const block = f.code.body;
    const result = lowerBlock(f, block, body);
    const lens = f.lenses.get(block.result);
    // Nothing is left to restore: the lens already restores itself.
    const asIs = lens?.forwarded && forwardsQuietly(f, lens.forwarded.rest);
    if (block.diverges) {
        // Every path has returned already, which Go cannot always see.
        body.push('panic("unreachable")');
        return;
    }
    // The caller has a released argument again as soon as it is given the lens.
    if (lens) flushParameters(f, body, 'released');
    let returned: Expr;
    if (asIs) returned = lens.forwarded!.expression;
    else if (lens) returned = closureLens(f, lens, block.layout, body, true);
    else {
        flushParameters(f, body);
        returned = code(result);
    }
    body.push(f.locals.returnValue(returning(f.abi, returned)));
}

/** The body as it is printed, once every value that something reads has been asked for. */
function placeLocals(f: FunctionState, body: Statement[]): Statement[] {
    const { locals, low } = f;
    const { go, joinCode } = low.code;
    lowerWritebacks(
        body,
        f.writebacks,
        f.pendingJoins,
        (data, id) => read(low, data, id),
        (pointers, values) =>
            go`${joinCode(
                pointers.map((p) => go`*${p}`),
                ', ',
            )} = ${joinCode(values, ', ')}`,
    );
    const placed = locals.place(body);
    // A pure consumer can disappear during local simplification after requesting
    // a checked result. Select its ABI component from surviving structured reads.
    const live = locals.reads(placed);
    f.checkedResults.forEach((result) => result.bind(live.has(result.name)));
    // Spelling every expression again gives the calls their new bindings.
    const rewrite = (e: Expr) => locals.rewriteReferences(e, new Map());
    const refresh = (body: Statement[]): Statement[] =>
        body.map((s): Statement => {
            if (Array.isArray(s)) return refresh(s);
            if (isExpr(s)) return rewrite(s);
            if (isLocal(s)) return s.value === undefined ? s : { ...s, value: rewrite(s.value) };
            return mapScope(s, rewrite, refresh);
        });
    return refresh(placed);
}
