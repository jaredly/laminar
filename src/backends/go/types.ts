import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { layoutNames } from '@/src/backend/type-names.ts';
import { GoNames } from './names.ts';

export { fingerprint } from '@/src/backend/type-names.ts';

export const goScalars = {
    char: 'rune',
    i64: 'int64',
    f64: 'float64',
    u8: 'uint8',
    u32: 'uint32',
    u64: 'uint64',
    bool: 'bool',
    string: 'string',
};

export function goTypes(
    program: ConcreteProgram,
    reserved: Iterable<string>,
    unexported = false,
    /** Names already settled. */
    given?: ReadonlyMap<string, string>,
) {
    const allocator = new GoNames(reserved, unexported);
    return { ...layoutNames(program, allocator, goScalars, given), allocator };
}
