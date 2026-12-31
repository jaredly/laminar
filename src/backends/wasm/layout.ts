export const wasmRecordSize = (words: number): number =>
    Math.max(8, Math.ceil((words * 4) / 8) * 8);
import type { ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';
/**
 * The boxed wasm32 representation. Aggregate fields are references to values, never inline
 * C structs. A union is a global constructor tag followed by a payload reference. Scalars
 * occupy eight-byte arena slots (bool/u8/u32/char use their low four bytes).
 */
export function wasmLayout(layout: ConcreteLayout): {
    size: number;
    alignment: 8;
    offsets: number[];
} {
    const lens = layout.origin.kind === 'lens';
    const table = layout.kind === 'map' || layout.kind === 'set';
    const words = lens ? 6 : table ? 3 : layout.kind === 'record' ? layout.fields.length : 2;
    return {
        size: wasmRecordSize(words),
        alignment: 8,
        offsets: Array.from(
            {
                length: lens
                    ? 6
                    : table
                      ? 3
                      : layout.kind === 'union' ||
                          layout.kind === 'vector' ||
                          layout.kind === 'string'
                        ? 2
                        : layout.fields.length,
            },
            (_, n) => n * 4,
        ),
    };
}
