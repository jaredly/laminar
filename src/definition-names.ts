/**
 * The names of definitions in checked and typed IR, made and taken apart in one place.
 *
 * A native is `native/<name>`, and its name may be an operator: `native//` is division, so a
 * native is never split on its last `/`. A constructor is `constructor/<type>/<tag>`. A type name
 * may itself contain `/`, so a constructor is built from its type and tag, and parsed only as a key.
 *
 * This module imports nothing, so the browser build and every compiler phase can use it.
 */

const NATIVE = 'native/';
const CONSTRUCTOR = 'constructor/';

/** The definition of the native called `name`, which may be an operator. */
export const nativeDefinition = (name: string): string => NATIVE + name;

/** Whether `definition` names a native. */
export const isNative = (definition: string): boolean => definition.startsWith(NATIVE);

/** The name of the native `definition` names, or undefined for any other definition. */
export const nativeName = (definition: string): string | undefined =>
    definition.startsWith(NATIVE) ? definition.slice(NATIVE.length) : undefined;

/**
 * The name of a definition already known to be a native, without testing it. For any other
 * definition the result is that definition minus the first seven characters, which is what
 * callers have always gotten from it; use `nativeName` where the definition may be another kind.
 */
export const withoutNativePrefix = (definition: string): string => definition.slice(NATIVE.length);

/** The definition of the constructor `tag` of the nominal type `type`. */
export const constructorDefinition = (type: string, tag: string): string =>
    `${CONSTRUCTOR}${type}/${tag}`;

/** The definition of the constructor with the key `type/tag` (see `constructorKey`). */
export const constructorDefinitionForKey = (key: string): string => CONSTRUCTOR + key;

/** Whether `definition` names a constructor. */
export const isConstructor = (definition: string): boolean => definition.startsWith(CONSTRUCTOR);

/** The `type/tag` key of the constructor `definition` names, or undefined for any other. */
export const constructorKeyOf = (definition: string): string | undefined =>
    definition.startsWith(CONSTRUCTOR) ? definition.slice(CONSTRUCTOR.length) : undefined;

/** The prefix shared by every constructor of the nominal type `type`. */
export const constructorPrefix = (type: string): string => `${CONSTRUCTOR}${type}/`;
