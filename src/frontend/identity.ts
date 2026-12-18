/**
 * The id of a source checked on its own, with no module host to name it. Its declarations are
 * plain names in a backend's ABI (`laminar_Point`); those of a unit a host named carry a digest
 * of its id, since two modules may declare the same name.
 */
export const defaultSourceId = 'source';

/** Stable encoding; delimiters inside a component are always escaped. */
const component = (value: string): string => encodeURIComponent(value).replaceAll('.', '%2E');
export const unitIdentity = (sourceId: string): string => `module/${component(sourceId)}`;
/** Declaration path components are separate, so a dotted spelling cannot imitate nesting. */
export const declarationIdentity = (sourceId: string, path: readonly string[]): string =>
    `@${component(sourceId)}@${path.map(component).join('.')}`;
/** Keep existing single-file IDs, including dotted impl member names, compatible. */
export const definitionIdentity = (unitId: string, name: string): string =>
    `${unitId}/definition/${encodeURIComponent(name)}`;

/** Constructor keys keep legacy builtin spellings. Internal nominal identities contain no slash. */
export const constructorKey = (type: string, tag: string): string => `${type}/${tag}`;
export const tagOf = (key: string): string => key.slice(key.indexOf('/') + 1);
export const typeOf = (key: string): string => key.slice(0, key.indexOf('/'));

/** Recover declaration components for diagnostics and consumers that need source spellings. */
export function decodeDeclarationIdentity(
    identity: string,
): { sourceId: string; path: string[] } | undefined {
    if (!identity.startsWith('@')) return undefined;
    const separator = identity.indexOf('@', 1);
    if (separator < 2) return undefined;
    try {
        return {
            sourceId: decodeURIComponent(identity.slice(1, separator)),
            path: identity
                .slice(separator + 1)
                .split('.')
                .map(decodeURIComponent),
        };
    } catch {
        return undefined;
    }
}
