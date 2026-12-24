import { expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { FlatItem, Linear } from '../src/frontend/ast.ts';
import { Checker } from '../src/frontend/check.ts';
import { TypeDiagnostic, type Scheme } from '../src/frontend/types.ts';

const parse = (source: string) => {
    const parsed = grammar.parse<FlatItem>('FileItem', readLines(source).nodes[0]!);
    if (parsed.type === 'failure') throw Error('Syntax');
    return parsed.value as Linear & { type: 'fn' };
};

/** The index of natives by definition, read where a test must see the index itself. */
const natives = (checker: Checker) =>
    (checker as unknown as { natives: Map<string, Set<string>> }).natives;

it('publishes a scheme frozen, and shares that object across forks and interfaces', () => {
    const checker = new Checker(undefined, 'unit');
    checker.define(parse('fn passthrough(x) { x }'));
    const scheme = checker.definitions.get('passthrough')!;
    expect(Object.isFrozen(scheme)).toBe(true);
    expect(Object.isFrozen(scheme.body)).toBe(true);
    expect(Object.isFrozen(scheme.quantified)).toBe(true);
    expect(() => scheme.quantified.push(99)).toThrow();

    expect(checker.fork('unit/fork').definitions.get('passthrough')).toBe(scheme);
    const other = new Checker(undefined, 'other');
    other.importInterface(checker.checkedInterface);
    expect(other.definitions.get('passthrough')).toBe(scheme);
});

it('detaches a scheme it publishes, so the caller keeps an object it may still change', () => {
    const source = new Checker(undefined, 'unit');
    source.define(parse('fn passthrough(x) { x }'));
    const interface_ = structuredClone(source.checkedInterface);
    const { scheme } = interface_.values.get('passthrough')!;
    const other = new Checker(undefined, 'other');
    other.importInterface(interface_);
    expect(Object.isFrozen(scheme)).toBe(false);
    expect(other.definitions.get('passthrough')).not.toBe(scheme);
    expect(Object.isFrozen(other.definitions.get('passthrough'))).toBe(true);
});

it('refuses an open signature when it is imported, even if no body mentions it', () => {
    const source = new Checker(undefined, 'unit');
    source.define(parse('fn passthrough(x) { x }'));
    const { scheme } = source.checkedInterface.values.get('passthrough')!;
    const open: Scheme = { ...scheme, quantified: [] };
    const checker = new Checker(undefined, 'other');
    let refused: TypeDiagnostic | undefined;
    try {
        checker.importInterface({
            values: new Map([['passthrough', { scheme: open, definition: 'unit/definition/p' }]]),
            types: new Map(),
            constructors: new Map(),
        });
    } catch (error) {
        refused = error as TypeDiagnostic;
    }
    expect(refused?.code).toBe('open-signature');
    // A refused interface installs nothing.
    expect(checker.definitions.has('passthrough')).toBe(false);
});

it('refuses a constraint on a parameter that is not quantified, when it is imported', () => {
    const source = new Checker(undefined, 'unit');
    source.define(parse('fn passthrough(x) { x }'));
    const { scheme } = source.checkedInterface.values.get('passthrough')!;
    const bad: Scheme = {
        ...scheme,
        bounds: [{ predicate: 'Droppable', parameter: 5 }],
    };
    const checker = new Checker(undefined, 'other');
    let code: string | undefined;
    try {
        checker.importInterface({
            values: new Map([['passthrough', { scheme: bad, definition: 'unit/definition/p' }]]),
            types: new Map(),
            constructors: new Map(),
        });
    } catch (error) {
        code = (error as TypeDiagnostic).code;
    }
    expect(code).toBe('open-signature');
});

it('shares a published scheme with the checker that restores its group', () => {
    const source = new Checker(undefined, 'unit');
    const members = source.checkGroup([{ ast: parse('fn passthrough(x) { x }') }]);
    source.publishGroup(members);
    const delta = source.functionsDelta(members);
    const target = new Checker(undefined, 'unit');
    expect(target.restore(delta)).toBe(true);
    const scheme = source.definitions.get('passthrough')!;
    expect(target.definitions.get('passthrough')).toBe(scheme);
    expect(Object.isFrozen(scheme)).toBe(true);
});

it('keeps the native indexes through forks, hidden names and restore', () => {
    const checker = new Checker();
    const names = (index: Map<string, Set<string>>, definition: string) => [
        ...(index.get(definition) ?? []),
    ];
    expect(names(natives(checker), 'native/not')).toEqual(['Bool.not']);
    expect(names(natives(checker), 'native/dup')).toEqual(['dup']);
    expect(names(natives(checker), 'native/size')).toEqual(['Vector.size']);

    expect(names(natives(checker.fork('unit/fork')), 'native/not')).toEqual(['Bool.not']);
    // A hidden name leaves its index in the fork, and only in the fork.
    const hidden = checker.fork('unit/hidden', { values: new Set(['Bool.not']), types: new Set() });
    expect(names(natives(hidden), 'native/not')).toEqual([]);
    expect(names(natives(checker), 'native/not')).toEqual(['Bool.not']);

    // Restoring a group of ordinary definitions adds to no index.
    const source = new Checker(undefined, 'unit');
    const members = source.checkGroup([{ ast: parse('fn passthrough(x) { x }') }]);
    source.publishGroup(members);
    expect(checker.restore(source.functionsDelta(members))).toBe(true);
    expect(names(natives(checker), 'native/not')).toEqual(['Bool.not']);
    expect(names(natives(checker), 'native/dup')).toEqual(['dup']);
    expect(names(natives(checker), 'native/size')).toEqual(['Vector.size']);
});

it('shares one published scheme between the checkers that import the same interface', () => {
    const source = new Checker(undefined, 'unit');
    source.define(parse('fn passthrough(x) { x }'));
    const iface = source.checkedInterface;
    const first = new Checker(undefined, 'first');
    const second = new Checker(undefined, 'second');
    first.importInterface(iface);
    second.importInterface(iface);
    expect(second.definitions.get('passthrough')).toBe(first.definitions.get('passthrough'));
});

it('indexes a native name by its definition, and only by it, in forks and in the parent', () => {
    // A fork seeds each name with a native definition, then takes the parent's: the index must
    // follow the parent's definition, not the seed.
    const source = new Checker(undefined, 'unit');
    source.define(parse('fn passthrough(x) { x }'));
    const { scheme } = source.checkedInterface.values.get('passthrough')!;
    const parent = new Checker(undefined, 'parent');
    parent.importInterface({
        values: new Map([['not', { scheme, definition: 'parent/definition/not' }]]),
        types: new Map(),
        constructors: new Map(),
    });
    expect([...natives(parent).get('native/not')!]).toEqual(['Bool.not']);
    expect([...natives(parent.fork('parent/fork')).get('native/not')!]).toEqual(['Bool.not']);
    // A local that shadows a native name is not a definition, so the index keeps the native.
    const checker = new Checker();
    checker.define(parse('fn shadowed(x) {\n    let dup = x\n    dup\n}'));
    expect([...natives(checker).get('native/dup')!]).toEqual(['dup']);
    expect(checker.definitions.has('shadowed')).toBe(true);
});

it('keeps a hidden prelude type hidden in a fork of the fork that hides it', () => {
    const hidden = { values: new Set<string>(), types: new Set(['Option']) };
    const fork = new Checker().fork('unit/rejects', hidden);
    const nested = fork.fork('unit/rejects/test');
    expect(fork.typeDefinitions.has('Option')).toBe(false);
    expect([...nested.typeDefinitions.keys()]).toEqual([...fork.typeDefinitions.keys()]);
    expect([...nested.definitions.keys()]).toEqual([...fork.definitions.keys()]);
});
