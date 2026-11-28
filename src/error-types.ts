/**
 * What the functions of a specialized program throw. A concrete call ABI says how an error is
 * returned, and a callable is known there only by the key of its function type.
 */
import type { SemanticType } from './elaborated.ts';
import { typeKey, type TypedProgram } from './typed-ir.ts';

/** For each function type that may throw, by its key, the erased union it throws. */
export function errorTypes(program: TypedProgram): Map<string, SemanticType> {
    const found = new Map<string, SemanticType>();
    const seen = new Set<object>();
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        const t = value as SemanticType;
        if (t.tag === 'fn' && t.throws) found.set(typeKey(t), t.throws);
        Object.values(value).forEach(visit);
    };
    visit(program.units);
    visit(program.imports);
    return found;
}
