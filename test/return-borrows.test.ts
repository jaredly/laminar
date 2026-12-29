/**
 * Return borrow clauses, which are not implemented yet: see
 * `docs/plans/return-borrow-annotations-plan.md`. Each fixture is checked as it behaves without
 * its clause, so that it stays valid Laminar until the clause can be read. Stage 2 replaces
 * these with tests of `source` against `feature`.
 */
import { describe, expect, it } from 'bun:test';
import { checkSource, firstCode } from './backend/checked-source.ts';
import { internalOutputBindings } from './backend/internal-output.ts';
import { referenceRun } from './backend/reference-run.ts';
import { returnBorrowFixtures, withoutBorrows } from './backend/return-borrow-samples.ts';

describe('return borrow fixtures, without their clauses', () => {
    for (const { name, source, today } of returnBorrowFixtures)
        it(name, () => {
            const program = withoutBorrows(source);
            if ('rejects' in today) expect(firstCode(program)).toBe(today.rejects);
            else {
                const checked = checkSource(program, {
                    serviceBindings: internalOutputBindings(),
                });
                expect(referenceRun(checked).output).toBe(today.output);
            }
        });
});

describe('return borrow clauses', () => {
    for (const { name } of returnBorrowFixtures) it.todo(name);
});
