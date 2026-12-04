/**
 * Why a definition's type says it can throw a case: the call sites and `throw`s that lead
 * from the definition to the place a case actually arises. This is compile-time provenance
 * for the source being inspected, not a runtime stack trace.
 *
 * The graph is a plain, structured-clone-safe DTO keyed by stable definition identities, so
 * the view can follow it without matching names.
 */
import { locate } from './diagnostics.ts';
import type { CheckedInterface } from './frontend/check.ts';
import type { DefinitionId, Elaboration } from './frontend/elaborated.ts';
import type { PassedValue, ThrowSighting } from './throws.ts';

export type { DefinitionId } from './frontend/elaborated.ts';

/** A call edge's target, resolved by identity. */
export type CalleeRef =
    | { kind: 'definition'; id: DefinitionId; name: string }
    | { kind: 'builtin'; id: DefinitionId; name: string }
    | { kind: 'imported'; id: DefinitionId; name: string }
    | { kind: 'unknown'; name?: string };

/** A function handed to a call: one with an identity, or a closure with its own sites. */
export type PassedRef = CalleeRef | { kind: 'inline'; sites: ThrowSite[] };

/** One immediate place a case was seen in a definition. */
export type ThrowSite =
    | { kind: 'throw'; loc: number; line: number; column: number }
    | { kind: 'rethrow'; loc: number; line: number; column: number }
    | { kind: 'call'; loc: number; line: number; column: number; callee: CalleeRef }
    /** A call that the case reaches through a function it is given. */
    | {
          kind: 'pass';
          loc: number;
          line: number;
          column: number;
          /** What is given the function. Absent when the dependency itself is called. */
          receiver?: CalleeRef;
          /** The name it is injected as, when it is not an argument. */
          dependency?: string;
          value: PassedRef;
      };

/** One case in a definition's throws row. */
export type ThrowCaseProvenance = {
    /** Row label, e.g. `Panic`. */
    name: string;
    /** Every immediate sighting. Empty for a declared-only case. */
    sites: ThrowSite[];
};

/** One graph node. */
export type DefinitionProvenance = {
    id: DefinitionId;
    /** Display name, e.g. `f`. */
    name: string;
    /** Every case in the definition's closed throws row, in printed order. */
    cases: ThrowCaseProvenance[];
};

/** Plain, structured-clone-safe graph. The traversal helper indexes it. */
export type ThrowProvenanceGraph = {
    definitions: DefinitionProvenance[];
};

/** Where a route ends. */
export type ProvenanceEnd =
    | { kind: 'throw'; definition: DefinitionId }
    | { kind: 'rethrow'; definition: DefinitionId }
    | { kind: 'builtin'; id: DefinitionId; name: string }
    | { kind: 'imported'; id: DefinitionId; name: string }
    | { kind: 'declared'; definition: DefinitionId }
    /** The definition's type does not list the case: it comes from how its callbacks meet. */
    | { kind: 'callback'; definition: DefinitionId }
    | { kind: 'cycle'; definition: DefinitionId }
    | { kind: 'unknown'; name?: string };

/** One hop on a route: a site and the definition whose body contains it. */
export type ProvenanceStep = {
    /** The definition whose body the site is in. */
    owner: DefinitionId;
    site: ThrowSite;
};

/** One route from the queried definition to a leaf. Steps are root-to-leaf. */
export type ProvenancePath = {
    case: string;
    steps: ProvenanceStep[];
    end: ProvenanceEnd;
};

/** A route's end, deduplicated across routes that reach the same final site. */
export type ProvenanceLeaf = {
    end: ProvenanceEnd;
    /** The final site, when the leaf is reached through a call or throw. */
    site?: ThrowSite;
    /** The definition whose body holds `site`, or the one the end is about. */
    owner?: DefinitionId;
    /** How many routes reach this same leaf. */
    count: number;
};

/** How many routes a single query reports, so a diamond-shaped recursion stays legible. */
export const provenancePathLimit = 100;

/** The immediate places `definition` sees `caseName`, without following calls. */
export function throwProvenanceSites(
    graph: ThrowProvenanceGraph,
    definition: DefinitionId,
    caseName: string,
): ThrowSite[] {
    return (
        graph.definitions
            .find((node) => node.id === definition)
            ?.cases.find((entry) => entry.name === caseName)?.sites ?? []
    );
}

/**
 * The distinct places routes end. Several routes through the same final call collapse into
 * one leaf, so a diamond does not repeat the same throw or builtin call.
 */
export function throwProvenanceLeaves(
    graph: ThrowProvenanceGraph,
    definition: DefinitionId,
    caseName: string,
): ProvenanceLeaf[] {
    const leaves = new Map<string, ProvenanceLeaf>();
    for (const path of throwProvenancePaths(graph, definition, caseName)) {
        const end = path.end;
        const last = path.steps.at(-1);
        // Declared, callback and cycle ends are about a definition, not a line; every route
        // to one is the same leaf. Other ends name the exact final call or throw.
        const identity =
            'id' in end ? end.id : 'definition' in end ? end.definition : (end.name ?? '');
        const site =
            end.kind === 'declared' || end.kind === 'callback' || end.kind === 'cycle'
                ? undefined
                : last?.site;
        const key = `${end.kind}\0${identity}\0${site?.loc ?? ''}`;
        const found = leaves.get(key);
        if (found) {
            found.count += 1;
            continue;
        }
        // A throw or rethrow site belongs to the definition the route ended in; a cycle or
        // declared leaf names the definition the message is about.
        const owner = 'definition' in end ? end.definition : last?.owner;
        const leaf: ProvenanceLeaf = { end, count: 1 };
        if (site) leaf.site = site;
        if (owner !== undefined) leaf.owner = owner;
        leaves.set(key, leaf);
    }
    return [...leaves.values()];
}

/** Build the graph from one checked source file. */
export function buildThrowProvenance(input: {
    source: string;
    elaborations: readonly Elaboration[];
    /** `iface.values`; supplies each definition's scheme and closed throws cases. */
    values: CheckedInterface['values'];
    /** Raw sightings from the checker, keyed by elaboration id. */
    sightings: ReadonlyMap<DefinitionId, ReadonlyMap<string, readonly ThrowSighting[]>>;
}): ThrowProvenanceGraph {
    const { source, elaborations, values, sightings } = input;
    const local = new Set<string>(elaborations.map((elaboration) => elaboration.id));
    const listed = new Map<DefinitionId, { name: string; cases: string[] }>();
    for (const elaboration of elaborations) {
        const ast = elaboration.source;
        if (ast.type !== 'fn' || !ast.name) continue;
        const body = values.get(ast.name)?.scheme.body;
        // An open row still contributes the cases it names; the inspector only abbreviates
        // closed rows, but a route from one of the named cases is still real.
        const fields =
            body?.tag === 'fn' && body.throws?.tag === 'record' ? body.throws.fields : [];
        listed.set(elaboration.id, { name: ast.name, cases: fields.map((field) => field.name) });
    }
    const context: SiteContext = { source, local, listed, sightings };
    const definitions = [...listed].map(([id, { name, cases }]) => ({
        id,
        name,
        cases: cases.map((caseName) => ({
            name: caseName,
            sites: sitesOf(context, sightings.get(id)?.get(caseName) ?? [], caseName),
        })),
    }));
    return { definitions };
}

type SiteContext = {
    source: string;
    local: ReadonlySet<string>;
    /** The functions of the source, with the cases their types list. */
    listed: ReadonlyMap<DefinitionId, { cases: readonly string[] }>;
    sightings: ReadonlyMap<DefinitionId, ReadonlyMap<string, readonly ThrowSighting[]>>;
};

function sitesOf(
    context: SiteContext,
    seen: readonly ThrowSighting[],
    caseName: string,
): ThrowSite[] {
    return seen
        .flatMap((sighting) => throwSites(context, sighting, caseName))
        .sort((a, b) => a.loc - b.loc);
}

/**
 * A call is a site of its own if what is called throws the case itself, and a `pass` for
 * each function given to it that does. With neither, the call is all that is known.
 */
function throwSites(
    context: SiteContext,
    sighting: ThrowSighting,
    caseName: string,
): ThrowSite[] {
    const { loc } = sighting;
    const at = { loc, ...locate(context.source, loc) };
    if (sighting.kind !== 'call') return [{ kind: sighting.kind, ...at }];
    const callee = classify(sighting.callee, context.local);
    const passes = (sighting.passed ?? []).flatMap(({ value, dependency }): ThrowSite[] => {
        const passed = passedRef(context, value, caseName);
        if (!passed) return [];
        return [
            {
                kind: 'pass',
                ...at,
                ...(sighting.direct ? {} : { receiver: callee }),
                ...(dependency !== undefined ? { dependency } : {}),
                value: passed,
            },
        ];
    });
    const itself =
        !passes.length ||
        (!sighting.direct &&
            (callee.kind === 'definition'
                ? !!context.sightings.get(callee.id)?.get(caseName)?.length
                : !!sighting.own?.includes(caseName)));
    return itself ? [{ kind: 'call', ...at, callee }, ...passes] : passes;
}

/** The function given, if the case can come out of it. */
function passedRef(
    context: SiteContext,
    value: PassedValue,
    caseName: string,
): PassedRef | undefined {
    if (value.kind === 'inline') {
        const sites = sitesOf(context, value.sightings.get(caseName) ?? [], caseName);
        return sites.length ? { kind: 'inline', sites } : undefined;
    }
    if (value.kind === 'named') {
        const found = context.listed.get(value.definition);
        if (found)
            return found.cases.includes(caseName)
                ? { kind: 'definition', id: value.definition, name: value.name }
                : undefined;
    }
    if (!value.cases.includes(caseName)) return undefined;
    if (value.kind === 'other') return classify(value.name ? { name: value.name } : undefined, context.local);
    const callee = classify(value, context.local);
    // A local value that is not a function has no node to follow.
    return callee.kind === 'definition' ? { kind: 'unknown', name: value.name } : callee;
}

function classify(
    callee: { name: string; definition?: string } | undefined,
    local: ReadonlySet<string>,
): CalleeRef {
    if (!callee?.definition)
        return { kind: 'unknown', ...(callee?.name ? { name: callee.name } : {}) };
    const name = callee.name;
    const definition = callee.definition;
    if (definition.startsWith('native/') || definition.startsWith('constructor/'))
        return { kind: 'builtin', id: definition, name };
    if (local.has(definition)) return { kind: 'definition', id: definition, name };
    return { kind: 'imported', id: definition, name };
}

/**
 * Every route from `definition` to where `caseName` arises. Depth-first, with a visited set
 * so recursion terminates at a `cycle` leaf. A `pass` leads to the function given, not to
 * what is given it. A definition that lists the case but never throws it ends at
 * `declared`, and one that is called but does not list it at `callback`; a named callee
 * with no stable identity ends at `unknown`.
 */
export function throwProvenancePaths(
    graph: ThrowProvenanceGraph,
    definition: DefinitionId,
    caseName: string,
): ProvenancePath[] {
    const byId = new Map(graph.definitions.map((node) => [node.id, node]));
    const paths: ProvenancePath[] = [];
    const visit = (
        id: DefinitionId,
        steps: ProvenanceStep[],
        visited: ReadonlySet<DefinitionId>,
    ): void => {
        if (paths.length >= provenancePathLimit) return;
        const node = byId.get(id);
        const entry = node?.cases.find((candidate) => candidate.name === caseName);
        const sites = entry?.sites ?? [];
        if (!sites.length) {
            const kind = node && !entry ? 'callback' : 'declared';
            paths.push({ case: caseName, steps, end: { kind, definition: id } });
            return;
        }
        follow(id, sites, steps, visited);
    };
    /** Follow sites found in `id`'s body, which includes the closures written in it. */
    const follow = (
        id: DefinitionId,
        sites: readonly ThrowSite[],
        steps: ProvenanceStep[],
        visited: ReadonlySet<DefinitionId>,
    ): void => {
        for (const site of sites) {
            if (paths.length >= provenancePathLimit) return;
            const step: ProvenanceStep = { owner: id, site };
            const route = [...steps, step];
            if (site.kind === 'throw' || site.kind === 'rethrow') {
                paths.push({
                    case: caseName,
                    steps: route,
                    end: { kind: site.kind, definition: id },
                });
                continue;
            }
            const callee = site.kind === 'call' ? site.callee : site.value;
            if (callee.kind === 'inline') follow(id, callee.sites, route, visited);
            else if (callee.kind === 'builtin' || callee.kind === 'imported')
                paths.push({
                    case: caseName,
                    steps: route,
                    end: { kind: callee.kind, id: callee.id, name: callee.name },
                });
            else if (callee.kind === 'unknown')
                paths.push({
                    case: caseName,
                    steps: route,
                    end: { kind: 'unknown', ...(callee.name ? { name: callee.name } : {}) },
                });
            else if (visited.has(callee.id))
                paths.push({
                    case: caseName,
                    steps: route,
                    end: { kind: 'cycle', definition: callee.id },
                });
            else visit(callee.id, route, new Set([...visited, callee.id]));
        }
    };
    visit(definition, [], new Set([definition]));
    return paths;
}
