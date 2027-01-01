import { Group, Inferencer } from '../frontend/infer.ts';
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
    const infer = new Inferencer(new Group({ types: definitions }));
    return [...iface.types].flatMap(([identity, definition]) => {
        if (definition.kind !== 'alias') return [];
        const body = infer.nominal.aliasBody(identity);
        if (body.tag !== 'plain') return [];
        const { tag } = body.value;
        if (tag !== 'union' && tag !== 'record' && tag !== 'con') return [];
        const quantified: number[] = [];
        let functions = false;
        mapType(body.value, (t) => {
            if (t.tag === 'fn') functions = true;
            if (t.tag === 'meta' && !quantified.includes(t.id)) quantified.push(t.id);
            return undefined;
        });
        // Union aliases are presented whatever they hold. The others only name boundary types,
        // which are concrete data.
        if (tag !== 'union' && (functions || quantified.length)) return [];
        const converted = importScheme(`alias/${identity}`, { quantified, body: body.value });
        return [
            {
                name: decodeDeclarationIdentity(identity)?.path.join('.') ?? identity,
                identity,
                type: converted.type,
            },
        ];
    });
}
