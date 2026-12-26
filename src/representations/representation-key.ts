import { child, key } from '../keys.ts';
import type { CallableMember, ValueRepresentation } from './infer-representations.ts';

/** Identity of a thin lens backing: its read and replacement layouts. */
export const backingKey = (read: string, replacement: string): string =>
    key('backing', read, replacement);
/** Identity of a thin lens shape over a backing. */
export const thinShapeKey = (backing: string): string => key('thin', child(backing));
/** Identity of a tuple lens shape over its item shapes. */
export const lensTupleKey = (items: readonly string[]): string =>
    key('lens-tuple', ...items.map(child));
/** Identity of a scattered constructor lens shape over its layout. */
export const lensSumKey = (layout: string): string => key('lens-sum', layout);

/** Canonical field order, including nested callable environments, for cache identities. */
export function representationKey(v: ValueRepresentation): string {
    switch (v.kind) {
        case 'data':
            return key('data', v.layout);
        case 'aggregate':
            return key('aggregate', ...v.items.map((item) => child(representationKey(item))));
        case 'lens':
            return key('lens', v.shape);
        case 'callable':
            return key('callable', v.type);
    }
}
/** Canonical identity of a callable member (closure code with captures, or a native). */
export function memberKey(m: CallableMember): string {
    return m.kind === 'native'
        ? key('native', m.definition)
        : key(
              'closure',
              m.unit,
              m.function,
              ...m.captures.map((capture) => child(representationKey(capture))),
          );
}
