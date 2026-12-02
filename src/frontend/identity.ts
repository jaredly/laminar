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
