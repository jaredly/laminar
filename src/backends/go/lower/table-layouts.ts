import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';

export function tableFields(low: GoLowering, id: string): [string, string?] {
    const [key, value] = low.layouts.layout(id).fields;
    if (key?.kind !== 'pointer' || !key.layout || (value && value.kind !== 'pointer'))
        return unsupported('Malformed hash table layout');
    return [key.layout, value?.layout];
}
