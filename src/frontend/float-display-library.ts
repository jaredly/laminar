// The bundled Laminar definition of Float display.
//
// This is ordinary Laminar source with the stable identity `laminar:float-display`. It has no public
// spelling: a program gets it by showing a Float. C, Go and direct Wasm are to compile it, while
// the reference and generic TypeScript use JavaScript's `String`.

/** The virtual source identity. Declarations use `@laminar:float-display@display`. */
export const floatDisplayModuleId = 'laminar:float-display';
export const floatDisplayModulePath = '/laminar/FloatDisplay.lm';

/**
 * `display` is what interpolation shows, and `literal` is a Float as source writes it. The powers of
 * five are checked against BigInt arithmetic by `test/float-display.test.ts`.
 */
export const floatDisplayLibrarySource = `// Float display, as ECMAScript \`Number::toString\` and as Laminar source writes a Float.
//
// The digits come from Ryu (Adams, 2018). A finite value is m * 2^e. Scaling it and the two ends
// of the interval that rounds to it by a power of ten gives three whole numbers, and the answer is
// the value of fewest digits between the ends, the nearest to the middle one. Every step is exact
// or has an error that \`test/float-display.test.ts\` proves too small to matter.
//
// No function here may interpolate a Float, throw, or need anything.

// 10^exponent, for an exponent from 0 to 18.
powerOfTen :: (Int) ={}> U64
fn powerOfTen(exponent) {
    match exponent {
        0 -> 1
        1 -> 10
        2 -> 100
        3 -> 1000
        4 -> 10000
        5 -> 100000
        6 -> 1000000
        7 -> 10000000
        8 -> 100000000
        9 -> 1000000000
        10 -> 10000000000
        11 -> 100000000000
        12 -> 1000000000000
        13 -> 10000000000000
        14 -> 100000000000000
        15 -> 1000000000000000
        16 -> 10000000000000000
        17 -> 100000000000000000
        _ -> 1000000000000000000
    }
}

// value / 10^exponent, for an exponent from 0 to 18. Each divisor is a literal, so that no
// division can fail and a compiler can use a multiplication.
dropDigits :: (U64, Int) ={}> U64
fn dropDigits(value, exponent) {
    match exponent {
        0 -> value
        1 -> value / 10
        2 -> value / 100
        3 -> value / 1000
        4 -> value / 10000
        5 -> value / 100000
        6 -> value / 1000000
        7 -> value / 10000000
        8 -> value / 100000000
        9 -> value / 1000000000
        10 -> value / 10000000000
        11 -> value / 100000000000
        12 -> value / 1000000000000
        13 -> value / 10000000000000
        14 -> value / 100000000000000
        15 -> value / 1000000000000000
        16 -> value / 10000000000000000
        17 -> value / 100000000000000000
        _ -> value / 1000000000000000000
    }
}

// The number of decimal digits of a whole number from 1 to 10^17 - 1.
digitCount :: (U64) ={}> Int
fn digitCount(value) {
    if value >= 100000000 {
        if value >= 1000000000000 {
            if value >= 100000000000000 {
                if value >= 10000000000000000 {
                    17
                } else if value >= 1000000000000000 {
                    16
                } else {
                    15
                }
            } else if value >= 10000000000000 {
                14
            } else {
                13
            }
        } else if value >= 10000000000 {
            if value >= 100000000000 { 12 } else { 11 }
        } else if value >= 1000000000 {
            10
        } else {
            9
        }
    } else if value >= 10000 {
        if value >= 1000000 {
            if value >= 10000000 { 8 } else { 7 }
        } else if value >= 100000 {
            6
        } else {
            5
        }
    } else if value >= 100 {
        if value >= 1000 { 4 } else { 3 }
    } else if value >= 10 {
        2
    } else {
        1
    }
}

// A run of zeros, from 0 to 20 of them.
zeros :: (Int) ={}> String
fn zeros(count) {
    match count {
        0 -> ""
        1 -> "0"
        2 -> "00"
        3 -> "000"
        4 -> "0000"
        5 -> "00000"
        6 -> "000000"
        7 -> "0000000"
        8 -> "00000000"
        9 -> "000000000"
        10 -> "0000000000"
        11 -> "00000000000"
        12 -> "000000000000"
        13 -> "0000000000000"
        14 -> "00000000000000"
        15 -> "000000000000000"
        16 -> "0000000000000000"
        17 -> "00000000000000000"
        18 -> "000000000000000000"
        19 -> "0000000000000000000"
        _ -> "00000000000000000000"
    }
}

// The zeros that \`digits\` needs before it to fill \`width\` places.
padding :: (U64, Int) ={}> String
fn padding(digits, width) {
    if digits >= powerOfTen(width - 1) { "" } else { zeros(width - digitCount(digits)) }
}

// 5^exponent for an exponent from 0 to 27, shifted left until its top bit is set.
smallPowerOfFive :: (Int) ={}> U64
fn smallPowerOfFive(exponent) {
    match exponent {
        0 -> 0x8000000000000000
        1 -> 0xA000000000000000
        2 -> 0xC800000000000000
        3 -> 0xFA00000000000000
        4 -> 0x9C40000000000000
        5 -> 0xC350000000000000
        6 -> 0xF424000000000000
        7 -> 0x9896800000000000
        8 -> 0xBEBC200000000000
        9 -> 0xEE6B280000000000
        10 -> 0x9502F90000000000
        11 -> 0xBA43B74000000000
        12 -> 0xE8D4A51000000000
        13 -> 0x9184E72A00000000
        14 -> 0xB5E620F480000000
        15 -> 0xE35FA931A0000000
        16 -> 0x8E1BC9BF04000000
        17 -> 0xB1A2BC2EC5000000
        18 -> 0xDE0B6B3A76400000
        19 -> 0x8AC7230489E80000
        20 -> 0xAD78EBC5AC620000
        21 -> 0xD8D726B7177A8000
        22 -> 0x878678326EAC9000
        23 -> 0xA968163F0A57B400
        24 -> 0xD3C21BCECCEDA100
        25 -> 0x84595161401484A0
        26 -> 0xA56FA5B99019A5C8
        _ -> 0xCECB8F27F4200F3A
    }
}

// The top 128 bits of 5^(28 * (index - 11)) for an index from 0 to 22, rounded up, and 2 more. The
// excess keeps a product that is cut off from being less than the true power. The arms for values
// of ordinary size are first.
largePowerOfFive :: (Int) ={}> (U64, U64)
fn largePowerOfFive(index) {
    match index {
        11 -> (0x8000000000000000, 0x0000000000000002)
        12 -> (0x813F3978F8940984, 0x4000000000000002)
        10 -> (0xFD87B5F28300CA0D, 0x8BCA9D6E188853FF)
        13 -> (0x82818F1281ED449F, 0xBFF8F10E7A8921A7)
        9 -> (0xFB158592BE068D2E, 0xEED6E2F0F0D56715)
        14 -> (0x83C7088E1AAB65DB, 0x792667C6DA79E0FD)
        8 -> (0xF8A95FCF88747D94, 0x75A44C6397CE912D)
        15 -> (0x850FADC09923329E, 0x03E2CF6BC604DDB3)
        7 -> (0xF64335BCF065D37D, 0x4D4617B5FF4A16D8)
        16 -> (0x865B86925B9BC5C2, 0x0B8A2392BA45A9B5)
        6 -> (0xF3E2F893DEC3F126, 0x5A89DBA3C3EFCCFD)
        17 -> (0x87AA9AFF79042286, 0x90FB44D2F05D0845)
        5 -> (0xF18899B1BC3F8CA1, 0xDC44E6C3CB279AC4)
        18 -> (0x88FCF317F22241E2, 0x441FECE3BDF81F06)
        4 -> (0xEF340A98172AACE4, 0x86FB897116C87C37)
        19 -> (0x8A5296FFE33CC92F, 0x82BD6B70D99AAA72)
        3 -> (0xECE53CEC4A314EBD, 0xA4F8BF563524642B)
        20 -> (0x8BAB8EEFB6409C1A, 0x1AD089B6C2F75491)
        2 -> (0xEA9C227723EE8BCB, 0x465E15A979C1CADF)
        21 -> (0x8D07E33455637EB2, 0xDB0B487B6423E1EB)
        1 -> (0xE858AD248F5C22C9, 0xD1B3400F8F9CFF6B)
        22 -> (0x8E679C2F5E44FF8F, 0x570F09EAA7EA764B)
        _ -> (0xE61ACF033D1A45DF, 0x6FB92487298E33C0)
    }
}

// 2^exponent, for an exponent from 4 to 8.
powerOfTwo :: (Int) ={}> U64
fn powerOfTwo(exponent) {
    match exponent {
        4 -> 16
        5 -> 32
        6 -> 64
        7 -> 128
        _ -> 256
    }
}

// The top 64 bits of the 192-bit product of \`value\` and the two words of a power.
scale :: (U64, U64, U64) ={}> U64
fn scale(value, high, low) {
    let top = U64.mulHigh(value, high)
    if scaleRest(value, high, low) < value * high { top + 1 } else { top }
}

// The next 64 bits of the same product.
scaleRest :: (U64, U64, U64) ={}> U64
fn scaleRest(value, high, low) {
    value * high + U64.mulHigh(value, low)
}

// The text of digits * 10^exponent, where the digits do not end in a zero.
layout :: (String, U64, Int) ={}> String
fn layout(sign, digits, exponent) {
    if exponent < 0 && exponent > -18 && digits >= powerOfTen(-exponent) {
        let whole = dropDigits(digits, -exponent)
        let rest = digits - whole * powerOfTen(-exponent)
        "\${sign}\${whole}.\${padding(rest, -exponent)}\${rest}"
    } else {
        let count = digitCount(digits)
        // Where the decimal point is, counted from the first digit.
        let point = count + exponent
        if exponent >= 0 && point <= 21 {
            "\${sign}\${digits}\${zeros(exponent)}"
        } else if point <= 0 && point > -6 {
            "\${sign}0.\${zeros(-point)}\${digits}"
        } else {
            let mark = if point > 0 { "e+" } else { "e" }
            if count == 1 {
                "\${sign}\${digits}\${mark}\${point - 1}"
            } else {
                let first = dropDigits(digits, count - 1)
                let rest = digits - first * powerOfTen(count - 1)
                "\${sign}\${first}.\${padding(rest, count - 1)}\${rest}\${mark}\${point - 1}"
            }
        }
    }
}

// Rounds \`value\` to drop its last \`count\` digits, which is at least 1. \`below\` is the lower end
// after the same digits are dropped, and is not itself an answer. \`whole\` says that nothing was cut
// off when the value was scaled, so that a half is exactly one and goes to the even neighbour.
round :: (String, U64, U64, Bool, Int, Int) ={}> String
fn round(sign, value, below, whole, count, exponent) {
    let kept = dropDigits(value, count)
    let unit = powerOfTen(count)
    let rest = value - kept * unit
    let half = unit / 2
    let up = kept == below || rest > half || (rest == half && (not whole || bitAnd(kept, 1) == 1))
    layout(sign, if up { kept + 1 } else { kept }, exponent + count)
}

// Drops as many digits as leave a whole number greater than \`low\` and at most \`high\`. If that can
// be done for some count it can for each smaller one, so the steps halve.
shorten :: (String, U64, U64, U64, Bool, Int, Int) ={}> String
fn shorten(sign, value, low, high, whole, count, exponent) {
    let low8 = low / 100000000
    let high8 = high / 100000000
    if low8 < high8 {
        shorten(sign, value, low8, high8, whole, count + 8, exponent)
    } else {
        let low4 = low / 10000
        let high4 = high / 10000
        if low4 < high4 {
            shortenBelow4(sign, value, low4, high4, whole, count + 4, exponent)
        } else {
            shortenBelow4(sign, value, low, high, whole, count, exponent)
        }
    }
}

// The same, when at most 3 more digits can go.
shortenBelow4 :: (String, U64, U64, U64, Bool, Int, Int) ={}> String
fn shortenBelow4(sign, value, low, high, whole, count, exponent) {
    let low2 = low / 100
    let high2 = high / 100
    if low2 < high2 {
        shortenLast(sign, value, low2, high2, whole, count + 2, exponent)
    } else {
        shortenLast(sign, value, low, high, whole, count, exponent)
    }
}

// The same, when at most 1 more digit can go.
shortenLast :: (String, U64, U64, U64, Bool, Int, Int) ={}> String
fn shortenLast(sign, value, low, high, whole, count, exponent) {
    let low1 = low / 10
    if low1 < high / 10 {
        round(sign, value, low1, whole, count + 1, exponent)
    } else {
        round(sign, value, low, whole, count, exponent)
    }
}

// The text of a finite value other than zero, from its bits without the sign.
finite :: (String, U64) ={}> String
fn finite(sign, bits) {
    let field = Int.fromInteger(bits / 0x0010000000000000)
    let fraction = bitAnd(bits, 0x000FFFFFFFFFFFFF)
    // The value is mantissa * 2^(binary + 2). The ends of its interval are 2 away from
    // 4 * mantissa, or 1 below it where the Floats below are twice as close.
    let mantissa = if field == 0 { fraction } else { fraction + 0x0010000000000000 }
    let binary = if field == 0 { -1076 } else { field - 1077 }
    // One less than the floor of log10(2^binary), so at least one digit is always dropped.
    let decimal = (binary * 78913 + 104857600) / 262144 - 401
    // Multiplying by 2^binary / 10^decimal, which is 5^five * 2^(binary + five).
    let five = -decimal
    let (large1, large0) = largePowerOfFive((five + 308) / 28)
    let small = smallPowerOfFive((five + 308) % 28)
    let power1 = scale(small, large1, large0)
    let power0 = scaleRest(small, large1, large0)
    // The second term is the floor of log2(5^five).
    let shift = binary + five + (five * 1217359 + 524288000) / 524288 - 999
    let unit = powerOfTwo(if power1 < 0x8000000000000000 { shift + 1 } else { shift })
    let middle = mantissa * 4 * unit
    let above = middle + 2 * unit
    let below = if fraction == 0 && field > 1 { middle - unit } else { middle - 2 * unit }
    let value = scale(middle, power1, power0)
    let high = scale(above, power1, power0)
    let low = scale(below, power1, power0)
    // Only these powers can give a whole number. Nothing is cut off from one.
    if five > -24 && five < 56 {
        let whole = scaleRest(middle, power1, power0) == 0
        // The ends round to the value if its mantissa is even. An end that does is an answer itself.
        if bitAnd(mantissa, 1) == 0 {
            let before = if scaleRest(below, power1, power0) == 0 { low - 1 } else { low }
            shorten(sign, value, before, high, whole, 0, decimal)
        } else {
            let last = if scaleRest(above, power1, power0) == 0 { high - 1 } else { high }
            shorten(sign, value, low, last, whole, 0, decimal)
        }
    } else {
        shorten(sign, value, low, high, false, 0, decimal)
    }
}

// The value without its fraction, or 0 if that is no Int.
truncated :: (Float) ={}> Int
fn truncated(value) {
    try { Float.trunc(value) } catch { IntConversion(_) -> 0 }
}

// Whether the value is a whole number that an Int holds and whose digits are all significant.
isSmallInteger :: (Float, Int) ={}> Bool
fn isSmallInteger(value, whole) {
    Float.fromInt(whole) == value && whole <= 9007199254740991 && whole >= -9007199254740991
}

// A value that is not a small integer.
displayOther :: (Float) ={}> String
fn displayOther(value) {
    let bits = Float.toBits(value)
    if bits < 0x7FF0000000000000 {
        finite("", bits)
    } else if value < 0.0 {
        let magnitude = bitAnd(bits, 0x7FFFFFFFFFFFFFFF)
        if magnitude < 0x7FF0000000000000 { finite("-", magnitude) } else { "-Infinity" }
    } else if value > 0.0 {
        "Infinity"
    } else {
        "NaN"
    }
}

// What interpolation shows, which is ECMAScript \`Number::toString\`.
display :: (Float) ={}> String
fn display(value) {
    let whole = truncated(value)
    if isSmallInteger(value, whole) { "\${whole}" } else { displayOther(value) }
}

// A Float as source writes it: a whole number keeps its point, and -0.0 its sign.
literal :: (Float) ={}> String
fn literal(value) {
    let whole = truncated(value)
    if isSmallInteger(value, whole) {
        if whole == 0 && 1.0 / value < 0.0 { "-0.0" } else { "\${whole}.0" }
    } else {
        let text = displayOther(value)
        // Every Float from 2^53 is whole, and from 1e21 it has an exponent.
        let magnitude = if value < 0.0 { -value } else { value }
        if magnitude >= 9007199254740992.0 && magnitude < 1000000000000000000000.0 {
            "\${text}.0"
        } else {
            text
        }
    }
}
`;
