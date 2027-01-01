import type { Expr } from '@/src/backend/imperative/code.ts';
import { isStringBuilderNative } from '@/src/runtime-imports.ts';
import { goText } from './code.ts';
import { display } from './display.ts';
import type { NativeFunction } from './native-failures.ts';
import { flush, readLens } from './storage.ts';

/** What the struct of a `StringBuilder` holds: its text so far, in a buffer of its own. */
export const builderMember = 'text []byte';

/**
 * The natives of `StringBuilder`. The struct is read only once the native runs, since the value to
 * append is evaluated after its lens is made. Appending and `take` write into the buffer, which one
 * live builder owns: `duplicate` copies it, and a shared read is of a builder that nothing writes.
 */
export function builderNative({ low, op, abi, body }: NativeFunction): Expr | undefined {
    if (!isStringBuilderNative(op)) return undefined;
    const { zero } = low.code;
    if (op === 'stringBuilderNew') return zero(abi.result);
    const lens = abi.arguments[0]!;
    const id = low.layouts.endpoint(lens, 'read');
    body.push(goText`out := ${readLens(low, 'arg0', lens, id)}`);
    if (op === 'stringBuilderByteCount') return 'int64(len(out.text))';
    const write = () => flush(low, 'arg0', lens, { expression: 'out', layout: id }, body);
    if (op === 'stringBuilderTake') {
        body.push('text := string(out.text)', 'out.text = out.text[:0]');
        write();
        return 'text';
    }
    body.push(goText`out.text = append(out.text, ${display(low, abi.arguments[1]!, 'arg1')}...)`);
    write();
    return zero(abi.result);
}
