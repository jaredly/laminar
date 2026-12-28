import { reportingDescriptor } from '@/src/reporting.ts';
import {
    nestedBlocks,
    type IRBlock,
    type IRFunction,
    type IRUnit,
    type IRValue,
    type Instruction,
} from '@/src/typed-ir/typed-ir.ts';
import { printExpression, type Expression } from '../syntax.ts';
import {
    BlockState,
    blockText,
    callbackExit,
    crossing,
    done,
    finished,
    functionExit,
    opaque,
    printed,
    returns,
    type Exit,
    type Of,
    type Outcome,
    type Rendered,
    type Value,
} from './block.ts';
import {
    lowerCase,
    lowerScope,
    lowerThrow,
    lowerTrap,
    lowerTry,
    returnCase,
    returnScope,
    returnTry,
} from './branches.ts';
import { globalReference, lowerCall, nameAdapters, returnSelfCall } from './calls.ts';
import { fastReaderBody, FunctionState, parameterText, surround } from './function.ts';
import {
    lowerAcquire,
    lowerAsLens,
    lowerGive,
    lowerLensConstruct,
    lowerLensTuple,
    lowerMove,
    lowerRead,
    lowerSwap,
} from './lenses.ts';
import { fail, type TsModule } from './module.ts';
import { bind } from './patterns.ts';
import { actions, closeFn, passedOn, pendingEntry, slot } from './places.ts';
import { operands, planFunction } from './plan.ts';

const q = JSON.stringify;

/** An instruction with an output. */
type ValueInstruction = Exclude<Instruction, Of<'bind' | 'borrow'>>;

/** The text of `fn`. `definition` is set when it is the body of that definition. */
export function functionCode(
    m: TsModule,
    unit: IRUnit,
    fn: IRFunction,
    definition?: string,
    entryName?: string,
): string {
    const plan = planFunction(m, unit, fn, definition);
    const f = new FunctionState(m, unit, fn, plan, definition);
    const fastBody = plan.fastReader && fastReaderBody(f, plan.fastReader);
    const params = parameterText(f);
    const work = m.options.debug && plan.owned ? 'ownedState.checkExit();' : '';
    const body = fastBody ?? blockText(lowerBlock(f, fn.body, functionExit(!!definition, work)));
    return surround(f, params, body, entryName);
}

function lowerBlock(f: FunctionState, block: IRBlock, exit: Exit): Rendered {
    const b = new BlockState(f, block, exit);
    for (const i of block.instructions) {
        if (isAggregateLens(i) && i.items.some((id) => b.waiting.has(id))) {
            const outcome = lowerInstruction(b, i);
            const value = outcome.kind === 'value' ? outcome : undefined;
            b.waiting.set(i.out.id, { after: i.items, out: i.out, value });
            continue;
        }
        if (b.waiting.size) makeLenses(b, usedBy(i));
        if (i.op === 'bind') lowerBind(b, i);
        else if (i.op === 'borrow') lowerBorrow(b, i);
        else {
            if (i.op === 'call') nameAdapters(b, i);
            const outcome = lowerReturned(b, i) ?? lowerInstruction(b, i);
            if (outcome.kind === 'finished') return outcome.block;
            if (outcome.kind === 'value') define(b, i.out, outcome);
        }
    }
    makeLenses(b, [block.result]);
    return leaveBlock(b);
}

const isAggregateLens = (
    i: Instruction,
): i is Of<'lens-tuple' | 'lens-construct' | 'lens-variant'> =>
    i.op === 'lens-tuple' || i.op === 'lens-construct' || i.op === 'lens-variant';

/** The values that an instruction uses, itself or in its blocks. */
function usedBy(i: Instruction): readonly string[] {
    const nested = nestedBlocks(i).flatMap((n) => [...n.instructions.flatMap(usedBy), n.result]);
    return [...operands(i), ...nested];
}

/** Makes the lenses among `ids` that were waiting to be used. */
function makeLenses(b: BlockState, ids: readonly string[]): void {
    for (const id of ids) {
        const lens = b.waiting.get(id);
        if (!lens) continue;
        b.waiting.delete(id);
        makeLenses(b, lens.after);
        if (lens.value) define(b, lens.out, lens.value);
    }
}

/** Does what is left to do after the last instruction, and sends the result where it goes. */
function leaveBlock(b: BlockState): Rendered {
    const { f, block, exit } = b;
    const { after, completion, tail } = exit;
    const { m, plan } = f;
    const isLens = plan.values.get(block.result)?.tag === 'flow';
    const close = actions(f, block.cleanup) + (isLens ? after.lens : after.plain);
    const result = isLens ? passedOn(f, block.result) : f.name(block.result);
    const prepare = isLens ? after.prepare : '';
    if (completion.kind === 'discard') {
        // Evaluation has already occurred at its original instruction. Completion
        // is still ordered even though the branch result has no consumer.
        b.emit(prepare + close);
        return b.rendered();
    }
    // What closes a lens waits until the lens is finished.
    const deferred = isLens && close !== '';
    const value = deferred ? `rt.scoped(${result},${closeFn(m, close)})` : result;
    const first = deferred ? prepare : prepare + close;
    if (completion.kind === 'assign') {
        b.emit(`${first}${completion.target}=${value};`);
        return b.rendered();
    }
    const settling = tail && plan.pending;
    if (!close && !settling && !after.prepare) {
        const value: Expression =
            result === f.name(block.result)
                ? f.reference(block.result)
                : { kind: 'opaque', source: result };
        b.push({ kind: 'return', value });
        return b.rendered();
    }
    const settled = settling ? `${m.suspending ? 'yield* ' : ''}settle(${value})` : value;
    return printed(`${b.text()}${first}return ${settled};\n`);
}

/** Names a value, or leaves a recipe for one that can be printed where it is used. */
function define(b: BlockState, out: IRValue, { value, inline, source }: Value): void {
    const { f } = b;
    const { js, flow, descriptors } = f.m;
    const plain = out.type.tag === 'plain' ? out.type.value : undefined;
    const descriptor = plain && reportingDescriptor(plain, descriptors);
    if (inline && !descriptor) {
        f.recipes.set(out.id, value);
        return;
    }
    const named: Expression = descriptor
        ? {
              kind: 'opaque',
              source: `markReported(${source ?? printExpression(value)},${q(descriptor)})`,
          }
        : value;
    if (plain && !f.plan.usedValues.has(out.id)) {
        b.push({ kind: 'expression', value: named });
        return;
    }
    const inferred = value.kind !== 'opaque' && plain?.tag === 'con' && scalars.has(plain.name);
    b.push({
        kind: 'local',
        id: out.id,
        spelling: f.spelling(out.id),
        type: js || inferred ? undefined : flow(out.type),
        value: named,
    });
}

/** The types that TypeScript infers for a local from its value. */
const scalars = new Set(['Int', 'Float', 'Bool', 'U8', 'U32', 'U64', 'Char', 'String']);

function lowerBind(b: BlockState, i: Of<'bind'>): void {
    const { f } = b;
    const { pattern } = i;
    if (!f.m.options.debug && pattern.kind === 'drop') return;
    if (pattern.kind === 'bind' && !f.plan.cells.has(pattern.slot.place)) {
        f.placeTypes.set(pattern.slot.place, pattern.type);
        f.recipes.set(pattern.slot.place, f.reference(i.value));
    } else b.emit(bind(f, pattern, f.name(i.value)));
}

function lowerBorrow(b: BlockState, i: Of<'borrow'>): void {
    const { f } = b;
    const { recipes, symbolicValues, symbolicPlaces, lensPlaces, placeTypes } = f;
    const loan = f.unit.loans.find((l) => l.id === i.loan)!;
    const lens = f.plan.values.get(i.lens);
    const symbolic = symbolicValues.get(i.lens);
    if (symbolic?.kind === 'aggregate') {
        symbolicValues.set(i.loan, symbolic);
        recipes.set(i.loan, f.reference(i.lens));
        if (loan.owners) {
            symbolicPlaces.set(loan.place, symbolic);
            lensPlaces.add(loan.place);
            recipes.set(loan.place, f.reference(i.lens));
            if (lens?.tag === 'flow') placeTypes.set(loan.place, lens.read);
        }
        return;
    }
    b.emit(`const ${f.name(i.loan)} = ${f.name(i.lens)};\n`);
    if (!loan.owners) return;
    lensPlaces.add(loan.place);
    f.locals.add(loan.place);
    if (lens?.tag === 'flow') placeTypes.set(loan.place, lens.read);
    b.emit(`${f.name(loan.place)} = ${f.name(i.loan)};\n`);
}

/**
 * The form of an instruction whose output is what the block returns, or undefined where that is the
 * ordinary one.
 */
function lowerReturned(b: BlockState, i: ValueInstruction): Outcome | undefined {
    const { exit } = b;
    if (!returns(b, i)) return undefined;
    switch (i.op) {
        case 'scope':
            return returnScope(b, i, lowerBlock);
        case 'case':
        case 'case-focus':
            return returnCase(b, i, lowerBlock);
        case 'try':
            return returnTry(b, i, lowerBlock);
        case 'inject':
            return exit.tail ? returnInject(b, i) : undefined;
        case 'call':
            return exit.tail ? returnSelfCall(b, i) : undefined;
        default:
            return undefined;
    }
}

function lowerInstruction(b: BlockState, i: ValueInstruction): Outcome {
    const { f } = b;
    switch (i.op) {
        case 'constant':
            return lowerConstant(f, i);
        case 'string':
            return lowerString(f, i);
        case 'tuple':
            return lowerTuple(f, i);
        case 'record':
            return lowerRecord(f, i);
        case 'global':
            return lowerGlobal(f, i);
        case 'need':
            return lowerNeed(f, i);
        case 'supply':
            return opaque(`rt.supply(${f.name(i.value)})`);
        case 'inject':
            return lowerInject(f, i);
        case 'widen':
            return { kind: 'value', value: f.reference(i.value), inline: true };
        case 'construct':
        case 'variant':
            return opaque(`{tag:${q(i.name)},items:[${i.items.map((v) => f.name(v))}]}`);
        case 'move':
            return lowerMove(b, i);
        case 'copy-read':
        case 'borrow-read':
        case 'scalar-read':
            return lowerRead(b, i);
        case 'acquire':
            return lowerAcquire(b, i);
        case 'lens-construct':
        case 'lens-variant':
            return lowerLensConstruct(f, i);
        case 'lens-tuple':
            return lowerLensTuple(f, i);
        case 'give':
            return lowerGive(f, i);
        case 'aslens':
            return lowerAsLens(f, i, lowerBlock);
        case 'swap':
            return lowerSwap(b, i);
        case 'native':
        case 'call':
            return lowerCall(b, i);
        case 'closure':
            return lowerClosure(f, i);
        case 'loop': {
            const again = f.fresh(`${i.out.id}/continue`, 'again');
            const exit: Exit = {
                ...callbackExit,
                completion: { kind: 'assign', target: again },
            };
            const pass = blockText(lowerBlock(f, i.body, exit));
            const type = f.m.js ? '' : ': boolean';
            b.emit(`for (;;) {\nlet ${again}${type};\n${pass}if (!${again}) break;\n}\n`);
            return { kind: 'value', value: { kind: 'verbatim-literal', source: 'null' }, inline: true };
        }
        case 'scope':
            return lowerScope(b, i, lowerBlock);
        case 'case':
        case 'case-focus':
            return lowerCase(b, i, lowerBlock);
        case 'try':
            return lowerTry(b, i, lowerBlock);
        case 'throw':
            return lowerThrow(b, i);
        case 'trap':
            return lowerTrap(b, i);
        default:
            i satisfies never;
            return fail('Unknown instruction');
    }
}

function lowerConstant(f: FunctionState, { value }: Of<'constant'>): Outcome {
    const source = f.m.literal(value);
    // A Char is an object, so it is made once, here.
    return typeof value === 'object' && value !== null && 'char' in value
        ? opaque(source)
        : { kind: 'value', value: { kind: 'verbatim-literal', source }, inline: true };
}

function lowerString(f: FunctionState, i: Of<'string'>): Outcome {
    const parts = i.parts.map((p) => ` + scalarDisplay(${f.name(p.value)}) + ${q(p.tail)}`);
    return opaque(q(i.head) + parts.join(''));
}

function lowerTuple(f: FunctionState, i: Of<'tuple'>): Outcome {
    const t = i.out.type;
    if (t.tag === 'plain' && t.value.tag === 'record')
        return opaque(
            `{${t.value.fields.map((field, k) => `[${q(field.name)}]: ${f.name(i.items[k]!)}`)}}`,
        );
    const value: Expression = i.items.length
        ? { kind: 'array', items: i.items.map((v) => f.reference(v)) }
        : { kind: 'literal', value: null };
    return { kind: 'value', value };
}

function lowerRecord(f: FunctionState, i: Of<'record'>): Outcome {
    const { options, annotation, cast, flow } = f.m;
    const parts = i.parts
        .map((p) =>
            p.kind === 'spread'
                ? `Object.assign(record,${'value' in p.source ? f.name(p.source.value) : `rt.move(${slot(f, p.source.slot, p.type)},true)`});`
                : p.op === 'remove'
                  ? `delete record[${q(p.name)}];`
                  : `record[${q(p.name)}]=${f.name(p.value!)};`,
        )
        .join('');
    return opaque(
        `(()=>{const record${annotation('Record<string,unknown>')}=Object.create(null);${parts}${options.debug ? 'rt.restored(record);' : ''}return ${cast('record', flow(i.out.type), true)};})()`,
    );
}

function lowerGlobal(f: FunctionState, i: Of<'global'>): Outcome {
    const { directGlobals, firstClass } = f.plan;
    const reference = (): string => {
        const source = globalReference(f.m, i.instance);
        return f.m.suspending ? `rt.direct(${source})` : source;
    };
    if (!directGlobals.has(i.out.id)) return opaque(reference());
    // Its calls print the reference themselves.
    if (!firstClass.has(i.out.id)) return done;
    const source = reference();
    return { kind: 'value', value: { kind: 'verbatim-literal', source }, inline: true };
}

function lowerNeed(f: FunctionState, i: Of<'need'>): Outcome {
    const { typeArgs, flow } = f.m;
    const { type } = i.out;
    const shared = type.tag === 'plain' && type.mode === 'shared' ? ', true' : '';
    return opaque(`rt.need${typeArgs([flow(type)])}(${q(i.name)}${shared})`);
}

function lowerInject(f: FunctionState, i: Of<'inject'>): Outcome {
    const value = f.name(i.value);
    const body = blockText(lowerBlock(f, i.body, callbackExit));
    return opaque(
        f.m.suspending
            ? `yield* rt.inject(${q(i.name)},${value},function*(){${body}})`
            : `rt.inject(${q(i.name)},${value},()=>{${body}})`,
    );
}

/** An injection around the rest of the function. */
function returnInject(b: BlockState, i: Of<'inject'>): Outcome {
    const { f, exit } = b;
    const value = f.name(i.value);
    const { plain, lens } = crossing(b);
    const { prepare } = exit.after;
    // Keep the injected context across a loop iteration; its continuation
    // restores/disposes only on normal return or a checked throw.
    b.emit(
        `{const closeNeed=rt.enterNeed(${q(i.name)},${value});${pendingEntry(f.m, `closeNeed();${plain}`, lens, `closeNeed();${prepare}`, 'closeNeed();')}`,
    );
    const body = blockText(lowerBlock(f, i.body, functionExit(true)));
    return finished(printed(`${b.text()}${body}}`));
}

function lowerClosure(f: FunctionState, i: Of<'closure'>): Outcome {
    const { m, unit, definition } = f;
    const { options, required, annotation, asConst, type } = m;
    const nested = unit.functions.find((v) => v.id === i.function)!;
    // A factory snapshots values, rather than closing over mutable places.
    // Dictionaries can change during a self-tail loop, so snapshot them too.
    // A closure with no state or linear capture is shared by the checker, so
    // debug builds must not treat every holder as the same affine one.
    const shareable = options.debug && nested.type.capture === undefined;
    const captures = nested.captures.map((c, k) => {
        const held = c.lens ? `Lens<${type(c.type)},${type(c.lens.write)}>` : type(c.type);
        return `capture${k}${annotation(held)}`;
    });
    const closure = `rt.closure((${captures.join(',')})=>${functionCode(m, unit, nested)},[${i.captures.map((c) => f.name(c.value))}]${asConst},${nested.captures.some((c) => c.lens)}${shareable ? ',true' : ''})`;
    const ds = [...(definition ? required.get(definition)! : [])];
    if (!ds.length) return opaque(closure);
    const parameters = ds.map((p) => `num_${f.name(p)}${annotation(`Num<${f.name(p)}>`)}`);
    return opaque(
        `((${parameters.join(',')})=>${closure})(${ds.map((p) => 'num_' + f.name(p)).join(',')})`,
    );
}
