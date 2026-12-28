import type { FunctionType } from '../representations/boundary-functions.ts';
import type { SemanticType } from '../frontend/elaborated.ts';
import type { PublishedFunction } from './concrete-ir.ts';

/** What a host is told of the call through the entry `field` of a function of the type `type`. */
export const publishedCall = (
    type: FunctionType,
    abi: string,
    field: string,
    layout: (type: SemanticType) => string,
): NonNullable<PublishedFunction['call']> => {
    if (type.result.tag === 'flow') throw Error('A function that gives a lens cannot cross');
    return {
        abi,
        field,
        parameters: type.args.map((a) =>
            a.tag === 'flow'
                ? { how: 'lens', layout: layout(a.read) }
                : { how: a.mode === 'shared' ? 'lent' : 'given', layout: layout(a.value) },
        ),
        result: { layout: layout(type.result.value), alone: type.result.mode !== 'shared' },
    };
};
