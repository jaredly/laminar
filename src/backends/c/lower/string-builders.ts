import type { Expr } from '@/src/backend/imperative/code.ts';
import { isStringBuilderNative } from '@/src/runtime-imports.ts';
import { appendValue } from './constructs.ts';
import { countersVariable } from './counters.ts';
import type { NativeFunction } from './native-failures.ts';
import { flush, readLens } from './storage.ts';

/**
 * The natives of `StringBuilder`, whose value is a pointer to a counted cell that holds the
 * `string_builder` interpolation uses. An empty one may have no cell. The cell is found only once
 * the native runs, since the value to append is evaluated after its lens is made.
 */
export function builderNative({ low, op, abi, body }: NativeFunction): Expr | undefined {
    if (!isStringBuilderNative(op)) return undefined;
    const { cc, zero } = low.code;
    const { type, use } = low.names;
    if (op === 'stringBuilderNew') return zero(abi.result);
    const lens = abi.arguments[0]!;
    const id = low.layouts.endpoint(lens, 'read');
    body.push(cc`${type(id)} out = ${readLens(low, 'arg0', lens, id)};`);
    if (op === 'stringBuilderByteCount') return cc`${use('builder_byte_count')}(out.cell)`;
    const write = () => flush(low, 'arg0', lens, { expression: 'out', layout: id }, body);
    if (op === 'stringBuilderTake') {
        body.push(cc`${type(abi.result)} text = ${use('builder_take')}(out.cell);`);
        write();
        return 'text';
    }
    body.push(
        cc`string_builder *builder = ${use('builder_cell')}(out.cell);`,
        'out.cell = builder;',
    );
    if (low.counters) body.push('size_t held = builder->length, capacity = builder->capacity;');
    appendValue(low, 'builder', abi.arguments[1]!, 'arg1', false, body);
    if (low.counters)
        body.push({
            head: 'if (builder->capacity != capacity)',
            body: [cc`${use(countersVariable)}.copied_bytes += held;`],
        });
    write();
    return zero(abi.result);
}
