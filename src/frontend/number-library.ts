// The bundled Laminar definitions of the arithmetic members of the prelude `Int` and `Float` types.
//
// This is ordinary Laminar source checked under the stable identity `laminar:number`, like the
// bundled `Char` predicates (`char-library.ts`). Only what the representation is needed for, such
// as `Float.sqrt`, is a runtime native. The integer members read and write text here too, so that
// every target accepts and prints the same. The `Int` range differs between targets, so the library
// asks the natives `intMin` and `intMax`, which no other source sees.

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
    'Int.parse',
    'Int.parseHex',
    'Int.parseBinary',
    'Int.toString',
    'Int.toHex',
    'Int.toBinary',
    'U8.parse',
    'U8.parseHex',
    'U8.parseBinary',
    'U8.toString',
    'U8.toHex',
    'U8.toBinary',
    'U32.parse',
    'U32.parseHex',
    'U32.parseBinary',
    'U32.toString',
    'U32.toHex',
    'U32.toBinary',
    'U64.parse',
    'U64.parseHex',
    'U64.parseBinary',
    'U64.toString',
    'U64.toHex',
    'U64.toBinary',
] as const;

const radices = [
    { suffix: '', radix: 10 },
    { suffix: 'Hex', radix: 16 },
    { suffix: 'Binary', radix: 2 },
] as const;

/** The members that read and write text, which differ between unsigned types only in their bound. */
const unsignedMembers = (type: 'U8' | 'U32' | 'U64', greatest: string): string => `
    // The number a whole text of digits spells, if the type holds it.
${radices
    .map(
        ({ suffix, radix }) => `    parse${suffix} :: (String) => Option(${type})
    fn parse${suffix}(text) {
        match parseUnsigned(text, ${radix}, ${greatest}) {
            Option.Some(number) -> Option.Some(${type}.fromInteger(number))
            Option.None -> Option.None
        }
    }
`,
    )
    .join('')}
    toString :: (${type}) => String
    fn toString(value) {
        "\${value}"
    }

    toHex :: (${type}) => String
    fn toHex(value) {
        writeDigits(U64.fromInteger(value), 16, [])
    }

    toBinary :: (${type}) => String
    fn toBinary(value) {
        writeDigits(U64.fromInteger(value), 2, [])
    }
`;

export const numberLibrarySource = `// Bundled definitions of the prelude number members.

// The value of a digit, or 16 if the character is none in any radix used here.
fn digitValue(code: Int): Int {
    if code >= 48 && code <= 57 {
        code - 48
    } else if code >= 97 && code <= 102 {
        code - 87
    } else if code >= 65 && code <= 70 {
        code - 55
    } else {
        16
    }
}

// The digits are consumed as they are read: a shared walk would have the reference evaluator copy the
// rest of the list at each one.

// Division and remainder by a radix. Each divisor is written out, so that the members are known
// not to throw DivisionByZero.
fn over(value: U64, radix: U64): U64 {
    if radix == 10 {
        value / 10
    } else if radix == 16 {
        value / 16
    } else {
        value / 2
    }
}

fn under(value: U64, radix: U64): U64 {
    value - over(value, radix) * radix
}

// The number that the digits add to \`sum\`, if it is no more than \`limit\`, which is at least 15. It
// is checked before each step, so that nothing wraps.
fn readDigits(mut chars: List(Char), radix: U64, limit: U64, sum: U64): Option(U64) {
    match chars {
        mut [] -> Option.Some(sum)
        mut [char, ...rest] -> {
            let digit = U64.fromInteger(digitValue(Char.code(char)))
            if digit >= radix || sum > over(limit - digit, radix) {
                Option.None
            } else {
                readDigits(rest, radix, limit, sum * radix + digit)
            }
        }
    }
}

// The number of a text that is one digit or more.
fn magnitude(mut chars: List(Char), radix: U64, limit: U64): Option(U64) {
    match chars {
        mut [] -> Option.None
        mut [first, ...rest] -> readDigits([first, ...rest], radix, limit, 0)
    }
}

fn parseUnsigned(text: String, radix: U64, limit: U64): Option(U64) {
    magnitude(String.charList(text), radix, limit)
}

// A sign and a magnitude. The least Int has the greater magnitude, which negating it wraps back to.
fn parseSigned(text: String, radix: U64): Option(Int) {
    let mut chars = String.charList(text)
    match chars {
        mut ['-', ...digits] -> match magnitude(digits, radix, 0 - U64.fromInteger(intMin())) {
            Option.Some(number) -> Option.Some(-Int.fromInteger(number))
            Option.None -> Option.None
        }
        mut unsigned -> match magnitude(unsigned, radix, U64.fromInteger(intMax())) {
            Option.Some(number) -> Option.Some(Int.fromInteger(number))
            Option.None -> Option.None
        }
    }
}

fn digitText(digit: U64): String {
    if digit < 10 {
        "\${digit}"
    } else if digit == 10 {
        "a"
    } else if digit == 11 {
        "b"
    } else if digit == 12 {
        "c"
    } else if digit == 13 {
        "d"
    } else if digit == 14 {
        "e"
    } else {
        "f"
    }
}

// The digits of \`value\`, before those already written.
fn writeDigits(value: U64, radix: U64, mut written: List(String)): String {
    let mut digits = [digitText(under(value, radix)), ...written]
    if value < radix {
        String.join(digits, "")
    } else {
        writeDigits(over(value, radix), radix, digits)
    }
}

// The magnitude of the least Int is found in U64, where it needs no negation of an Int.
fn writeSigned(value: Int, radix: U64): String {
    if value < 0 {
        "-\${writeDigits(0 - U64.fromInteger(value), radix, [])}"
    } else {
        writeDigits(U64.fromInteger(value), radix, [])
    }
}

impl Int {
    // The number a whole text of digits spells, with a minus sign if negative, if an Int holds it.
${radices
    .map(
        ({ suffix, radix }) => `    parse${suffix} :: (String) => Option(Int)
    fn parse${suffix}(text) {
        parseSigned(text, ${radix})
    }
`,
    )
    .join('')}
    toString :: (Int) => String
    fn toString(value) {
        "\${value}"
    }

    toHex :: (Int) => String
    fn toHex(value) {
        writeSigned(value, 16)
    }

    toBinary :: (Int) => String
    fn toBinary(value) {
        writeSigned(value, 2)
    }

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

impl U8 {${unsignedMembers('U8', '255')}}

impl U32 {${unsignedMembers('U32', '4294967295')}}

impl U64 {${unsignedMembers('U64', 'U64.fromInteger(-1)')}}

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
