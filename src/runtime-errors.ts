import { con, record, tuple, type Ty } from './frontend/types.ts';

const int = con('Int'),
    string = con('String');
const fields = (entries: Record<string, Ty>): Ty =>
    record(Object.entries(entries).map(([name, type]) => ({ name, type })));

/** Public structural error payloads. A label has the same shape in every throws row. */
export const runtimeErrors = {
    DivisionByZero: [],
    NegativeShift: [int],
    IntConversion: [con('Float')],
    InvalidCharCode: [int],
    InvalidArrayLength: [int],
    InvalidRandomBound: [int],
    IndexOutOfBounds: [fields({ index: int, length: int })],
    InvalidSlice: [fields({ start: int, end: int, length: int })],
    Panic: [string],
    AssertionFailed: [string],
    InvalidByte: [fields({ index: int, value: int })],
    IoError: [fields({ operation: string, resource: string, message: string })],
    InvalidPort: [int],
    InvalidHandle: [fields({ operation: string, handle: int })],
    ResourceLimit: [string],
} satisfies Record<string, Ty[]>;

export type RuntimeErrorName = keyof typeof runtimeErrors;

/** The row (not the union value type) used by a function's existing `throws` field. */
export function runtimeErrorRow(...names: RuntimeErrorName[]): Ty {
    return record(names.map((name) => ({ name, type: tuple(...runtimeErrors[name]) })));
}
