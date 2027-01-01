// The bundled Laminar definitions for the `Vector` members that change its length, besides
// `Vector.push`, which is a native (docs/plans/growable-vectors.md).
//
// This is ordinary Laminar source checked under the stable identity `laminar:vector`, like the
// bundled `List` library. Only this module sees `vectorTakeLast` and `vectorMove`. None of it
// copies an element, and what it drops it drops here, where the checker can see it.

/** The virtual source identity. Declarations use `@laminar:vector@Vector.pop` and friends. */
export const vectorModuleId = 'laminar:vector';
export const vectorModulePath = '/laminar/VectorBuiltins.lm';

/** The qualified spellings of the source-defined members this module publishes. */
export const vectorMemberSpellings = [
    'Vector.pop',
    'Vector.unshift',
    'Vector.shift',
    'Vector.insert',
    'Vector.remove',
    'Vector.append',
    'Vector.truncate',
    'Vector.clear',
] as const;

/** Why a member that cannot take linear elements refuses them, by its spelling. */
export const vectorLinearRefusals: ReadonlyMap<string, [code: string, message: string]> = new Map([
    [
        'Vector.insert',
        [
            'linear-live-at-throw',
            '`Vector.insert` can throw while it holds the new element, so the elements cannot be linear',
        ],
    ],
    [
        'Vector.truncate',
        ['linear-unconsumed', '`Vector.truncate` drops elements, so they cannot be linear'],
    ],
    [
        'Vector.clear',
        ['linear-unconsumed', '`Vector.clear` drops elements, so they cannot be linear'],
    ],
]);

export const vectorLibrarySource = `// Drops elements from the end until at most \`length\` are left.
fn dropFrom(mut ~v: mut ~Vector(a), length: Int) {
    let size = Vector.size(~v)
    if size > length && size > 0 {
        let _ = vectorTakeLast(~v)
        dropFrom(~v, length)
    } else {
        ()
    }
}

impl Vector {
    // Take the last element out, if there is one.
    fn pop(mut ~v: mut ~Vector(a)) {
        if Vector.size(~v) == 0 {
            Option.None
        } else {
            Option.Some(vectorTakeLast(~v))
        }
    }

    // Put an element at the front, moving the others up.
    fn unshift(mut ~v: mut ~Vector(a), mut x: a) {
        let size = Vector.size(~v)
        Vector.push(~v, x)
        vectorMove(~v, size, 0)
    }

    // Take the first element out, if there is one, moving the others down.
    fn shift(mut ~v: mut ~Vector(a)) {
        let size = Vector.size(~v)
        if size == 0 {
            Option.None
        } else {
            vectorMove(~v, 0, size - 1)
            Option.Some(vectorTakeLast(~v))
        }
    }

    // Put an element at index \`i\`, which may be the size of the vector.
    fn insert(mut ~v: mut ~Vector(a), i: Int, mut x: a) {
        let size = Vector.size(~v)
        if i < 0 || i > size {
            throw IndexOutOfBounds({index: i, length: size})
        } else {
            Vector.push(~v, x)
            vectorMove(~v, size, i)
        }
    }

    // Take out the element at index \`i\`.
    fn remove(mut ~v: mut ~Vector(a), i: Int) {
        let size = Vector.size(~v)
        if i < 0 || i >= size {
            throw IndexOutOfBounds({index: i, length: size})
        } else {
            vectorMove(~v, i, size - 1)
            let mut taken = vectorTakeLast(~v)
            taken
        }
    }

    // Move every element of \`other\` to the end, in order.
    fn append(mut ~v: mut ~Vector(a), mut other: Vector(a)) {
        for mut x in other {
            Vector.push(~v, x)
        }
    }

    // Keep at most the first \`length\` elements.
    fn truncate(mut ~v: mut ~Vector(a), length: Int) {
        dropFrom(~v, length)
    }

    fn clear(mut ~v: mut ~Vector(a)) {
        dropFrom(~v, 0)
    }
}
`;
