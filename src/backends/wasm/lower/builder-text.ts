// Reading a string builder's box, apart from the natives so that `values.ts` can use it.
import { builderBox } from '../layout.ts';
import { call, get, iff, ins, set, type Instruction as I } from '../syntax.ts';
import { load } from '../runtime.ts';
import type { Builder } from './builder.ts';

export const textOf = (builder: I): I => load(builder, builderBox.data);
export const lengthOf = (builder: I): I => load(builder, builderBox.length);

/** A new box with a buffer that has the text and no room for more. */
export function copyBuilder(b: Builder, builder: I): I {
    const length = b.save(lengthOf(builder)),
        data = b.local();
    b.emit(
        iff(length, [
            set(data, call('allocate', length)),
            ins('memory.copy', [get(data), textOf(builder), length]),
        ]),
    );
    return b.words([get(data), length, length]);
}
