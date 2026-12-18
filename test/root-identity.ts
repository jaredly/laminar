// The identities a source checked on its own gets: it is the one-unit graph whose root has the
// default source id, so its definitions are `module/source/definition/%40source%40<name>` and
// its other ids `module/source/<rest>`.
import {
    defaultSourceId,
    declarationIdentity,
    definitionIdentity,
    unitIdentity,
} from '../src/frontend/identity.ts';

/** The identity of the definition `name` (`f`, or a member such as `Counter.add`) of a single file. */
export const rootDefinition = (name: string, sourceId = defaultSourceId): string =>
    definitionIdentity(unitIdentity(sourceId), declarationIdentity(sourceId, name.split('.')));

/** An identity under a single file's unit, such as `expression/0` or `test/12`. */
export const rootId = (rest: string, sourceId = defaultSourceId): string =>
    `${unitIdentity(sourceId)}/${rest}`;

/** The identity a declared type `name` of a single file has, as `@source@Tree`. */
export const rootType = (name: string, sourceId = defaultSourceId): string =>
    declarationIdentity(sourceId, name.split('.'));
