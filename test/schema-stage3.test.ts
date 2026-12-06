// Stage 3 of docs/plans/derive-schema-plan.md: integer range checks for the unsigned
// integer scalars, and unknown-key errors sorted by key.
import { describe, expect, it } from 'bun:test';
import { checkProgram, MemoryModuleHost } from '../src/modules.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const program = (text: string, files: Record<string, string> = {}) =>
    checkProgram(root(text), { host: new MemoryModuleHost(files), mode: 'dual' });
const execute = (text: string, files: Record<string, string> = {}) =>
    executeTypedProgram(program(text, files));
const show = (entries: string) => `import Num
{
    let schema = Num.schema()
    let show = fn (entries) {
        match Schema.decode(schema, Schema.Input.IRecord(entries)) {
            Schema.Result.Ok(_) -> "ok"
            Schema.Result.Err(errors) -> Schema.errorsText(errors)
        }
    }
    (show(${entries}))
}`;
const numModule = `type Num := {a: U8, b: U32, c: U64, f: Float}
impl Num { derive schema }
`;

describe('derive schema stage 3: integer range checks', () => {
    it('accepts boundary values and a finite float', () => {
        const result = execute(
            show(`[
            ("a", Schema.Input.IInteger("255")),
            ("b", Schema.Input.IInteger("4294967295")),
            ("c", Schema.Input.IInteger("18446744073709551615")),
            ("f", Schema.Input.IFloat(1.5)),
        ]`),
            { '/app/Num.lm': numModule },
        );
        expect(result).toBe('ok');
    });
    it('rejects out-of-range integer text for U8, U32 and U64', () => {
        const result = execute(
            show(`[
            ("a", Schema.Input.IInteger("256")),
            ("b", Schema.Input.IInteger("4294967296")),
            ("c", Schema.Input.IInteger("18446744073709551616")),
            ("f", Schema.Input.IFloat(1.5)),
        ]`),
            { '/app/Num.lm': numModule },
        );
        expect(result).toBe('integer-range:a|integer-range:b|integer-range:c');
    });
    it('keeps rejecting non-canonical integer text', () => {
        const result = execute(
            show(`[
            ("a", Schema.Input.IInteger("01")),
            ("b", Schema.Input.IInteger("1")),
            ("c", Schema.Input.IInteger("1")),
            ("f", Schema.Input.IFloat(1.5)),
        ]`),
            { '/app/Num.lm': numModule },
        );
        expect(result).toBe('canonical-integer:a');
    });
});

describe('derive schema stage 3: unknown keys sorted by key', () => {
    it('sorts unknown errors by key after field errors', () => {
        const result = execute(
            show(`[
            ("zeta", Schema.Input.IBool(true)),
            ("alpha", Schema.Input.IBool(false)),
            ("mid", Schema.Input.IBool(true)),
            ("f", Schema.Input.IFloat(1.5)),
        ]`),
            { '/app/Num.lm': numModule },
        );
        expect(result).toBe('missing:a|missing:b|missing:c|unknown:alpha|unknown:mid|unknown:zeta');
    });
});
