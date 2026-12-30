// The bundled Laminar definitions of the arithmetic members of the prelude `Int` and `Float` types.
//
// This is ordinary Laminar source checked under the stable identity `laminar:number`, like the
// bundled `Char` predicates (`char-library.ts`). Only what the representation is needed for, such
// as `Float.sqrt`, is a runtime native.

/** The virtual source identity. Declarations use `@laminar:number@Int.abs` and friends. */
export const numberModuleId = 'laminar:number';
export const numberModulePath = '/laminar/NumberBuiltins.lm';

/** The qualified spellings of the source-defined members this module publishes. */
export const numberMemberSpellings = [
    'Int.abs',
    'Int.min',
    'Int.max',
    'Float.abs',
    'Float.min',
    'Float.max',
    'Float.fromInteger',
] as const;

export const numberLibrarySource = `// Bundled definitions of the prelude Int and Float arithmetic members.

impl Int {
    // The distance from zero. The least Int has no positive counterpart, and wraps to itself.
    abs :: (Int) => Int
    fn abs(value) {
        if value < 0 { -value } else { value }
    }

    // The lesser of two values.
    min :: (Int, Int) => Int
    fn min(a, b) {
        if b < a { b } else { a }
    }

    // The greater of two values.
    max :: (Int, Int) => Int
    fn max(a, b) {
        if b > a { b } else { a }
    }
}

impl Float {
    // The distance from zero: 0.0 for -0.0, and NaN for NaN.
    abs :: (Float) => Float
    fn abs(value) {
        // Subtracting from zero, unlike negating, gives 0.0 for both zeros.
        if value <= 0.0 { 0.0 - value } else { value }
    }

    // The lesser of two values. NaN if either is NaN, and -0.0 is less than 0.0.
    min :: (Float, Float) => Float
    fn min(a, b) {
        if a < b {
            a
        } else if b < a {
            b
        } else if a == b {
            // The two are one value, or zeros that a division tells apart.
            if 1.0 / a < 0.0 { a } else { b }
        } else {
            // One is NaN, and so is the sum.
            a + b
        }
    }

    // The greater of two values. NaN if either is NaN, and 0.0 is greater than -0.0.
    max :: (Float, Float) => Float
    fn max(a, b) {
        if a > b {
            a
        } else if b > a {
            b
        } else if a == b {
            if 1.0 / a < 0.0 { b } else { a }
        } else {
            a + b
        }
    }

    // The nearest Float to a whole number of any type, halves to even.
    fn fromInteger(value) {
        // A negative one is an Int. Zero is written this way because a literal would be an Int.
        if value < value - value {
            Float.fromInt(Int.fromInteger(value))
        } else {
            // A U64 may be more than the greatest Int. Both halves convert exactly, so only the sum
            // is rounded.
            let bits = U64.fromInteger(value)
            let high = Float.fromInt(Int.fromInteger(bits / 4294967296))
            let low = Float.fromInt(Int.fromInteger(bits % 4294967296))
            high * 4294967296.0 + low
        }
    }
}
`;
