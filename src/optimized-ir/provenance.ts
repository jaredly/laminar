import {
    borrowedCompletionOrder,
    scalarCopyType,
    directLens,
} from '../typed-ir/place-semantics.ts';
import { nestedBlocks, type IRBlock, type SlotRef } from '../typed-ir/typed-ir.ts';
import { countUses } from './native.ts';
import type { InstructionFacts } from './optimized-ir.ts';
import { nativeDefinition } from '../definition-names.ts';

const NATIVE_DUP = nativeDefinition('dup');

/** Descriptive facts only: these never authorize deleting executable cleanup. */
export type Completion = 'unknown' | 'empty' | readonly { kind: 'cleanup'; body: IRBlock }[];
export type LensProvenance =
    | 'unknown'
    | { kind: 'reference' | 'reborrow'; slot: SlotRef }
    | { kind: 'aggregate'; children: readonly LensProvenance[] }
    | { kind: 'scoped'; backing: string };
export type Observation = 'mutable-read' | 'debug-fullness' | 'language-copy';

/** Transfer of the direct/bundle/scope distinction used by linear lowering. Nested
 * regions get independent maps: no optimistic facts flow through joins or handlers.
 * Instructions in restoration bodies are analyzed, but their obligations remain owned. */
export function analyzeBlock(
    block: IRBlock,
    visit: (fact: InstructionFacts) => void,
    incoming: ReadonlySet<string> = new Set(),
    rootUses?: Map<string, number>,
): void {
    const uses = rootUses ?? new Map<string, number>();
    if (!rootUses) countUses(block, uses);
    const globals = new Map(
        block.instructions.flatMap((i) =>
            i.op === 'global' ? [[i.out.id, i.instance.definition] as const] : [],
        ),
    );
    const copied = new Set(
        block.instructions.flatMap((i) =>
            i.op === 'call' && !i.detached && globals.get(i.callee) === NATIVE_DUP ? i.args : [],
        ),
    );
    const values = new Map<string, InstructionFacts>();
    const types = new Map(
        block.instructions.flatMap((i) => ('out' in i ? [[i.out.id, i.out.type] as const] : [])),
    );
    for (const instruction of block.instructions) {
        let completion: Completion = 'unknown';
        let provenance: LensProvenance = 'unknown';
        let effects: InstructionFacts['effects'] = 'unknown';
        let escape: InstructionFacts['escape'] = 'unknown';
        if (instruction.op === 'acquire') {
            const lens = directLens(instruction.slot);
            provenance = {
                kind: lens.slot.permit || incoming.has(lens.slot.place) ? 'reborrow' : 'reference',
                slot: lens.slot,
            };
            completion = 'empty';
            effects = [];
            if (uses.get(instruction.out.id) === 1 && copied.has(instruction.out.id))
                escape = 'none';
        } else if (
            instruction.op === 'scalar-read' ||
            instruction.op === 'copy-read' ||
            instruction.op === 'borrow-read'
        ) {
            effects =
                instruction.op === 'copy-read'
                    ? ['mutable-read', 'debug-fullness', 'language-copy']
                    : ['mutable-read', 'debug-fullness'];
            escape = 'none';
            completion = 'empty';
        } else if (instruction.op === 'aslens') {
            provenance = { kind: 'scoped', backing: instruction.backing };
            completion = [{ kind: 'cleanup', body: instruction.cleanup }];
        } else if (
            instruction.op === 'lens-tuple' ||
            instruction.op === 'lens-construct' ||
            instruction.op === 'lens-variant'
        ) {
            const children = instruction.items.map((id) => values.get(id));
            provenance = {
                kind: 'aggregate',
                children: children.map((f) => f?.provenance ?? 'unknown'),
            };
            // Aggregates complete in source order, unlike borrowed call arguments.
            if (children.every((f) => f && f.completion !== 'unknown')) {
                const obligations = children.flatMap((f) =>
                    Array.isArray(f!.completion) ? f!.completion : [],
                );
                completion = obligations.length ? obligations : 'empty';
            }
        }
        let call: InstructionFacts['call'];
        if (instruction.op === 'call' || instruction.op === 'native') {
            call = {
                materialization: instruction.args.map(() => 'unknown'),
                normal: 'unknown',
                checkedThrow: { arguments: 'unknown', unwind: instruction.unwind ?? [] },
                returnedLens: instruction.out.type.tag === 'flow' ? 'deferred' : 'none',
                debug: ['fullness', 'disposal', 'restoration'],
                trap: 'bypass-cleanup',
            };
            const callee = instruction.op === 'call' ? types.get(instruction.callee) : undefined;
            const fn =
                instruction.op === 'native'
                    ? instruction.instance.type
                    : callee?.tag === 'plain'
                      ? callee.value
                      : undefined;
            if (fn?.tag === 'fn' && !instruction.detached) {
                const borrowed = fn.args.flatMap((arg, k) =>
                    arg.tag === 'flow' && arg.lensMode !== 'own' ? [instruction.args[k]!] : [],
                );
                const completions = borrowedCompletionOrder(borrowed).map(
                    (id) => values.get(id)?.completion ?? 'unknown',
                );
                const ordered: Completion = completions.some((c) => c === 'unknown')
                    ? 'unknown'
                    : completions.flatMap((c) => (Array.isArray(c) ? c : []));
                const obligations: Completion =
                    Array.isArray(ordered) && !ordered.length ? 'empty' : ordered;
                const deferred = fn.result.tag === 'flow';
                call = {
                    materialization: fn.args.map((arg) =>
                        (arg.tag === 'plain' ? scalarCopyType(arg.value) : scalarCopyType(arg.read))
                            ? 'scalar-identity'
                            : 'unknown',
                    ),
                    normal: deferred ? 'unknown' : obligations,
                    checkedThrow: { arguments: obligations, unwind: instruction.unwind ?? [] },
                    returnedLens: deferred ? 'deferred' : 'none',
                    debug: [
                        'fullness',
                        'disposal',
                        ...(borrowed.length ? ['restoration' as const] : []),
                    ],
                    trap: 'bypass-cleanup',
                };
            }
        }
        const fact: InstructionFacts = {
            instruction,
            effects,
            completion,
            provenance,
            escape,
            ...(call ? { call } : {}),
        };
        if ('out' in instruction) values.set(instruction.out.id, fact);
        visit(fact);
        nestedBlocks(instruction).forEach((b) => analyzeBlock(b, visit, incoming, uses));
    }
}
