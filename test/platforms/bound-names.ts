import { basename } from 'node:path';
import type { BindingFileInput } from '@/src/boundary/types.ts';
import { declaringPackage, decodeDefinitionIdentity } from '@/src/frontend/identity.ts';

/**
 * What a host must implement: the name it gives each hosted operation, by the operation's own
 * identity (`local:fs/Log.line`), which no alias changes.
 */
export function boundNames(bindings: BindingFileInput | undefined): Record<string, string> {
    if (bindings?.kind !== 'parsed') throw Error('expected derived bindings');
    return Object.fromEntries(
        bindings.file.hosted.map(({ operation, symbol }) => {
            const { sourceId, path } = decodeDefinitionIdentity(operation)!;
            const module = basename(sourceId, '.lm');
            const name = path[0] === module ? path : [module, ...path];
            return [`${declaringPackage(sourceId)}/${name.join('.')}`, symbol];
        }),
    );
}
