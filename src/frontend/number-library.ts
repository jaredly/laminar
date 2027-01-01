// The bundled Laminar definitions of the arithmetic members of the prelude `Int` and `Float` types.
//
// This is ordinary Laminar source checked under the stable identity `laminar:number`, like the
// bundled `Char` predicates (`char-library.ts`). Only what the representation is needed for, such
// as `Float.sqrt`, is a runtime native. The members that read and write text are here too, so that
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
    'Float.parse',
    'Float.toString',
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

// Decimal to binary64, rounding halves to even. A text is read once, into the number that its
// significant digits spell and a power of ten. A short one is then one exact multiplication or
// division, with no list of its digits. The rest read the digits again, for exact integer
// arithmetic.
//
// The integers stay within 2^53, which is all that default TypeScript integers hold.

fn parseFloat(text: String): Option(Float) {
    if text == "NaN" {
        Option.Some(0.0 / 0.0)
    } else if text == "Infinity" {
        Option.Some(1.0 / 0.0)
    } else if text == "-Infinity" {
        Option.Some((0.0 - 1.0) / 0.0)
    } else {
        let mut chars = String.charList(text)
        match chars {
            mut ['-', ...unsigned] -> floatValue(text, floatWhole(unsigned, 0, 0, 0, false), true)
            mut unsigned -> floatValue(text, floatWhole(unsigned, 0, 0, 0, false), false)
        }
    }
}

// What the scan of a text finds: the number its significant digits spell, how many they are and the
// power of ten they are times. The scan does not carry the text along, which would allocate at each
// character in direct Wasm.
// The significant digits run from the first that is not zero to the last. \`count\` is how many have
// been read, and \`zeros\` how many zeros follow them so far, which are significant only if another
// digit does. \`whole\` is what they spell, while there are at most 15.
fn floatAppend(whole: Int, places: Int, digit: Int): Int {
    if places == 0 { whole * 10 + digit } else { floatAppend(whole * 10, places - 1, digit) }
}

// The digits before any point.
fn floatWhole(mut chars: List(Char), whole: Int, count: Int, zeros: Int, seen: Bool): Option((Int, Int, Int)) {
    match chars {
        mut [] -> if seen { Option.Some((whole, count, zeros)) } else { Option.None }
        mut [char, ...rest] -> {
            let digit = digitValue(Char.code(char))
            if digit == 0 {
                floatWhole(rest, whole, count, if count == 0 { 0 } else { zeros + 1 }, true)
            } else if digit < 10 {
                let next = count + zeros + 1
                floatWhole(rest, if next <= 15 { floatAppend(whole, zeros, digit) } else { whole }, next, 0, true)
            } else if seen == false {
                Option.None
            } else if char == '.' {
                floatFraction(rest, whole, count, zeros, 0)
            } else {
                floatSuffix(char, rest, whole, count, zeros, 0)
            }
        }
    }
}

fn floatFraction(mut chars: List(Char), whole: Int, count: Int, zeros: Int, places: Int): Option((Int, Int, Int)) {
    match chars {
        mut [] -> if places > 0 { Option.Some((whole, count, zeros - places)) } else { Option.None }
        mut [char, ...rest] -> {
            let digit = digitValue(Char.code(char))
            if digit == 0 {
                floatFraction(rest, whole, count, if count == 0 { 0 } else { zeros + 1 }, places + 1)
            } else if digit < 10 {
                let next = count + zeros + 1
                floatFraction(rest, if next <= 15 { floatAppend(whole, zeros, digit) } else { whole }, next, 0, places + 1)
            } else if places == 0 {
                Option.None
            } else {
                floatSuffix(char, rest, whole, count, zeros, places)
            }
        }
    }
}

// What follows the digits can only be an exponent.
fn floatSuffix(mark: Char, mut chars: List(Char), whole: Int, count: Int, zeros: Int, places: Int): Option((Int, Int, Int)) {
    if mark == 'e' || mark == 'E' {
        match chars {
            mut ['+', ...power] -> floatPower(power, whole, count, zeros - places, 1, 0, false)
            mut ['-', ...power] -> floatPower(power, whole, count, zeros - places, -1, 0, false)
            mut power -> floatPower(power, whole, count, zeros - places, 1, 0, false)
        }
    } else {
        Option.None
    }
}

// The exponent stops growing once it is past any that the digits of a text could make up for.
fn floatPower(mut chars: List(Char), whole: Int, count: Int, shift: Int, sign: Int, power: Int, seen: Bool): Option((Int, Int, Int)) {
    match chars {
        mut [] -> if seen { Option.Some((whole, count, sign * power + shift)) } else { Option.None }
        mut [char, ...rest] -> {
            let digit = digitValue(Char.code(char))
            if digit < 10 {
                let next = power * 10 + digit
                floatPower(rest, whole, count, shift, sign, if next > 1000000000 { 1000000000 } else { next }, true)
            } else {
                Option.None
            }
        }
    }
}

fn floatSigned(magnitude: Float, negative: Bool): Option(Float) {
    // Multiplying, unlike subtracting from zero, gives -0.0 for 0.0.
    Option.Some(if negative { magnitude * (0.0 - 1.0) } else { magnitude })
}

// The value of \`count\` significant digits times 10 to the \`exponent\`. Past 1100 digits, all that
// matters to the rounding is that something nonzero was dropped, which the last digit is.
fn floatValue(text: String, scanned: Option((Int, Int, Int)), negative: Bool): Option(Float) {
    match scanned {
        Option.None -> Option.None
        Option.Some((whole, count, exponent)) -> floatScaled(text, whole, count, exponent, negative)
    }
}

fn floatScaled(text: String, whole: Int, count: Int, exponent: Int, negative: Bool): Option(Float) {
    let scale = exponent + count
    if count == 0 {
        floatSigned(0.0, negative)
    } else if scale >= 310 {
        Option.None
    } else if scale <= -324 {
        floatSigned(0.0, negative)
    } else if count <= 15 && exponent >= -22 && exponent <= 22 {
        // Both the digits and the power of ten are exact, so one operation rounds once.
        if exponent >= 0 {
            floatSigned(Float.fromInt(whole) * powerOfTen(exponent), negative)
        } else {
            floatSigned(Float.fromInt(whole) / powerOfTen(0 - exponent), negative)
        }
    } else {
        let kept = if count > 1100 { 1100 } else { count }
        let mantissa = bigFromDigits(floatFirstDigit(String.charList(text)), kept, [], 0, 1)
        floatExact(mantissa, exponent + count - kept, count > kept, negative)
    }
}

// What is left of a text from its first significant digit.
fn floatFirstDigit(mut chars: List(Char)): List(Char) {
    match chars {
        mut [] -> []
        mut [char, ...rest] -> {
            if char == '-' || char == '0' || char == '.' {
                floatFirstDigit(rest)
            } else {
                [char, ...rest]
            }
        }
    }
}

fn powerOfTen(exponent: Int): Float {
    if exponent == 0 { 1.0 } else { 10.0 * powerOfTen(exponent - 1) }
}

// A 53-bit significand is divided out of the exact value and rounded once.
fn floatExact(mantissa: List(Int), e10: Int, sticky: Bool, negative: Bool): Option(Float) {
    let p = if e10 >= 0 { bigMulPow5(mantissa, e10) } else { mantissa }
    let q = if e10 >= 0 { [1] } else { bigMulPow5([1], 0 - e10) }
    let estimate = bigBitLength(p) - bigBitLength(q) + e10
    let delta = e10 - estimate
    let order = if delta >= 0 {
        bigCompare(bigShiftLeft(p, delta), q)
    } else {
        bigCompare(p, bigShiftLeft(q, 0 - delta))
    }
    let floorLog = if order >= 0 { estimate } else { estimate - 1 }
    let e = if floorLog - 52 < -1074 { -1074 } else { floorLog - 52 }
    let scale = e10 - e
    let n = if scale >= 0 { bigShiftLeft(p, scale) } else { p }
    let d = if scale >= 0 { q } else { bigShiftLeft(q, 0 - scale) }
    let (quotient, remainder) = bigDivMod(n, d)
    let half = bigCompare(bigShiftLeft(remainder, 1), d)
    let roundUp = half > 0 || (half == 0 && (sticky || quotient % 2 == 1))
    // The leading bit of a normal significand adds one to the exponent field below it, and so does
    // a rounding that carries out of the significand. A subnormal has neither. The field is put in
    // place by multiplying, since a shift may throw.
    let place = U64.fromInteger(4503599627370496)
    let unrounded = U64.fromInteger(e + 1074) * place + U64.fromInteger(quotient)
    let bits = if roundUp { unrounded + U64.fromInteger(1) } else { unrounded }
    if bits >= U64.fromInteger(2047) * place {
        Option.None
    } else if negative {
        Option.Some(Float.fromBits(bits + U64.fromInteger(2048) * place))
    } else {
        Option.Some(Float.fromBits(bits))
    }
}

// Exact non-negative big integers in little-endian base 2^30. No limb is multiplied by more than
// 2^22, so that no product passes 2^53.

fn bigReverse(items: List(Int), mut reversed: List(Int)): List(Int) {
    match items {
        [] -> reversed
        [first, ...rest] -> bigReverse(rest, [first, ...reversed])
    }
}

fn bigLen(a: List(Int), count: Int): Int {
    match a {
        [] -> count
        [_, ...rest] -> bigLen(rest, count + 1)
    }
}

fn bigTop(a: List(Int)): Int {
    match a {
        [] -> 0
        [one] -> one
        [_, ...rest] -> bigTop(rest)
    }
}

fn bigBitCount(value: Int): Int {
    if value <= 0 { 0 } else { 1 + bigBitCount(value / 2) }
}

fn bigBitLength(a: List(Int)): Int {
    let n = bigLen(a, 0)
    if n == 0 { 0 } else { (n - 1) * 30 + bigBitCount(bigTop(a)) }
}

fn bigPow2Int(n: Int): Int {
    if n <= 0 { 1 } else { 2 * bigPow2Int(n - 1) }
}

fn bigMulSmallLoop(a: List(Int), m: Int, carry: Int, mut acc: List(Int)): List(Int) {
    match a {
        [] -> if carry == 0 { bigReverse(acc, []) } else { bigReverse([carry, ...acc], []) }
        [x, ...rest] -> {
            let v = x * m + carry
            bigMulSmallLoop(rest, m, v / 1073741824, [v % 1073741824, ...acc])
        }
    }
}

fn bigMulSmall(a: List(Int), m: Int): List(Int) {
    bigMulSmallLoop(a, m, 0, [])
}

fn bigAddSmall(a: List(Int), c: Int): List(Int) {
    if c == 0 { a } else {
        match a {
            [] -> [c]
            [x, ...rest] -> {
                let v = x + c
                if v < 1073741824 { [v, ...rest] } else { [v - 1073741824, ...bigAddSmall(rest, 1)] }
            }
        }
    }
}

// The number of the next \`wanted\` digits, passing over a point. They are taken six at a time:
// \`group\` is the value of those not yet added, and \`weight\` is 10 to their number.
fn bigFromDigits(mut chars: List(Char), wanted: Int, acc: List(Int), group: Int, weight: Int): List(Int) {
    match chars {
        mut [] -> bigAddSmall(bigMulSmall(acc, weight), group)
        mut [char, ...rest] -> {
            let digit = digitValue(Char.code(char))
            if wanted == 0 {
                bigAddSmall(bigMulSmall(acc, weight), group)
            } else if digit >= 10 {
                bigFromDigits(rest, wanted, acc, group, weight)
            } else if weight == 100000 {
                bigFromDigits(rest, wanted - 1, bigAddSmall(bigMulSmall(acc, 1000000), group * 10 + digit), 0, 1)
            } else {
                bigFromDigits(rest, wanted - 1, acc, group * 10 + digit, weight * 10)
            }
        }
    }
}

fn bigMulPow5(a: List(Int), k: Int): List(Int) {
    if k <= 0 { a } else if k >= 9 { bigMulPow5(bigMulSmall(a, 1953125), k - 9) } else { bigMulPow5(bigMulSmall(a, 5), k - 1) }
}

fn bigCmpSame(a: List(Int), b: List(Int)): Int {
    match a {
        [] -> 0
        [x, ...ra] -> match b {
            [] -> 1
            [y, ...rb] -> {
                let lower = bigCmpSame(ra, rb)
                if lower != 0 { lower } else if x < y { 0 - 1 } else if x > y { 1 } else { 0 }
            }
        }
    }
}

fn bigCompare(a: List(Int), b: List(Int)): Int {
    let la = bigLen(a, 0)
    let lb = bigLen(b, 0)
    if la < lb { 0 - 1 } else if la > lb { 1 } else { bigCmpSame(a, b) }
}

fn bigStripLeadingReversed(mut reversed: List(Int)): List(Int) {
    match reversed {
        mut [] -> []
        mut [x, ...rest] -> if x == 0 { bigStripLeadingReversed(rest) } else { [x, ...rest] }
    }
}

fn bigTrimHigh(a: List(Int)): List(Int) {
    bigReverse(bigStripLeadingReversed(bigReverse(a, [])), [])
}

fn bigSubLoop(a: List(Int), b: List(Int), borrow: Int, mut acc: List(Int)): List(Int) {
    match a {
        [] -> bigReverse(acc, [])
        [x, ...ra] -> match b {
            [] -> {
                let v = x - borrow
                if v < 0 { bigSubLoop(ra, [], 1, [v + 1073741824, ...acc]) } else { bigSubLoop(ra, [], 0, [v, ...acc]) }
            }
            [y, ...rb] -> {
                let v = x - y - borrow
                if v < 0 { bigSubLoop(ra, rb, 1, [v + 1073741824, ...acc]) } else { bigSubLoop(ra, rb, 0, [v, ...acc]) }
            }
        }
    }
}

fn bigSub(a: List(Int), b: List(Int)): List(Int) {
    bigTrimHigh(bigSubLoop(a, b, 0, []))
}

fn bigLowestBit(rest: List(Int)): Int {
    match rest {
        [] -> 0
        [x, ..._] -> x % 2
    }
}

fn bigShrLoop(a: List(Int), mut acc: List(Int)): List(Int) {
    match a {
        [] -> bigReverse(acc, [])
        [low, ...rest] -> {
            let v = low / 2 + bigLowestBit(rest) * 536870912
            bigShrLoop(rest, [v, ...acc])
        }
    }
}

fn bigShiftRight1(a: List(Int)): List(Int) {
    bigTrimHigh(bigShrLoop(a, []))
}

fn bigPrependZeros(n: Int, a: List(Int)): List(Int) {
    if n <= 0 { a } else { bigPrependZeros(n - 1, [0, ...a]) }
}

fn bigShiftLeft(a: List(Int), bits: Int): List(Int) {
    if bits <= 0 { a } else {
        let rem = bits % 30
        let shifted = if rem == 0 {
            a
        } else if rem <= 22 {
            bigMulSmall(a, bigPow2Int(rem))
        } else {
            bigMulSmall(bigMulSmall(a, 4194304), bigPow2Int(rem - 22))
        }
        bigPrependZeros(bits / 30, shifted)
    }
}

fn bigDivMod(n: List(Int), d: List(Int)): (Int, List(Int)) {
    let qbits = bigBitLength(n) - bigBitLength(d)
    if qbits < 0 { (0, n) } else { bigDivLoop(n, bigShiftLeft(d, qbits), qbits, 0) }
}

fn bigDivLoop(rem: List(Int), shifted: List(Int), i: Int, q: Int): (Int, List(Int)) {
    if i < 0 {
        (q, rem)
    } else if bigCompare(rem, shifted) >= 0 {
        bigDivLoop(bigSub(rem, shifted), bigShiftRight1(shifted), i - 1, q + bigPow2Int(i))
    } else {
        bigDivLoop(rem, bigShiftRight1(shifted), i - 1, q)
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
    // The Float that a whole text spells, rounding halves to even.
    parse :: (String) => Option(Float)
    fn parse(text) {
        parseFloat(text)
    }

    // The text of interpolation, except for the minus sign of a negative zero.
    toString :: (Float) => String
    fn toString(value) {
        if value == 0.0 && 1.0 / value < 0.0 { "-0" } else { "\${value}" }
    }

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
