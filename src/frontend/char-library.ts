// The bundled Laminar definitions for the prelude `Char` type's ASCII predicates.
//
// This is ordinary Laminar source checked under the stable identity `laminar:char`, like the
// bundled `List` library and the compiler-supplied `Task` and `Schema` modules. It is not loaded
// through a module host: the checker receives its checked schemes as builtin member bindings, so
// single-file checking, compiler APIs, the CLI and the playground all see the same members.

/** The virtual source identity. Declarations use `@laminar:char@Char.isAsciiAlpha` and friends. */
export const charModuleId = 'laminar:char';
export const charModulePath = '/laminar/CharBuiltins.lm';

/** The qualified spellings of the source-defined members this module publishes. */
export const charMemberSpellings = [
    'Char.isAsciiAlpha',
    'Char.isAsciiDigit',
    'Char.isAsciiAlnum',
] as const;

export const charLibrarySource = `// Bundled definitions of the prelude Char ASCII predicates. The ranges are exact ASCII ranges.

fn asciiAlpha(code: Int): Bool {
    (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

fn asciiDigit(code: Int): Bool {
    code >= 48 && code <= 57
}

impl Char {
    // Whether the character is an ASCII letter, A-Z or a-z.
    isAsciiAlpha :: (Char) => Bool
    fn isAsciiAlpha(value) {
        asciiAlpha(Char.code(value))
    }

    // Whether the character is an ASCII digit, 0-9.
    isAsciiDigit :: (Char) => Bool
    fn isAsciiDigit(value) {
        asciiDigit(Char.code(value))
    }

    // Whether the character is an ASCII letter or digit.
    isAsciiAlnum :: (Char) => Bool
    fn isAsciiAlnum(value) {
        let code = Char.code(value)
        asciiAlpha(code) || asciiDigit(code)
    }
}
`;
