import { isHostService } from '../host-services.ts';
import { verifyIR } from '../verification.ts';
import { coveredConstructors } from '../pattern-coverage.ts';
import { semanticDomain, irPattern } from './pattern-coverage.ts';
import { isWordType } from '../scalars.ts';
import {
    alternatives,
    literalOperand,
    receiverPlace,
    type ArmPat,
    type Linear,
    type Lens,
    type Pat,
} from '../frontend/ast.ts';
import type { LiteralValue } from '../frontend/literal-data.ts';
import type {
    Elaboration,
    SemanticFlow,
    SemanticType,
    BindingRecord,
    AnalysisDefinition,
    RecoveredDefinition,
    TrappedExpression,
    Step,
} from '../frontend/elaborated.ts';
import { isElaboration } from '../frontend/elaborated.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { decodeDeclarationIdentity } from '../frontend/identity.ts';
import { firstBy, freezeChecked, semanticRecord, semanticUnion } from '../frontend/elaborated.ts';
import { builtinTypes, preludeConstructors } from '../frontend/builtins.ts';
import { BackendDiagnostic } from '../backend/target.ts';
import { importScheme } from '../core/ir-scheme.ts';
import type { LoweringMemo } from '../cache-types.ts';
import { key } from '../keys.ts';

// `importScheme` lives in core; re-exported here so existing import sites keep working.
export { importScheme } from '../core/ir-scheme.ts';
import { withoutError } from '../lowering/erase-unions.ts';
import { avoidableError, ruledOutError, type NativeOperand } from '../runtime-imports.ts';
import { verifyElaboration } from '../frontend/verify-elaboration.ts';
import { verifyTypedProgram } from './verify-ir.ts';
import { copyInstance } from './place-semantics.ts';
import {
    encodeInt,
    encodeNumber,
    type EncodedLiteral,
    irCon,
    irPlain,
    subpatterns,
    armPatterns,
    mapArmPattern,
    unboundPattern,
    type RecordPart,
    type TypedProgram,
    type TrapDiagnostic,
    type IRUnit,
    type IRBlock,
    type IRPattern,
    type IRArmPattern,
    type IRValue,
    type Instruction,
    type LoopEach,
    type IRFunction,
    type SlotRef,
    type IRStep,
    type IRBinding,
    type Instance,
    sameStep,
    stepName,
    type IRScheme,
    type IRNominalType,
    type Cleanup,
    typeKey,
    type ValueId,
    nestedBlocks,
    constructorsOfType,
    findScheme,
    specializeScheme,
    nominalCase,
    wrapperStep,
    type Schemes,
    mapSemantic,
    irUnit,
} from './typed-ir.ts';
import { insertUnwind, pruneDeadCode } from '../ir-unwind.ts';
import { CANCELLED, FIXED_NAME, fieldsOnly, REPLACEABLE_NAME, UNWRAP } from '../core/semantic.ts';
import { discharging, withCancelled } from './cancellation.ts';
import {
    nativeDefinition,
    constructorDefinition,
    constructorDefinitionForKey,
} from '../definition-names.ts';

type Producing = Exclude<Instruction, { op: 'bind' | 'borrow' }>;
type Operation = Producing extends infer I
    ? I extends Producing
        ? Omit<I, 'out' | 'origin'>
        : never
    : never;

const rowKey = (row: SemanticType | undefined): string => (row ? typeKey(row) : '');

/** An elaboration's `path`, with on each field name the record that `records` has for it. */
function typedPath(path: Step[], records: readonly SemanticType[] = []): IRStep[] {
    let n = 0;
    return path.map((step) => {
        if (typeof step === 'number') return step;
        if (step === UNWRAP) return UNWRAP;
        const of = records[n++];
        if (!of)
            throw new BackendDiagnostic('typed-lowering', `The field ${step} has no record type`);
        return { field: step, of };
    });
}
const irBinding = ({ records, path, ...binding }: BindingRecord): IRBinding => ({
    ...binding,
    path: typedPath(path, records),
});
/** A loan as the IR has it. Its node stays, which is what finds it. */
const irLoan = ({ records, path, owners, ...loan }: Elaboration['borrows'][number]) => ({
    ...loan,
    path: typedPath(path, records),
    ...(owners && {
        owners: owners.map(({ records, path, ...owner }) => ({
            ...owner,
            path: typedPath(path, records),
        })),
    }),
});
type Loan = ReturnType<typeof irLoan>;

export function defaultIRImports(): IRScheme[] {
    return [
        // Effectful services are imported only as checked platform operations.
        ...[...builtinTypes()]
            .filter(([n]) => !isHostService(n))
            .map(([n, s]) => importScheme(nativeDefinition(n), s)),
        ...[...preludeConstructors()].map(([n, s]) =>
            importScheme(constructorDefinitionForKey(n), s),
        ),
    ];
}

/** The cases a structural union lists. */
const caseNames = (type: SemanticType): string[] =>
    type.tag === 'union' && type.row.tag === 'record' ? type.row.fields.map((f) => f.name) : [];

/**
 * `written` binding what `matched`, a pattern of the same shape, does, at the types that `written`
 * has there: the parts of a view that an arm with several patterns puts back.
 */
const boundAlike = (matched: IRPattern, written: IRPattern): IRPattern => {
    if (matched.kind === 'bind') return { ...matched, type: written.type };
    if ('items' in matched && 'items' in written)
        return {
            ...written,
            items: matched.items.map((p, i) => boundAlike(p, written.items[i]!)),
        };
    if (matched.kind === 'record' && written.kind === 'record')
        return {
            ...written,
            fields: matched.fields.map((f, i) => ({
                name: f.name,
                pattern: boundAlike(f.pattern, written.fields[i]!.pattern),
            })),
        };
    return written;
};

function trapDiagnostic(diagnostic: Diagnostic, file: string): TrapDiagnostic {
    return {
        code: diagnostic.code,
        message: diagnostic.message,
        ...(diagnostic.primary ? { source: { file, span: { ...diagnostic.primary.span } } } : {}),
    };
}

/** A block that only traps, with the diagnostic that made it necessary. */
function trapBlock(
    recovered: RecoveredDefinition | TrappedExpression,
    origin: string,
    result: SemanticFlow,
): IRBlock {
    const { diagnostic } = recovered;
    const trap = `${recovered.id}/trap`;
    return {
        origin,
        instructions: [
            {
                op: 'trap',
                origin,
                out: { id: trap, type: result },
                diagnostic: trapDiagnostic(
                    diagnostic,
                    recovered.trapPath ??
                        recovered.sourcePath ??
                        recovered.sourceId ??
                        '<source>.lm',
                ),
            },
        ],
        result: trap,
        cleanup: [],
        diverges: true,
    };
}

/** A trapped expression's type is never materialized; unit needs no layout. */
function lowerTrappedUnit(trapped: TrappedExpression): IRUnit {
    const { id } = trapped;
    const origin = `${id}/recovery`;
    const unit: SemanticType = { tag: 'tuple', items: [] };
    return freezeChecked({
        id,
        definition: undefined,
        signature: { quantified: [], type: unit },
        origins: [
            {
                id: origin,
                loc: trapped.source.loc,
                ...(trapped.sourceId ? { sourceId: trapped.sourceId } : {}),
            },
        ],
        bindings: [],
        loans: [],
        functions: [],
        entry: trapBlock(trapped, origin, irPlain(unit)),
    });
}

/** A signed recovery is a real function value whose callable body never inspects its arguments. */
function lowerRecoveredUnit(recovered: RecoveredDefinition): IRUnit {
    const { id, source } = recovered;
    const signature = importScheme(id, recovered.scheme);
    // The checker only recovers functions, so anything else is a fault in the compiler.
    if (signature.type.tag !== 'fn') throw new Error(`Recovered ${id} is not a function`);
    const type = signature.type;
    const displayName = decodeDeclarationIdentity(source.name!)?.path.join('.');
    const origin = `${id}/recovery`;
    const body = trapBlock(recovered, origin, type.result);
    const fn = `${origin}/function`;
    const entry: IRBlock = {
        origin,
        instructions: [
            {
                op: 'closure',
                origin,
                out: { id: `${id}/function-value`, type: irPlain(type) },
                function: fn,
                captures: [],
            },
        ],
        result: `${id}/function-value`,
        cleanup: [],
    };
    return freezeChecked({
        id,
        definition: id,
        ...(source.type === 'fn' && source.constant ? { constant: true as const } : {}),
        signature,
        origins: [
            {
                id: origin,
                loc: source.loc,
                ...(recovered.sourceId ? { sourceId: recovered.sourceId } : {}),
            },
        ],
        // Backends and host exports find a definition's source name by its own binding.
        bindings: [
            {
                id: `${id}/b0`,
                name: source.name!,
                ...(displayName ? { displayName } : {}),
                definition: id,
                place: `${id}/p0`,
                path: [],
                kind: 'global',
                access: 'shared',
                initialType: type,
            },
        ],
        loans: [],
        functions: [
            {
                id: fn,
                origin,
                type,
                captures: [],
                parameters: type.args.map((argument, i) => ({
                    pattern: {
                        kind: 'drop' as const,
                        type: argument.tag === 'plain' ? argument.value : argument.read,
                    },
                    ...(argument.tag === 'flow'
                        ? { lensPlace: `${id}/recovered-parameter-${i}` }
                        : {}),
                })),
                body,
            },
        ],
        entry,
    });
}

/**
 * Mark the throws in a unit's entry block that nothing catches: their nearest handler is the
 * unit boundary, which has none. `caught` says whether an enclosing `try` *body* will catch an
 * error from here. A `try`'s handler is not protected by that `try` — it is where its catches
 * land — but an enclosing `try` body still catches it. Cleanups belong to a lens's own
 * deferred execution, so nothing escapes them and they are not walked.
 *
 * A call that may throw is marked too: it carries the callee's error to the same boundary.
 */
function markUncaughtThrows(block: IRBlock, caught: boolean): void {
    for (const i of block.instructions) {
        if (i.op === 'throw') {
            if (!caught) i.uncaught = true;
        } else if (i.op === 'call' || i.op === 'native') {
            if (!caught && i.unwind) i.uncaught = true;
        } else if (i.op === 'try') {
            markUncaughtThrows(i.body, true);
            markUncaughtThrows(i.handler, caught);
        } else if (i.op === 'scope' || i.op === 'loop' || i.op === 'inject') {
            markUncaughtThrows(i.body, caught);
        } else if (i.op === 'case' || i.op === 'case-focus') {
            for (const arm of i.cases) markUncaughtThrows(arm.body, caught);
        }
    }
}

/**
 * Where each node of an elaboration is written: the one thing in a lowered unit that says where
 * its definition is, so that a unit lowered for another layout of the file is this one with these.
 */
export function unitOrigins(e: Elaboration): IRUnit['origins'] {
    return e.nodes.map((n) => ({
        id: n.id,
        loc: n.loc,
        ...(e.sourceId ? { sourceId: e.sourceId } : {}),
    }));
}

type Loop = NonNullable<Elaboration['loops']>[number];
/**
 * Which loops go over a built-in source that they do not name, by their nodes, and its type. The
 * definition itself may not name all of that type, such as the keys of a map.
 */
export type BuiltInLoops = ReadonlyMap<string, SemanticType & { tag: 'con' }>;

/**
 * Source typing has finished. This pass only consumes retained, verified elaboration.
 *
 * A loop of a generic function calls the walker that the function is given, unless `builtIns` says
 * that it is given one of these types: `resolveMethodEvidence` lowers the function again for that.
 */
export function lowerTypedUnit(
    e: AnalysisDefinition,
    imports: Schemes,
    builtIns?: BuiltInLoops,
): IRUnit {
    if (!isElaboration(e))
        return e.kind === 'recovery' ? lowerRecoveredUnit(e) : lowerTrappedUnit(e);
    if (verifyIR) verifyElaboration(e);
    let next = 0;
    const functions: IRFunction[] = [];
    const types = new Map<ValueId, SemanticFlow>();
    /** Defer-mode throws coercions, by the argument occurrence they were recorded at. */
    const coercions = new Map((e.throwsCoercions ?? []).map((c) => [c.node, c]));
    /** For each `try`, what its `catch` expects to find emptied. */
    const catches = new Map<ValueId, Cleanup[]>();
    const id = (node: object): string => (node as { nodeId: string }).nodeId;
    const fail = (message: string, node: object): never => {
        throw new BackendDiagnostic('typed-lowering', message, id(node));
    };
    // What is looked up by an id, which is done for every node: searching the lists each time would
    // take time quadratic in the size of the definition.
    const nodesById = firstBy(e.nodes, (n) => n.id);
    const bindingsById = firstBy(e.bindings, (b) => b.id);
    const usesByNode = firstBy(e.uses, (u) => u.node);
    const instantiationsByNode = firstBy(e.instantiations, (i) => i.node);
    const functionsByNode = firstBy(e.functions, (f) => f.node);
    const branchesByNode = firstBy(e.branches, (b) => b.node);
    const methodCallsByNode = firstBy(e.methodCalls, (m) => m.node);
    const lensMovesByNode = firstBy(e.lensMoves, (m) => m.node);
    const temporaryLensesByNode = firstBy(e.temporaryLenses, (m) => m.node);
    const loopsByNode = firstBy(e.loops, (l) => l.node);
    const trapsByNode = firstBy(e.traps, (t) => t.node);
    const recordDefaultsByNode = firstBy(e.recordDefaults, (d) => d.node);
    const cancellationsByNode = firstBy(e.cancellations, (c) => c.node);
    /** Bindings by the patterns that declare them: see `declaration`. */
    const declarations = new Map<string, BindingRecord>();
    for (const b of e.bindings)
        for (const pattern of [b.declaration, ...(b.alternatives ?? [])])
            if (pattern !== undefined && !declarations.has(pattern)) declarations.set(pattern, b);
    const type = (node: object): SemanticFlow =>
        nodesById.get(id(node))?.type ?? fail('Missing occurrence type', node);
    const plainType = (node: object): SemanticType => {
        const t = type(node);
        return t.tag === 'plain' ? t.value : fail('Expected a plain occurrence type', node);
    };
    const binding = (node: object): BindingRecord => {
        const use = usesByNode.get(id(node));
        return (use && bindingsById.get(use.binding)) ?? fail('Missing resolved binding', node);
    };
    /**
     * The body of a loop that calls a walker, while it is lowered as a function of its own. What it
     * uses from outside is at other places there, and it has none of the loans around it.
     */
    type LoopBody = {
        places: { from: SlotRef; to: SlotRef }[];
        /** The loans made in the body. */
        loans: Set<string>;
    };
    let within: LoopBody | undefined;
    const borrows = e.borrows.map(irLoan);
    const borrowsById = firstBy(borrows, (loan) => loan.id);
    const borrowsByNode = firstBy(borrows, (loan) => loan.node);
    /** Loans and bindings as they are in the function of the loop body that made them. */
    const loans = new Map<string, Loan>();
    const bindings = new Map<string, IRBinding>();
    /** The loans on the source and the elements of a loop, where the walker's contract has them. */
    const walkedLoans = new Set<string>();
    const loanOf = (loan: string) => loans.get(loan) ?? borrowsById.get(loan);
    /** Where what is written as `slot` is in the function being lowered. */
    const at = (slot: SlotRef): SlotRef => {
        if (!within) return slot;
        const { places, loans: own } = within;
        let { permit } = slot;
        while (permit && !own.has(permit)) permit = borrowsById.get(permit)?.parent;
        const from = places.find(
            ({ from }) =>
                from.place === slot.place &&
                from.path.every((step, i) => sameStep(step, slot.path[i])),
        );
        if (from)
            return {
                place: from.to.place,
                path: [...from.to.path, ...slot.path.slice(from.from.path.length)],
                permit,
            };
        if (
            places.some(
                ({ from }) =>
                    from.place === slot.place &&
                    slot.path.every((step, i) => sameStep(step, from.path[i])),
            )
        )
            throw new BackendDiagnostic(
                'typed-lowering',
                'A loop body uses more of a place than its walker carries',
                e.root,
            );
        return { ...slot, permit };
    };
    const moveDrop = (d: Cleanup & { kind: 'drop-place' }) => ({ ...d, slot: at(d.slot) });
    /** Make `loan`, which has to be done before anything uses it. */
    const open = (loan: Loan): void => {
        if (!within) return;
        within.loans.add(loan.id);
        if (loan.owners) {
            loans.set(loan.id, { ...loan, owners: loan.owners.map(at) });
            return;
        }
        const { place, path, permit } = at({ ...loan, permit: loan.parent });
        const { parent: _, ...rest } = loan;
        loans.set(loan.id, { ...rest, place, path, ...(permit ? { parent: permit } : {}) });
    };
    const ref = (b: BindingRecord): SlotRef => {
        const slot = at({
            place: b.place,
            path: typedPath(b.path, b.records),
            permit: b.borrow,
        });
        if (within && (slot.place !== b.place || slot.permit !== b.borrow)) {
            const { borrow: _, records: __, ...rest } = b;
            // One from outside keeps its own record there, and has another here.
            const inside =
                slot.place === b.place || slot.permit
                    ? b.id
                    : key('loop-binding', b.id, slot.place);
            bindings.set(inside, {
                ...rest,
                id: inside,
                place: slot.place,
                path: slot.path,
                ...(slot.permit ? { borrow: slot.permit } : {}),
            });
        }
        return slot;
    };
    /** Mark what computed lenses hold only for code that has been pruned from their cleanups. */
    const markUnreached = (block: IRBlock): void => {
        /** Whether `slot` is in `hold`, perhaps through aliases that the cleanup made. */
        const reaches = (slot: SlotRef, hold: SlotRef): boolean => {
            if (
                slot.place !== hold.place ||
                hold.path.some((step, i) => !sameStep(step, slot.path[i]))
            )
                return false;
            let permit = slot.permit;
            while (permit && permit !== hold.permit) permit = loanOf(permit)?.parent;
            return permit === hold.permit;
        };
        const slots = (b: IRBlock): SlotRef[] => {
            const of = (steps: Cleanup[] = []) => steps.flatMap((c) => ('slot' in c ? c.slot : []));
            return [
                ...b.instructions.flatMap((i) => [
                    ...('slot' in i ? [i.slot] : []),
                    ...(i.op === 'aslens' ? i.holds : []),
                    ...(i.op === 'record'
                        ? i.parts.flatMap((part) =>
                              part.kind === 'spread' && 'slot' in part.source
                                  ? part.source.slot
                                  : [],
                          )
                        : []),
                    ...(i.op === 'case' || i.op === 'case-focus'
                        ? i.cases.flatMap((arm) => [...of(arm.setup), ...of(arm.restored)])
                        : []),
                    ...nestedBlocks(i).flatMap(slots),
                ]),
                ...of(b.cleanup),
            ];
        };
        for (const i of block.instructions) {
            nestedBlocks(i).forEach(markUnreached);
            if (i.op !== 'aslens' || !i.holds.length) continue;
            const used = slots(i.cleanup);
            for (const hold of i.holds)
                if (!used.some((slot) => reaches(slot, hold))) hold.unreached = true;
        }
    };
    /** What `p` binds: a name of its own, or of the first pattern of its arm if it is in a later one. */
    const declaration = (p: Pat): BindingRecord =>
        declarations.get(id(p)) ?? fail('Missing pattern declaration', p);
    const instance = (node: object): Instance => {
        const i = instantiationsByNode.get(id(node));
        if (!i) return fail('Missing generic instantiation', node);
        const { node: _node, ...selected } = i;
        return selected;
    };
    /** Whether a constructor is a declared one; the others make structural unions. */
    const declared = (node: object): boolean => instantiationsByNode.has(id(node));
    /** Where an owned lens binding keeps its lens: a scope's loan, or a parameter or capture. */
    const holder = (b: BindingRecord): { loan: string } | { place: string } =>
        b.borrow ? { loan: b.borrow } : { place: b.place };
    /** Holders that have given their lens away on the path being lowered. */
    type Given = { from: { loan: string } | { place: string }; declared: number };
    let given = new Map<string, Given>();
    /** Every lens given away, in the order lowered, whatever path gave it. */
    const gives: Given[] = [];
    const holderKey = (h: { loan: string } | { place: string }): string =>
        'loan' in h ? key('holder-loan', h.loan) : key('holder-place', h.place);
    /** The cleanup that ends a lens its holder still has. */
    const endHolder = (h: { loan: string } | { place: string }): Cleanup =>
        'loan' in h
            ? { kind: 'release', loan: h.loan }
            : { kind: 'end', slot: { place: h.place, path: [] } };
    const give = (
        block: IRBlock,
        node: object,
        bindingId: string,
        result: SemanticFlow,
    ): IRValue => {
        const b = bindingsById.get(bindingId) ?? fail('Missing moved lens binding', node);
        const from = holder(b);
        const moved = { from, declared: e.bindings.indexOf(b) };
        given.set(holderKey(from), moved);
        gives.push(moved);
        return emit(block, node, { op: 'give', from }, result);
    };
    const typeById = (nodeId: string): SemanticFlow =>
        nodesById.get(nodeId)?.type ?? fail('Missing occurrence type', { nodeId } as object);
    const bindingById = (nodeId: string): BindingRecord => {
        const use = usesByNode.get(nodeId);
        return (
            (use && bindingsById.get(use.binding)) ??
            fail('Missing resolved binding', { nodeId } as object)
        );
    };
    const instanceById = (nodeId: string): Instance => {
        const found = instantiationsByNode.get(nodeId);
        if (!found) return fail('Missing generic instantiation', { nodeId } as object);
        const { node: _node, ...selected } = found;
        return selected;
    };
    const emitAt = (
        block: IRBlock,
        origin: string,
        operation: Operation,
        result: SemanticFlow,
    ): IRValue => {
        const out = { id: `${e.id}/v${next++}`, type: result };
        types.set(out.id, result);
        block.instructions.push({ ...operation, origin, out } as Producing);
        return out;
    };
    const emit = (
        block: IRBlock,
        node: object,
        operation: Operation,
        result = type(node),
    ): IRValue => emitAt(block, id(node), operation, result);
    const copies = new Set(e.copies);
    /** The read of a scalar, which copies it and leaves its place full. */
    const scalarRead = (
        b: IRBlock,
        nodeId: string,
        slot: SlotRef,
        result: SemanticFlow,
    ): IRValue => {
        const dup = findScheme(imports, nativeDefinition('dup'));
        const copy = dup && result.tag === 'plain' ? copyInstance(dup, result.value) : undefined;
        if (!copy) return fail('Missing scalar copy', { nodeId } as object);
        return emitAt(b, nodeId, { op: 'scalar-read', slot, copy }, result);
    };
    /** A name or field read for its value: a copy where the checker says so, or a move. */
    const readValue = (b: IRBlock, nodeId: string, slot: SlotRef, result: SemanticFlow): IRValue =>
        copies.has(nodeId)
            ? scalarRead(b, nodeId, slot, result)
            : emitAt(b, nodeId, { op: 'move', slot }, result);
    /** A selected member occurrence, which no source node names on its own. */
    const globalValue = (nodeId: string, b: IRBlock): IRValue => {
        const bound = bindingById(nodeId);
        if (!bound.definition) return readValue(b, nodeId, ref(bound), typeById(nodeId));
        const global = instanceById(nodeId),
            used = typeById(nodeId);
        // One that needs nothing, used where its type has needs, gets an adapter. So does
        // one used where it may throw more than it does.
        if (
            used.tag === 'plain' &&
            used.value.tag === 'fn' &&
            global.type.tag === 'fn' &&
            ((used.value.needs && !global.type.needs) ||
                rowKey(used.value.throws) !== rowKey(global.type.throws))
        ) {
            const value = emitAt(b, nodeId, { op: 'global', instance: global }, {
                ...used,
                value: global.type,
            } as SemanticFlow);
            return emitAt(b, nodeId, { op: 'widen', value: value.id }, typeById(nodeId));
        }
        return emitAt(b, nodeId, { op: 'global', instance: global }, typeById(nodeId));
    };
    const block = (node: object): IRBlock => ({
        origin: id(node),
        instructions: [],
        result: '',
        cleanup: [],
    });
    /**
     * Wrap a function value whose throws row exceeds its parameter's (recorded in defer mode).
     * The closure has the parameter's type, captures the original, and calls it with its own
     * parameters. Every case both rows name is thrown again through the typed channel; the
     * cases only the value names leave as an uncaught throw, which no `catch` names.
     */
    const coerceThrows = (
        origin: string,
        original: IRValue,
        expected: SemanticType,
        actual: SemanticType,
        b: IRBlock,
    ): IRValue => {
        if (expected.tag !== 'fn' || actual.tag !== 'fn')
            return fail('A throws coercion needs function types', { nodeId: origin });
        if (expected.result.tag !== 'plain' || actual.result.tag !== 'plain')
            return fail('A throws coercion needs a plain result', { nodeId: origin });
        if (expected.args.length !== actual.args.length)
            return fail('A throws coercion needs matching parameters', { nodeId: origin });
        const expectedRow = expected.throws;
        const actualRow = actual.throws;
        if (
            (expectedRow && (expectedRow.tag !== 'record' || expectedRow.rest)) ||
            !actualRow ||
            actualRow.tag !== 'record' ||
            actualRow.rest
        )
            return fail('A throws coercion needs closed rows', { nodeId: origin });
        const wanted = expectedRow?.tag === 'record' ? expectedRow.fields : [];
        const shared = wanted.filter((f) => actualRow.fields.some((g) => g.name === f.name));
        const extras = actualRow.fields.filter((f) => !shared.some((g) => g.name === f.name));
        if (!extras.length) return original;
        const actualUnion = semanticUnion(actualRow);
        const expectedUnion = semanticUnion(semanticRecord(wanted));
        const functionId = `${e.id}/throws-adapter${next++}`;
        const capturePlace = `${e.id}/throws-capture${next++}`;
        const parameters: IRFunction['parameters'] = [];
        const inner = block({ nodeId: origin });
        // The original is captured, and read here like any other captured binding.
        const callee = emitAt(
            inner,
            origin,
            { op: 'move', slot: { place: capturePlace, path: [] } },
            irPlain(actual),
        );
        const args = actual.args.map((argument) => {
            if (argument.tag === 'plain') {
                const place = `${e.id}/throws-argument${next++}`;
                parameters.push({
                    pattern: { kind: 'bind', type: argument.value, slot: { place, path: [] } },
                });
                return emitAt(
                    inner,
                    origin,
                    { op: 'move', slot: { place, path: [] } },
                    irPlain(argument.value),
                ).id;
            }
            const place = `${e.id}/throws-argument${next++}`;
            parameters.push({ pattern: { kind: 'drop', type: argument.read }, lensPlace: place });
            return emitAt(
                inner,
                origin,
                argument.lensMode === 'own'
                    ? { op: 'give', from: { place } }
                    : { op: 'acquire', slot: { place, path: [] } },
                argument,
            ).id;
        });
        const returned = emitAt(
            inner,
            origin,
            { op: 'call', callee: callee.id, args },
            irPlain(actual.result.value),
        );
        inner.result = returned.id;
        const handler = block({ nodeId: origin });
        const caught: IRValue = { id: `${e.id}/v${next++}`, type: irPlain(actualUnion) };
        types.set(caught.id, caught.type);
        const arms: { pattern: IRPattern; body: IRBlock }[] = shared.map((field) => {
            const payload = actualRow.fields.find((g) => g.name === field.name)!.type;
            if (payload.tag !== 'tuple')
                return fail('A throws case holds the tuple of its arguments', { nodeId: origin });
            const places = payload.items.map((type) => ({
                type,
                place: `${e.id}/throws-case${next++}`,
            }));
            const arm = block({ nodeId: origin });
            const items = places.map(
                (p) =>
                    emitAt(
                        arm,
                        origin,
                        { op: 'move', slot: { place: p.place, path: [] } },
                        irPlain(p.type),
                    ).id,
            );
            const made = emitAt(
                arm,
                origin,
                { op: 'variant', name: field.name, items },
                irPlain(expectedUnion),
            );
            const thrown = emitAt(
                arm,
                origin,
                { op: 'throw', value: made.id, unwind: [] },
                irPlain(expectedUnion),
            );
            arm.result = thrown.id;
            return {
                pattern: {
                    kind: 'variant',
                    type: actualUnion,
                    name: field.name,
                    items: places.map((p) => ({
                        kind: 'bind',
                        type: p.type,
                        slot: { place: p.place, path: [] },
                    })),
                },
                body: arm,
            };
        });
        const remainder = semanticUnion(semanticRecord(extras));
        const restPlace = `${e.id}/throws-rest${next++}`;
        const rest = block({ nodeId: origin });
        const moved = emitAt(
            rest,
            origin,
            { op: 'move', slot: { place: restPlace, path: [] } },
            irPlain(remainder),
        );
        const thrown = emitAt(
            rest,
            origin,
            { op: 'throw', value: moved.id, unwind: [], uncaught: true },
            irPlain(remainder),
        );
        rest.result = thrown.id;
        arms.push({
            pattern: {
                kind: 'others',
                type: actualUnion,
                excluded: shared.map((f) => f.name),
                inner: { kind: 'bind', type: remainder, slot: { place: restPlace, path: [] } },
            },
            body: rest,
        });
        const matched = emitAt(
            handler,
            origin,
            { op: 'case', value: caught.id, cases: arms },
            irPlain(actual.result.value),
        );
        handler.result = matched.id;
        const body = block({ nodeId: origin });
        const tried = emitAt(
            body,
            origin,
            { op: 'try', body: inner, caught, handler },
            irPlain(actual.result.value),
        );
        body.result = tried.id;
        body.cleanup.push(
            { kind: 'drop-place', slot: { place: capturePlace, path: [] } },
            ...parameters.flatMap((p) =>
                p.pattern.kind === 'bind'
                    ? [
                          {
                              kind: 'drop-place' as const,
                              slot: { place: p.pattern.slot.place, path: [] },
                          },
                      ]
                    : [],
            ),
        );
        functions.push({
            id: functionId,
            origin,
            type: expected,
            captures: [{ place: capturePlace, type: actual }],
            parameters,
            body,
        });
        return emitAt(
            b,
            origin,
            {
                op: 'closure',
                function: functionId,
                captures: [{ place: capturePlace, value: original.id }],
            },
            irPlain(expected),
        );
    };
    /** Inference has settled which kind of number each literal is. */
    const numberValue = (n: { value: number; int?: string }, t: SemanticType): EncodedLiteral =>
        n.int !== undefined && t.tag === 'con' && t.name === 'Int'
            ? encodeInt(BigInt(n.int))
            : n.int !== undefined && t.tag === 'con' && isWordType(t.name)
              ? { word: String(BigInt(n.int)), type: t.name }
              : encodeNumber(n.value);
    const pattern = (p: Pat): IRPattern => {
        if (p.type === 'lens') return pattern(p.inner);
        const t = plainType(p);
        switch (p.type) {
            case 'others': {
                const inner = pattern(p.inner);
                const kept = new Set(caseNames(inner.type));
                // The cases of a nominal type are those its constructors make.
                const all = t.tag === 'con' ? constructorsOfType(imports, t.name) : caseNames(t);
                return {
                    kind: 'others',
                    type: t,
                    excluded: all.filter((name) => !kept.has(name)),
                    inner,
                };
            }
            case 'id':
                return { kind: 'bind', type: t, slot: ref(declaration(p)) };
            case 'drop':
                return { kind: 'drop', type: t };
            case 'number':
                return { kind: 'literal', type: t, value: numberValue(p, t) };
            case 'bool':
                return { kind: 'literal', type: t, value: p.value };
            case 'char':
                return { kind: 'literal', type: t, value: { char: p.value } };
            case 'string':
                return { kind: 'literal', type: t, value: p.text };
            case 'tuple':
                return { kind: 'tuple', type: t, items: p.items.map(pattern) };
            case 'record': {
                const wrapper = declared(p) ? instance(p) : undefined;
                const fields: IRPattern = {
                    kind: 'record',
                    type: wrapper ? wrappedType(wrapper, p) : t,
                    fields: p.fields.map((f) => ({ name: f.name, pattern: pattern(f.pat) })),
                    ...(p.rest ? { rest: pattern(p.rest) } : {}),
                };
                // A record pattern that matches a nominal type over a record unwraps it too.
                return wrapper
                    ? {
                          kind: 'constructor',
                          type: t,
                          name: wrappedName(wrapper),
                          items: [fields],
                          instance: wrapper,
                      }
                    : fields;
            }
            case 'constructor':
                return declared(p)
                    ? {
                          kind: 'constructor',
                          type: t,
                          name: p.name,
                          items: p.args.map(pattern),
                          instance: instance(p),
                      }
                    : { kind: 'variant', type: t, name: p.name, items: p.args.map(pattern) };
        }
    };
    const armPattern = (p: ArmPat): IRArmPattern =>
        p.type === 'or'
            ? { kind: 'or', type: plainType(p), alternatives: p.alternatives.map(pattern) }
            : pattern(p);
    /** What the wrapper that \`i\` builds or matches holds. */
    const wrappedType = (i: Instance, node: object): SemanticType => {
        const argument = i.type.tag === 'fn' ? i.type.args[0] : undefined;
        return argument?.tag === 'plain' ? argument.value : fail('Expected a wrapper', node);
    };
    const wrappedName = (i: Instance): string =>
        i.definition.slice(i.definition.lastIndexOf('/') + 1);
    const slots = (p: IRPattern): SlotRef[] =>
        p.kind === 'bind'
            ? [p.slot]
            : p.kind === 'others'
              ? slots(p.inner)
              : p.kind === 'tuple' || p.kind === 'constructor' || p.kind === 'variant'
                ? p.items.flatMap(slots)
                : p.kind === 'record'
                  ? subpatterns(p).flatMap(slots)
                  : [];
    const drops = (p: IRArmPattern): Cleanup[] =>
        [
            ...new Set(
                armPatterns(p)
                    .flatMap(slots)
                    .map((s) => s.place),
            ),
        ].map((place) => ({
            kind: 'drop-place',
            slot: { place, path: [] },
        }));
    /** The native that `n` calls, if its arguments rule out an error: its type says so. */
    const narrowedNative = (
        n: (Linear | Lens) & { type: 'apply' },
        b: IRBlock,
    ): IRValue | undefined => {
        const callee = instantiationsByNode.get(id(n.fn));
        if (!callee || avoidableError(callee.definition) === undefined) return undefined;
        const { node: _node, type: whole, ...native } = callee;
        if (whole.tag !== 'fn') return undefined;
        const operands = whole.args.map((parameter, i): NativeOperand => ({
            ...(parameter.tag === 'plain' && parameter.value.tag === 'con'
                ? { type: parameter.value.name }
                : {}),
            ...literalOperand(n.args[i]!),
        }));
        const error = ruledOutError(callee.definition, operands);
        if (error === undefined) return undefined;
        const narrowed = withoutError(whole, error);
        return emit(
            b,
            n.fn,
            { op: 'global', instance: { ...native, type: narrowed } },
            irPlain(narrowed),
        );
    };
    const call = (n: (Linear | Lens) & { type: 'apply' }, b: IRBlock): IRValue => {
        // A dot call that selected a member is a direct call of it, with the receiver first.
        const selected = methodCallsByNode.get(id(n));
        // Lenses are set up first, wherever they are written. A lens on the receiver is the first.
        const borrowed =
            selected?.lens && n.fn.type === 'field'
                ? lens(receiverPlace(n) ?? fail('A borrowed receiver is not a place', n), b).id
                : undefined;
        const lenses = new Map<unknown, IRValue>();
        for (const a of n.args) {
            if (a.type !== 'lens') continue;
            lenses.set(a, lens(a.lens, b));
        }
        const callee = selected
            ? globalValue(selected.callee, b)
            : (narrowedNative(n, b) ?? linear(n.fn, b));
        const receiver =
            borrowed ?? (selected && n.fn.type === 'field' ? linear(n.fn.target, b).id : undefined);
        const args = n.args.map((a) => {
            if (a.type === 'lens') return lenses.get(a)!.id;
            let value = linear(a, b);
            const type = value.type.tag === 'plain' ? value.type.value : undefined;
            // Dependencies are supplied first: the coercion records the supplied value's type.
            if (e.supplies?.includes(id(a)) && type?.tag === 'fn' && type.needs) {
                const { needs: _, ...supplied } = type;
                value = emit(b, a, { op: 'supply', value: value.id }, {
                    ...value.type,
                    value: supplied,
                } as SemanticFlow);
            }
            const coercion = coercions.get(id(a));
            if (coercion)
                return coerceThrows(id(a), value, coercion.expected, coercion.actual, b).id;
            return value.id;
        });
        if (receiver !== undefined) args.unshift(receiver);
        // The read of a constant names its definition, which is the callee's. A callee that
        // deferred checking replaced with a trap names nothing, and is never called.
        const read = (n as { constant?: string }).constant === undefined ? undefined : id(n.fn);
        const named = read === undefined ? undefined : usesByNode.get(read);
        const constant = named && bindingsById.get(named.binding)?.definition;
        return emit(b, n, {
            op: 'call',
            callee: callee.id,
            args,
            ...(constant === undefined ? {} : { constant }),
            // A shared scalar that is read belongs to whoever reads it, so its copy is not shared.
            ...((n as { share?: boolean }).share && !copies.has(id(n))
                ? { share: true as const }
                : {}),
        });
    };
    /** What a `taken` copy names. */
    const movedName = ({ args: [place] }: Linear & { type: 'apply' }): Linear =>
        place?.type === 'lens' && place.lens.type === 'id'
            ? place.lens
            : fail('Only a name can be moved', place!);
    const letBody = (
        n: (Linear | Lens) & { type: 'let' },
        b: IRBlock,
        lensBody: boolean,
    ): IRValue => {
        // A dot call that borrowed its receiver skipped the shared receiver copy.
        if (n.receiverCopy && n.body.type === 'apply') {
            const selected = methodCallsByNode.get(id(n.body));
            if (selected?.lens) return lensBody ? lens(n.body as Lens, b) : linear(n.body, b);
        }
        const nested = block(n);
        if (n.value.type === 'lens') {
            const loan = borrowsByNode.get(id(n));
            if (!loan) {
                // Another name for a shared value: it borrows nothing, so nothing has to end.
                if (!e.shared?.includes(binding(n.value.lens).place))
                    return fail('Missing lexical borrow', n);
                nested.result = (
                    lensBody ? lens(n.body as Lens, nested) : linear(n.body as Linear, nested)
                ).id;
                return emit(b, n, { op: 'scope', body: nested });
            }
            const view = lens(n.value.lens, b);
            open(loan);
            nested.instructions.push({ op: 'borrow', origin: id(n), loan: loan.id, lens: view.id });
            nested.result = (
                lensBody ? lens(n.body as Lens, nested) : linear(n.body as Linear, nested)
            ).id;
            // A lens given away in the scope is no longer this scope's to end.
            if (!given.delete(holderKey({ loan: loan.id })))
                nested.cleanup.push({ kind: 'release', loan: loan.id });
            return emit(b, n, { op: 'scope', body: nested });
        } else {
            const value = linear(n.value, b);
            let p: IRPattern;
            if (n.pat.type === 'drop' && n.value.type === 'fn' && n.value.name) {
                const functionName = n.value.name;
                const bound =
                    e.bindings.find(
                        (v) =>
                            v.name === functionName &&
                            v.kind === 'local' &&
                            e.scopes.some((s) => s.node === id(n) && s.bindings.includes(v.id)),
                    ) ?? fail('Missing local named function binding', n);
                p = { kind: 'bind', slot: ref(bound), type: bound.initialType };
            } else p = pattern(n.pat);
            nested.instructions.push({ op: 'bind', origin: id(n), value: value.id, pattern: p });
            nested.cleanup.push(...drops(p));
        }
        nested.result = (
            lensBody ? lens(n.body as Lens, nested) : linear(n.body as Linear, nested)
        ).id;
        return emit(b, n, { op: 'scope', body: nested });
    };
    /** The specialization of a constructor or native named by `definition`. */
    const specialize = (definition: string, args: SemanticType[]): Instance => {
        if (!findScheme(imports, definition)) fail(`Missing definition ${definition}`, e.source);
        return (
            specializeScheme(imports, definition, args) ??
            fail(`Wrong specialization arity for ${definition}`, e.source)
        );
    };
    const constructorInstance = (typeName: string, tag: string, args: SemanticType[]): Instance =>
        specialize(constructorDefinition(typeName, tag), args);
    const constructorArgumentTypes = (instance: Instance): SemanticType[] => {
        if (instance.type.tag !== 'fn') return fail('A constructor is not a function', e.source);
        return instance.type.args.map((argument) =>
            argument.tag === 'plain'
                ? argument.value
                : fail('A constructor argument is not plain', e.source),
        );
    };
    /**
     * A checked field default, built as an ordinary value: no backend sees a default-specific
     * operation. `expected` is the declared type of the field it fills.
     */
    const defaultValue = (
        value: LiteralValue,
        expected: SemanticType,
        b: IRBlock,
        origin: string,
    ): ValueId => {
        const out = irPlain(expected);
        const emitDefault = (operation: Operation, result = out) =>
            emitAt(b, origin, operation, result);
        switch (value.kind) {
            case 'bool':
                return emitDefault({ op: 'constant', value: value.value }).id;
            case 'char':
                return emitDefault({ op: 'constant', value: { char: value.value } }).id;
            case 'string':
                return emitDefault({ op: 'string', head: value.value, parts: [] }).id;
            case 'float':
                return emitDefault({ op: 'constant', value: encodeNumber(value.value) }).id;
            case 'int':
                return emitDefault({
                    op: 'constant',
                    value: numberValue({ value: Number(value.text), int: value.text }, expected),
                }).id;
            case 'tuple': {
                if (expected.tag !== 'tuple')
                    return fail('A tuple default does not match its field type', e.source);
                const items = value.items.map((item, i) =>
                    defaultValue(item, expected.items[i]!, b, origin),
                );
                return emitDefault({ op: 'tuple', items }).id;
            }
            case 'record': {
                if (expected.tag !== 'record')
                    return fail('A record default does not match its field type', e.source);
                const written = new Map(value.fields.map((f) => [f.name, f.value]));
                const items = expected.fields.map((field) => {
                    const item = written.get(field.name);
                    if (!item) return fail(`A record default lacks field ${field.name}`, e.source);
                    return defaultValue(item, field.type, b, origin);
                });
                return emitDefault({ op: 'tuple', items }).id;
            }
            case 'option': {
                if (expected.tag !== 'con' || expected.name !== 'Option')
                    return fail('An option default does not match its field type', e.source);
                const element = expected.args[0]!;
                const tag = value.value === null ? 'None' : 'Some';
                const instance = constructorInstance('Option', tag, [element]);
                const items =
                    value.value === null ? [] : [defaultValue(value.value, element, b, origin)];
                return emitDefault({ op: 'construct', name: tag, items, instance }).id;
            }
            case 'list': {
                if (expected.tag !== 'con' || expected.name !== 'List')
                    return fail('A list default does not match its field type', e.source);
                const element = expected.args[0]!;
                let list = emitDefault({
                    op: 'construct',
                    name: 'nil',
                    items: [],
                    instance: constructorInstance('List', 'nil', [element]),
                }).id;
                for (let i = value.items.length - 1; i >= 0; i--) {
                    const head = defaultValue(value.items[i]!, element, b, origin);
                    list = emitDefault({
                        op: 'construct',
                        name: 'cons',
                        items: [head, list],
                        instance: constructorInstance('List', 'cons', [element]),
                    }).id;
                }
                return list;
            }
            case 'vector': {
                if (expected.tag !== 'con' || expected.name !== 'Vector')
                    return fail('A vector default does not match its field type', e.source);
                const element = expected.args[0]!;
                const call = (native: '[::]' | '[:push:]', args: ValueId[]): ValueId => {
                    const instance = specialize(nativeDefinition(native), [element]);
                    const callee = emitAt(
                        b,
                        origin,
                        { op: 'global', instance },
                        irPlain(instance.type),
                    );
                    return emitAt(b, origin, { op: 'call', callee: callee.id, args }, out).id;
                };
                let vector = call('[::]', []);
                for (const item of value.items)
                    vector = call('[:push:]', [vector, defaultValue(item, element, b, origin)]);
                return vector;
            }
            case 'constructor': {
                if (expected.tag !== 'con')
                    return fail('A constructor default does not match its field type', e.source);
                const instance = constructorInstance(value.type, value.tag, expected.args);
                const argumentTypes = constructorArgumentTypes(instance);
                const items = value.args.map((item, i) =>
                    defaultValue(item, argumentTypes[i]!, b, origin),
                );
                return emitDefault({ op: 'construct', name: value.tag, items, instance }).id;
            }
            case 'tag': {
                if (expected.tag !== 'union' || expected.row.tag !== 'record')
                    return fail('A tag default does not match its field type', e.source);
                const payload = expected.row.fields.find((f) => f.name === value.name)?.type;
                if (payload?.tag !== 'tuple')
                    return fail(`The union has no case ${value.name}`, e.source);
                const items = value.args.map((item, i) =>
                    defaultValue(item, payload.items[i]!, b, origin),
                );
                return emitDefault({ op: 'variant', name: value.name, items }).id;
            }
        }
    };
    /** How the program uses the one constructor of the wrapper `t`. */
    const wrapperInstance = (t: SemanticType & { tag: 'con' }): Instance => {
        const definition = constructorDefinition(t.name, t.name);
        const scheme = findScheme(imports, definition) ?? fail('Missing wrapper', e.source);
        const made = scheme.type as SemanticType & { tag: 'fn' };
        const result = (made.result as { value: SemanticType & { tag: 'con' } }).value;
        const filled = new Map(
            result.args.flatMap((a, i) =>
                a.tag === 'variable' ? [[a.id, t.args[i]!] as const] : [],
            ),
        );
        return {
            definition,
            arguments: scheme.quantified.map((parameter) => ({
                parameter,
                type: filled.get(parameter)!,
            })),
            type: mapSemantic(made, (id) => filled.get(id)),
        };
    };
    /**
     * An assignment over a value partly moved out of a wrapper: the new value first, then
     * what is left is dropped where it is, and the value goes into the empty place.
     */
    const overwrite = (n: Linear & { type: 'assign' }, b: IRBlock): IRValue => {
        const value = linear(n.value, b),
            place = ref(binding(n.lens)),
            nothing = irPlain(irUnit());
        const dropping = block(n);
        dropping.result = emit(dropping, n, { op: 'constant', value: null }, nothing).id;
        dropping.cleanup.push({ kind: 'drop-place', slot: place });
        const done = emit(b, n, { op: 'scope', body: dropping }, nothing);
        b.instructions.push({
            op: 'bind',
            origin: id(n),
            value: done.id,
            pattern: { kind: 'drop', type: irUnit() },
        });
        const lens = type(n.lens);
        if (lens.tag !== 'flow') return fail('Assignment target is not a lens', n);
        const target = emit(
            b,
            n.lens,
            { op: 'acquire', slot: ref(binding(n.lens)) },
            {
                ...lens,
                read: irUnit(),
            },
        );
        return emit(b, n, { op: 'swap', lens: target.id, value: value.id }, nothing);
    };
    /** The recovery trap that stands for `n`, which was never checked. */
    const trapOf = (n: object) => trapsByNode.get(id(n));
    type For = Linear & { type: 'for' };
    type Focus = SemanticFlow & { tag: 'flow' };
    type Plain = SemanticFlow & { tag: 'plain' };
    /** The type of a lens on a `type`, which may be replaced whole as one of type `as` may. */
    const lensOf = (type: SemanticType, as?: Focus): Focus => ({
        tag: 'flow',
        read: type,
        write: type,
        ...(as?.replaceable === false ? { replaceable: false } : {}),
        ...(as?.replaceability ? { replaceability: as.replaceability } : {}),
    });
    const bind = (into: IRBlock, node: object, value: IRValue, p: IRPattern): void => {
        into.instructions.push({ op: 'bind', origin: id(node), value: value.id, pattern: p });
    };
    const newPlace = (what: string): SlotRef => ({ place: `${e.id}/${what}${next++}`, path: [] });
    const unitValue = (into: IRBlock, node: object): IRValue =>
        emit(into, node, { op: 'constant', value: null }, irPlain(irUnit()));
    /** One pass of a loop, whose value is dropped. */
    const pass = (n: For, into: IRBlock): void => {
        const value = linear(n.body, into);
        bind(into, n, value, { kind: 'drop', type: plainType(n.body) });
    };
    /**
     * `value` as owned storage. A shared read is a copy the backend may alias; a `mut` match arm
     * and a thrown error own what they bind, so a shared scrutinee is duplicated here. The copy
     * reads through a temporary place, the same way an explicit `dup(~place)` does.
     */
    const ownedValue = (value: IRValue, n: object, into: IRBlock): IRValue => {
        if (value.type.tag !== 'plain' || value.type.mode !== 'shared') return value;
        const type = value.type.value,
            slot = newPlace('shared-copy');
        into.instructions.push({
            op: 'bind',
            origin: id(n),
            value: value.id,
            pattern: { kind: 'bind', slot, type },
        });
        const view = emitAt(into, id(n), { op: 'acquire', slot }, lensOf(type));
        const copy = specialize(nativeDefinition('dup'), [type]);
        const callee = emitAt(into, id(n), { op: 'global', instance: copy }, irPlain(copy.type));
        const copied = emitAt(
            into,
            id(n),
            { op: 'call', callee: callee.id, args: [view.id] },
            irPlain(type),
        );
        const original = emitAt(into, id(n), { op: 'move', slot }, irPlain(type));
        into.instructions.push({
            op: 'bind',
            origin: id(n),
            value: original.id,
            pattern: { kind: 'drop', type },
        });
        return copied;
    };
    /** The shared value of type `type` that `place` is a lens on, which stays where it is. */
    const shareOf = (n: object, place: IRValue, type: SemanticType, into: IRBlock): IRValue => {
        const copy = specialize(nativeDefinition('dup'), [type]);
        const callee = emit(into, n, { op: 'global', instance: copy }, irPlain(copy.type));
        return emit(
            into,
            n,
            { op: 'call', callee: callee.id, args: [place.id], share: true },
            { tag: 'plain', value: type, mode: 'shared' },
        );
    };
    const loanAt = (node: object) => borrowsByNode.get(id(node)) ?? fail('Missing loop loan', node);
    /** The places made here for shared values that some lens is of: see `IRUnit.shared`. */
    const madeShared: string[] = [];
    const forLoop = (n: For, b: IRBlock): IRValue => {
        const loop = loopsByNode.get(id(n)) ?? fail('Missing loop metadata', n);
        const given = builtIns?.get(loop.node);
        const builtIn = loop.builtIn ?? given?.name;
        return builtIn ? builtInLoop(n, loop, builtIn, b, given) : walkerLoop(n, loop, b);
    };
    /**
     * A loop over a user type calls its walker (docs/done/for-loops-plan.md, What a loop means).
     * The body becomes `visit`, a function that reaches the places it uses outside through the
     * two lenses the walker hands on, and has its own copy of each shared value.
     */
    const walkerLoop = (n: For, loop: Loop, b: IRBlock): IRValue => {
        const { recursive: _, ...walker } = loop.evidence ?? fail('Missing walker', n);
        const contract = walker.type;
        if (contract.tag !== 'fn') return fail('A walker is not a function', n);
        const [, env, view, last] = contract.args;
        if (env?.tag !== 'flow' || view?.tag !== 'flow' || last?.tag !== 'plain')
            return fail('A walker has the wrong parameters', n);
        const visit = last.value;
        if (visit.tag !== 'fn') return fail('A walker is not given a function', n);

        const outside = block(n);
        const source =
            n.source.type === 'lens' ? lens(n.source.lens, outside) : linear(n.source, outside);
        const reach = (p: Loop['env'][number]) =>
            at({
                place: p.place,
                path: typedPath(p.path, p.records),
                permit: p.permit,
            });
        const acquire = (
            p: Loop['env'][number],
            /** What the callee wants to know of whether the lens may replace the place whole. */
            as?: Focus,
        ): IRValue => emit(outside, n, { op: 'acquire', slot: reach(p) }, lensOf(p.type, as));
        /** One lens on all of `places`, at the types the walker carries. */
        const carry = (places: Loop['env'], as: Focus): IRValue =>
            places.length === 1
                ? acquire(places[0]!, as.lensMode === 'read' ? undefined : as)
                : emit(
                      outside,
                      n,
                      { op: 'lens-tuple', items: places.map((p) => acquire(p).id) },
                      lensOf(as.read),
                  );
        const carried = [carry(loop.env, env), carry(loop.view, view)];
        const captures = loop.captured.map((p) => {
            const value = shareOf(n, acquire(p), p.type, outside);
            const held = newPlace('loop-copy');
            bind(outside, n, value, { kind: 'bind', type: p.type, slot: held });
            outside.cleanup.push({ kind: 'drop-place', slot: held });
            const moved = emit(outside, n, { op: 'move', slot: held }, irPlain(p.type));
            return { from: p, value: moved.id, place: newPlace('loop-capture').place };
        });

        const surrounding = { within, given, gives: gives.length };
        const body = block(n.body);
        const envPlace = newPlace('loop-env'),
            viewPlace = newPlace('loop-view');
        const inside = (places: Loop['env'], whole: SlotRef) =>
            places.map((from, i) => ({
                from: { place: from.place, path: typedPath(from.path, from.records) },
                to: { place: whole.place, path: places.length === 1 ? [] : [i] },
            }));
        const own: { from: SlotRef; to: SlotRef }[] = [];
        for (const { from, place } of captures) {
            const to = newPlace('loop-shared');
            const value = emit(
                body,
                n,
                { op: 'move', slot: { place, path: [] } },
                irPlain(from.type),
            );
            bind(body, n, value, { kind: 'bind', type: from.type, slot: to });
            if (e.shared?.includes(from.place)) madeShared.push(to.place);
            own.push({
                from: { place: from.place, path: typedPath(from.path, from.records) },
                to,
            });
        }
        for (const from of loop.local) {
            // Empty as a pass starts, as it is outside.
            const to = newPlace('loop-local');
            bind(body, n, unitValue(body, n), { kind: 'bind', type: irUnit(), slot: to });
            const nothing = emit(body, n, { op: 'move', slot: to }, irPlain(irUnit()));
            bind(body, n, nothing, { kind: 'drop', type: irUnit() });
            own.push({
                from: { place: from.place, path: typedPath(from.path, from.records) },
                to,
            });
        }
        within = {
            places: [...inside(loop.env, envPlace), ...inside(loop.view, viewPlace), ...own],
            loans: new Set(),
        };
        given = new Map();
        const key = n.key ? pattern(n.key) : undefined;
        const element = pattern(n.pat);
        pass(n, body);
        body.result = unitValue(body, n).id;
        within = surrounding.within;
        given = surrounding.given;
        gives.length = surrounding.gives;

        const lensParameters: { place: string; pattern: IRPattern; as: SemanticFlow }[] = [
            { place: envPlace.place, pattern: { kind: 'drop', type: env.read }, as: env },
            { place: viewPlace.place, pattern: { kind: 'drop', type: view.read }, as: view },
        ];
        if (n.pat.type === 'lens') {
            const loan = loanAt(n);
            walkedLoans.add(loan.id).add(loanAt(n.source).id);
            const as = visit.args[key ? 1 : 0]!;
            lensParameters.unshift({ place: loan.place, pattern: element, as });
        } else body.cleanup.push(...drops(element));
        if (key) body.cleanup.push(...drops(key));
        for (const { place, as } of [...lensParameters].reverse())
            if (as.tag === 'flow')
                body.cleanup.push({ kind: 'restored', slot: { place, path: [] }, type: as.write });
        body.cleanup.push(
            ...[...own.map(({ to }) => to.place), ...captures.map((c) => c.place)].map(
                (place): Cleanup => ({ kind: 'drop-place', slot: { place, path: [] } }),
            ),
        );
        const functionId = `${id(n)}/function`;
        functions.push({
            id: functionId,
            origin: id(n),
            type: visit,
            captures: captures.map(({ place, from }) => ({ place, type: from.type })),
            parameters: [
                ...(key ? [{ pattern: key }] : []),
                ...(n.pat.type === 'lens' ? [] : [{ pattern: element }]),
                ...lensParameters.map((p) => ({ pattern: p.pattern, lensPlace: p.place })),
            ],
            loop: true,
            body,
        });
        const callee = emit(outside, n, { op: 'global', instance: walker }, irPlain(contract));
        const made = emit(
            outside,
            n,
            {
                op: 'closure',
                function: functionId,
                captures: captures.map(({ place, value }) => ({ place, value })),
            },
            irPlain(visit),
        );
        outside.result = emit(
            outside,
            n,
            { op: 'call', callee: callee.id, args: [source, ...carried, made].map((v) => v.id) },
            irPlain(irUnit()),
        ).id;
        return emit(b, n, { op: 'scope', body: outside });
    };
    /**
     * A loop over a built-in source: what it needs is set up once, and then each pass of a `loop`
     * runs the body in place, on the next element.
     */
    const builtInLoop = (
        n: For,
        loop: Loop,
        builtIn: string,
        b: IRBlock,
        /** The type of the source, where the definition only has a variable for it. */
        givenType?: SemanticType & { tag: 'con' },
    ): IRValue => {
        const { element, mode } = loop;
        const int = irCon('Int');
        const bool = irCon('Bool');
        const setup = block(n);
        const body = block(n.body);
        /** What a `for ~x` or `for mut ~x` loop goes over: the source, on loan until it is done. */
        const lent = n.source.type === 'lens' ? n.source.lens : undefined;
        const native = (
            into: IRBlock,
            name: string,
            args: IRValue[],
            result: SemanticFlow,
            of = element,
        ) =>
            emit(
                into,
                n,
                {
                    op: 'native',
                    instance: specialize(nativeDefinition(name), [of]),
                    args: args.map((a) => a.id),
                },
                result,
            );
        const borrow = (into: IRBlock, loan: Loan, value: IRValue) => {
            open(loan);
            into.instructions.push({ op: 'borrow', origin: id(n), loan: loan.id, lens: value.id });
        };
        const answer = (into: IRBlock, value: boolean) => {
            into.result = emit(into, n, { op: 'constant', value }, irPlain(bool)).id;
        };
        /** Give `slot` a value, where it holds one of type `held`, or nothing. */
        const put = (into: IRBlock, slot: SlotRef, value: IRValue, held: SemanticType) => {
            const place = emit(
                into,
                n,
                { op: 'acquire', slot },
                { tag: 'flow', read: held, write: (value.type as Plain).value },
            );
            const previous = emit(
                into,
                n,
                { op: 'swap', lens: place.id, value: value.id },
                irPlain(held),
            );
            bind(into, n, previous, { kind: 'drop', type: held });
        };
        /** Run the body with `value` as what the header binds. */
        const passOn = (into: IRBlock, value: IRValue): void => {
            const bound = pattern(n.pat);
            bind(into, n, value, bound);
            pass(n, into);
            into.cleanup.push(...drops(bound));
        };
        /** Bind the key of a `for k, x`, ahead of the element, to what `value` gives. */
        const keyOn = (into: IRBlock, value: () => IRValue): void => {
            if (!n.key) return;
            const bound = pattern(n.key);
            bind(into, n, value(), bound);
            into.cleanup.push(...drops(bound));
        };
        /** Run the body with the lens `value` as what the header binds. */
        const lendOn = (into: IRBlock, value: IRValue): void => {
            const view = loanAt(n);
            borrow(into, view, value);
            pass(n, into);
            into.cleanup.push({ kind: 'release', loan: view.id });
        };
        // A vector is counted through, and a list only where its header binds the index.
        const counter = newPlace('loop-counter');
        const literal = (into: IRBlock, value: bigint): IRValue =>
            emit(into, n, { op: 'constant', value: encodeInt(value) }, irPlain(int));
        const copy = specialize(nativeDefinition('dup'), [int]);
        const read = (into: IRBlock, slot: SlotRef): IRValue =>
            emit(into, n, { op: 'scalar-read', slot, copy }, irPlain(int));
        const startCounting = () =>
            bind(setup, n, literal(setup, 0n), { kind: 'bind', slot: counter, type: int });
        const count = (into: IRBlock) =>
            put(
                into,
                counter,
                native(into, '+', [read(into, counter), literal(into, 1n)], irPlain(int), int),
                int,
            );
        /** The type of the source, which has more to it than the element where it is a table. */
        const tableType = (): SemanticType & { tag: 'con' } => {
            if (givenType) return givenType;
            const flow = source.type;
            const found = flow.tag === 'flow' ? flow.read : flow.value;
            return found.tag === 'con' && found.name === builtIn
                ? found
                : fail(`Not a ${builtIn}`, n);
        };
        const table = builtIn === 'Map' || builtIn === 'Set';
        /** Set up what the loop goes over, giving how a pass gets at it, whole. */
        const hold = (value: IRValue): { slot: SlotRef; lens: (into: IRBlock) => IRValue } => {
            if (!lent) {
                const slot = newPlace('loop-source');
                bind(setup, n, value, { kind: 'bind', type, slot });
                setup.cleanup.push({ kind: 'drop-place', slot });
                return {
                    slot,
                    lens: (into) => emit(into, n, { op: 'acquire', slot }, lensOf(type)),
                };
            }
            const owner = loanAt(n.source);
            borrow(setup, owner, value);
            setup.cleanup.push({ kind: 'release', loan: owner.id });
            const slot = { place: owner.place, path: [], permit: owner.id };
            const as = value.type as Focus;
            return {
                slot,
                lens: (into) => emit(into, n, { op: 'acquire', slot }, lensOf(type, as)),
            };
        };
        const source =
            n.source.type === 'lens' ? lens(n.source.lens, setup) : linear(n.source, setup);
        const slots = table ? tableType() : undefined;
        const type = slots ?? irCon(builtIn, ...(builtIn === 'Range' ? [] : [element]));
        const run = (into: IRBlock, each?: LoopEach): IRValue => {
            const op = { op: 'loop' as const, body: into, ...(each ? { each } : {}) };
            setup.result = emit(setup, n, op, irPlain(irUnit())).id;
            return emit(b, n, { op: 'scope', body: setup });
        };

        if (slots) {
            // The slots are walked in place, and a move loop takes what is in each.
            const map = builtIn === 'Map';
            const keyType = slots.args[0]!;
            const held = hold(source);
            const take = mode === 'owned';
            if (mode === 'shared') madeShared.push(held.slot.place);
            const part = (of: SemanticType): IRValue => {
                const given = take ? irPlain(of) : lensOf(of);
                const item: IRValue = { id: `${e.id}/v${next++}`, type: given };
                types.set(item.id, given);
                return item;
            };
            // A lens loop asks for what its header binds. A move takes all that a slot holds.
            const key = !map || take || n.key ? part(keyType) : undefined;
            const value = map ? part(element) : undefined;
            const whole = held.lens(setup);
            if (map && key) {
                keyOn(body, () => (take ? key : shareOf(n, key, keyType, body)));
                if (!n.key) bind(body, n, key, { kind: 'drop', type: keyType });
            }
            // The elements of a set are its keys.
            const item = value ?? key!;
            if (take) passOn(body, item);
            else if (lent) lendOn(body, item);
            else passOn(body, shareOf(n, item, element, body));
            answer(body, true);
            return run(body, {
                kind: 'table',
                table: whole.id,
                ...(key ? { key } : {}),
                ...(value ? { value } : {}),
                take,
            });
        }

        if (builtIn === 'List') {
            const list = hold(source);
            if (n.key) {
                startCounting();
                setup.cleanup.push({ kind: 'drop-place', slot: counter });
            }
            if (mode !== 'owned') {
                if (mode === 'shared') madeShared.push(list.slot.place);
                const lensed = lensOf(element);
                const item: IRValue = { id: `${e.id}/v${next++}`, type: lensed };
                types.set(item.id, lensed);
                const whole = list.lens(setup);
                keyOn(body, () => read(body, counter));
                if (lent) lendOn(body, item);
                else passOn(body, shareOf(n, item, element, body));
                if (n.key) count(body);
                answer(body, true);
                return run(body, { kind: 'list', list: whole.id, element: item });
            }
            // Each pass takes the list apart, and puts the rest of it back before the body.
            const test = block(n);
            const stop = block(n);
            const rest = newPlace('loop-rest');
            const constructor = (name: string): Instance =>
                constructorInstance('List', name, [element]);
            const taken = emit(test, n, { op: 'move', slot: list.slot }, irPlain(type));
            const first = pattern(n.pat);
            const after = emit(body, n, { op: 'move', slot: rest }, irPlain(type));
            put(body, list.slot, after, irUnit());
            keyOn(body, () => read(body, counter));
            pass(n, body);
            body.cleanup.push(...drops(first), { kind: 'drop-place', slot: rest });
            if (n.key) count(body);
            answer(body, true);
            const nothing = emit(
                stop,
                n,
                { op: 'construct', name: 'nil', items: [], instance: constructor('nil') },
                irPlain(type),
            );
            put(stop, list.slot, nothing, irUnit());
            answer(stop, false);
            const last: IRPattern = {
                kind: 'constructor',
                type,
                name: 'nil',
                items: [],
                instance: constructor('nil'),
            };
            const more: IRPattern = {
                kind: 'constructor',
                type,
                name: 'cons',
                items: [first, { kind: 'bind', type, slot: rest }],
                instance: constructor('cons'),
            };
            const cases = [
                { pattern: last, body: stop },
                { pattern: more, body },
            ];
            const found = { op: 'case' as const, value: taken.id, cases };
            test.result = emit(test, n, found, irPlain(bool)).id;
            return run(test);
        }

        // The others count from one bound to another.
        const limit = newPlace('loop-limit');
        if (builtIn === 'Range') {
            const [bounds] =
                nominalCase(imports, type as SemanticType & { tag: 'con' }, builtIn) ??
                fail('Not a range', n);
            bind(setup, n, source, {
                kind: 'constructor',
                type,
                name: builtIn,
                instance: constructorInstance(builtIn, builtIn, []),
                items: [
                    {
                        kind: 'record',
                        type: bounds!,
                        fields: [
                            { name: 'end', pattern: { kind: 'bind', type: int, slot: limit } },
                            { name: 'start', pattern: { kind: 'bind', type: int, slot: counter } },
                        ],
                    },
                ],
            });
            passOn(body, read(body, counter));
        } else {
            // Taking an element off the end moves no other, so a loop that takes them turns the
            // vector round first.
            const vector = hold(
                mode === 'owned' ? native(setup, '[:reverse:]', [source], irPlain(type)) : source,
            );
            // Nothing writes a shared vector, so the lenses of it that a pass takes only read.
            if (mode === 'shared') madeShared.push(vector.slot.place);
            startCounting();
            const size = specialize(nativeDefinition('size'), [element]);
            const callee = emit(setup, n, { op: 'global', instance: size }, irPlain(size.type));
            const length = emit(
                setup,
                n,
                { op: 'call', callee: callee.id, args: [vector.lens(setup).id] },
                irPlain(int),
            );
            bind(setup, n, length, { kind: 'bind', slot: limit, type: int });
            const replaceable = (value: IRValue) => {
                const { replaceable, replaceability } = value.type as Focus;
                return (
                    replaceability ?? irCon(replaceable === false ? FIXED_NAME : REPLACEABLE_NAME)
                );
            };
            // The counter is the index, also of an element taken from the reversed vector.
            keyOn(body, () => read(body, counter));
            if (mode === 'owned') {
                const whole = vector.lens(body);
                const pop = specialize(nativeDefinition('[:pop:]'), [element, replaceable(whole)]);
                passOn(
                    body,
                    emit(
                        body,
                        n,
                        { op: 'native', instance: pop, args: [whole.id] },
                        irPlain(element),
                    ),
                );
            } else {
                const at = read(body, counter);
                const whole = vector.lens(body);
                const index = specialize(nativeDefinition('[]'), [element, replaceable(whole)]);
                if (index.type.tag !== 'fn') return fail('Indexing is not callable', n);
                // The test has found the index in bounds, so this throws nothing that a `catch` sees.
                const item = emit(
                    body,
                    n,
                    {
                        op: 'native',
                        instance: index,
                        args: [at.id, whole.id],
                        uncaught: true,
                        throwsNothing: true,
                    },
                    index.type.result,
                );
                if (lent) lendOn(body, item);
                else passOn(body, shareOf(n, item, element, body));
            }
        }
        count(body);
        const test = block(n);
        const stop = block(n);
        answer(body, true);
        answer(stop, false);
        const more = native(
            test,
            '<',
            [read(test, counter), read(test, limit)],
            irPlain(bool),
            int,
        );
        test.result = emit(
            test,
            n,
            {
                op: 'case',
                value: more.id,
                cases: [
                    { pattern: { kind: 'literal', type: bool, value: true }, body },
                    { pattern: { kind: 'literal', type: bool, value: false }, body: stop },
                ],
            },
            irPlain(bool),
        ).id;
        setup.cleanup.unshift(
            { kind: 'drop-place', slot: limit },
            { kind: 'drop-place', slot: counter },
        );
        return run(test);
    };
    const linear = (n: Linear, b: IRBlock): IRValue => {
        const trap = trapOf(n);
        if (trap)
            return emit(b, n, {
                op: 'trap',
                diagnostic: trapDiagnostic(
                    trap.diagnostic,
                    trap.trapPath ?? e.sourceId ?? '<source>.lm',
                ),
            });
        switch (n.type) {
            case 'number':
                return emit(b, n, { op: 'constant', value: numberValue(n, plainType(n)) });
            case 'bool':
                return emit(b, n, { op: 'constant', value: n.value });
            case 'char':
                return emit(b, n, { op: 'constant', value: { char: n.value } });
            case 'id':
            case 'op':
                return globalValue(id(n), b);
            case 'string':
                return emit(b, n, {
                    op: 'string',
                    head: n.head,
                    parts: n.interp.map((p) => ({ value: linear(p.value, b).id, tail: p.tail })),
                });
            case 'field':
                return readValue(b, id(n), ref(binding(n)), type(n));
            case 'tuple': {
                if (n.items.length === 1) return linear(n.items[0], b);
                return emit(
                    b,
                    n,
                    n.items.length
                        ? { op: 'tuple', items: n.items.map((v) => linear(v, b).id) }
                        : { op: 'constant', value: null },
                );
            }
            case 'record': {
                const wrapper = declared(n) ? instance(n) : undefined;
                // Evaluate in source order, then lay the values out in name order.
                const values = new Map(n.fields.map((f) => [f.name, linear(f.value, b).id]));
                // A nominal record fills what it omits from its type's checked defaults.
                const filled = recordDefaultsByNode.get(id(n));
                if (filled)
                    for (const field of filled.fields)
                        values.set(field.name, defaultValue(field.value, field.type, b, id(n)));
                const occurrence = type(n);
                const made = emit(
                    b,
                    n,
                    {
                        op: 'tuple',
                        items: [...values.keys()].sort().map((name) => values.get(name)!),
                    },
                    // The wrapped payload keeps the record's ownership: a shared record is shared.
                    wrapper && occurrence.tag === 'plain'
                        ? { ...occurrence, value: wrappedType(wrapper, n) }
                        : occurrence,
                );
                // A record written where a nominal type over one is expected is wrapped in it.
                return wrapper
                    ? emit(b, n, {
                          op: 'construct',
                          name: wrappedName(wrapper),
                          items: [made.id],
                          instance: wrapper,
                      })
                    : made;
            }
            case 'update': {
                const place = (v: Linear) =>
                    !trapOf(v) &&
                    (v.type === 'field' || (v.type === 'id' && !binding(v).definition));
                /** A spread of a nominal value that is in no place yet, which needs one. */
                const unwraps = (item: (typeof n.items)[number]) =>
                    item.kind === 'spread' &&
                    !place(item.value) &&
                    plainType(item.value).tag === 'con';
                const nested = n.items.some(unwraps) ? block(n) : undefined;
                const into = nested ?? b;
                const holders = new Map<number, { place: string; type: SemanticType }>();
                // Operands first, in source order; spread places are taken by the instruction.
                const values = n.items.map((item, i) => {
                    if (!item.value || (item.kind === 'spread' && place(item.value)))
                        return undefined;
                    const value = linear(item.value, into);
                    if (unwraps(item)) {
                        // Taken apart by a pattern, as a match would: the value may be a
                        // shared one, whose box others still hold.
                        const t = plainType(item.value) as SemanticType & { tag: 'con' };
                        const holder = {
                            place: `${e.id}/unwrap${next++}`,
                            type: nominalCase(imports, t, t.name)![0]!,
                        };
                        holders.set(i, holder);
                        into.instructions.push({
                            op: 'bind',
                            origin: id(n),
                            value: value.id,
                            pattern: {
                                kind: 'constructor',
                                type: t,
                                name: t.name,
                                instance: wrapperInstance(t),
                                items: [
                                    {
                                        kind: 'bind',
                                        type: holder.type,
                                        slot: { place: holder.place, path: [] },
                                    },
                                ],
                            },
                        });
                    }
                    return value;
                });
                const made = emit(into, n, {
                    op: 'record',
                    parts: n.items.map((item, i): RecordPart => {
                        const value = values[i];
                        const holder = holders.get(i);
                        if (holder)
                            return {
                                kind: 'spread',
                                source: { slot: { place: holder.place, path: [] } },
                                type: holder.type,
                            };
                        if (item.kind === 'field')
                            return {
                                kind: 'field',
                                op: item.op,
                                name: item.name,
                                ...(value ? { value: value.id } : {}),
                            };
                        return {
                            kind: 'spread',
                            source: value
                                ? { value: value.id }
                                : { slot: ref(binding(item.value)) },
                            type: plainType(item.value),
                        };
                    }),
                });
                if (!nested) return made;
                nested.result = made.id;
                nested.cleanup.push(
                    ...[...holders.values()].map((holder): Cleanup => ({
                        kind: 'drop-place',
                        slot: { place: holder.place, path: [] },
                    })),
                );
                return emit(b, n, { op: 'scope', body: nested });
            }
            case 'throw': {
                const value = ownedValue(linear(n.value, b), n, b);
                return emit(b, n, { op: 'throw', value: value.id, unwind: [] });
            }
            case 'try':
                return tryCatch(n, b);
            case 'need':
                return emit(b, n, { op: 'need', name: n.name });
            case 'inject': {
                let value = linear(n.value, b);
                const type = value.type.tag === 'plain' ? value.type.value : undefined;
                // The function stored needs nothing: what it did need is supplied here.
                if (type?.tag === 'fn' && type.needs) {
                    const { needs: _, ...supplied } = type;
                    value = emit(b, n.value, { op: 'supply', value: value.id }, {
                        ...value.type,
                        value: supplied,
                    } as SemanticFlow);
                }
                const body = block(n.body);
                body.result = linear(n.body, body).id;
                return emit(b, n, { op: 'inject', name: n.name, value: value.id, body });
            }
            case 'constructor':
                if (!declared(n))
                    return emit(b, n, {
                        op: 'variant',
                        name: n.name,
                        items: n.args.map((v) => linear(v, b).id),
                    });
                return emit(b, n, {
                    op: 'construct',
                    name: n.name,
                    items: n.args.map((v) => linear(v, b).id),
                    instance: instance(n),
                });
            case 'apply':
                return e.moves?.includes(id(n)) ? linear(movedName(n), b) : call(n, b);
            case 'assign': {
                if (e.discards.includes(id(n))) return overwrite(n, b);
                const target = lens(n.lens, b),
                    value = linear(n.value, b);
                return emit(b, n, { op: 'swap', lens: target.id, value: value.id });
            }
            case 'let':
                return letBody(n, b, false);
            case 'fn': {
                const f = functionsByNode.get(id(n)) ?? fail('Missing function metadata', n);
                const t = f.type ?? plainType(n);
                if (t.tag !== 'fn') return fail('Function has a non-function type', n);
                const captures = e.captures
                    .filter((c) => c.node === id(n))
                    .map((c) => {
                        const from = bindingsById.get(c.from)!,
                            to = bindingsById.get(c.to)!;
                        const move = e.lensMoves.find(
                            (m) => m.node === id(n) && m.binding === c.from,
                        );
                        if (!move) {
                            const value = c.copy
                                ? scalarRead(b, id(n), ref(from), irPlain(c.type))
                                : emit(b, n, { op: 'move', slot: ref(from) }, irPlain(c.type));
                            return { place: to.place, value: value.id, type: c.type };
                        }
                        const write = move.write ?? fail('Missing captured lens contract', n);
                        const value = give(b, n, c.from, { tag: 'flow', read: c.type, write });
                        const lens = { write, ...(move.effects ? { effects: move.effects } : {}) };
                        return { place: to.place, value: value.id, type: c.type, lens };
                    });
                // The body is its own path: it holds what it captured and was passed.
                const outer = given,
                    outerGives = gives.length;
                given = new Map();
                const body = block(n.body);
                body.result = (
                    n.body.type === 'lens' ? lens(n.body.lens, body) : linear(n.body, body)
                ).id;
                const parameters = n.args.map((a, i) => ({
                    pattern: pattern(a.pat),
                    lensPlace: a.pat.type === 'lens' ? f.parameterPlaces[i][0] : undefined,
                }));
                /** End an owned lens this function holds, unless it passed it on. */
                const ends = (place: string): Cleanup[] =>
                    given.has(holderKey({ place })) ? [] : [endHolder({ place })];
                const disposals = parameters.map((p, i): Cleanup[] => {
                    const argument = t.args[i];
                    return p.lensPlace && argument.tag === 'flow'
                        ? argument.lensMode === 'own'
                            ? ends(p.lensPlace)
                            : // The caller has a released one again once the result is
                              // returned, so ending the result has nothing to say of it.
                              t.released?.includes(i)
                              ? []
                              : [
                                    {
                                        kind: 'restored' as const,
                                        slot: { place: p.lensPlace, path: [] },
                                        type: argument.write,
                                    },
                                ]
                        : drops(p.pattern);
                });
                // Owned lenses end last to first, each in the place of a lens parameter.
                const lensDisposals = disposals.filter((_, i) => parameters[i].lensPlace).reverse();
                body.cleanup.push(
                    ...disposals.flatMap((actions, i) =>
                        parameters[i].lensPlace ? lensDisposals.shift()! : actions,
                    ),
                );
                body.cleanup.push(
                    ...captures.flatMap((c): Cleanup[] =>
                        c.lens
                            ? ends(c.place)
                            : [{ kind: 'drop-place', slot: { place: c.place, path: [] } }],
                    ),
                );
                given = outer;
                // What the body moved is no concern of the paths around the closure.
                gives.length = outerGives;
                const functionId = `${id(n)}/function`;
                functions.push({
                    id: functionId,
                    origin: id(n),
                    type: t,
                    captures: captures.map((c) => ({
                        place: c.place,
                        type: c.type,
                        ...(c.lens ? { lens: c.lens } : {}),
                    })),
                    parameters,
                    body,
                });
                return emit(b, n, {
                    op: 'closure',
                    function: functionId,
                    captures: captures.map(({ place, value }) => ({ place, value })),
                });
            }
            case 'vector':
            case 'index':
                return fail('Vector syntax is expanded before lowering', n);
            case 'for':
                return forLoop(n, b);
            case 'case': {
                if (n.value.type === 'lens')
                    return fail('Lens cases have not been semantically checked', n);
                const join = branchesByNode.get(id(n))!;
                if (isFocus(n)) {
                    const { owner, arms } = focusParts(n, b);
                    const cases = arms.map(({ source, write: _, ...arm }) => ({
                        ...arm,
                        source,
                        body: block(source),
                    }));
                    joinEdges(
                        join,
                        cases.map(({ source, loan, body }, i) => ({
                            body,
                            at: i,
                            lower: () => {
                                body.result = linear(source as Linear, body).id;
                                releaseFocus(loan, body);
                            },
                            drops: () => [],
                        })),
                    );
                    return emit(b, n, {
                        op: 'case-focus',
                        value: owner.id,
                        cases: cases.map(({ source: _, ...arm }) => arm),
                    });
                }
                const scrutinee = linear(n.value, b);
                const value = n.cases.some((arm) => arm.mut)
                    ? ownedValue(scrutinee, n, b)
                    : scrutinee;
                const lowered = n.cases.map((arm) => ({
                    pattern: armPattern(arm.pat),
                    body: block(arm.body),
                }));
                joinEdges(
                    join,
                    lowered.map(({ pattern: p, body }, i) => ({
                        body,
                        at: i,
                        lower: () => {
                            body.result = linear(n.cases[i]!.body, body).id;
                        },
                        drops: () => drops(p),
                    })),
                );
                const cases = lowered;
                return emit(b, n, { op: 'case', value: value.id, cases });
            }
        }
    };
    type BorrowedCase = (Linear | Lens) & { type: 'case' };
    /** Whether the arms of `n` borrow what they match, so it is lowered as a focus. */
    const isFocus = (n: BorrowedCase): boolean => n.cases.some((arm) => !!arm.focus);
    /** The owner's lens and what each arm of a borrowed match needs, besides its body. */
    const focusParts = (n: BorrowedCase, b: IRBlock) => {
        const arms = n.cases.map((arm) => {
            const written = arm.focus?.written ?? fail('Missing focus arm', n);
            const loan = borrowsByNode.get(id(written)) ?? fail('Missing focus loan', written);
            open(loan);
            const matched = armPattern(arm.pat),
                left = armPattern(written);
            return {
                source: arm.body,
                pattern: matched.kind === 'or' ? matched : unboundPattern(matched),
                written:
                    matched.kind === 'or'
                        ? mapArmPattern(left, (p, i) => boundAlike(matched.alternatives[i]!, p))
                        : left,
                place: loan.place,
                loan: loan.id,
                write: plainType(written),
            };
        });
        const value = n.value as Linear & { type: 'id' };
        const owner = emit(
            b,
            value,
            { op: 'acquire', slot: ref(binding(value)) },
            { tag: 'flow', read: plainType(value), write: arms[0]!.write },
        );
        return { owner, arms };
    };
    /** End the arm's loan on its view, unless the lens it holds was given away. */
    const releaseFocus = (loan: string, body: IRBlock): void => {
        if (!given.delete(holderKey({ loan }))) body.cleanup.push({ kind: 'release', loan });
    };
    /**
     * Lower the paths of a branch, each ending in what makes it agree with the others. `at` is
     * a path's place in the checker's record of the branch; one without is never joined.
     */
    const joinEdges = (
        join: Elaboration['branches'][number],
        arms: {
            body: IRBlock;
            at?: number;
            /** Lenses already gone when the arm starts, besides those gone before the branch. */
            gone?: () => Given[];
            lower: () => void;
            drops: () => Cleanup[];
        }[],
    ): void => {
        const before = new Map(given);
        const armGiven: (typeof given)[] = [];
        const reaches = arms.map((arm) => arm.at !== undefined && !join.arms[arm.at]!.diverges);
        arms.forEach((arm, i) => {
            given = new Map(before);
            for (const g of arm.gone?.() ?? []) given.set(holderKey(g.from), g);
            arm.lower();
            armGiven.push(given);
            // Drop live branch-edge values that the affine join makes unavailable.
            if (reaches[i])
                arm.body.cleanup.push(
                    ...edgeDrops(join.arms[arm.at!]!.output, join.output).map(moveDrop),
                );
            arm.body.cleanup.push(...arm.drops());
        });
        // A lens that one branch gives away is gone afterwards, so the others end it
        // on their own edge.
        const joined = armGiven.filter((_, i) => reaches[i]);
        given = new Map((joined.length ? joined : armGiven).flatMap((g) => [...g]));
        // Newest first, the order their scopes would have ended them in.
        const newest = [...given].sort(([, a], [, b]) => b.declared - a.declared);
        arms.forEach((arm, i) => {
            for (const [key, { from }] of newest)
                if (reaches[i] && !armGiven[i]!.has(key)) arm.body.cleanup.push(endHolder(from));
        });
    };
    /** Whether the body of a `try` or a cleanup may be cancelled as it waits: see `CANCELLED`. */
    const presenceAt = (node: object): SemanticType | undefined =>
        cancellationsByNode.get(id(node))?.presence;
    /** The body of the lens cleanup `n`, which may wait but is not itself cancelled. */
    const cleanupBody = (n: Lens & { type: 'aslens' }, into: IRBlock): string => {
        const presence = presenceAt(n);
        if (!presence) return linear(n.body, into).id;
        const body = block(n.body);
        body.result = linear(n.body, body).id;
        const done = discharging(body, presence, type(n.body), () => `${e.id}/v${next++}`);
        done.masked = true;
        types.set(done.caught.id, done.caught.type);
        types.set(done.out.id, done.out.type);
        into.instructions.push(done);
        return done.out.id;
    };
    /**
     * The arm that every `catch` has where its body may be cancelled: it throws the reserved
     * case on, before `handled`, the arms that were written, see what is left.
     */
    const passCancelled = (
        n: Linear & { type: 'try' },
        presence: SemanticType,
        thrown: SemanticType,
        handled: IRBlock,
    ) => {
        const whole = semanticUnion(
            withCancelled(presence, thrown.tag === 'union' ? thrown.row : undefined),
        );
        const alone = irPlain(semanticUnion(withCancelled(presence)));
        const held: SlotRef = { place: `${e.id}/cancelled${next++}`, path: [] };
        const rest: SlotRef = { place: `${e.id}/caught${next++}`, path: [] };
        const pass = block(n);
        const seen = emit(handled, n, { op: 'move', slot: rest }, irPlain(thrown));
        handled.cleanup.push({ kind: 'drop-place', slot: rest });
        const cases: { pattern: IRPattern; body: IRBlock }[] = [
            {
                pattern: {
                    kind: 'variant',
                    type: whole,
                    name: CANCELLED,
                    items: [{ kind: 'bind', type: presence, slot: held }],
                },
                body: pass,
            },
            {
                pattern: {
                    kind: 'others',
                    type: whole,
                    excluded: [CANCELLED],
                    inner: { kind: 'bind', type: thrown, slot: rest },
                },
                body: handled,
            },
        ];
        return {
            whole,
            seen,
            cases,
            pass,
            lower: () => {
                const item = emit(pass, n, { op: 'move', slot: held }, irPlain(presence));
                const made = emit(
                    pass,
                    n,
                    { op: 'variant', name: CANCELLED, items: [item.id] },
                    alone,
                );
                pass.result = emit(pass, n, { op: 'throw', value: made.id, unwind: [] }).id;
            },
        };
    };
    const tryCatch = (n: Linear & { type: 'try' }, b: IRBlock): IRValue => {
        const join = branchesByNode.get(id(n)) ?? fail('Missing `try` metadata', n);
        // Every arm matches the union of what the body throws.
        const thrown = plainType(n.cases[0]!.pat);
        if (thrown.tag !== 'union') return fail('A `catch` matches a union', n);
        const presence = presenceAt(n);
        const body = block(n.body),
            handler = block(n);
        const passing = presence && passCancelled(n, presence, thrown, block(n));
        const caught: IRValue = {
            id: `${e.id}/v${next++}`,
            type: irPlain(passing ? passing.whole : thrown),
        };
        types.set(caught.id, caught.type);
        const lowered = n.cases.map((arm) => ({
            pattern: armPattern(arm.pat),
            body: block(arm.body),
        }));
        /** The lenses from outside that the body gives away, on any of its paths. */
        let movedByBody: Given[] = [];
        const movedBeforeCatch = () => movedByBody;
        const paths = [
            {
                body,
                at: 0,
                lower: () => {
                    const from = gives.length;
                    body.result = linear(n.body, body).id;
                    const inner = new Set<string>();
                    const find = (b: IRBlock): void =>
                        b.instructions.forEach((v) => {
                            if (v.op === 'borrow') inner.add(holderKey({ loan: v.loan }));
                            nestedBlocks(v).forEach(find);
                        });
                    find(body);
                    movedByBody = gives.slice(from).filter((g) => !inner.has(holderKey(g.from)));
                },
                drops: (): Cleanup[] => [],
            },
            ...lowered.map(({ pattern: p, body: arm }, i) => ({
                body: arm,
                at: i + 1,
                // Whatever reaches the `catch` has moved or ended what the body moves.
                gone: movedBeforeCatch,
                lower: () => {
                    arm.result = linear(n.cases[i]!.body, arm).id;
                },
                drops: () => drops(p),
            })),
        ];
        const patterns = n.cases.flatMap((c) => alternatives(c.pat));
        const rest = patterns.some((p) => ['id', 'drop', 'others'].includes(p.type))
            ? undefined
            : rethrown(n, thrown);
        joinEdges(join, [
            ...paths,
            ...[
                ...(rest ? [{ body: rest.body, lower: rest.lower }] : []),
                ...(passing ? [{ body: passing.pass, lower: passing.lower }] : []),
            ].map((path) => ({
                ...path,
                gone: movedBeforeCatch,
                drops: (): Cleanup[] => [],
            })),
        ]);
        const cases = [...lowered, ...(rest ? [{ pattern: rest.pattern, body: rest.body }] : [])];
        if (passing) {
            const handled = passing.cases[1]!.body;
            handled.result = emit(handled, n, { op: 'case', value: passing.seen.id, cases }).id;
            handler.result = emit(handler, n, {
                op: 'case',
                value: caught.id,
                cases: passing.cases,
            }).id;
        } else handler.result = emit(handler, n, { op: 'case', value: caught.id, cases }).id;
        const out = emit(b, n, { op: 'try', body, caught, handler });
        // A path that another throw emptied is dropped on this one's way to the `catch`.
        const emptied = (join.caught ?? []).map((state) => ({
            ...state,
            empty: state.empty.filter(
                (path) =>
                    !state.empty.some(
                        (other) =>
                            other.length < path.length && other.every((v, i) => path[i] === v),
                    ),
            ),
        }));
        /**
         * Whether `slot` is empty on entry to the `try` and its body never fills it. No
         * throw then finds anything there to drop. The checker also has the owner of a
         * borrowed match empty until its lens is put back, though this IR never empties it,
         * so a drop there would take the owner's value.
         */
        const staysEmpty = (slot: SlotRef): boolean => {
            const empty = (state: Elaboration['branches'][number]['input'][number]) =>
                state.empty.some((p) =>
                    p.every((v, i) => i < slot.path.length && stepName(slot.path[i]!) === v),
                );
            return (
                empty(join.input.find((state) => state.place === slot.place)!) &&
                e.transitions
                    .slice(...join.arms[0]!.transitions)
                    .every((t) => t.after.place !== slot.place || empty(t.after))
            );
        };
        catches.set(
            out.id,
            edgeDrops(
                emptied.map((state) => ({ ...state, empty: [] })),
                emptied,
            )
                .filter((d) => !staysEmpty(d.slot))
                .map(moveDrop),
        );
        return out;
    };
    /** The arm a `catch` without a catch-all has anyway: it throws on what is left. */
    const rethrown = (n: Linear & { type: 'try' }, thrown: SemanticType & { tag: 'union' }) => {
        const handled = coveredConstructors(
            semanticDomain(thrown, imports),
            n.cases.flatMap((c) => armPatterns(armPattern(c.pat)).map(irPattern)),
        );
        const row = thrown.row;
        const left = row.tag === 'record' ? row.fields.filter((f) => !handled.has(f.name)) : [];
        if (row.tag === 'record' && !left.length && !row.rest) return undefined;
        const remainder = semanticUnion(
            row.tag === 'record' ? semanticRecord(left, row.rest) : row,
        );
        const slot: SlotRef = { place: `${e.id}/rethrown${next++}`, path: [] };
        const arm = block(n);
        const remainingPattern: IRPattern = {
            kind: 'others',
            type: thrown,
            excluded: caseNames(thrown).filter((name) => handled.has(name)),
            inner: { kind: 'bind', type: remainder, slot },
        };
        return {
            pattern: remainingPattern,
            body: arm,
            lower: () => {
                const value = emit(arm, n, { op: 'move', slot }, irPlain(remainder));
                arm.result = emit(arm, n, { op: 'throw', value: value.id, unwind: [] }, type(n)).id;
            },
        };
    };
    /**
     * A path that a state shows as empty, with on each field name the record that it is a field
     * of, as the type of the place in that state has it.
     */
    const statePath = (type: SemanticType, path: Step[]): IRStep[] => {
        const fields = path.filter((step) => typeof step === 'string' && step !== UNWRAP).length;
        if (!fields) return typedPath(path);
        const records: SemanticType[] = [];
        let t: SemanticType | undefined = type;
        for (const step of path) {
            if (records.length === fields) break;
            if (step === UNWRAP) {
                t = t && wrapperStep(imports, t, step)?.held;
            } else if (typeof step === 'number') {
                t = t?.tag === 'tuple' ? t.items[step] : undefined;
            } else {
                if (t?.tag !== 'record') break;
                records.push(fieldsOnly(t));
                t = t.fields.find((f) => f.name === step)?.type;
            }
        }
        return typedPath(path, records);
    };
    const edgeDrops = (
        before: Elaboration['branches'][number]['output'],
        after: Elaboration['branches'][number]['output'],
    ): (Cleanup & { kind: 'drop-place' })[] =>
        after.flatMap((output) => {
            const input = before.find((s) => s.place === output.place)!;
            return output.empty
                .filter(
                    (path) =>
                        !input.empty.some(
                            (p) => p.length <= path.length && p.every((v, i) => path[i] === v),
                        ),
                )
                .map((path) => {
                    const permit = [...e.bindings]
                        .reverse()
                        .find(
                            (v) =>
                                v.place === output.place &&
                                v.borrow &&
                                input.borrows.includes(v.borrow) &&
                                borrowsById
                                    .get(v.borrow)!
                                    .path.every((v, i) => path[i] === stepName(v)),
                        )?.borrow;
                    return {
                        kind: 'drop-place' as const,
                        slot: {
                            place: output.place,
                            path: statePath(output.type, path),
                            permit,
                        },
                    };
                });
        });
    const lens = (n: Lens, b: IRBlock): IRValue => {
        switch (n.type) {
            case 'id': {
                const move = lensMovesByNode.get(id(n));
                if (move) return give(b, n, move.binding, type(n));
                return emit(b, n, { op: 'acquire', slot: ref(binding(n)) });
            }
            case 'field':
                return emit(b, n, { op: 'acquire', slot: ref(binding(n)) });
            case 'tuple':
                return emit(b, n, { op: 'lens-tuple', items: n.items.map((v) => lens(v, b).id) });
            case 'constructor': {
                if (!declared(n))
                    return emit(b, n, {
                        op: 'lens-variant',
                        name: n.name,
                        items: n.args.map((v) => lens(v, b).id),
                    });
                const [read, write] = e.instantiations.filter((i) => i.node === id(n));
                if (!read || !write) return fail('Missing constructor lens instantiations', n);
                const generic = (i: typeof read): Instance => ({
                    definition: i.definition,
                    arguments: i.arguments,
                    type: i.type,
                });
                return emit(b, n, {
                    op: 'lens-construct',
                    name: n.name,
                    items: n.args.map((v) => lens(v, b).id),
                    instance: generic(read),
                    writeInstance: generic(write),
                });
            }
            case 'apply':
                return call(n, b);
            case 'let':
                return letBody(n, b, true);
            case 'aslens': {
                const record =
                    temporaryLensesByNode.get(id(n)) ??
                    fail('Missing temporary lens restoration metadata', n);
                const backing =
                    bindingsById.get(record.temporary) ?? fail('Missing temporary lens backing', n);
                const value = linear(n.value, b);
                const cleanup = block(n.body);
                const final = emit(cleanup, n.pat, { op: 'move', slot: ref(backing) });
                const p = pattern(n.pat);
                const refutable = (p: IRPattern): boolean =>
                    p.kind === 'literal' ||
                    p.kind === 'constructor' ||
                    p.kind === 'variant' ||
                    (p.kind === 'tuple' && p.items.some(refutable)) ||
                    (p.kind === 'record' && subpatterns(p).some(refutable));
                if (refutable(p)) {
                    const matched = block(n.body);
                    matched.result = cleanupBody(n, matched);
                    matched.cleanup.push(...drops(p));
                    cleanup.result = emit(cleanup, n.body, {
                        op: 'case',
                        value: final.id,
                        cases: [{ pattern: p, body: matched }],
                    }).id;
                } else {
                    cleanup.instructions.push({
                        op: 'bind',
                        origin: id(n.pat),
                        value: final.id,
                        pattern: p,
                    });
                    cleanup.result = cleanupBody(n, cleanup);
                    cleanup.cleanup.push(...drops(p));
                }
                return emit(b, n, {
                    op: 'aslens',
                    initial: value.id,
                    backing: backing.place,
                    holds: record.dependencies
                        .filter((id) => id !== backing.id)
                        .map((id) => ref(bindingsById.get(id)!)),
                    cleanup,
                });
            }
            case 'index':
                return fail('Vector syntax is expanded before lowering', n);
            case 'case': {
                if (n.value.type === 'lens') return fail('Borrowed matching is not checked', n);
                const join = branchesByNode.get(id(n))!;
                const before = given.size;
                const unmoved = (arm: Lens) => {
                    if (given.size !== before)
                        throw new BackendDiagnostic(
                            'unsupported-owned-lens',
                            'An owned lens cannot yet move inside a lens-valued branch',
                            id(arm),
                        );
                };
                // The owner of a borrowed match in one arm is not moved, so no other arm drops it.
                const isHeld = (d: Cleanup & { kind: 'drop-place' }) =>
                    !!join.held?.some(
                        (h) =>
                            h.place === d.slot.place &&
                            h.path.every(
                                (v, k) => k < d.slot.path.length && stepName(d.slot.path[k]!) === v,
                            ),
                    );
                const edges = (i: number) => ({
                    setup: edgeDrops(join.arms[i]!.output, join.output)
                        .filter((d) => !isHeld(d))
                        .map(moveDrop),
                    restored: edgeDrops(join.arms[i]!.restored!, join.restored!).map(moveDrop),
                });
                if (isFocus(n)) {
                    const { owner, arms } = focusParts(n, b);
                    const cases = arms.map(({ source, write: _, ...arm }, i) => {
                        const body = block(source);
                        body.result = lens(source as Lens, body).id;
                        releaseFocus(arm.loan, body);
                        unmoved(source as Lens);
                        return { ...arm, body, ...edges(i) };
                    });
                    return emit(b, n, { op: 'case-focus', value: owner.id, cases });
                }
                const value = linear(n.value, b);
                const cases = n.cases.map((arm, i) => {
                    const p = armPattern(arm.pat),
                        body = block(arm.body);
                    body.result = lens(arm.body, body).id;
                    unmoved(arm.body);
                    body.cleanup.push(...drops(p));
                    return { pattern: p, body, ...edges(i) };
                });
                return emit(b, n, { op: 'case', value: value.id, cases });
            }
            default:
                return fail('Unchecked lens form', n);
        }
    };
    const entry = block(e.source);
    entry.result = linear(e.source, entry).id;
    pruneDeadCode(entry);
    functions.forEach((f) => pruneDeadCode(f.body));
    [entry, ...functions.map((f) => f.body)].forEach(markUnreached);
    insertUnwind(entry, functions, types, catches);
    markUncaughtThrows(entry, false);
    return freezeChecked({
        id: e.id,
        definition: e.source.type === 'fn' && e.source.name ? e.id : undefined,
        ...(e.source.type === 'fn' && e.source.constant ? { constant: true as const } : {}),
        signature: {
            ...(e.signature.constraints ? { constraints: e.signature.constraints } : {}),
            ...(e.signature.constraints && { constraints: e.signature.constraints }),
            ...(e.signature.bounds && { bounds: e.signature.bounds }),
            ...(e.signature.rows && { rows: e.signature.rows }),
            ...(e.signature.callsOnce && { callsOnce: e.signature.callsOnce }),
            quantified: e.signature.quantified,
            type: e.signature.type,
        },
        origins: unitOrigins(e),
        bindings: [
            ...e.bindings.map((b) => bindings.get(b.id) ?? irBinding(b)),
            ...[...bindings.values()].filter((b) => !bindingsById.has(b.id)),
        ],
        loans: borrows.filter((l) => !walkedLoans.has(l.id)).map((l) => loans.get(l.id) ?? l),
        ...(e.shared || madeShared.length ? { shared: [...(e.shared ?? []), ...madeShared] } : {}),
        functions,
        entry,
    });
}

export function lowerTypedProgram(
    definitions: readonly AnalysisDefinition[],
    imports = defaultIRImports(),
    nominalTypes?: IRNominalType[],
    authority?: import('../runtime-services.ts').RuntimeAuthority,
    /** Lowered units to reuse, and to keep for the next program. */
    lowering?: LoweringMemo,
): TypedProgram {
    const lower = lowering?.lowerer(imports);
    const program: TypedProgram = {
        schemaVersion: 1,
        phase: 'checked',
        ...(nominalTypes ? { nominalTypes: structuredClone(nominalTypes) } : {}),
        imports: structuredClone(imports),
        // Units share only freshly built data or that of the elaboration, neither of which anyone
        // may change (verification freezes both), so they need no detaching clone.
        units: definitions.map((e) => (lower ? lower(e) : lowerTypedUnit(e, imports))),
    };
    if (authority) program.runtimeAuthority = structuredClone(authority);
    if (verifyIR) verifyTypedProgram(program);
    return freezeChecked(program);
}
