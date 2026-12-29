import type { Expr } from '@/src/backend/imperative/code.ts';
import type { ForwardPlan } from '@/src/backend/lens-forward.ts';
import { bindAny, forgetEnded } from '@/src/backend/lens-joins.ts';
import { armPatterns, type Cleanup } from '@/src/typed-ir/typed-ir.ts';
import type { Cell, Data, Leaf } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import type { JoinGroup } from '../writeback.ts';
import { setResult } from './branches.ts';
import { snapshot } from './copies.ts';
import { enterFocus } from './focus.ts';
import { joinPaths, phi, type JoinInput, type Path } from './joins.ts';
import { unsupported } from './layouts.ts';
import { closureLens, forwardable, runtimeLens } from './lenses.ts';
import { emitMatch } from './matches.ts';
import type { Operands } from './operands.ts';
import { bind } from './projections.ts';
import {
    fresh,
    nothing,
    ref,
    type FunctionState,
    type Lens,
    type LowerBlock,
    type Of,
} from './state.ts';
import { noFinish } from './storage.ts';

type Case = Of<'case' | 'case-focus'>;
type Arm = Case['cases'][number];
/** What the arms are chosen by, and its layout. */
type Subject = { data: Data; layout: string };

/** A `case`, or a `case-focus`, which reads its subject through the owner's lens. */
export function lowerCase(
    f: FunctionState,
    i: Case,
    body: Statement[],
    operands: Operands,
    lowerBlock: LowerBlock,
): void {
    const subject =
        i.op === 'case'
            ? { data: operands.datum(i.value), layout: f.outputLayouts.get(i.value)! }
            : focusSubject(f, i, body);
    if (i.lensJoin) lowerLensCase(f, i, subject, body, lowerBlock);
    else lowerValueCase(f, i, subject, body, lowerBlock);
}

function focusSubject(f: FunctionState, i: Of<'case-focus'>, body: Statement[]): Subject {
    const owner = f.storage.get(f.lenses.get(i.value)!.view);
    const layout = f.low.layouts.endpoint(f.outputLayouts.get(i.value)!, 'read');
    const data =
        !Array.isArray(owner) && owner.scattered ? owner : snapshot(f, owner, layout, body);
    return { data, layout };
}

/** Bind what the arm's pattern names, as the arm starts. */
const enterArm = (
    f: FunctionState,
    i: Case,
    arm: Arm,
    subject: Subject,
    nested: Statement[],
): void => {
    if ('place' in arm) return enterFocus(f, i.value, arm, subject.data, nested);
    if (arm.pattern.kind !== 'or') return bind(f, arm.pattern, subject.data, nested);
    // Binding has no effects here, so there is only something to select once a place is read.
    let demanded = (): void => {};
    bindAny(f, armPatterns(arm.pattern), nested, {
        bind: (p, body) => bind(f, p, subject.data, body),
        nothing: () => nothing(f.low),
        join: (paths, cells, declarations) =>
            joinPaths(f, paths, cells, declarations, 'versions', undefined, () => demanded()),
        select: (patterns, bodies, into) => {
            demanded = () => {
                demanded = () => {};
                emitMatch(f, patterns, bodies, subject.data, subject.layout, into);
            };
        },
    });
};

/** A case whose arms give a value. */
function lowerValueCase(
    f: FunctionState,
    i: Case,
    subject: Subject,
    body: Statement[],
    lowerBlock: LowerBlock,
): void {
    const { low, storage, lensMaps } = f;
    const { layout } = i.out;
    const results: JoinInput[] = [];
    const group: JoinGroup = { boundary: [] };
    const joined = phi(f, layout, () => results, body);
    const before = storage.snapshot();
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
        if (!arm.body.diverges) {
            results.push({
                data: f.dataValues.get(arm.body.result) ?? {
                    expression: result,
                    layout,
                    key: fresh(f),
                },
                body: nested,
            });
            lensMaps.maps.forEach((map, n) => {
                for (const [key] of lensesBefore[n]!) if (!map.has(key)) gone[n]!.add(key);
            });
        }
        return { nested, state: storage.snapshot(), diverges: !!arm.body.diverges };
    });
    const joining = arms.filter((arm) => !arm.diverges);
    // A lens that ended or moved leaves nothing to join. Its new holder may
    // be writing its storage, so no arm may be left reading it.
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
    if (joining.length) joinPaths(f, joining, before, body, 'versions', group);
    body.push(group.boundary);
    emitArms(f, i, arms, subject, group.boundary);
    setResult(f, i.out, joining.length ? joined : undefined);
}

const emitArms = (
    f: FunctionState,
    i: Case,
    arms: Path[],
    subject: Subject,
    body: Statement[],
): void =>
    emitMatch(
        f,
        i.cases.map((arm) => arm.pattern),
        arms.map((arm) => arm.nested),
        subject.data,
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
    const { low, locals, storage } = f;
    const before = storage.snapshot();
    const readOnly = f.reading.lenses.has(i.out.id);
    const selected = fresh(f);
    const focused: JoinInput[] = [];
    const input = low.layouts.endpoint(i.out.layout, 'read');
    const joined = storage.own(phi(f, input, () => focused, body));
    const arms = i.cases.map((arm): LensArm => {
        storage.reset(before);
        const nested: Statement[] = [];
        enterArm(f, i, arm, subject, nested);
        lowerBlock(f, arm.body, nested);
        normalize(f, arm.setup);
        const lens = f.lenses.get(arm.body.result)!;
        const forward = f.returned.has(i.out.id)
            ? forwardable(f, lens, arm, f.outputLayouts.get(arm.body.result)!, i.out.layout)
            : undefined;
        return { nested, state: storage.snapshot(), lens, arm, forward };
    });
    let forwarded: string | undefined;
    if (arms.every((a) => a.forward)) forwarded = forwardArms(f, i, arms, readOnly, body);
    else {
        body.push(locals.declaration(selected, 'int', '0'));
        arms.forEach((a, n) => {
            a.nested.push(locals.assign(selected, String(n)));
            storage.reset(a.state);
            focused.push({ data: storage.get(a.lens.view), body: a.nested });
        });
    }
    storage.reset(before);
    // Even one selected arm is a scope: changed versions must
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
    const { low, locals, storage } = f;
    const { layout } = i.out;
    const name = fresh(f);
    body.push(locals.declaration(name, low.names.type(layout), low.code.zero(layout)));
    locals.mutable(name);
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
    const { go } = f.low.code;
    const current = storage.snapshot();
    const restored = arms.map((arm): Path => {
        storage.reset(arm.state);
        before.forEach((_, cell) => (cell.data = current.get(cell)!));
        if (!readOnly) storage.put(arm.lens.view, replacement);
        const nested: Statement[] = [];
        arm.lens.finish(nested);
        normalize(f, arm.arm.restored);
        return { nested, state: storage.snapshot() };
    });
    storage.reset(current);
    joinPaths(f, restored, before, output, 'owner');
    output.push({
        kind: 'if',
        arms: [
            ...restored.map((arm, n) => ({
                condition: go`(${selected} == ${n})`,
                body: arm.nested,
            })),
            { body: ['panic("unmatched case")'] },
        ],
    });
}

function normalize(f: FunctionState, actions: readonly Cleanup[] | undefined): void {
    actions?.forEach((a) => {
        if (a.kind !== 'drop-place') return unsupported('Invalid branch normalization');
        f.storage.put(ref(f, a.slot), nothing(f.low));
    });
}
