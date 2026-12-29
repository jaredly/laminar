import { displayKey } from '../display-shape.ts';
import { child, key } from '../keys.ts';
import type { Instance } from '../typed-ir/typed-ir.ts';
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
/** The member that a use of a native is. */
export const nativeMember = ({ definition, display }: Instance): CallableMember => ({
    kind: 'native',
    definition,
    ...(display ? { display } : {}),
});

/** Canonical identity of a callable member (closure code with captures, or a native). */
export function memberKey(m: CallableMember): string {
    return m.kind === 'native'
        ? key('native', m.definition, ...(m.display ? [displayKey(m.display)] : []))
        : key(
              'closure',
              m.unit,
              m.function,
              ...m.captures.map((capture) => child(representationKey(capture))),
          );
}

/** The target identity of a dynamic call, which dispatches over `targets` in order. */
export const dispatchKey = (targets: readonly string[]): string => key('dispatch', ...targets);

/** The identity of one function reachable in a callable representation. */
export const functionIdentityKey = (unit: string, fn: string): string => key('function', unit, fn);

/** The identity of a representation variant of one function at its capture and argument types. */
export const representationVariantKey = (
    target: string,
    unit: string,
    fn: string,
    captures: readonly ValueRepresentation[],
    args: readonly ValueRepresentation[],
): string =>
    key(
        'representation-variant',
        target,
        child(functionIdentityKey(unit, fn)),
        child(key('captures', ...captures.map((capture) => child(representationKey(capture))))),
        child(key('arguments', ...args.map((arg) => child(representationKey(arg))))),
    );
