import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';

export function tableFields(low: CLowering, id: string): [string, string?] {
    const [key, value] = low.layouts.layout(id).fields;
    if (key?.kind !== 'pointer' || !key.layout || (value && value.kind !== 'pointer'))
        return unsupported('Malformed hash table layout');
    return [key.layout, value?.layout];
}

export const isTable = (kind: string) => kind === 'map' || kind === 'set';
