import React from 'react';
import type { ThrowProvenanceGraph, ThrowSite, TopLevelItem } from '../src/compiler-core.ts';
import {
    throwProvenanceLeaves,
    throwProvenancePaths,
    throwProvenanceSites,
} from '../src/compiler-core.ts';
import { declaredOnlyLabel, leafLabel, siteLabel, type CaseKind } from './throw-labels.ts';

export function InferredTypes({
    items,
    throwProvenance,
    effectProvenance,
    expanded,
    onToggle,
    onJump,
}: {
    items: TopLevelItem[];
    throwProvenance: ThrowProvenanceGraph;
    effectProvenance: ThrowProvenanceGraph;
    expanded: ReadonlySet<string>;
    onToggle: (key: string) => void;
    /** Present only for the active document; rows without it are plain text, not buttons. */
    onJump?: (offset: number) => void;
}) {
    return (
        <ol className="types-list">
            {items.map((item, index) => {
                const key = `${item.name}:${item.loc}`;
                const lists: AbbreviatedList[] = [
                    {
                        key: `${key}:errors`,
                        kind: 'error',
                        span: item.throwsSpan,
                        title: 'Show thrown errors',
                        graph: throwProvenance,
                        cases: item.throws ?? [],
                    },
                    {
                        key: `${key}:effects`,
                        kind: 'effect',
                        span: item.effectsSpan,
                        title: 'Show effects',
                        graph: effectProvenance,
                        cases: (item.effects ?? []).map((name) => ({ name, type: name })),
                    },
                ];
                /** The type, with each abbreviation made a button. */
                const signature: React.ReactNode[] = [];
                let written = 0;
                for (const list of lists) {
                    if (!list.span) continue;
                    const [start, end] = list.span;
                    signature.push(
                        item.type.slice(written, start),
                        <button
                            key={list.key}
                            className={`type-abbreviation ${list.kind}`}
                            title={list.title}
                            aria-expanded={expanded.has(list.key)}
                            onClick={(event) => {
                                event.stopPropagation();
                                onToggle(list.key);
                            }}
                            onKeyDown={(event) => event.stopPropagation()}
                        >
                            {item.type.slice(start, end)}
                        </button>,
                    );
                    written = end;
                }
                signature.push(item.type.slice(written));
                return (
                    <li key={`${index}-${item.loc}`}>
                        {item.description && (
                            <div className="type-description">{item.description}</div>
                        )}
                        <div
                            className={`type-item${onJump ? ' jump' : ''}`}
                            {...(onJump
                                ? {
                                      role: 'button',
                                      tabIndex: 0,
                                      title: `Jump to ${item.name} in the source`,
                                      onClick: () => onJump(item.loc),
                                      onKeyDown: (event: React.KeyboardEvent) => {
                                          if (event.key === 'Enter' || event.key === ' ') {
                                              event.preventDefault();
                                              onJump(item.loc);
                                          }
                                      },
                                  }
                                : {})}
                        >
                            <span className={`type-kind ${item.kind}`}>
                                {item.kind === 'entry'
                                    ? 'expr'
                                    : item.kind === 'constant'
                                      ? 'const'
                                      : 'fn'}
                            </span>
                            <span className="type-name">{item.name}</span>
                            <span className="type-signature">{signature}</span>
                        </div>
                        {lists.map(
                            (list) =>
                                list.span &&
                                onJump &&
                                expanded.has(list.key) && (
                                    <CaseRoutes
                                        key={list.key}
                                        list={list}
                                        id={item.id}
                                        onJump={onJump}
                                    />
                                ),
                        )}
                    </li>
                );
            })}
        </ol>
    );
}

/** One name in a REPL scope section: a prompt declaration or a prelude binding. */
export type ScopeEntry = {
    name: string;
    kind?: string;
    type?: string;
    /** For an import: the module the alias points at. */
    from?: string;
};

const scopeKindLabels: Record<string, string> = {
    function: 'fn',
    constant: 'const',
    type: 'type',
    entry: 'expr',
};

/**
 * A REPL scope section rendered with the same rows as the inferred types, without provenance or
 * jump-to-source: the rows are plain `div`s, never buttons.
 */
export function ScopeEntries({
    entries,
    label,
}: {
    entries: readonly ScopeEntry[];
    /** A subheading within the section, e.g. the prelude's Types and Terms. */
    label?: string;
}) {
    return (
        <div className="type-entries">
            {label && <div className="types-subhead">{label}</div>}
            <ol className="types-list">
                {entries.map((entry, index) => (
                    <li key={`${index}-${entry.name}`}>
                        <div className="type-item">
                            {entry.kind && (
                                <span className={`type-kind ${entry.kind}`}>
                                    {scopeKindLabels[entry.kind] ?? entry.kind}
                                </span>
                            )}
                            <span className="type-name">{entry.name}</span>
                            <span className="type-signature">
                                {entry.from
                                    ? `from ${entry.from}`
                                    : entry.type
                                      ? `: ${entry.type}`
                                      : ''}
                            </span>
                        </div>
                    </li>
                ))}
            </ol>
        </div>
    );
}

/** What one `[N ...]` abbreviation stands for. */
type AbbreviatedList = {
    key: string;
    kind: CaseKind;
    span?: [number, number];
    title: string;
    graph: ThrowProvenanceGraph;
    cases: { name: string; type: string }[];
};

/** The cases of an opened abbreviation, each with the routes to where it arises. */
function CaseRoutes({
    list: { kind, graph, cases },
    id,
    onJump,
}: {
    list: AbbreviatedList;
    id: TopLevelItem['id'];
    onJump: (offset: number) => void;
}) {
    const [expandedCase, setExpandedCase] = React.useState<string | null>(null);
    /** Whether the open case is showing final sites rather than immediate ones. */
    const [showLeaves, setShowLeaves] = React.useState(false);
    const names = new Map(graph.definitions.map((definition) => [definition.id, definition.name]));
    return (
        <ul className={`type-cases ${kind}`}>
            {cases.map((listed) => {
                const caseOpen = expandedCase === listed.name;
                const paths = id ? throwProvenancePaths(graph, id, listed.name) : [];
                const sites = id ? throwProvenanceSites(graph, id, listed.name) : [];
                const leaves = id ? throwProvenanceLeaves(graph, id, listed.name) : [];
                const declaredOnly =
                    paths.length > 0 && paths.every((path) => path.end.kind === 'declared');
                const count = declaredOnly
                    ? declaredOnlyLabel(kind)
                    : `${paths.length} route${paths.length === 1 ? '' : 's'}`;
                // A toggle only helps when a route leaves this body or ends somewhere other
                // than the immediate site it shows.
                const canToggle = paths.some(
                    (path) =>
                        path.steps.length > 1 ||
                        ['declared', 'callback', 'cycle', 'parameter'].includes(path.end.kind),
                );
                const siteButton = (
                    owner: string,
                    site: ThrowSite,
                    routes: number = 1,
                    ending?: string,
                ) => (
                    <button
                        className="type-site"
                        title="Jump to this site"
                        onClick={() => onJump(site.loc)}
                    >
                        <span className="type-site-line">line {site.line}</span>
                        {ending ?? siteLabel(owner, site, names)}
                        {routes > 1 && <span className="type-route-count">×{routes}</span>}
                    </button>
                );
                return (
                    <li key={listed.name}>
                        <button
                            className="type-case"
                            aria-expanded={caseOpen}
                            disabled={!id}
                            onClick={() => {
                                setShowLeaves(false);
                                setExpandedCase(caseOpen ? null : listed.name);
                            }}
                        >
                            <span>{listed.type}</span>
                            {id && <span className="type-site-count">{count}</span>}
                        </button>
                        {caseOpen && (
                            <div className="type-sites">
                                {showLeaves ? (
                                    <ul className="type-throw-sites">
                                        {leaves.map((leaf, at) => (
                                            <li key={at}>
                                                {leaf.site ? (
                                                    siteButton(
                                                        leaf.owner ?? id!,
                                                        leaf.site,
                                                        leaf.count,
                                                        // A parameter's lens says more than the call that ends it.
                                                        leaf.end.kind === 'parameter'
                                                            ? leafLabel(leaf, names, kind)
                                                            : undefined,
                                                    )
                                                ) : (
                                                    <span className="type-site-end">
                                                        {leafLabel(leaf, names, kind)}
                                                    </span>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                ) : sites.length ? (
                                    <ul className="type-throw-sites">
                                        {sites.map((site, at) => (
                                            <li key={at}>{siteButton(id!, site)}</li>
                                        ))}
                                    </ul>
                                ) : (
                                    <span className="type-site-end">{declaredOnlyLabel(kind)}</span>
                                )}
                                {canToggle && (
                                    <button
                                        className="type-leaf-toggle"
                                        aria-pressed={showLeaves}
                                        onClick={() => setShowLeaves(!showLeaves)}
                                    >
                                        {showLeaves ? 'Show first level' : 'Show final sites'}
                                    </button>
                                )}
                            </div>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
