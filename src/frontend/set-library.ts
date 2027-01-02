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

impl Set {
    fn isEmpty(~s) { Set.size(~s) == 0 }

    fn fromList(mut xs) { insertAll(xs, Set.empty()) }

    fn union(~a, ~b) {
        let mut s = Set.empty()
        for ~x in ~a { Set.insert(~s, dup(~x)) }
        for ~x in ~b { Set.insert(~s, dup(~x)) }
        s
    }

    fn intersection(~a, ~b) {
        let mut s = Set.empty()
        for ~x in ~a {
            if Set.contains(~b, dup(~x)) { Set.insert(~s, dup(~x)) } else { false }
        }
        s
    }

    fn difference(~a, ~b) {
        let mut s = Set.empty()
        for ~x in ~a {
            if Set.contains(~b, dup(~x)) { false } else { Set.insert(~s, dup(~x)) }
        }
        s
    }
}
`;
