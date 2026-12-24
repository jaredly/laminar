import {
    focusViewType,
    type FocusArm,
    type Instruction,
    type SlotRef,
} from '@/src/typed-ir/typed-ir.ts';
import { reportingDescriptor } from '@/src/reporting.ts';
import type { FocusFact } from '@/src/optimized-ir/focus.ts';
import { matchStatements } from '../control.ts';
import type { Statement } from '../syntax.ts';
import { focusBacking, type SymbolicView } from '../views.ts';
import {
    assigned,
    blockText,
    crossing,
    done,
    finished,
    leavesNothing,
    printed,
    type BlockState,
    type Exit,
    type LowerBlock,
    type Of,
    type Outcome,
} from './block.ts';
import type { FunctionState } from './function.ts';
import { walk } from './module.ts';
import { bind, rebuild, test, view } from './patterns.ts';
import { actions, closeFn, finishLens, readView, restoreView, unwindActions } from './places.ts';
import { effectiveUnwind } from './plan.ts';

const q = JSON.stringify;

type Match = Of<'case' | 'case-focus'>;
type Arm = Match['cases'][number];

export function lowerScope(b: BlockState, i: Of<'scope'>, lowerBlock: LowerBlock): Outcome {
    const exit = assigned(b, i.out);
    b.push({ kind: 'block', body: lowerBlock(b.f, i.body, exit) });
    return done;
}

/** A scope whose result is the block's: its body goes on to the block's own exit. */
export function returnScope(b: BlockState, i: Of<'scope'>, lowerBlock: LowerBlock): Outcome {
    const { tail } = b.exit;
    const completion = { kind: tail ? ('delegate' as const) : ('return' as const) };
    b.emit(blockText(lowerBlock(b.f, i.body, { tail, after: crossing(b), completion })));
    return finished(printed(b.text()));
}

export function lowerTry(b: BlockState, i: Of<'try'>, lowerBlock: LowerBlock): Outcome {
    const exit = assigned(b, i.out);
    b.push(tryStatement(b.f, i, exit, lowerBlock));
    return done;
}

/** A `try` whose result is the block's, or undefined when work has to follow it. */
export function returnTry(
    b: BlockState,
    i: Of<'try'>,
    lowerBlock: LowerBlock,
): Outcome | undefined {
    if (b.f.plan.pending || !leavesNothing(b)) return undefined;
    // The error of a call inside has to reach the handler, so nothing there is in tail position.
    b.push(tryStatement(b.f, i, { ...b.exit, tail: false }, lowerBlock));
    return finished(printed(b.text()));
}

function tryStatement(
    f: FunctionState,
    i: Of<'try'>,
    exit: Exit,
    lowerBlock: LowerBlock,
): Statement {
    const { js, flow } = f.m;
    const body = lowerBlock(f, i.body, exit);
    const handler = lowerBlock(f, i.handler, exit);
    const caught: Statement = {
        kind: 'local',
        id: i.caught.id,
        spelling: f.spelling(i.caught.id),
        type: js ? undefined : flow(i.caught.type),
        value: {
            kind: 'call',
            callee: { kind: 'verbatim-literal', source: 'caughtValue' },
            types: js ? undefined : [flow(i.caught.type)],
            args: [{ kind: 'verbatim-literal', source: 'error' }],
        },
    };
    return { kind: 'try', body, caught: 'error', handler: [caught, ...handler] };
}

export function lowerThrow(b: BlockState, i: Of<'throw'>): Outcome {
    const { f } = b;
    b.emit(unwindActions(f, effectiveUnwind(f.m, i)));
    const thrown = i.uncaught ? 'LaminarUncaught' : 'LaminarThrow';
    b.push({
        kind: 'throw',
        value: {
            kind: 'new',
            callee: { kind: 'verbatim-literal', source: thrown },
            args: [f.reference(i.value)],
        },
    });
    return finished(b.rendered());
}

export function lowerTrap(b: BlockState, i: Of<'trap'>): Outcome {
    const { code, message, source } = i.diagnostic;
    const trap = `new LaminarTrap(${q(code)},${q(message)}${source ? `,${q(source)}` : ''})`;
    b.push({ kind: 'throw', value: { kind: 'opaque', source: trap } });
    return finished(b.rendered());
}

export function lowerCase(b: BlockState, i: Match, lowerBlock: LowerBlock): Outcome {
    const { f } = b;
    const exit = assigned(b, i.out);
    b.push(matchTree(f, i, exit, lowerBlock));
    const descriptor =
        i.out.type.tag === 'plain'
            ? reportingDescriptor(i.out.type.value, f.m.descriptors)
            : undefined;
    if (descriptor && exit.completion.kind === 'assign')
        b.emit(`markReported(${f.spelling(i.out.id)},${q(descriptor)});`);
    return done;
}

/** A match whose result is the block's: each arm goes on to the block's own exit. */
export function returnCase(b: BlockState, i: Match, lowerBlock: LowerBlock): Outcome {
    const { f, exit } = b;
    const arms = i.op === 'case' ? booleanArms(f, i) : undefined;
    if (arms && leavesNothing(b)) {
        // In source order, since lowering an arm chooses names.
        const bodies = i.cases.map((c) => lowerBlock(f, c.body, exit));
        b.push({
            kind: 'if',
            condition: f.reference(i.value),
            then: bodies[arms.then]!,
            otherwise: bodies[arms.otherwise]!,
        });
    } else b.push(matchTree(f, i, { ...exit, after: crossing(b) }, lowerBlock));
    return finished(b.rendered());
}

/** Which arm of a match on a `Bool` is which, when it is no more than an `if`. */
function booleanArms(
    f: FunctionState,
    i: Of<'case'>,
): { then: number; otherwise: number } | undefined {
    if (i.cases.length !== 2 || f.plan.values.get(i.value)?.tag !== 'plain') return undefined;
    const [first, second] = i.cases.map(({ pattern, setup, restored }) =>
        pattern.kind === 'literal' &&
        typeof pattern.value === 'boolean' &&
        !setup?.length &&
        !restored?.length
            ? pattern.value
            : undefined,
    );
    if (first === undefined || second === undefined || first === second) return undefined;
    return first ? { then: 0, otherwise: 1 } : { then: 1, otherwise: 0 };
}

function matchTree(f: FunctionState, i: Match, exit: Exit, lowerBlock: LowerBlock): Statement {
    const { program, js, cast, type } = f.m;
    const matchedFlow = f.plan.values.get(i.value)!;
    const semantic = matchedFlow.tag === 'flow' ? matchedFlow.read : matchedFlow.value;
    const matchedType = type(semantic);
    const subject = i.op === 'case-focus' ? readView(f, i.value) : f.name(i.value);
    const matched: Statement = {
        kind: 'variable',
        name: 'matched',
        type: js ? undefined : matchedType,
        value: { kind: 'opaque', source: cast(subject, matchedType) },
    };
    const arms = i.cases.map((c) => {
        const body = armBody(f, i, c, exit, lowerBlock);
        const condition = { kind: 'opaque' as const, source: test(f.m, c.pattern, 'matched') };
        return { pattern: c.pattern, condition, body };
    });
    const { kind } = exit.completion;
    const terminal = kind !== 'assign' && kind !== 'discard';
    return {
        kind: 'block',
        body: [matched, ...matchStatements(semantic, program.imports, arms, terminal)],
    };
}

function armBody(
    f: FunctionState,
    i: Match,
    c: Arm,
    exit: Exit,
    lowerBlock: LowerBlock,
): Statement[] {
    const { after } = exit;
    const body: Statement[] = [];
    const start = armStart(f, c, i.value);
    if (start) body.push({ kind: 'opaque', source: start });
    const rendered = lowerBlock(f, c.body, {
        ...exit,
        after: {
            plain: actions(f, c.setup ?? []) + actions(f, c.restored ?? []) + after.plain,
            lens: actions(f, c.restored ?? []) + after.lens,
            prepare: actions(f, c.setup ?? []) + after.prepare,
            sameCompletion: !c.setup?.length && after.sameCompletion,
        },
    });
    // The body made the adapter of the arm's view if it needed one.
    const focus = 'place' in c ? f.symbolicPlaces.get(c.place) : undefined;
    const adapter = focus?.kind === 'focus' ? focus.adapter : undefined;
    if (adapter)
        body.push({
            kind: 'local',
            id: adapter.name,
            spelling: adapter.name,
            value: { kind: 'opaque', source: adapter.source },
        });
    body.push(...rendered);
    return body;
}

/** The statements that open an arm: they bind its pattern, or lend its view of the owner. */
function armStart(f: FunctionState, c: Arm, owner: string): string {
    if (!('place' in c)) return bind(f, c.pattern, 'matched');
    const fact = f.m.focusFacts.get(c);
    return focusBacking(fact, !f.m.symbolicViews) === 'functional' && fact
        ? functionalView(f, c, owner, fact)
        : scopedView(f, c, owner);
}

/**
 * Whether the payload is an array that `view` builds, which nothing in the arm reads, lends or
 * gives away as a whole. Other payloads are the matched value itself, or a part of it.
 */
function ownsPayload(c: FocusArm): boolean {
    const { pattern } = c;
    const built =
        pattern.kind === 'tuple' ||
        pattern.kind === 'record' ||
        // A constructor with one field lends the field itself.
        ((pattern.kind === 'constructor' || pattern.kind === 'variant') &&
            pattern.items.length > 1);
    const whole = (slot: SlotRef) => slot.place === c.place && !slot.path.length;
    return (
        built &&
        !walk(c.body).some(
            (i) =>
                ('slot' in i && whole(i.slot)) ||
                (i.op === 'give' && 'loan' in i.from && i.from.loan === c.loan) ||
                (i.op === 'aslens' && i.holds.some(whole)) ||
                (i.op === 'record' &&
                    i.parts.some(
                        (p) => p.kind === 'spread' && 'slot' in p.source && whole(p.source.slot),
                    )),
        )
    );
}

/** A view kept as its payload, from which the owner's value is rebuilt when the arm ends. */
function functionalView(f: FunctionState, c: FocusArm, owner: string, fact: FocusFact): string {
    const { m } = f;
    const { suspending, cast, annotation, type } = m;
    const read = focusViewType(c.pattern),
        write = focusViewType(c.written);
    f.placeTypes.set(c.place, read);
    f.typedPlaces.set(c.place, read);
    const reconstruction = restoreView(
        f,
        owner,
        rebuild(m, c.written, `(${cast(f.name(c.place), type(write))})`),
        c.written.type,
    );
    // Branches share one ordered update plan. This is real immutable
    // reconstruction, retained by an escaping selected view; it is
    // neither a payload cell nor a runtime scoped-lens adapter.
    const restore = fact.read.fields.length ? f.spelling(`${c.loan}/restore`) : undefined;
    const close = restore ? `${suspending ? 'yield* ' : ''}${restore}();` : reconstruction;
    const descriptor: Extract<SymbolicView, { kind: 'focus' }> = {
        kind: 'focus',
        place: c.place,
        read,
        write,
        ownership: fact.view,
        close,
        owned: !suspending && ownsPayload(c),
    };
    f.symbolicPlaces.set(c.place, descriptor);
    f.symbolicLoans.set(c.loan, descriptor);
    const uses = (i: Instruction) =>
        ('slot' in i && i.slot.place === c.place) ||
        (i.op === 'give' && 'loan' in i.from && i.from.loan === c.loan);
    const needsPayload = fact.read.fields.length || walk(c.body).some(uses);
    return (
        (needsPayload
            ? `let ${f.name(c.place)}${annotation(`${type(read)} | Empty`)}=${cast(view(c.pattern, 'matched'), type(read))};`
            : '') + (restore ? `const ${restore}=${closeFn(m, reconstruction)};` : '')
    );
}

/** A view kept in a cell of its own, behind a lens that puts it back when it is finished. */
function scopedView(f: FunctionState, c: FocusArm, ownerId: string): string {
    const { m, plan } = f;
    const { cast, type, typeArgs } = m;
    const owner = f.name(ownerId);
    f.lensPlaces.add(c.place);
    f.locals.add(c.place);
    f.placeTypes.set(c.place, focusViewType(c.pattern));
    const vt = type(focusViewType(c.pattern));
    const restored = plan.reading.lenses.has(ownerId)
        ? ''
        : `${owner}.replace(${cast(rebuild(m, c.written, `(${cast('rt.read(held)', type(focusViewType(c.written)), true)})`), 'never', true)});`;
    const close = restored + finishLens(m, owner);
    return `const held=rt.cell${typeArgs([vt, 'unknown'])}(${cast(view(c.pattern, 'matched'), vt, true)});const ${f.name(c.loan)}=rt.scoped(held,${closeFn(m, close)});${f.name(c.place)}=${f.name(c.loan)};`;
}
