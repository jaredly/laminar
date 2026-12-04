/** What the panel says about the sites and ends of a thrown case's or an effect's routes. */
import type { ProvenanceLeaf, ThrowSite } from '../src/compiler-core.ts';

/** Whether a builtin is spelled as an operator, rather than as a named function. */
const isOperator = (name: string) => name.length > 0 && /^[^\p{L}\p{N}_']+$/u.test(name);

/** What a site says, with the callee named for a reader rather than an id. */
export function siteLabel(
    owner: string,
    site: ThrowSite,
    names: ReadonlyMap<string, string>,
): string {
    const at = names.get(owner) ?? owner;
    if (site.kind === 'throw') return `\`${at}\` throws here`;
    if (site.kind === 'rethrow') return `\`${at}\` rethrows here`;
    if (site.kind === 'pass') return passLabel(at, site, names);
    if (site.kind === 'spawn') return `\`${at}\` spawns a task here`;
    if (site.kind === 'merge') return `\`${at}\` makes two function types one here`;
    if (site.kind === 'end') return endLabel(at, site, names);
    const callee = site.callee;
    switch (callee.kind) {
        case 'builtin':
            return isOperator(callee.name)
                ? `\`${at}\` uses builtin operator \`${callee.name}\``
                : `\`${at}\` calls builtin \`${callee.name}\``;
        case 'imported':
            return `\`${at}\` calls imported \`${callee.name}\``;
        case 'definition':
            return `\`${at}\` calls \`${names.get(callee.id) ?? callee.name}\``;
        case 'unknown':
            return callee.name
                ? `\`${at}\` calls \`${callee.name}\``
                : `\`${at}\` calls a function`;
    }
}

function endLabel(
    at: string,
    { from, moved }: ThrowSite & { kind: 'end' },
    names: ReadonlyMap<string, string>,
): string {
    const ends = moved ? 'hands a call' : 'ends';
    if (from.kind === 'parameter') return `\`${at}\` ${ends} the lens parameter \`${from.name}\``;
    if (from.kind === 'inline') return `\`${at}\` ${ends} a lens, running its cleanup`;
    if (from.kind === 'unknown') return `\`${at}\` ${ends} a lens`;
    const { callee } = from;
    const producer =
        callee.kind === 'definition' ? (names.get(callee.id) ?? callee.name) : callee.name;
    return producer
        ? `\`${at}\` ${ends} the lens from \`${producer}\``
        : `\`${at}\` ${ends} a lens`;
}

function passLabel(
    at: string,
    site: ThrowSite & { kind: 'pass' },
    names: ReadonlyMap<string, string>,
): string {
    const { value, receiver, dependency } = site;
    const given =
        value.kind === 'inline'
            ? 'a closure'
            : value.kind === 'definition'
              ? `\`${names.get(value.id) ?? value.name}\``
              : value.name
                ? `\`${value.name}\``
                : 'a function';
    if (!receiver)
        return dependency === undefined
            ? `\`${at}\` calls ${given}`
            : `\`${at}\` calls dependency \`${dependency}\`, injected as ${given}`;
    const to =
        receiver.kind === 'definition'
            ? `\`${names.get(receiver.id) ?? receiver.name}\``
            : receiver.name
              ? `\`${receiver.name}\``
              : 'a function';
    return dependency === undefined
        ? `\`${at}\` passes ${given} to ${to}`
        : `\`${at}\` calls ${to} with ${given} injected as \`${dependency}\``;
}

/** What a case does where it arises. */
export type CaseKind = 'error' | 'effect';

/** What is said of a case that a definition only lists. */
export const declaredOnlyLabel = (kind: CaseKind) =>
    `declared in the signature; never ${kind === 'error' ? 'thrown' : 'performed'} here`;

/** A leaf that ends without a final site: declared-only, a callback or a recursion cycle. */
export function leafLabel(
    leaf: ProvenanceLeaf,
    names: ReadonlyMap<string, string>,
    kind: CaseKind = 'error',
): string {
    const owner = leaf.owner ? (names.get(leaf.owner) ?? leaf.owner) : undefined;
    if (leaf.end.kind === 'declared')
        return owner
            ? `\`${owner}\` declares it in its signature but never ${
                  kind === 'error' ? 'throws' : 'performs'
              } it`
            : declaredOnlyLabel(kind);
    if (leaf.end.kind === 'callback')
        return `it reaches \`${owner}\` through a callback, which is not followed further`;
    if (leaf.end.kind === 'parameter')
        return `it is performed by ending \`${leaf.end.name}\`, a lens \`${owner}\` is given`;
    if (leaf.end.kind === 'cycle')
        return `recursive call back into \`${owner ?? leaf.end.definition}\``;
    return 'no further site';
}
