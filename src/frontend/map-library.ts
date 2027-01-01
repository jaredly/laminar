/** Bundled source-defined Map members. */
export const mapModuleId = 'laminar:map';
export const mapModulePath = '/laminar/MapBuiltins.lm';
export const mapMemberSpellings = ['Map.isEmpty', 'Map.getOr', 'Map.fromList'] as const;

export const mapLibrarySource = `
fn fromPairs(mut xs: List((k, v)), mut m: Map(k, v)) {
    match xs {
        mut [] -> m
        mut [(key, value), ...rest] -> {
            let _ = Map.insert(~m, key, value)
            fromPairs(rest, m)
        }
    }
}

impl Map {
    fn isEmpty(~m) { Map.size(~m) == 0 }

    fn getOr(~m, key, mut fallback) {
        match Map.get(~m, key) {
            Option.None -> fallback
            Option.Some(value) -> value
        }
    }

    fn fromList(mut xs) { fromPairs(xs, Map.empty()) }
}
`;
