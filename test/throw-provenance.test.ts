import { describe, expect, it } from 'bun:test';
import {
    provenancePathLimit,
    throwProvenanceLeaves,
    throwProvenancePaths,
    throwProvenanceSites,
    type CalleeRef,
    type DefinitionProvenance,
    type ThrowProvenanceGraph,
    type ThrowSite,
} from '../src/throw-provenance.ts';

const id = (name: string) => `unit/definition/${name}`;
const ref = (name: string): CalleeRef => ({ kind: 'definition', id: id(name), name });
const throwSite = (loc: number): ThrowSite => ({ kind: 'throw', loc, line: loc, column: 1 });
const callSite = (loc: number, callee: CalleeRef): ThrowSite => ({
    kind: 'call',
    loc,
    line: loc,
    column: 1,
    callee,
});
const node = (name: string, sites: ThrowSite[], caseName = 'E'): DefinitionProvenance => ({
    id: id(name),
    name,
    cases: [{ name: caseName, sites }],
});
const graph = (...definitions: DefinitionProvenance[]): ThrowProvenanceGraph => ({ definitions });

describe('throwProvenancePaths', () => {
    it('ends a direct throw at its site', () => {
        const paths = throwProvenancePaths(graph(node('f', [throwSite(5)])), id('f'), 'E');
        expect(paths).toEqual([
            {
                case: 'E',
                steps: [{ owner: id('f'), site: throwSite(5) }],
                end: { kind: 'throw', definition: id('f') },
            },
        ]);
    });

    it('follows a chain from caller to thrower', () => {
        const paths = throwProvenancePaths(
            graph(
                node('gamma', [callSite(30, ref('beta'))]),
                node('beta', [callSite(20, ref('alpha'))]),
                node('alpha', [throwSite(10)]),
            ),
            id('gamma'),
            'E',
        );
        expect(paths).toHaveLength(1);
        expect(paths[0]!.steps.map((step) => step.owner)).toEqual([
            id('gamma'),
            id('beta'),
            id('alpha'),
        ]);
        expect(paths[0]!.steps.map((step) => step.site.kind)).toEqual(['call', 'call', 'throw']);
        expect(paths[0]!.end).toEqual({ kind: 'throw', definition: id('alpha') });
    });

    it('reports a path per throw site and per call', () => {
        const twoThrows = throwProvenancePaths(
            graph(node('f', [throwSite(3), throwSite(9)])),
            id('f'),
            'E',
        );
        expect(twoThrows).toHaveLength(2);

        const diamond = throwProvenancePaths(
            graph(
                node('f', [callSite(4, ref('g')), callSite(8, ref('g'))]),
                node('g', [throwSite(12)]),
            ),
            id('f'),
            'E',
        );
        expect(diamond).toHaveLength(2);
        expect(diamond.map((path) => path.steps[0]!.site.loc)).toEqual([4, 8]);
        for (const path of diamond)
            expect(path.end).toEqual({ kind: 'throw', definition: id('g') });
    });

    it('stops at builtin and imported callees', () => {
        const paths = throwProvenancePaths(
            graph(
                node('f', [
                    callSite(1, { kind: 'builtin', id: 'native/panic', name: 'panic' }),
                    callSite(2, { kind: 'imported', id: 'other/definition/io', name: 'io' }),
                ]),
            ),
            id('f'),
            'E',
        );
        expect(paths.map((path) => path.end)).toEqual([
            { kind: 'builtin', id: 'native/panic', name: 'panic' },
            { kind: 'imported', id: 'other/definition/io', name: 'io' },
        ]);
    });

    it('ends a declared-only case with no throw site', () => {
        const paths = throwProvenancePaths(
            graph(node('f', [callSite(2, ref('g'))]), {
                id: id('g'),
                name: 'g',
                cases: [{ name: 'E', sites: [] }],
            }),
            id('f'),
            'E',
        );
        expect(paths).toEqual([
            {
                case: 'E',
                steps: [{ owner: id('f'), site: callSite(2, ref('g')) }],
                end: { kind: 'declared', definition: id('g') },
            },
        ]);
    });

    it('treats a definition absent from the graph as declared', () => {
        expect(throwProvenancePaths(graph(), id('missing'), 'E')).toEqual([
            { case: 'E', steps: [], end: { kind: 'declared', definition: id('missing') } },
        ]);
    });

    it('ends at a callback when the callee does not list the case', () => {
        const calls = graph(node('f', [callSite(2, ref('g'))]), node('g', [], 'Other'));
        const end = { kind: 'callback', definition: id('g') } as const;
        expect(throwProvenancePaths(calls, id('f'), 'E').map((path) => path.end)).toEqual([end]);
        expect(throwProvenanceLeaves(calls, id('f'), 'E')).toEqual([
            { end, owner: id('g'), count: 1 },
        ]);
    });

    it('terminates recursion at a cycle leaf', () => {
        const paths = throwProvenancePaths(
            graph(node('f', [callSite(1, ref('g'))]), node('g', [callSite(2, ref('f'))])),
            id('f'),
            'E',
        );
        expect(paths).toHaveLength(1);
        expect(paths[0]!.steps.map((step) => step.owner)).toEqual([id('f'), id('g')]);
        expect(paths[0]!.end).toEqual({ kind: 'cycle', definition: id('f') });
    });

    it('ends an anonymous callee at unknown', () => {
        const paths = throwProvenancePaths(
            graph(node('f', [callSite(1, { kind: 'unknown', name: 'g' })])),
            id('f'),
            'E',
        );
        expect(paths[0]!.end).toEqual({ kind: 'unknown', name: 'g' });
    });

    it('caps a wide graph at the path limit', () => {
        const sites = Array.from({ length: provenancePathLimit + 25 }, (_, at) =>
            callSite(at, ref('g')),
        );
        const paths = throwProvenancePaths(
            graph(node('f', sites), node('g', [throwSite(0)])),
            id('f'),
            'E',
        );
        expect(paths).toHaveLength(provenancePathLimit);
    });
});

describe('throwProvenanceSites', () => {
    it('reports only the immediate sites of the definition', () => {
        const sites = throwProvenanceSites(
            graph(node('f', [callSite(4, ref('g'))]), node('g', [throwSite(9)])),
            id('f'),
            'E',
        );
        expect(sites).toEqual([callSite(4, ref('g'))]);
    });
});

describe('throwProvenanceLeaves', () => {
    it('collapses routes that reach the same final call', () => {
        const leaves = throwProvenanceLeaves(
            graph(
                node('f', [callSite(4, ref('g')), callSite(8, ref('g'))]),
                node('g', [throwSite(12)]),
            ),
            id('f'),
            'E',
        );
        expect(leaves).toEqual([
            {
                end: { kind: 'throw', definition: id('g') },
                site: throwSite(12),
                owner: id('g'),
                count: 2,
            },
        ]);
    });

    it('keeps distinct final calls apart', () => {
        const leaves = throwProvenanceLeaves(
            graph(
                node('f', [
                    callSite(1, { kind: 'builtin', id: 'native/panic', name: 'panic' }),
                    callSite(2, { kind: 'builtin', id: 'native//', name: '/' }),
                ]),
            ),
            id('f'),
            'E',
        );
        expect(leaves.map((leaf) => leaf.end)).toEqual([
            { kind: 'builtin', id: 'native/panic', name: 'panic' },
            { kind: 'builtin', id: 'native//', name: '/' },
        ]);
    });

    it('attributes a declared leaf to the declared definition', () => {
        const leaves = throwProvenanceLeaves(
            graph(node('f', [callSite(2, ref('g'))]), {
                id: id('g'),
                name: 'g',
                cases: [{ name: 'E', sites: [] }],
            }),
            id('f'),
            'E',
        );
        expect(leaves).toEqual([
            { end: { kind: 'declared', definition: id('g') }, owner: id('g'), count: 1 },
        ]);
    });
});
