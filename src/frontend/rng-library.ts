// The compiler-supplied `Rng` module: a seeded pseudo-random number generator.
//
// It is ordinary Laminar source, checked like any dependency under the stable identity
// `laminar:rng`. A program imports it with a bare `import Rng`, as it does `Json`
// (`json-library.ts`).
//
// The generator is SplitMix64 (Steele, Lea and Flood, 2014). It keeps one word, takes any seed, and
// needs only wrapping U64 arithmetic, so a seed gives the same sequence on every target. It is not
// for secrets.

/** The virtual module's path and identity. The basename must be the exported type's name. */
export const rngModulePath = '/laminar/Rng.lm';
export const rngModuleId = 'laminar:rng';

export const rngLibrarySource = `// A seeded pseudo-random number generator (SplitMix64), for games, tests and simulations.
//
// One seed gives the same sequence on every target. Anyone who sees a few numbers can work out the
// rest, so do not use it for secrets.
type Rng = {state: U64}

// A word less than limit, which is not 0. The first (2 to the 64) mod limit words are drawn again,
// so that what is left is a whole number of ranges.
fn below(mut ~rng: mut ~Rng, limit: U64): U64 {
    try {
        let word = Rng.next(~rng)
        if word < (0 - limit) % limit { below(~rng, limit) } else { word % limit }
    } catch {
        _ -> 0
    }
}

impl Rng {
    // A generator that starts from a seed. Every Int is a good seed, 0 and neighbours included.
    fn seeded(seed: Int): Rng {
        Rng.{state: U64.fromInteger(seed)}
    }

    // The next 64 random bits.
    fn next(mut ~rng: mut ~Rng): U64 {
        rng.state = rng.state + 0x9E3779B97F4A7C15
        // Dividing by a power of two shifts right. A shift could throw NegativeShift, as far as its
        // type says.
        let a = rng.state
        let b = bitXor(a, a / 0x40000000) * 0xBF58476D1CE4E5B9
        let c = bitXor(b, b / 0x8000000) * 0x94D049BB133111EB
        bitXor(c, c / 0x80000000)
    }

    // A Float in [0.0, 1.0): one of the 2 to the 53 multiples of 2 to the -53, each equally likely.
    fn float(mut ~rng: mut ~Rng): Float {
        Float.fromInt(Int.fromInteger(next(~rng) / 0x800)) / 9007199254740992.0
    }

    // An Int in [low, high), each equally likely. Gives low if the range is empty.
    fn int(mut ~rng: mut ~Rng, low: Int, high: Int): Int {
        if low < high {
            low + Int.fromInteger(below(~rng, U64.fromInteger(high) - U64.fromInteger(low)))
        } else {
            low
        }
    }
}
`;
