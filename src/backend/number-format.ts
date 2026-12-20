/**
 * ECMAScript `Number::toString` as a pure function: the shortest round-tripping digits, the
 * decimal exponent and the sign, then the positional or exponent layout the spec picks. The
 * C and Go runtimes spell the same layout as code (they cannot call this module at run time);
 * this is the reference their output is checked against.
 */

export type NumberDigits =
    | { kind: 'nan' }
    | { kind: 'zero' }
    | { kind: 'infinity'; sign: '' | '-' }
    /** value = sign × d.ddd × 10^exponent, with `digits` the shortest digits, no trailing zeros. */
    | { kind: 'finite'; sign: '' | '-'; digits: string; exponent: number };

/** Shortest round-tripping digits, sign and exponent of a number. Zero covers -0. */
export function numberDigits(x: number): NumberDigits {
    if (Number.isNaN(x)) return { kind: 'nan' };
    if (x === 0) return { kind: 'zero' };
    const sign = x < 0 ? '-' : '';
    if (!Number.isFinite(x)) return { kind: 'infinity', sign };
    // With no argument, toExponential gives as many digits as needed to round-trip.
    const [mantissa, exponent] = Math.abs(x).toExponential().split('e');
    return {
        kind: 'finite',
        sign,
        digits: mantissa!.replace('.', ''),
        exponent: Number(exponent),
    };
}

/** ECMAScript Number::toString for a number. Equal to `String(x)`. */
export function formatNumber(x: number): string {
    const parts = numberDigits(x);
    switch (parts.kind) {
        case 'nan':
            return 'NaN';
        case 'zero':
            return '0';
        case 'infinity':
            return parts.sign + 'Infinity';
    }
    const { sign, digits, exponent } = parts;
    const count = digits.length;
    // n: the position of the decimal point relative to the first digit.
    const point = exponent + 1;
    if (count <= point && point <= 21) return sign + digits + '0'.repeat(point - count);
    if (0 < point && point <= 21) return sign + digits.slice(0, point) + '.' + digits.slice(point);
    if (-6 < point && point <= 0) return sign + '0.' + '0'.repeat(-point) + digits;
    const mantissa = count > 1 ? digits[0] + '.' + digits.slice(1) : digits;
    const power = point - 1;
    return sign + mantissa + 'e' + (power < 0 ? '-' : '+') + Math.abs(power);
}
