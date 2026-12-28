import { verifyIR } from '../verification.ts';
import { structuralEqual } from '../structural-equal.ts';
import type { TypedProgram } from './typed-ir.ts';
import { verifyTypedProgram } from './verify-ir.ts';

/**
 * Join the programs of one run's tests: the definitions they share, once, and the entry of each.
 * Every program must come from the same check, so that a unit identity means one definition. The
 * copies of a unit may still differ in the names it is displayed with; the first is kept.
 */
export function mergeTestPrograms(programs: readonly TypedProgram[]): {
    program: TypedProgram;
    /** The entry unit of each program, in the order given. */
    entries: string[];
} {
    const units = new Map<string, TypedProgram['units'][number]>();
    const imports = new Map<string, TypedProgram['imports'][number]>();
    const nominalTypes = new Map<string, NonNullable<TypedProgram['nominalTypes']>[number]>();
    // Each test's program was finalized with the values of the file's constants, found once.
    const constants = new Map<string, NonNullable<TypedProgram['constants']>[number]>();
    const entries = programs.map((program) => {
        for (const unit of program.units) if (!units.has(unit.id)) units.set(unit.id, unit);
        for (const entry of program.imports) {
            const previous = imports.get(entry.definition);
            if (previous && !structuralEqual(previous, entry))
                throw Error(`Inconsistent test IR import ${entry.definition}`);
            imports.set(entry.definition, entry);
        }
        for (const type of program.nominalTypes ?? []) nominalTypes.set(type.name, type);
        for (const value of program.constants ?? [])
            if (!constants.has(value.definition)) constants.set(value.definition, value);
        const entry = program.units.findLast((u) => !u.definition);
        if (!entry) throw Error('A test program has no entry');
        return entry.id;
    });
    const program: TypedProgram = {
        ...programs[0]!,
        ...(nominalTypes.size ? { nominalTypes: [...nominalTypes.values()] } : {}),
        ...(constants.size ? { constants: [...constants.values()] } : {}),
        imports: [...imports.values()],
        units: [...units.values()],
    };
    if (verifyIR) verifyTypedProgram(program);
    return { program, entries };
}
