import { Inferencer } from '../frontend/infer.ts';
import type { CheckedInterface } from '../frontend/check.ts';
import { preludeTypes } from '../frontend/builtins.ts';
import { mapType } from '../frontend/types.ts';
import { decodeDeclarationIdentity } from '../frontend/identity.ts';
import { importScheme } from '../core/ir-scheme.ts';
import type { TypedProgram } from '../typed-ir/typed-ir.ts';

/** Presentation metadata only: alias expansion and all type identities stay semantic. */
export function retainedTypeAliases(
    iface: CheckedInterface,
    availableTypes: CheckedInterface['types'] = new Map(),
): NonNullable<TypedProgram['typeAliases']> {
    const definitions = new Map([
        ...preludeTypes(),
        ...availableTypes,
        ...(iface.implementation?.types ?? []),
        ...iface.types,
    ]);
    const infer = new Inferencer(undefined, undefined, undefined, definitions);
    return [...iface.types].flatMap(([identity, definition]) => {
        if (definition.kind !== 'alias') return [];
        const body = infer.nominal.aliasBody(identity);
        if (body.tag !== 'plain' || body.value.tag !== 'union') return [];
        const quantified: number[] = [];
        mapType(body.value, (t) => {
            if (t.tag === 'meta' && !quantified.includes(t.id)) quantified.push(t.id);
            return undefined;
        });
        const converted = importScheme(`alias/${identity}`, { quantified, body: body.value });
        return [
            {
                name: decodeDeclarationIdentity(identity)?.path.join('.') ?? identity,
                type: converted.type,
            },
        ];
    });
}
