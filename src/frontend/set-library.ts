/** Bundled source-defined Set members. */
export const setModuleId = 'laminar:set';
export const setModulePath = '/laminar/SetBuiltins.lm';
export const setMemberSpellings = [
    'Set.isEmpty',
    'Set.fromList',
    'Set.union',
    'Set.intersection',
    'Set.difference',
] as const;

export const setLibrarySource = `
fn insertAll(mut xs: List(k), mut s: Set(k)) {
    match xs {
        mut [] -> s
        mut [key, ...rest] -> {
            let _ = Set.insert(~s, key)
            insertAll(rest, s)
        }
    }
}

fn selectAll(mut xs: List(k), ~other: ~Set(k), keep: Bool, mut s: Set(k)) {
    match xs {
        mut [] -> s
        mut [key, ...rest] -> {
            let _ = if Set.contains(~other, dup(~key)) == keep {
                Set.insert(~s, key)
            } else { false }
            selectAll(rest, ~other, keep, s)
        }
    }
}

impl Set {
    fn isEmpty(~s) { Set.size(~s) == 0 }

    fn fromList(mut xs) { insertAll(xs, Set.empty()) }

    fn union(~a, ~b) {
        insertAll(Set.toList(~b), Set.fromList(Set.toList(~a)))
    }

    fn intersection(~a, ~b) {
        selectAll(Set.toList(~a), ~b, true, Set.empty())
    }

    fn difference(~a, ~b) {
        selectAll(Set.toList(~a), ~b, false, Set.empty())
    }
}
`;
