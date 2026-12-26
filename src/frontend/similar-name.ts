/**
 * The candidate that `name` is probably a misspelling of: one letter added, dropped or changed,
 * or two neighbors swapped. Very short names are too alike to guess from.
 */
export function similarNames(name: string, candidates: Iterable<string>): string[] {
    if (name.length < 3) return [];
    const found: string[] = [];
    const seen = new Set<string>();
    for (const other of candidates)
        if (other !== name && !seen.has(other) && oneEditApart(name, other)) {
            seen.add(other);
            found.push(other);
        }
    return found;
}

export function similarName(name: string, candidates: Iterable<string>): string | undefined {
    return similarNames(name, candidates)[0];
}

function oneEditApart(a: string, b: string): boolean {
    if (a.length > b.length) return oneEditApart(b, a);
    if (b.length - a.length > 1) return false;
    let at = 0;
    while (at < a.length && a[at] === b[at]) at++;
    if (a.length < b.length) return a.slice(at) === b.slice(at + 1);
    if (a.slice(at + 1) === b.slice(at + 1)) return true;
    return a[at] === b[at + 1] && a[at + 1] === b[at] && a.slice(at + 2) === b.slice(at + 2);
}
