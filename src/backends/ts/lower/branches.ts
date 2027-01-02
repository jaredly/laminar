import { onePattern } from '@/src/typed-ir/expand-arms.ts';
import {
    type IRValue,
    type LoopEach,
    armPatterns,
    focusViewType,
    type FocusArm,
    type Instruction,
} from '@/src/typed-ir/typed-ir.ts';
import { reportingDescriptor } from '@/src/reporting.ts';
import type { FocusFact } from '@/src/optimized-ir/focus.ts';
import { matchStatements } from '../control.ts';
import type { Statement } from '../syntax.ts';
import { focusBacking } from '../views.ts';
import {
    assigned,
    blockText,
    callbackExit,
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
import { partAt } from './endings.ts';
import { fail } from './module.ts';
import { bindAny, rebuild, test, view } from './patterns.ts';
import { actions, closeFn, finishView, member, targetText, unwindActions } from './places.ts';
import { effectiveUnwind } from './plan.ts';

const q = JSON.stringify;

type Match = Of<'case' | 'case-focus'>;
type Arm = Match['cases'][number];

export function lowerScope(b: BlockState, i: Of<'scope'>, lowerBlock: LowerBlock): Outcome {
    const exit = assigned(b, i.out);
    // Every binding has its own name, so a block scope is not needed to keep shadowed
    // bindings apart. Emit the body flat: a long block expression would otherwise nest one
    // lexical scope per statement. Like `returnScope`, the text is one opaque statement.
    b.emit(blockText(lowerBlock(b.f, i.body, exit)));
    return done;
}

/** A scope whose result is the block's: its body goes on to the block's own exit. */
export function returnScope(b: BlockState, i: Of<'scope'>, lowerBlock: LowerBlock): Outcome {
    const { tail } = b.exit;
    const completion = { kind: tail ? ('delegate' as const) : ('return' as const) };
    b.emit(blockText(lowerBlock(b.f, i.body, { tail, after: crossing(b), completion })));
    return finished(printed(b.text()));
}

/** A `for (;;)` that runs its body again for as long as the body gives `true`. */
export function lowerLoop(b: BlockState, i: Of<'loop'>, lowerBlock: LowerBlock): Outcome {
    const { f } = b;
    const { js, hot } = f.m;
    const next = i.each && (i.each.kind === 'list' ? listWalk(b, i.each) : tableWalk(b, i.each));
    // The answer has a variable only where a pass has to choose one.
    const { instructions, result, diverges } = i.body;
    const answered = !diverges && !isTrue(instructions.at(-1), result);
    const again = answered ? f.fresh(`${i.out.id}/again`, 'again') : undefined;
    const completion = again
        ? { kind: 'assign' as const, target: again }
        : { kind: 'discard' as const };
    const body = blockText(lowerBlock(f, i.body, { ...callbackExit, completion }));
    b.emit(
        [
            // A hot session has to reach a safe point in a long loop, as it does in a long recursion.
            `for (;;) {${hot ? '__lm_step();' : ''}\n`,
            next?.start ?? '',
            again ? `let ${again}${js ? '' : ': boolean'};\n` : '',
            body,
            again ? `if (!${again}) break;\n` : '',
            diverges ? '' : (next?.advance ?? ''),
            '}\n',
        ].join(''),
    );
    return { kind: 'value', value: { kind: 'literal', value: null }, inline: true };
}

const isTrue = (i: Instruction | undefined, id: string): boolean =>
    i?.op === 'constant' && i.out.id === id && i.value === true;

/**
 * A pointer along the cells of the list that `list` is a lens on. A pass starts by lending the
 * element where it is, in its cell, and ends by going on to the next one.
 */
function listWalk(b: BlockState, { list, element }: LoopEach & { kind: 'list' }) {
    const { f } = b;
    const { flow, type, js, typeArgs, cast } = f.m;
    const lens = f.plan.values.get(list)!;
    const t = element.type;
    if (lens.tag !== 'flow' || t.tag !== 'flow') return fail('A loop over what is no lens');
    const whole = type(lens.read);
    const rest = f.fresh(`${element.id}/rest`, 'rest');
    // Not `targetText`, whose stand-in for a lens made of others takes no write to the element itself.
    const first = cast(`rt.target(${f.name(list)})`, whole);
    b.emit(`let ${rest}${js ? '' : `: ${whole}`} = ${first};\n`);
    const item = `rt.slot${typeArgs([type(t.read), type(t.write)])}(${rest}.items,0)`;
    return {
        start: `if (${rest}.tag !== 'cons') break;\nconst ${f.name(element.id)}${js ? '' : `: ${flow(t)}`} = ${item};\n`,
        advance: `${rest} = ${rest}.items[1];\n`,
    };
}

/**
 * A pointer walk over the occupied slots of the table that `table` is a lens on. A pass skips the
 * empty slots and gives what the slot holds: a lens into it, or, for a move loop, what is taken out.
 * The table is found once, as the loop starts, and the loop's loan keeps it in place.
 */
function tableWalk(
    b: BlockState,
    { table, key, value, take }: LoopEach & { kind: 'table' },
): { start: string; advance: string } {
    const { f } = b;
    const { flow, type, js, typeArgs, cast } = f.m;
    const lens = f.plan.values.get(table)!;
    if (lens.tag !== 'flow') return fail('A loop over what is no lens');
    const slots = f.fresh(`${table}/slots`, 'slots');
    const at = f.fresh(`${table}/at`, 'at');
    const pos = f.fresh(`${table}/pos`, 'pos');
    const whole = type(lens.read);
    b.emit(
        `const ${slots} = (${cast(`rt.target(${f.name(table)})`, whole)}).table;\nlet ${at} = 0;\n`,
    );
    const ann = (part: IRValue) => (js ? '' : `: ${flow(part.type)}`);
    let start = `while (${at} < ${slots}.capacity && !${slots}.at(${at})) ${at}++;\n`;
    start += `if (${at} >= ${slots}.capacity) break;\nconst ${pos} = ${at};\n`;
    const parts: [IRValue | undefined, 'key' | 'value'][] = [
        [key, 'key'],
        [value, 'value'],
    ];
    if (take) {
        // The slot is emptied and the length goes down, so a throw leaves a table that drops cleanly.
        const taken = f.fresh(`${table}/taken`, 'taken');
        start += `const ${taken} = ${slots}.take(${pos});\n`;
        for (const [part, member] of parts)
            if (part) start += `const ${f.name(part.id)}${ann(part)} = ${taken}.${member};\n`;
    } else {
        for (const [part, member] of parts) {
            if (!part) continue;
            if (part.type.tag !== 'flow') return fail('A table loop gives a lens that is no lens');
            const { read, write } = part.type;
            start += `const ${f.name(part.id)}${ann(part)} = rt.tableSlot${typeArgs([type(read), type(write)])}(${slots}, ${pos}, '${member}');\n`;
        }
    }
    return { start, advance: `${at}++;\n` };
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
    return {
        kind: 'try',
        body: i.masked ? masked(f, body) : body,
        caught: 'error',
        handler: [caught, ...handler],
    };
}

/** The body of a cleanup that may wait, in which a cancelled task is not told that it is. */
function masked(f: FunctionState, body: Statement[]): Statement[] {
    // Without a scheduler there are no tasks.
    if (!f.m.suspending) return body;
    const by = (n: 1 | -1): Statement => ({ kind: 'opaque', source: `yield* rt.mask(${n});` });
    return [by(1), { kind: 'finally', body, always: [by(-1)] }];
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
    const { program, annotation, cast, type } = f.m;
    const matchedFlow = f.plan.values.get(i.value)!;
    const semantic = matchedFlow.tag === 'flow' ? matchedFlow.read : matchedFlow.value;
    const matchedType = type(semantic);
    const borrowed = i.op === 'case-focus';
    // The arms of a borrowed match point into it, also from a match inside them, so it has a name of its own.
    const name = borrowed ? f.fresh(`${i.out.id}/cell`, 'cell') : 'matched';
    const value = cast(borrowed ? targetText(f, i.value) : f.name(i.value), matchedType);
    const matched: Statement = {
        kind: 'opaque',
        source: `const ${name}${annotation(matchedType)} = ${value};`,
    };
    const arms = i.cases.map((c) => {
        const body = armBody(f, i, c, name, exit, lowerBlock);
        const tests = armPatterns(c.pattern).map((p) => test(f.m, p, name));
        const condition = { kind: 'opaque' as const, source: tests.join(' || ') };
        return { pattern: c.pattern, condition, body };
    });
    const { kind } = exit.completion;
    const terminal = kind !== 'assign' && kind !== 'discard';
    return {
        kind: 'block',
        body: [matched, ...matchStatements(semantic, program.imports, arms, terminal, name)],
    };
}

function armBody(
    f: FunctionState,
    i: Match,
    c: Arm,
    matched: string,
    exit: Exit,
    lowerBlock: LowerBlock,
): Statement[] {
    const { after } = exit;
    const body: Statement[] = [];
    const start = armStart(f, c, i.value, matched);
    if (start) body.push({ kind: 'opaque', source: start });
    body.push(
        ...lowerBlock(f, c.body, {
            ...exit,
            after: {
                plain: actions(f, c.setup ?? []) + actions(f, c.restored ?? []) + after.plain,
                lens: actions(f, c.restored ?? []) + after.lens,
                prepare: actions(f, c.setup ?? []) + after.prepare,
                sameCompletion: !c.setup?.length && after.sameCompletion,
            },
        }),
    );
    return body;
}

/** The statements that open an arm: they bind its pattern, or lend its view of the owner. */
function armStart(f: FunctionState, c: Arm, owner: string, matched: string): string {
    if (!('place' in c)) return bindAny(f, armPatterns(c.pattern), matched);
    const fact = f.m.focusFacts.get(c);
    if (focusBacking(fact) === 'rebuilt') return rebuiltView(f, c, owner);
    pointingView(f, c, owner, matched, fact!);
    return '';
}

/**
 * The names of an arm as pointers into what it matched. The pattern's own objects stay where they
 * are while the arm runs, because only its names can be written. So nothing is copied out of them,
 * and the end of the arm has only the owner's own ending to do.
 */
function pointingView(
    f: FunctionState,
    c: FocusArm,
    owner: string,
    matched: string,
    fact: FocusFact,
): void {
    const { type, fields } = fact.read;
    const partsOf = (id: string) => {
        const v = f.symbolicValues.get(id);
        return v?.kind === 'aggregate' ? v.items : undefined;
    };
    f.placeTypes.set(c.place, type);
    f.symbolicPlaces.set(c.place, {
        kind: 'focus',
        type,
        fields: fields.map(({ view, source }) => {
            const lens = partAt(partsOf, owner, source);
            if (lens !== undefined) return { view, lens };
            const path = source.flatMap((step) =>
                typeof step === 'object' ? ['items', step.field] : [step],
            );
            return { view, object: member(matched, path.slice(0, -1)), key: path.at(-1)! };
        }),
    });
    const check = f.m.options.debug ? `rt.read(${f.name(owner)});` : '';
    f.pointingLoans.set(c.loan, { place: c.place, close: check + finishView(f, owner) });
}

/** A view of copied parts, behind a lens that builds the owner's new value when it is finished. */
function rebuiltView(f: FunctionState, c: FocusArm, ownerId: string): string {
    const { m, plan } = f;
    const { js, cast, type, typeArgs } = m;
    const owner = f.name(ownerId);
    f.lensPlaces.add(c.place);
    f.locals.add(c.place);
    f.placeTypes.set(c.place, focusViewType(c.pattern));
    const vt = type(focusViewType(c.pattern));
    const restored = plan.reading.lenses.has(ownerId)
        ? ''
        : `${owner}.replace(${cast(rebuild(m, onePattern(c.written), `(${cast('rt.read(held)', type(focusViewType(c.written)), true)})`), 'never', true)});`;
    const close = restored + finishView(f, ownerId);
    // Read again as a plain value: an aggregate's `rt.target` is not one that can be kept.
    return `const matched${js ? '' : ': any'}=rt.read(${owner});const held=rt.cell${typeArgs([vt, 'unknown'])}(${cast(view(onePattern(c.pattern), 'matched'), vt, true)});const ${f.name(c.loan)}=rt.scoped(held,${closeFn(m, close)});${f.name(c.place)}=${f.name(c.loan)};`;
}
