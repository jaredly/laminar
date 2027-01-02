// The bundled Laminar definitions of the `compare` members and of the `Ordering` helpers.
//
// This is ordinary Laminar source checked under the stable identity `laminar:order`, like the
// bundled `List` and `Char` libraries. It is not loaded through a module host: the checker
// receives its checked schemes as builtin member bindings, so single-file checking, compiler APIs,
// the CLI and the playground all see the same members.
//
// `compare` returns an `Ordering`. A type is ordered when it has a `compare` member, and generic
// code asks for one with a `where` clause such as `[a.compare : (a, a) => Ordering]`.

/** The virtual source identity. Declarations use `@laminar:order@Int.compare` and friends. */
export const orderModuleId = 'laminar:order';
export const orderModulePath = '/laminar/OrderBuiltins.lm';

/** The qualified spellings of the source-defined members this module publishes. */
export const orderMemberSpellings = [
    'Int.compare',
    'U8.compare',
    'U32.compare',
    'U64.compare',
    'Char.compare',
    'Bool.compare',
    'Float.compare',
    'String.compare',
    'Option.compare',
    'Result.compare',
    'List.compare',
    'Ordering.of',
    'Ordering.reverse',
] as const;

export const orderLibrarySource = `// Bundled definitions of the \`compare\` members of the prelude types, and of \`Ordering.of\` and
// \`Ordering.reverse\`. Each \`compare\` shares both of its arguments.

// Walks two lists in step. A tail call at each step keeps the walk in constant stack, whatever the
// length of the lists.
listCompare :: (List(a), List(a)) => Ordering where [a.compare : (a, a) => Ordering]
fn listCompare(xs, ys) {
    match xs {
        [] -> match ys {
            [] -> Ordering.Equal
            [_, ...more] -> Ordering.Less
        }
        [x, ...rest] -> match ys {
            [] -> Ordering.Greater
            [y, ...more] -> match x.compare(y) {
                Ordering.Equal -> listCompare(rest, more)
                other -> other
            }
        }
    }
}

impl Int {
    // Numeric order.
    compare :: (Int, Int) => Ordering
    fn compare(a, b) {
        if a < b {
            Ordering.Less
        } else if a == b {
            Ordering.Equal
        } else {
            Ordering.Greater
        }
    }
}

impl U8 {
    // Numeric order.
    compare :: (U8, U8) => Ordering
    fn compare(a, b) {
        if a < b {
            Ordering.Less
        } else if a == b {
            Ordering.Equal
        } else {
            Ordering.Greater
        }
    }
}

impl U32 {
    // Numeric order.
    compare :: (U32, U32) => Ordering
    fn compare(a, b) {
        if a < b {
            Ordering.Less
        } else if a == b {
            Ordering.Equal
        } else {
            Ordering.Greater
        }
    }
}

impl U64 {
    // Numeric order.
    compare :: (U64, U64) => Ordering
    fn compare(a, b) {
        if a < b {
            Ordering.Less
        } else if a == b {
            Ordering.Equal
        } else {
            Ordering.Greater
        }
    }
}

impl Char {
    // The order of Unicode scalar values.
    compare :: (Char, Char) => Ordering
    fn compare(a, b) {
        if a < b {
            Ordering.Less
        } else if a == b {
            Ordering.Equal
        } else {
            Ordering.Greater
        }
    }
}

impl Bool {
    // \`false\` is less than \`true\`.
    compare :: (Bool, Bool) => Ordering
    fn compare(a, b) {
        if a == b {
            Ordering.Equal
        } else if a {
            Ordering.Greater
        } else {
            Ordering.Less
        }
    }
}

impl Float {
    // The order -Inf < ... < -0.0 < 0.0 < ... < Inf < NaN. Every NaN is Equal to every other NaN,
    // and -0.0 is less than 0.0. This does not depend on the sign bit of a NaN.
    compare :: (Float, Float) => Ordering
    fn compare(a, b) {
        let aNan = a != a
        let bNan = b != b
        if aNan {
            if bNan { Ordering.Equal } else { Ordering.Greater }
        } else if bNan {
            Ordering.Less
        } else if a < b {
            Ordering.Less
        } else if b < a {
            Ordering.Greater
        } else if a == 0.0 {
            // Neither is less, and both are zeros or equal, so only a zero's sign can differ. A
            // division tells the signs apart: 1.0 / -0.0 is -Inf.
            let aNegative = 1.0 / a < 0.0
            let bNegative = 1.0 / b < 0.0
            if aNegative == bNegative {
                Ordering.Equal
            } else if aNegative {
                Ordering.Less
            } else {
                Ordering.Greater
            }
        } else {
            Ordering.Equal
        }
    }
}

impl String {
    // The order of Unicode scalar values, as stringCompare gives it. Not the less-than operator,
    // which compares UTF-16 code units.
    compare :: (String, String) => Ordering
    fn compare(a, b) {
        let c = stringCompare(a, b)
        if c < 0 {
            Ordering.Less
        } else if c == 0 {
            Ordering.Equal
        } else {
            Ordering.Greater
        }
    }
}

impl Option {
    // \`None\` is less than \`Some\`, and two \`Some\`s compare by their payloads.
    compare :: (Option(a), Option(a)) => Ordering where [a.compare : (a, a) => Ordering]
    fn compare(left, right) {
        match left {
            Option.None -> match right {
                Option.None -> Ordering.Equal
                Option.Some(_) -> Ordering.Less
            }
            Option.Some(l) -> match right {
                Option.None -> Ordering.Greater
                Option.Some(r) -> l.compare(r)
            }
        }
    }
}

impl Result {
    // \`Ok\` is less than \`Err\`, and two results of one case compare by their payloads.
    compare :: (Result(a, e), Result(a, e)) => Ordering where [
        a.compare : (a, a) => Ordering,
        e.compare : (e, e) => Ordering,
    ]
    fn compare(left, right) {
        match left {
            Result.Ok(l) -> match right {
                Result.Ok(r) -> l.compare(r)
                Result.Err(_) -> Ordering.Less
            }
            Result.Err(l) -> match right {
                Result.Ok(_) -> Ordering.Greater
                Result.Err(r) -> l.compare(r)
            }
        }
    }
}

impl List {
    // Lexicographic order. A proper prefix is less than the longer list.
    compare :: (List(a), List(a)) => Ordering where [a.compare : (a, a) => Ordering]
    fn compare(xs, ys) {
        listCompare(xs, ys)
    }
}

impl Ordering {
    // The order of two values of a type that has a \`compare\` member.
    of :: (a, a) => Ordering where [a.compare : (a, a) => Ordering]
    fn of(x, y) {
        x.compare(y)
    }

    // The opposite order: \`Less\` and \`Greater\` swap, and \`Equal\` stays.
    reverse :: (Ordering) => Ordering
    fn reverse(order) {
        match order {
            Ordering.Less -> Ordering.Greater
            Ordering.Equal -> Ordering.Equal
            Ordering.Greater -> Ordering.Less
        }
    }
}
`;
