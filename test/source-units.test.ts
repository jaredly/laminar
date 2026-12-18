import { expect, it } from 'bun:test';
import { SourceRegistry } from '../src/sources.ts';
import { declarationIdentity, definitionIdentity, unitIdentity } from '../src/frontend/identity.ts';
import { checkSource, CompileError } from './backend/checked-source.ts';
import { backendError } from '../src/frontend/unit-check.ts';
import { analyzeText } from './unit-items.ts';
import { lowerTypedProgram } from '../src/typed-ir/lower-typed.ts';
import { BackendDiagnostic } from '../src/backend/target.ts';
import { pureMode } from '../src/frontend/mode.ts';
import { rootDefinition } from './root-identity.ts';

const a = { id: 'canonical/a', path: 'A.lm', text: 'fn a() { missingA }' };
const b = { id: 'canonical/b', path: 'B.lm', text: 'fn b() { missingB }' };

it('keeps equal offsets and related marks in their own sources', () => {
    const sources = new SourceRegistry([a, b]);
    const error = CompileError.inSources(sources, [
        {
            stage: 'type',
            code: 'example',
            message: 'two files',
            primary: { sourceId: a.id, span: { start: 9, end: 17 } },
            related: [{ sourceId: b.id, span: { start: 9, end: 17 }, label: 'other file' }],
            help: [],
        },
    ]);
    expect(error.render()).toContain('A.lm:1:10');
    expect(error.render()).toContain('B.lm:1:10');
    expect(error.render()).toContain('missingA');
    expect(error.render()).toContain('missingB');
    expect(error.format()).toStartWith('A.lm:1:10:');
});

it('attributes analyzer failures to the explicit source identity', () => {
    for (const source of [a, b]) {
        try {
            analyzeText(source, { sources: new SourceRegistry([a, b]), policy: pureMode });
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            expect((error as CompileError).render()).toContain(source.path);
            expect((error as CompileError).diagnostics[0]!.primary?.sourceId).toBe(source.id);
            continue;
        }
        throw Error('expected failure');
    }
});

it('maps backend origins to the unit that supplied them', () => {
    const source = { ...b, text: 'fn b() { 42 }\nb()' };
    const sources = new SourceRegistry([a, source]);
    const checked = analyzeText(source, { sources, policy: pureMode });
    const program = lowerTypedProgram(
        checked.elaborations,
        checked.imports,
        undefined,
        checked.runtimeAuthority,
    );
    const origin = program.units[0]!.origins.find((o) => o.loc === 9)!;
    expect(origin.sourceId).toBe(b.id);
    const error = backendError(
        new BackendDiagnostic('example', 'failed', origin.id),
        sources,
        program,
    );
    expect(error.render()).toContain('B.lm:1:10');
    expect(error.render()).toContain('42');
    expect(error.render()).not.toContain('missingA');
});

it('encodes declaration paths and source identities injectively', () => {
    expect(unitIdentity('a/b')).not.toBe(unitIdentity('a%2Fb'));
    expect(declarationIdentity('a', ['B.C'])).not.toBe(declarationIdentity('a', ['B', 'C']));
    expect(declarationIdentity('a/B', ['C'])).not.toBe(declarationIdentity('a', ['B', 'C']));
    expect(declarationIdentity('a', ['T'])).not.toBe(declarationIdentity('b', ['T']));
    expect(definitionIdentity('unit', 'Stack.push')).toBe('unit/definition/Stack.push');
});

it('returns checked metadata and keeps imported definitions out of native imports', () => {
    const sources = new SourceRegistry();
    const first = analyzeText(
        { id: 'a', path: 'A.lm', text: 'fn helper(x) { x }' },
        { sources, policy: pureMode },
    );
    const second = analyzeText(
        { id: 'b', path: 'B.lm', text: 'helper(1)' },
        {
            sources,
            policy: pureMode,
            interfaces: [first.interface],
        },
    );
    expect(first.interface.values.get('helper')?.definition).toBe(
        definitionIdentity(unitIdentity('a'), 'helper'),
    );
    expect(second.imports.some((i) => i.definition === 'native/helper')).toBe(false);
    expect(
        second.elaborations[0]!.instantiations.some(
            (i) => i.definition === first.interface.values.get('helper')!.definition,
        ),
    ).toBe(true);
});

it('gives a single file the identities of a one-unit graph', () => {
    const program = checkSource('fn id(x) { x }\nid(1)');
    expect(program.units[0]!.definition).toBe(rootDefinition('id'));
    // A single file is the one-unit graph, so its origins name the root source.
    expect(program.units[0]!.origins.every((o) => o.sourceId === 'source')).toBe(true);
});

it('does not silently replace an already registered source with different contents', () => {
    const sources = new SourceRegistry([a]);
    sources.add({ ...a, path: 'alias/A.lm' });
    expect(sources.get(a.id).path).toBe('A.lm');
    expect(() => sources.add({ ...a, text: '42' })).toThrow('conflicting contents');
});

it('maps equal backend offsets in a combined program without mixing excerpts', () => {
    const sources = new SourceRegistry();
    const left = analyzeText(
        { id: 'left', path: 'Left.lm', text: 'fn f() { 41 }' },
        { sources, policy: pureMode },
    );
    const right = analyzeText(
        { id: 'right', path: 'Right.lm', text: 'fn f() { 42 }' },
        { sources, policy: pureMode },
    );
    const program = lowerTypedProgram(
        [...left.elaborations, ...right.elaborations],
        left.imports,
        undefined,
        left.runtimeAuthority,
    );
    for (const [index, own, other] of [
        [0, '41', '42'],
        [1, '42', '41'],
    ] as const) {
        const origin = program.units[index]!.origins.find((o) => o.loc === 9)!;
        const rendered = backendError(
            new BackendDiagnostic('example', 'failed', origin.id),
            sources,
            program,
        ).render();
        expect(rendered).toContain(own);
        expect(rendered).not.toContain(other);
    }
});

it('keeps checked snapshots independent and does not re-export imported metadata', () => {
    const sources = new SourceRegistry();
    const first = analyzeText(
        { id: 'first', path: 'First.lm', text: 'type First := Int\nfn f(x) { x }' },
        { sources, policy: pureMode },
    );
    const second = analyzeText(
        { id: 'second', path: 'Second.lm', text: 'f(1)' },
        { sources, policy: pureMode, interfaces: [first.interface] },
    );
    expect(second.interface.values.size).toBe(0);
    expect(second.interface.types.size).toBe(0);
    expect(second.interface.constructors.size).toBe(0);
    expect(first.interface.types.has('First')).toBe(true);
});
