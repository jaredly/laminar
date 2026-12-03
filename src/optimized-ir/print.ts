import { printTypedProgram } from '../typed-ir/print-typed.ts';
import type { OptimizedProgram } from './optimized-ir.ts';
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
    verifyOptimizedProgram(input);
    const completion = (value: OptimizedProgram['facts']['instructions'][number]['completion']) =>
        typeof value === 'string'
            ? value
            : value.map((c) => ({ kind: c.kind, block: input.facts.blocks.indexOf(c.body) }));
    const facts = input.facts.instructions.map((fact, i) => {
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
        return `  ${i}: ${fact.instruction.op} effects=${effects} completion=${printedCompletion}${provenance}${escape}${call}`;
    });
    const ordinals = new Map(input.facts.instructions.map((fact, i) => [fact.instruction, i]));
    const storage = input.facts.storage.map(
        ({ root, releaseTerminalMoves, ...places }) =>
            `  block ${input.facts.blocks.indexOf(root)}: ${json({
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
        'storage {',
        ...storage,
        '}',
        '',
    ].join('\n');
}
