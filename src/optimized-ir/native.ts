import { nestedBlocks, typeKey } from '../typed-ir/typed-ir.ts';
import type {
    Instruction,
    IRBlock,
    IRFunction,
    IRUnit,
    TypedProgram,
    ValueId,
} from '../typed-ir/typed-ir.ts';
import { nativeSemantics } from '../native-semantics.ts';

/**
 * The values an instruction reads. `block.result` and the values named by unwind steps are
 * counted separately, so a callee that is also returned or cleaned up is not treated as dead.
 */
export function operands(i: Instruction): readonly ValueId[] {
    switch (i.op) {
        case 'string':
            return i.parts.map((p) => p.value);
        case 'tuple':
        case 'construct':
        case 'variant':
        case 'lens-tuple':
        case 'lens-variant':
        case 'lens-construct':
            return i.items;
        case 'record':
            return i.parts.flatMap((p) =>
                p.kind === 'field'
                    ? p.value
                        ? [p.value]
                        : []
                    : 'value' in p.source
                      ? [p.source.value]
                      : [],
            );
        case 'inject':
        case 'supply':
        case 'widen':
        case 'bind':
        case 'case':
        case 'case-focus':
        case 'throw':
            return [i.value];
        case 'aslens':
            return [i.initial];
        case 'swap':
            return [i.lens, i.value];
        case 'borrow':
            return [i.lens];
        case 'call':
            return [i.callee, ...i.args];
        case 'native':
            return i.args;
        case 'closure':
            return i.captures.map((c) => c.value);
        case 'constant':
        case 'trap':
        case 'need':
        case 'global':
        case 'copy-read':
        case 'borrow-read':
        case 'scalar-read':
        case 'move':
        case 'acquire':
        case 'give':
        case 'try':
        case 'scope':
            return [];
        case 'loop':
            return i.each ? [i.each.list] : [];
    }
}

/** Uses are classified independently: cleanup edges must remain valid even when a
 * value has only one computational consumer. */
export function useIndex(root: IRBlock): {
    computational: Map<ValueId, number>;
    cleanup: Map<ValueId, number>;
} {
    const computational = new Map<ValueId, number>();
    const cleanup = new Map<ValueId, number>();
    const count = (map: Map<ValueId, number>, id: ValueId) => map.set(id, (map.get(id) ?? 0) + 1);
    const walk = (b: IRBlock): void => {
        count(computational, b.result);
        for (const i of b.instructions) {
            operands(i).forEach((id) => count(computational, id));
            if ('unwind' in i)
                i.unwind?.forEach((step) => {
                    if (step.kind === 'discard') count(cleanup, step.value);
                });
            nestedBlocks(i).forEach(walk);
        }
    };
    walk(root);
    return { computational, cleanup };
}

/** Conservative combined uses for transformations that cannot discharge cleanup. */
export function countUses(root: IRBlock, uses: Map<ValueId, number>): void {
    const index = useIndex(root);
    for (const map of [index.computational, index.cleanup])
        for (const [id, n] of map) uses.set(id, (uses.get(id) ?? 0) + n);
}

function directNative(
    global: Instruction,
    call: Instruction & { op: 'call' },
    uses: Map<ValueId, number>,
): boolean {
    if (global.op !== 'global' || global.out.type.tag !== 'plain') return false;
    // The pair must mean exactly what the direct form says: the global's use has the
    // instance's own type, not a widened or otherwise adapted function value.
    if (typeKey(global.out.type.value) !== typeKey(global.instance.type)) return false;
    if (!nativeSemantics(global.instance.definition)?.directCall) return false;
    if (call.share) return false;
    // One use means this call's callee; a first-class use keeps the global alive.
    return uses.get(global.out.id) === 1;
}

/**
 * Rewrite a `global` native whose only use is a call in the same block into a direct
 * `native`. The global instruction has no observation of its own, so dropping it preserves
 * effects, traps, argument order, unwind data, and dictionary instantiation.
 */
function rewriteBlock(b: IRBlock, uses: Map<ValueId, number>): void {
    const globals = new Map<ValueId, Instruction & { op: 'global' }>();
    for (const i of b.instructions) if (i.op === 'global') globals.set(i.out.id, i);
    const dropped = new Set<Instruction>();
    const instructions: Instruction[] = [];
    for (const i of b.instructions) {
        if (i.op === 'call') {
            const global = globals.get(i.callee);
            if (global && directNative(global, i, uses)) {
                dropped.add(global);
                instructions.push({
                    op: 'native',
                    origin: i.origin,
                    out: i.out,
                    instance: global.instance,
                    args: i.args,
                    ...(i.unwind ? { unwind: i.unwind } : {}),
                    ...(i.uncaught ? { uncaught: true } : {}),
                    ...(i.throwsNothing ? { throwsNothing: true } : {}),
                });
                continue;
            }
        }
        instructions.push(i);
    }
    const retired = new Set([...dropped].map((i) => ('out' in i ? i.out.id : '')));
    const discharge = (block: IRBlock): void => {
        for (const i of block.instructions) {
            if ('unwind' in i && i.unwind)
                i.unwind = i.unwind.filter((s) => s.kind !== 'discard' || !retired.has(s.value));
            nestedBlocks(i).forEach(discharge);
        }
    };
    // These globals are capture-free native definitions, never affine closures. Disposing
    // them is inert in the evaluator and both runtime policies. No argument, captured
    // function, incoming lens, or user cleanup is discharged by this rule.
    b.instructions = instructions.filter((i) => !dropped.has(i));
    discharge(b);
    b.instructions.forEach((i) => nestedBlocks(i).forEach((nested) => rewriteBlock(nested, uses)));
}

function canonicalizeFunction(f: IRFunction): void {
    const uses = new Map<ValueId, number>();
    useIndex(f.body).computational.forEach((n, id) => uses.set(id, n));
    rewriteBlock(f.body, uses);
}

/** Reads only the unit and the table of native semantics, which is the compiler's own. */
export function canonicalizeUnitNativeCalls(unit: IRUnit): void {
    const uses = new Map<ValueId, number>();
    useIndex(unit.entry).computational.forEach((n, id) => uses.set(id, n));
    rewriteBlock(unit.entry, uses);
    unit.functions.forEach(canonicalizeFunction);
}
export function canonicalizeNativeCalls(program: TypedProgram): void {
    program.units.forEach(canonicalizeUnitNativeCalls);
}
