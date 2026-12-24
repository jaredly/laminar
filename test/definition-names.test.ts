import { expect, it } from 'bun:test';
import {
    constructorDefinition,
    constructorDefinitionForKey,
    constructorKeyOf,
    constructorPrefix,
    isConstructor,
    isNative,
    nativeDefinition,
    nativeName,
    withoutNativePrefix,
} from '../src/definition-names.ts';

it('round-trips natives, including operators whose name contains a slash', () => {
    expect(nativeDefinition('print')).toBe('native/print');
    expect(nativeDefinition('/')).toBe('native//');
    expect(nativeName('native//')).toBe('/');
    expect(nativeName('native/[:push:]')).toBe('[:push:]');
    expect(withoutNativePrefix('native//')).toBe('/');
    expect(isNative('native//')).toBe(true);
});

it('names anything else as no native', () => {
    expect(nativeName('print')).toBeUndefined();
    expect(nativeName('constructor/Option/some')).toBeUndefined();
    expect(isNative('print')).toBe(false);
});

it('builds and parses constructors by their type and tag', () => {
    expect(constructorDefinition('Option', 'some')).toBe('constructor/Option/some');
    expect(constructorDefinitionForKey('Option/some')).toBe('constructor/Option/some');
    expect(constructorKeyOf('constructor/Option/some')).toBe('Option/some');
    expect(constructorKeyOf('native/print')).toBeUndefined();
    expect(constructorPrefix('Option')).toBe('constructor/Option/');
    expect(isConstructor('constructor/Option/some')).toBe(true);
    expect(isConstructor('native/print')).toBe(false);
});
