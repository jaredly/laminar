// The bundled Laminar definitions for the prelude `List` type's collection members.
//
// This is ordinary Laminar source checked under the stable identity `laminar:list`, like the
// compiler-supplied `Task` and `Schema` modules. It is not loaded through a module host: the
// checker receives its checked schemes as builtin member bindings, so single-file checking,
// compiler APIs, the CLI and the playground all see the same members.

/** The virtual source identity. Declarations use `@laminar:list@List.map` and friends. */
export const listModuleId = 'laminar:list';
export const listModulePath = '/laminar/ListBuiltins.lm';

/** The qualified spellings of the source-defined members this module publishes. */
export const listMemberSpellings = [
    'List.map',
    'List.filterMap',
    'List.all',
    'List.tryMap',
] as const;

export const listLibrarySource = `// Bundled definitions of the prelude List members. Callbacks are pure and receive elements as
// values; the owned accumulator is consumed and reversed at the end, so every member is O(n).

fn reverse(mut xs: List(a), mut acc: List(a)) {
    match xs {
        mut [] -> acc
        mut [x, ...rest] -> reverse(rest, [x, ...acc])
    }
}

fn mapLoop(xs: List(a), f: (a) ={[...x], ![]}> b, mut acc: List(b)) {
    match xs {
        [] -> reverse(acc, [])
        [x, ...rest] -> mapLoop(rest, f, [dup(f(x)), ...acc])
    }
}

fn filterMapLoop(xs: List(a), f: (a) ={[...x], ![]}> Option(b), mut acc: List(b)) {
    match xs {
        [] -> reverse(acc, [])
        [x, ...rest] -> match f(x) {
            mut Option.None -> filterMapLoop(rest, f, acc)
            mut Option.Some(v) -> filterMapLoop(rest, f, [v, ...acc])
        }
    }
}

fn allLoop(xs: List(a), p: (a) ={[...x], ![]}> Bool) {
    match xs {
        [] -> true
        [x, ...rest] -> if p(x) { allLoop(rest, p) } else { false }
    }
}

fn tryMapLoop(xs: List(a), f: (a) ={[...x], ![]}> Result(b, c), mut acc: List(b)) {
    match xs {
        [] -> Result.Ok(reverse(acc, []))
        [x, ...rest] -> match f(x) {
            mut Result.Ok(v) -> tryMapLoop(rest, f, [v, ...acc])
            mut Result.Err(err) -> Result.Err(err)
        }
    }
}

impl List {
    // Apply a pure callback to every element, keeping the input order.
    map :: (List(a), (a) ={[...x], ![]}> b) ={[...x], ![]}> mut List(b)
    fn map(xs, f) {
        mapLoop(xs, f, [])
    }

    // Keep the payload of each \`Option.Some\` result and skip the \`Option.None\` results,
    // keeping the input order.
    filterMap :: (List(a), (a) ={[...x], ![]}> Option(b)) ={[...x], ![]}> mut List(b)
    fn filterMap(xs, f) {
        filterMapLoop(xs, f, [])
    }

    // Whether a pure predicate holds for every element, stopping at the first false one.
    all :: (List(a), (a) ={[...x], ![]}> Bool) ={[...x], ![]}> Bool
    fn all(xs, p) {
        allLoop(xs, p)
    }

    // Apply a pure fallible callback in input order, stopping at the first \`Result.Err\` and
    // returning the values of the \`Result.Ok\` results in order.
    tryMap :: (List(a), (a) ={[...x], ![]}> Result(b, c)) ={[...x], ![]}> mut Result(List(b), c)
    fn tryMap(xs, f) {
        tryMapLoop(xs, f, [])
    }
}
`;
