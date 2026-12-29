import type { Expr } from '@/src/backend/imperative/code.ts';
import { isBranch } from '@/src/backend/imperative/statements.ts';
import type { ForwardPlan } from '@/src/backend/lens-forward.ts';
import { bindAny, forgetEnded, irrefutable } from '@/src/backend/lens-joins.ts';
import { armPatterns, type Cleanup, type IRPattern } from '@/src/typed-ir/typed-ir.ts';
import type { Cell, Data, Leaf } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import { enterFocus } from './focus.ts';
import { joinPaths, type Path } from './joins.ts';
import { unsupported } from './layouts.ts';
import { closureLens, forwardable, runtimeLens } from './lenses.ts';
import { emitMatch } from './matches.ts';
import { drop } from './ownership.ts';
import { bind, bindInPlace } from './projections.ts';
import {
    declare,
    fresh,
    nothing,
    ref,
    value,
    type FunctionState,
    type Lens,
    type LowerBlock,
    type Of,
} from './state.ts';
import { noFinish, read } from './storage.ts';

type Case = Of<'case' | 'case-focus'>;
type Arm = Case['cases'][number];
/** What the arms are chosen by, and its layout. */
type Subject = { expression: Expr; layout: string };

/** A `case`, or a `case-focus`, which reads its subject through the owner's lens. */
export function lowerCase(
    f: FunctionState,
    i: Case,
    body: Statement[],
    name: string,
    lowerBlock: LowerBlock,
): void {
    const subject =
        i.op === 'case'
            ? { expression: value(f, i.value), layout: f.outputLayouts.get(i.value)! }
            : focusSubject(f, i, body);
    if (i.lensJoin) lowerLensCase(f, i, subject, body, lowerBlock);
    else lowerValueCase(f, i, subject, body, name, lowerBlock);
}

function focusSubject(f: FunctionState, i: Of<'case-focus'>, body: Statement[]): Subject {
    const owner = f.storage.get(f.lenses.get(i.value)!.view);
    const layout = f.low.layouts.endpoint(f.outputLayouts.get(i.value)!, 'read');
    // A lens's own tag decides only if no field has to be tested.
    const tagged = i.cases.every(
        (c) => c.pattern.kind === 'constructor' && c.pattern.items.every(irrefutable),
    );
    if (!Array.isArray(owner) && owner.scattered && tagged)
        return { expression: owner.scattered.lens, layout };
    const contents = read(f.low, owner, layout);
    return { expression: declare(f, layout, contents, body, undefined, { pure: true }), layout };
}

/** Bind what the arm's pattern names, as the arm starts. */
function enterArm(
    f: FunctionState,
    i: Case,
    arm: Arm,
    subject: Subject,
    nested: Statement[],
): void {
    if ('place' in arm) return enterFocus(f, i.value, arm, subject.expression, nested);
    const data = { expression: value(f, i.value), layout: f.outputLayouts.get(i.value)! };
    const bindOne = (p: IRPattern, body: Statement[]): void =>
        f.borrowed.has(i.value)
            ? bindInPlace(f, p, data, body)
            : bind(f, p, data, body, f.sharedValues.has(i.value));
    if (arm.pattern.kind !== 'or') return bindOne(arm.pattern, nested);
    bindAny(f, armPatterns(arm.pattern), nested, {
        bind: bindOne,
        nothing: () => nothing(f.low),
        join: (paths, cells, declarations) =>
            joinPaths(f, paths, cells, declarations, 'versions', true),
        select: (patterns, bodies, into) => {
            const select: Statement[] = [];
            emitMatch(f.low, patterns, bodies, data.expression, data.layout, select);
            into.push(...select.map((s) => (isBranch(s) ? { ...s, pure: true as const } : s)));
        },
    });
}

/** A case whose arms give a value, which each assigns to `name`. */
function lowerValueCase(
    f: FunctionState,
    i: Case,
    subject: Subject,
    body: Statement[],
    name: string,
    lowerBlock: LowerBlock,
): void {
    const { low, storage, lensMaps, variables } = f;
    const { layout } = i.out;
    declare(f, layout, low.code.zero(layout), body, name);
    const before = storage.snapshot(),
        outerVariables = variables.length;
    // Each arm starts with the same lenses, and ends or moves on its own.
    const lensesBefore = lensMaps.snapshot(),
        gone = lensesBefore.map(() => new Set<string>());
    const arms = i.cases.map((arm) => {
        storage.reset(before);
        lensMaps.restore(lensesBefore);
        const nested: Statement[] = [];
        enterArm(f, i, arm, subject, nested);
        const result = lowerBlock(f, arm.body, nested);
        // An arm that always throws says nothing about what follows.
        if (!arm.body.diverges) nested.push(f.locals.assign(name, result));
        const state = storage.snapshot();
        variables.length = outerVariables;
        if (!arm.body.diverges)
            lensMaps.maps.forEach((map, n) => {
                for (const [key] of lensesBefore[n]!) if (!map.has(key)) gone[n]!.add(key);
            });
        return { nested, state, diverges: !!arm.body.diverges };
    });
    const joining = arms.filter((arm) => !arm.diverges);
    // A lens that ended or moved leaves nothing to join. Its storage
    // may be freed, so no arm may be left reading it.
    const ended: Lens[] = [];
    lensesBefore.forEach((map, n) => {
        for (const [key, lens] of map) {
            if (!gone[n]!.has(key)) continue;
            lensMaps.maps[n]!.delete(key);
            ended.push(lens);
        }
    });
    forgetEnded(storage, () => nothing(low), joining, ended);
    storage.reset(before);
    // A single arm can also produce branch-local storage versions.
    if (joining.length) joinPaths(f, joining, before, body, 'versions');
    emitArms(f, i, arms, subject, body);
    f.values.set(i.out.id, name);
}

const emitArms = (
    f: FunctionState,
    i: Case,
    arms: Path[],
    subject: Subject,
    body: Statement[],
): void =>
    emitMatch(
        f.low,
        i.cases.map((arm) => arm.pattern),
        arms.map((arm) => arm.nested),
        subject.expression,
        subject.layout,
        body,
    );

/** An arm that gives a lens, and how the function can return that lens as it is, if it can. */
type LensArm = Path & { lens: Lens; arm: Arm; forward: ForwardPlan<Leaf> | undefined };

/** A case whose arms give a lens. */
function lowerLensCase(
    f: FunctionState,
    i: Case,
    subject: Subject,
    body: Statement[],
    lowerBlock: LowerBlock,
): void {
    const { low, storage, locals } = f;
    const { zero } = low.code;
    const before = storage.snapshot();
    const readOnly = f.reading.lenses.has(i.out.id);
    const selected = fresh(f);
    f.variables.push({ name: selected, type: 'int' });
    body.push(locals.declaration(selected, 'int', '0'));
    const input = low.layouts.endpoint(i.out.layout, 'read');
    const focus = declare(f, input, zero(input), body);
    const joined = storage.own({ expression: focus, layout: input });
    const arms = i.cases.map((arm): LensArm => {
        storage.reset(before);
        const nested: Statement[] = [];
        enterArm(f, i, arm, subject, nested);
        lowerBlock(f, arm.body, nested);
        normalize(f, arm.setup, nested);
        const lens = f.lenses.get(arm.body.result)!;
        const forward = f.returned.has(i.out.id)
            ? forwardable(f, lens, arm, f.outputLayouts.get(arm.body.result)!, i.out.layout)
            : undefined;
        // Setup storage used by deferred cleanup is declared in the arm;
        // declaration placement lifts it out of the conditional.
        return { nested, state: storage.snapshot(), lens, arm, forward };
    });
    let forwarded: string | undefined;
    if (arms.every((a) => a.forward)) forwarded = forwardArms(f, i, arms, readOnly, body);
    else
        arms.forEach((a, n) => {
            storage.reset(a.state);
            a.nested.push(
                locals.assign(selected, String(n)),
                locals.assign(focus, read(low, storage.get(a.lens.view), input)),
            );
        });
    storage.reset(before);
    // Even one selected arm is a C scope: changed versions must
    // be materialized outside it before later restoration uses them.
    joinPaths(f, arms, before, body, 'owner');
    emitArms(f, i, arms, subject, body);
    f.lenses.set(
        i.out.id,
        forwarded
            ? {
                  ...runtimeLens(f, forwarded, i.out.layout, noFinish, readOnly),
                  forwarded: { expression: forwarded, rest: noFinish },
              }
            : {
                  view: joined,
                  readOnly,
                  finish: (output) =>
                      finishSelected(
                          f,
                          arms,
                          before,
                          selected,
                          storage.get(joined),
                          readOnly,
                          output,
                      ),
              },
    );
}

/**
 * Every arm is a runtime lens that restores itself: the result is whichever one ran, with no
 * selector and no copied contents. Returns its name.
 */
function forwardArms(
    f: FunctionState,
    i: Case,
    arms: LensArm[],
    readOnly: boolean,
    body: Statement[],
): string {
    const { storage, locals } = f;
    const { layout } = i.out;
    const type = f.low.names.type(layout);
    const name = fresh(f);
    f.variables.push({ name, type });
    body.push(locals.declaration(name, type, f.low.code.zero(layout)));
    const enclosing = [...f.enclosingFinishes];
    arms.forEach((a) => {
        const plan = a.forward!;
        // The arm's lens, as a struct that restores itself.
        let struct: Expr;
        if (plan.kind === 'struct') struct = plan.expression!;
        else {
            storage.reset(a.state);
            const whole: Lens = {
                view: a.lens.view,
                readOnly,
                finish: (output) => {
                    a.lens.finish(output);
                    for (let k = enclosing.length - 1; k >= 0; k--) enclosing[k]!(output);
                },
            };
            struct = closureLens(f, whole, layout, a.nested, true);
        }
        a.state = plan.after;
        a.nested.push(locals.assign(name, struct));
    });
    enclosing.forEach((finish) => f.consumed.add(finish));
    return name;
}

/**
 * Ends the lens of the arm that ran, which `selected` says, with its final value in
 * `replacement`.
 */
function finishSelected(
    f: FunctionState,
    arms: LensArm[],
    before: Map<Cell, Data>,
    selected: string,
    replacement: Data,
    readOnly: boolean,
    output: Statement[],
): void {
    const { storage } = f;
    const { cc } = f.low.code;
    const current = storage.snapshot();
    const restored = arms.map((arm): Path => {
        storage.reset(arm.state);
        before.forEach((_, cell) => (cell.data = current.get(cell)!));
        if (!readOnly) storage.put(arm.lens.view, replacement);
        const nested: Statement[] = [];
        arm.lens.finish(nested);
        normalize(f, arm.arm.restored, nested);
        return { nested, state: storage.snapshot() };
    });
    storage.reset(current);
    joinPaths(f, restored, before, output, 'owner');
    output.push({
        kind: 'if',
        arms: [
            ...restored.map((arm, n) => ({
                condition: cc`${selected} == ${n}`,
                body: arm.nested,
            })),
            { body: ['abort();'] },
        ],
    });
}

function normalize(
    f: FunctionState,
    actions: readonly Cleanup[] | undefined,
    output: Statement[],
): void {
    const { low, storage } = f;
    actions?.forEach((a) => {
        if (a.kind !== 'drop-place') return unsupported('Invalid branch normalization');
        drop(low, storage.get(ref(f, a.slot)), output);
        storage.put(ref(f, a.slot), nothing(low));
    });
}
