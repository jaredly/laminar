import { verifyIR } from '../verification.ts';
import { printTypedProgram } from '../typed-ir/print-typed.ts';
import { factsOf } from './facts.ts';
import type { InstructionFacts, OptimizedProgram } from './optimized-ir.ts';
import { verifyOptimizedProgram } from './verify.ts';

/** DTO property insertion order is not semantic; array order is. */
const json = (value: unknown): string =>
    JSON.stringify(value, (_key, node) =>
        node && typeof node === 'object' && !Array.isArray(node)
            ? Object.fromEntries(
                  Object.keys(node)
                      .sort()
                      .map((key) => [key, node[key]]),
              )
            : node,
    );

/** Stable ordinals refer to semantic instruction order, never allocation addresses. */
export function printOptimizedProgram(input: OptimizedProgram): string {
    if (verifyIR) verifyOptimizedProgram(input);
    const index = factsOf(input);
    const completion = (value: InstructionFacts['completion']) =>
        typeof value === 'string'
            ? value
            : value.map((c) => ({ kind: c.kind, block: index.blocks.indexOf(c.body) }));
    const detail = (value: unknown): string =>
        json(
            JSON.parse(
                JSON.stringify(value, (_key, node) => {
                    const block = index.blocks.indexOf(node);
                    return block < 0 ? node : { block };
                }),
            ),
        );
    const facts = index.instructions.map((fact, i) => {
        const effects = typeof fact.effects === 'string' ? fact.effects : json(fact.effects);
        const completed = completion(fact.completion);
        const printedCompletion = typeof completed === 'string' ? completed : json(completed);
        const provenance =
            fact.provenance === 'unknown' ? '' : ` provenance=${json(fact.provenance)}`;
        const escape = fact.escape === 'unknown' ? '' : ` escape=${fact.escape}`;
        const call = fact.call
            ? ` call=${json({
                  ...fact.call,
                  normal: completion(fact.call.normal),
                  checkedThrow: {
                      arguments: completion(fact.call.checkedThrow.arguments),
                      unwind: fact.call.checkedThrow.unwind,
                  },
              })}`
            : '';
        const ownership = fact.ownership ? ` ownership=${detail(fact.ownership)}` : '';
        const focus = fact.focus
            ? ` focus=${detail(
                  fact.focus.map(({ arm, ...f }) => ({
                      ...f,
                      arm: index.blocks.indexOf(arm.body),
                  })),
              )}`
            : '';
        const edges = fact.completionEdges
            ? ` completion-edges=${detail(fact.completionEdges)}`
            : '';
        return `  ${i}: ${fact.instruction.op} effects=${effects} completion=${printedCompletion}${provenance}${escape}${call}${ownership}${focus}${edges}`;
    });
    const ordinals = new Map(index.instructions.map((fact, i) => [fact.instruction, i]));
    const storage = index.storage.map(
        ({ root, releaseTerminalMoves, ...places }) =>
            `  block ${index.blocks.indexOf(root)}: ${json({
                ...places,
                releaseTerminalMoves: releaseTerminalMoves.map((move) => ordinals.get(move)),
            })}`,
    );
    return [
        `optimized v${input.version} passes=${input.passesEnabled ? 'enabled' : 'disabled'}`,
        printTypedProgram(input.body),
        'facts {',
        ...facts,
        '}',
        'completions {',
        ...index.completions.map(
            ({ root, ...summary }) => `  block ${index.blocks.indexOf(root)}: ${detail(summary)}`,
        ),
        '}',
        'uses {',
        ...index.uses.map(
            ({ root, values }) => `  block ${index.blocks.indexOf(root)}: ${json(values)}`,
        ),
        '}',
        'checked-errors {',
        ...index.checked.edges.map(
            ({ instruction, handler, cleanup, ...edge }) =>
                `  ${ordinals.get(instruction)}: ${detail({ ...edge, handler: handler ? index.blocks.indexOf(handler) : undefined, cleanup: cleanup.map(({ step, ...permission }) => ({ ...permission, step })) })}`,
        ),
        ...index.checked.handlers.map(
            ({ instruction, ...handler }) =>
                `  handler ${ordinals.get(instruction)}: ${detail(handler)}`,
        ),
        ...index.checked.summaries.map(
            ({ root, possible }) => `  block ${index.blocks.indexOf(root)}: ${json(possible)}`,
        ),
        '}',
        'storage {',
        ...storage,
        '}',
        '',
    ].join('\n');
}
