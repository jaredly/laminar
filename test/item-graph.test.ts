// Item graph and keys (docs/done/aggressive-caching.md, Phase 1): a key must change exactly
// when the check of its item could.
import { describe, expect, it } from 'bun:test';
import { dualMode } from '../src/frontend/mode.ts';
import { parseSource } from '../src/frontend.ts';
import { analyzeText } from './unit-items.ts';
import { prepareFile } from '../src/frontend/dependencies.ts';
import { indexDocComments } from '../src/frontend/doc-comments.ts';
import {
    buildItemGraph,
    keyItemGraph,
    refId,
    type ItemGraph,
    type Publish,
} from '../src/frontend/item-graph.ts';
import type { AnalysisDefinition } from '../src/frontend/elaborated.ts';
import { definitionIdentity } from '../src/frontend/identity.ts';
import {
    definitionInterfaceFingerprint,
    interfaceFingerprint,
    type InterfaceShape,
} from '../src/runtime/fingerprint.ts';
import { SourceRegistry } from '../src/sources.ts';

const UNIT = 'unit';

// What checked items publish, in the form the item keys of `frontend/item-graph.ts` take
// (docs/done/aggressive-caching.md, Phase 1). A function publishes its interface hash; a
// type, which has no scheme, publishes its group's key, so a changed declaration changes
// everything that names it.
function publishChecked(
    unitId: string,
    definitions: ReadonlyMap<string, AnalysisDefinition>,
): Publish {
    return (group, _key, lookup) => {
        if (group.kind !== 'functions') return undefined;
        const published = new Map<string, string>();
        for (const { defines, constant } of group.members) {
            if (defines?.kind !== 'value' || constant) continue;
            const definition = definitions.get(definitionIdentity(unitId, defines.name));
            const hash =
                definition &&
                definitionInterfaceFingerprint(definition, (name) =>
                    lookup({ kind: 'type', name }),
                );
            if (hash !== undefined) published.set(refId(defines), hash);
        }
        return published;
    };
}

function graphOf(text: string): ItemGraph {
    const report = parseSource(text);
    expect(report.diagnostics).toEqual([]);
    const items = report.items.map((parsed) => {
        if (parsed.kind !== 'valid') throw new Error('invalid item');
        return parsed.value;
    });
    const docs = indexDocComments(text, report);
    return buildItemGraph(
        prepareFile(items, undefined, undefined, undefined, undefined, true, docs),
    );
}

/** Every group's key by what it defines (`value:f`, `type:T`), expressions by position. */
function byName(graph: ItemGraph, keys: readonly string[]): Map<string, string> {
    const named = new Map<string, string>();
    let expressions = 0;
    for (const group of graph.groups) {
        const key = keys[group.id]!;
        if (group.kind === 'use') named.set(`use:${expressions++}`, key);
        for (const { defines } of group.members) if (defines) named.set(refId(defines), key);
    }
    return named;
}

/** Keys with no check at all: every definition publishes its group's key, so nothing is cut off. */
function uncheckedKeys(text: string): Map<string, string> {
    const graph = graphOf(text);
    return byName(graph, keyItemGraph(graph, { salt: 's' }).keys);
}

/** Keys after really checking the text, with the interface hashes the checker's output gives. */
function checkedKeys(text: string): Map<string, string> {
    const graph = graphOf(text);
    const unit = { id: '/a.lm', path: '/a.lm', text };
    const result = analyzeText(unit, {
        sources: new SourceRegistry(),
        // The program has a constant, so it is dual.
        policy: dualMode,
        unitId: UNIT,
    });
    const definitions = new Map<string, AnalysisDefinition>(
        result.executable.map((definition) => [definition.id, definition]),
    );
    return byName(
        graph,
        keyItemGraph(graph, { salt: 's', publish: publishChecked(UNIT, definitions) }).keys,
    );
}

/** The names whose key differs between two maps, including those only one has. */
function changed(before: Map<string, string>, after: Map<string, string>): string[] {
    return [...new Set([...before.keys(), ...after.keys()])]
        .filter((name) => before.get(name) !== after.get(name))
        .sort();
}

const program = `type Pt := { x: Int, y: Int }
impl Pt {
    fn make(x: Int, y: Int) { Pt.{x: x, y: y} }
    fn sum(Pt.{x: x, y: y}) { x + y }
}
const limit = 10
add :: (Int, Int) => Int
fn add(a, b) { a + b }
fn double(x: Int) { add(x, x) }
fn quad(x: Int) { double(double(x)) }
fn scaled(x: Int) { x * limit }
fn tag(x: Int) { x }
fn direct(x: Int) {
    let _ = tag(x)
    7
}
fn indirect(x: Int) { direct(x) }
fn build(x: Int) { Pt.make(x, x) }
fn viaBuild(x: Int) { build(x).sum() }
fn unrelated(x: Int) { x - 1 }
quad(1)
`;

describe('item graph', () => {
    it('groups items in dependency order with what each uses', () => {
        const graph = graphOf(program);
        const group = (name: string) => graph.groups[graph.definedBy.get(`value:${name}`)!]!;
        const kinds = [...new Set(graph.groups.map((g) => g.kind))];
        expect(kinds).toEqual(['types', 'functions', 'use']);
        expect(graph.groups.map((g) => g.kind)).toEqual(
            graph.groups.map((g) => g.kind).sort((a, b) => kinds.indexOf(a) - kinds.indexOf(b)),
        );
        for (const g of graph.groups) for (const need of g.needs) expect(need).toBeLessThan(g.id);
        expect(group('quad').uses.map((u) => refId(u.ref))).toEqual(['value:double']);
        expect(group('scaled').uses.map((u) => refId(u.ref))).toEqual(['value:limit']);
        expect(group('Pt.make').uses.map((u) => refId(u.ref))).toEqual(['type:Pt']);
        // A method call may mean any member of that name, so it uses the local ones.
        expect(group('viaBuild').uses.map((u) => refId(u.ref))).toContain('value:Pt.sum');
        expect(group('viaBuild').external.methods).toEqual(['sum']);
        expect(group('unrelated').uses).toEqual([]);
    });

    it('keeps a recursive group together under one key', () => {
        const text = `fn isEven(n: Int): Bool { if (n == 0) { true } else { isOdd(n - 1) } }
fn isOdd(n: Int): Bool { if (n == 0) { false } else { isEven(n - 1) } }
fn user(n: Int) { isEven(n) }
fn other(n: Int) { n }
`;
        const graph = graphOf(text);
        expect(graph.definedBy.get('value:isEven')).toBe(graph.definedBy.get('value:isOdd'));
        const group = graph.groups[graph.definedBy.get('value:isEven')!]!;
        expect(group.members).toHaveLength(2);
        expect(group.uses).toEqual([]);
    });
});

const modes = [
    ['unchecked', uncheckedKeys],
    ['checked', checkedKeys],
] as const;

describe('item keys', () => {
    for (const [mode, keys] of modes) {
        describe(mode, () => {
            const base = keys(program);

            it('is the same for the same text', () => {
                expect(changed(base, keys(program))).toEqual([]);
            });

            it('ignores whitespace and comments', () => {
                const edited = program
                    .replace(/\n/g, '\n\n   // a comment between items\n')
                    .replace(
                        'fn double(x: Int) { add(x, x) }',
                        'fn double(x: Int) {\n    add( x,\n x ) /* block */\n}',
                    )
                    .replace(
                        'fn tag(x: Int) { x }',
                        '/// a doc line\nfn tag(x: Int) {    x    } // trailing',
                    );
                expect(edited).not.toBe(program);
                expect(changed(base, keys(edited))).toEqual([]);
            });

            it('does not change when an item moves', () => {
                const moved = program
                    .replace('fn unrelated(x: Int) { x - 1 }\n', '')
                    .replace(
                        'fn tag(x: Int) { x }\n',
                        'fn unrelated(x: Int) { x - 1 }\nfn tag(x: Int) { x }\n',
                    );
                expect(moved).not.toBe(program);
                expect(changed(base, keys(moved))).toEqual([]);
            });

            it('changes nothing else when an unrelated item is added', () => {
                const added = program.replace('quad(1)', 'fn extra(x: Int) { x + 100 }\nquad(1)');
                expect(changed(base, keys(added))).toEqual(['value:extra']);
            });

            it('changes nothing else when an unrelated item is removed', () => {
                const removed = program.replace('fn unrelated(x: Int) { x - 1 }\n', '');
                expect(changed(base, keys(removed))).toEqual(['value:unrelated']);
            });

            it('changes the item whose body changed', () => {
                const edited = program.replace(
                    'fn double(x: Int) { add(x, x) }',
                    'fn double(x: Int) { add(add(x, 1), x) }',
                );
                const differing = changed(base, keys(edited));
                expect(differing).toContain('value:double');
                for (const name of ['value:add', 'value:tag', 'value:unrelated', 'type:Pt'])
                    expect(differing).not.toContain(name);
            });

            it('changes a user of a constant when its value changes', () => {
                const edited = program.replace('const limit = 10', 'const limit = 11');
                expect(changed(base, keys(edited))).toEqual(['value:limit', 'value:scaled']);
            });

            it('changes the types, and the members and users that name one', () => {
                const edited = program.replace(
                    'type Pt := { x: Int, y: Int }',
                    'type opaque Pt := { x: Int, y: Int }',
                );
                const differing = changed(base, keys(edited));
                // `build` never names `Pt`, but what it returns is one: through its interface.
                for (const name of [
                    'type:Pt',
                    'value:Pt.make',
                    'value:Pt.sum',
                    'value:build',
                    'value:viaBuild',
                ])
                    expect(differing).toContain(name);
                for (const name of [
                    'value:add',
                    'value:double',
                    'value:quad',
                    'value:tag',
                    'value:unrelated',
                ])
                    expect(differing).not.toContain(name);
            });

            it('changes a type that is made to derive', () => {
                const token = (derive: string) => `type opaque Token := String
impl Token {
${derive}    fn make(text) { Token.(text) }
}
fn unrelated(x: Int) { x - 1 }
`;
                const differing = changed(keys(token('')), keys(token('    derive eq\n')));
                expect(differing).toContain('type:Token');
                expect(differing).not.toContain('value:unrelated');
            });
        });
    }
});

// What an interface hash buys: a change stops at the item whose interface it leaves alone.
describe('early cutoff', () => {
    const base = checkedKeys(program);

    it('stops a body edit at the item, so callers keep their keys', () => {
        const edited = program.replace(
            'fn double(x: Int) { add(x, x) }',
            'fn double(x: Int) { add(add(x, 1), x) }',
        );
        expect(changed(base, checkedKeys(edited))).toEqual(['value:double']);
    });

    it('stops a signature edit that says the same thing at the item', () => {
        const edited = program.replace('fn tag(x: Int) { x }', 'fn tag(x: Int): Int { x }');
        expect(changed(base, checkedKeys(edited))).toEqual(['value:tag']);
    });

    it('carries an interface change to the direct users, and no further', () => {
        const edited = program.replace('fn tag(x: Int) { x }', 'fn tag(x: Int) { "tagged" }');
        // `direct` does not return what `tag` does, so its own interface is the same.
        expect(changed(base, checkedKeys(edited))).toEqual(['value:direct', 'value:tag']);
    });

    it('carries it as far as the interface changes', () => {
        const edited = program.replace(
            'fn scaled(x: Int) { x * limit }',
            'fn scaled(x: Int) { 1.5 }',
        );
        expect(changed(base, checkedKeys(edited))).toEqual(['value:scaled']);
        const chain = (body: string) => `fn first(x: Int) { ${body} }
fn second(x: Int) { first(x) }
fn third(x: Int) { second(x) }
fn fourth(x: Int) { x }
`;
        expect(changed(checkedKeys(chain('x')), checkedKeys(chain('"s"')))).toEqual([
            'value:first',
            'value:second',
            'value:third',
        ]);
    });

    it('does not cut a group off from a member whose body it observes', () => {
        const text = `fn isEven(n: Int): Bool { if (n == 0) { true } else { isOdd(n - 1) } }
fn isOdd(n: Int): Bool { if (n == 0) { false } else { isEven(n - 1) } }
fn user(n: Int) { isEven(n) }
`;
        const keys = checkedKeys(text);
        // The group is one entry; `user` follows its interface, which did not change.
        expect(keys.get('value:isEven')).toBe(keys.get('value:isOdd'));
        expect(changed(keys, checkedKeys(text.replace('isOdd(n - 1)', 'isOdd(n - 2)')))).toEqual([
            'value:isEven',
            'value:isOdd',
        ]);
    });
});

describe('item keys of a derive', () => {
    const source = (doc: string, spacing = ' ') => `${doc}
type Pt :=${spacing}{ x: Int, y: Int }
impl Pt {
    derive eq
    derive schema
}
fn tag(x: Int) { x }
`;
    it('moves with a description, not with where the derive is written', () => {
        const key = (text: string) => uncheckedKeys(text);
        const base = key(source('/// A point'));
        expect(changed(base, key(source('/// A point', '   ')))).toEqual([]);
        expect(changed(base, key('\n\n' + source('/// A point')))).toEqual([]);
        // A plain comment says nothing to the schema; a doc comment is its description.
        expect(changed(base, key(source('// A point')))).toEqual(['value:Pt.schema']);
        expect(changed(base, key(source('/// Another')))).toEqual(['value:Pt.schema']);
        expect(base.has('value:Pt.schema')).toBe(true);
    });
});

describe('names outside the file', () => {
    const text = `fn viaHelper(x: Int) { helper(x) }
fn viaType(x: Remote) { x }
fn plain(x: Int) { x }
fn viaMethod(x: Int) { x.scale(2) }
`;
    const graph = graphOf(text);
    const keys = (external: (kind: string, name: string) => string | undefined) =>
        byName(graph, keyItemGraph(graph, { salt: 's', external: external as never }).keys);

    it('reads what each item uses outside the file', () => {
        const external = (name: string) =>
            graph.groups[graph.definedBy.get(`value:${name}`)!]!.external;
        expect(external('viaHelper').values).toEqual(['helper']);
        expect(external('viaType').types).toContain('Remote');
        expect(external('viaMethod').methods).toEqual(['scale']);
        expect(external('plain').values).toEqual([]);
    });

    it('changes only the users of a name when what it publishes changes', () => {
        const hashes =
            (helper: string, remote: string, scale: string) => (kind: string, name: string) =>
                (
                    { 'value:helper': helper, 'type:Remote': remote, 'method:scale': scale } as {
                        [id: string]: string;
                    }
                )[`${kind}:${name}`];
        const base = keys(hashes('a', 'b', 'c'));
        expect(changed(base, keys(hashes('a', 'b', 'c')))).toEqual([]);
        expect(changed(base, keys(hashes('x', 'b', 'c')))).toEqual(['value:viaHelper']);
        expect(changed(base, keys(hashes('a', 'x', 'c')))).toEqual(['value:viaType']);
        expect(changed(base, keys(hashes('a', 'b', 'x')))).toEqual(['value:viaMethod']);
    });

    it('takes a salt for everything else that can change a check', () => {
        const other = byName(graph, keyItemGraph(graph, { salt: 't' }).keys);
        const base = byName(graph, keyItemGraph(graph, { salt: 's' }).keys);
        expect(changed(base, other)).toHaveLength(base.size);
    });
});

describe('interface hashes', () => {
    const signatures = (text: string) => {
        const result = analyzeText(
            { id: '/a.lm', path: '/a.lm', text },
            { sources: new SourceRegistry(), policy: dualMode, unitId: UNIT },
        );
        return new Map(
            result.elaborations.map((e) => [e.id.slice(`${UNIT}/definition/`.length), e.signature]),
        );
    };

    it('does not depend on what a definition or its variables are called', () => {
        const found = signatures('fn a(f) { f(1) }\nfn b(g) { g(1) }\nfn c(g) { g(true) }');
        expect(interfaceFingerprint(found.get('a')!)).toBe(interfaceFingerprint(found.get('b')!));
        expect(interfaceFingerprint(found.get('a')!)).not.toBe(
            interfaceFingerprint(found.get('c')!),
        );
    });

    it('tells apart definitions that differ only in what they take or perform', () => {
        const found = signatures(
            'fn plain(f: (Int) => Int) { f(1) }\nfn open(f) { f(1) }\nfn ints(x: Int) { x }\nfn unit(x: Int) { () }',
        );
        const hashes = new Set([...found.values()].map((s) => interfaceFingerprint(s)));
        expect(hashes.size).toBe(found.size);
    });

    it('distinguishes shared and owned results of the same type', () => {
        const found = signatures('a :: () => Int\nfn a() { 1 }\nb :: () => mut Int\nfn b() { 1 }');
        expect(interfaceFingerprint(found.get('a')!)).not.toBe(
            interfaceFingerprint(found.get('b')!),
        );
    });

    it('includes what the types it names are now', () => {
        const signature: InterfaceShape = {
            quantified: [],
            type: { tag: 'con', name: 'T', args: [] },
        };
        const hash = (known: string | undefined) =>
            interfaceFingerprint(signature, (name) => (name === 'T' ? known : undefined));
        expect(hash('one')).not.toBe(hash('two'));
        expect(hash('one')).toBe(hash('one'));
        // A name nothing knows (the prelude's) takes no part.
        expect(hash(undefined)).toBe(interfaceFingerprint(signature));
    });

    it('is nothing for a definition that is not checked', () => {
        const recovered = { kind: 'trapped' } as unknown as AnalysisDefinition;
        expect(definitionInterfaceFingerprint(recovered)).toBeUndefined();
    });

    it('is a definition identity that the keys can be looked up by', () => {
        expect(definitionIdentity(UNIT, 'Pt.make')).toBe('unit/definition/Pt.make');
    });
});
