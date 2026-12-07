// The compiler-supplied `Schema` module for `derive schema` (docs/plans/derive-schema-plan.md).
//
// This is ordinary Laminar source, parsed and checked like any dependency. It is injected as a
// virtual `Schema` module, and only into programs that actually use `derive schema`, so a
// program that never mentions schemas keeps its existing module graph. The generated `T.schema()`
// member is likewise ordinary source: it constructs a descriptor and typed closures with the
// helpers below and is checked and lowered through the shared pipeline.
//
// The storage members of `Schema` are ordinary private-ish module members for now. Forging a
// `Schema(T)` still cannot forge a `T`, because only the owner can supply a `T`-producing
// closure. Stage 3 metadata and stage 4 backend parity extend this interface.

/** The virtual module's path and identity. The basename must be the exported type's name. */
export const schemaModulePath = '/laminar/Schema.lm';
export const schemaModuleId = 'laminar:schema';

/**
 * The library source for a program's integer representation. With default integers a
 * JavaScript number holds Int exactly only to 2^53, so the schema's admitted Int domain is
 * that shared safe range; `// laminar: ints exact` gives the full 64-bit domain. Either way
 * the same program admits the same values on every backend.
 */
export function schemaLibrarySource(ints: 'default' | 'exact' = 'default'): string {
    const maxInt = ints === 'exact' ? '9223372036854775807' : '9007199254740991';
    const maxNegativeMagnitude = ints === 'exact' ? '9223372036854775808' : '9007199254740991';
    const decodeInt =
        ints === 'exact'
            ? `    fn decodeInt(found: Lookup(Input), path: List(String)): Result(Int, List(ValidationError)) {
        match integerText(found, path, false) {
            Result.Ok(text) -> {
                if intTextFits(text) then {
                    match String.charList(text) {
                        ['-', ...digits] -> {
                            if digitsAtMost(digits, "9223372036854775807") then {
                                Result.Ok(0 - accumulateInt(0, digits))
                            } else {
                                // The magnitude is 2^63, whose negation is Int's minimum.
                                Result.Ok(0 - 9223372036854775807 - 1)
                            }
                        }
                        digits -> Result.Ok(accumulateInt(0, digits))
                    }
                } else {
                    outOfRange(path)
                }
            }
            Result.Err(errors) -> Result.Err(errors)
        }
    }`
            : `    fn decodeInt(found: Lookup(Input), path: List(String)): Result(Int, List(ValidationError)) {
        match integerText(found, path, false) {
            Result.Ok(text) -> {
                if intTextFits(text) then {
                    match String.charList(text) {
                        ['-', ...digits] -> Result.Ok(0 - accumulateInt(0, digits))
                        digits -> Result.Ok(accumulateInt(0, digits))
                    }
                } else {
                    outOfRange(path)
                }
            }
            Result.Err(errors) -> Result.Err(errors)
        }
    }`;
    return `// laminar: dual
// The schema capability: descriptor algebra, portable Input algebra, structured validation
// errors and the typed decode/encode bridge.

type Schema(a) := {
    descriptor: Schema.Descriptor,
    runDecode: (Schema.Input) ={![]}> Schema.Result(a, List(Schema.ValidationError)),
    runEncode: (a) ={![]}> Schema.Result(Schema.Input, List(Schema.ValidationError)),
}

impl Schema {
    type Result(a, e) := [Ok(a), Err(e)]

    // One validation failure. \`path\` is the field/case path from the root, \`code\` is a stable
    // identifier, and \`expected\` describes the admitted shape for presentation layers.
    type ValidationError := {path: List(String), code: String, expected: String}

    // Portable data. Nominal wrappers add no node: their backing shape is described directly
    // and the Schema(T) value supplies the nominal identity. IRecord is an ordered list so
    // duplicate keys survive for rejection; INone/ISome keep nested options distinct.
    type Input := [
        IBool(Bool),
        IString(String),
        IInteger(String),
        IFloat(Float),
        IRecord(List((String, Input))),
        IEnum(String),
        INone,
        ISome(Input),
    ]

    // The read-only descriptor algebra. Keys are source field/case names, never backend tags.
    // A description is the declaration's documentation comment, if it has one; it is never a
    // key and never affects validation.
    type Descriptor := [
        BoolKind(String),
        StringKind(String),
        IntegerKind(String),
        FloatKind(String),
        RecordKind(List(Field)),
        EnumKind(List(Case)),
        OptionKind(Descriptor),
        NominalKind(String, Option(String), Descriptor),
    ]
    // A field carries its declaration's documentation comment, if it has one, and the
    // declared default value as portable Input, if it has one; the generated decoder is the
    // authority for using either.
    type Field := {key: String, description: Option(String), default: Option(Input), schema: Descriptor}
    type Case := {key: String, description: Option(String)}

    // How many entries carry a key: 0, 1, or more. More than one is a duplicate.
    type Lookup(t) := [Found(t), Missing, Duplicated]

    fn make(
        descriptor: Descriptor,
        decode: (Input) ={![]}> Result(a, List(ValidationError)),
        encode: (a) ={![]}> Result(Input, List(ValidationError)),
    ): Schema(a) {
        Schema.{descriptor: descriptor, runDecode: decode, runEncode: encode}
    }

    fn describe(schema: Schema(a)): Descriptor {
        let Schema.{descriptor} = schema
        descriptor
    }

    fn decode(schema: Schema(a), input: Input): Result(a, List(ValidationError)) {
        let Schema.{runDecode} = schema
        runDecode(input)
    }

    fn encode(schema: Schema(a), value: a): Result(Input, List(ValidationError)) {
        let Schema.{runEncode} = schema
        runEncode(value)
    }

    // Descriptor constructors, so generated code never spells the descriptor union inline.
    fn boolKind(name: String): Descriptor { Descriptor.BoolKind(name) }
    fn stringKind(name: String): Descriptor { Descriptor.StringKind(name) }
    fn integerKind(name: String): Descriptor { Descriptor.IntegerKind(name) }
    fn floatKind(name: String): Descriptor { Descriptor.FloatKind(name) }
    fn recordKind(fields: List(Field)): Descriptor { Descriptor.RecordKind(fields) }
    fn enumKind(cases: List(Case)): Descriptor { Descriptor.EnumKind(cases) }
    fn optionKind(inner: Descriptor): Descriptor { Descriptor.OptionKind(inner) }
    fn nominalKind(name: String, description: Option(String), inner: Descriptor): Descriptor {
        Descriptor.NominalKind(name, description, inner)
    }
    fn field(
        key: String,
        description: Option(String),
        default: Option(Input),
        schema: Descriptor,
    ): Field {
        Field.{key: key, description: description, default: default, schema: schema}
    }
    fn enumCase(key: String, description: Option(String)): Case {
        Case.{key: key, description: description}
    }

    // Validation helpers shared by generated codecs and descriptor-directed consumers.
    fn error(path: List(String), code: String, expected: String): ValidationError {
        ValidationError.{path: path, code: code, expected: expected}
    }

    fn append(items: List(t), item: t): List(t) {
        match items {
            [] -> [item]
            [first, ...rest] -> [first, ...append(rest, item)]
        }
    }

    fn child(path: List(String), key: String): List(String) { append(path, key) }

    // Prefix the paths of failures reported below a field, so a nested schema's errors are
    // rooted where the outer decoder found the value.
    fn prependPaths(prefix: List(String), path: List(String)): List(String) {
        match prefix {
            [] -> path
            [one, ...rest] -> [one, ...prependPaths(rest, path)]
        }
    }

    fn prependError(prefix: List(String), failure: ValidationError): ValidationError {
        error(prependPaths(prefix, failure.path), failure.code, failure.expected)
    }

    fn prepend(prefix: List(String), failures: List(ValidationError)): List(ValidationError) {
        match failures {
            [] -> []
            [one, ...rest] -> [prependError(prefix, one), ...prepend(prefix, rest)]
        }
    }

    fn concat(a: List(t), b: List(t)): List(t) {
        match a {
            [] -> b
            [x, ...rest] -> [x, ...concat(rest, b)]
        }
    }

    fn isEmpty(items: List(t)): Bool {
        match items {
            [] -> true
            [_, ..._] -> false
        }
    }

    // The one entry for \`key\`, or why there is not exactly one.
    fn lookup(key: String, entries: List((String, t))): Lookup(t) {
        match entries {
            [] -> Lookup.Missing
            [(k, value), ...rest] -> {
                if k == key then {
                    match lookup(key, rest) {
                        Lookup.Missing -> Lookup.Found(value)
                        Lookup.Found(_) -> Lookup.Duplicated
                        Lookup.Duplicated -> Lookup.Duplicated
                    }
                } else lookup(key, rest)
            }
        }
    }

    fn knownKey(key: String, fields: List(Field)): Bool {
        match fields {
            [] -> false
            [field, ...rest] -> if field.key == key then true else knownKey(key, rest)
        }
    }

    fn findField(key: String, fields: List(Field)): Option(Field) {
        match fields {
            [] -> Option.None
            [field, ...rest] -> {
                if field.key == key then Option.Some(field) else findField(key, rest)
            }
        }
    }

    fn collectUnknownKeys(
        fields: List(Field),
        entries: List((String, t)),
        keys: List(String),
    ): List(String) {
        match entries {
            [] -> keys
            [(key, _), ...rest] -> {
                if knownKey(key, fields) then { collectUnknownKeys(fields, rest, keys) } else {
                    collectUnknownKeys(fields, rest, append(keys, key))
                }
            }
        }
    }

    fn charsLess(a: List(Char), b: List(Char)): Bool {
        match a {
            [] -> true
            [c, ...rest] -> match b {
                [] -> false
                [d, ...restB] -> {
                    if Char.code(c) < Char.code(d) then { true } else {
                        if Char.code(c) > Char.code(d) then { false } else { charsLess(rest, restB) }
                    }
                }
            }
        }
    }

    fn keyLess(a: String, b: String): Bool {
        charsLess(String.charList(a), String.charList(b))
    }

    fn insertKey(sorted: List(String), key: String): List(String) {
        match sorted {
            [] -> [key]
            [s, ...rest] -> {
                if keyLess(key, s) then { [key, s, ...rest] } else { [s, ...insertKey(rest, key)] }
            }
        }
    }

    fn sortKeys(keys: List(String), sorted: List(String)): List(String) {
        match keys {
            [] -> sorted
            [first, ...rest] -> sortKeys(rest, insertKey(sorted, first))
        }
    }

    fn unknownErrorsFor(keys: List(String), path: List(String)): List(ValidationError) {
        match keys {
            [] -> []
            [key, ...rest] -> {
                [
                    error(child(path, key), "unknown", "no such field"),
                    ...unknownErrorsFor(rest, path),
                ]
            }
        }
    }

    // Unknown keys, sorted by key (stage 3 sorts these by key).
    fn unknownErrors(
        fields: List(Field),
        path: List(String),
        entries: List((String, t)),
    ): List(ValidationError) {
        let keys = collectUnknownKeys(fields, entries, [])
        let sorted = sortKeys(keys, [])
        unknownErrorsFor(sorted, path)
    }

    // Presentation is a library concern; this is the plain debug rendering.
    fn pathText(path: List(String)): String {
        match path {
            [] -> ""
            [one, ...rest] -> match rest {
                [] -> one
                _ -> "\${one}.\${pathText(rest)}"
            }
        }
    }

    fn errorText(failure: ValidationError): String {
        "\${failure.code}:\${pathText(failure.path)}"
    }

    fn errorsText(failures: List(ValidationError)): String {
        match failures {
            [] -> ""
            [one, ...rest] -> match rest {
                [] -> errorText(one)
                _ -> "\${errorText(one)}|\${errorsText(rest)}"
            }
        }
    }

    fn errorsOf(result: Result(a, List(ValidationError))): List(ValidationError) {
        match result {
            Result.Ok(_) -> []
            Result.Err(errors) -> errors
        }
    }

    fn decodeString(found: Lookup(Input), path: List(String)): Result(String, List(ValidationError)) {
        match found {
            Lookup.Found(Input.IString(text)) -> Result.Ok(text)
            Lookup.Found(_) -> Result.Err([error(path, "type", "String")])
            Lookup.Missing -> Result.Err([error(path, "missing", "String")])
            Lookup.Duplicated -> Result.Err([error(path, "duplicate", "String")])
        }
    }

    fn decodeBool(found: Lookup(Input), path: List(String)): Result(Bool, List(ValidationError)) {
        match found {
            Lookup.Found(Input.IBool(value)) -> Result.Ok(value)
            Lookup.Found(_) -> Result.Err([error(path, "type", "Bool")])
            Lookup.Missing -> Result.Err([error(path, "missing", "Bool")])
            Lookup.Duplicated -> Result.Err([error(path, "duplicate", "Bool")])
        }
    }

    fn decodeFloat(found: Lookup(Input), path: List(String)): Result(Float, List(ValidationError)) {
        match found {
            Lookup.Found(Input.IFloat(value)) -> {
                if value * 0 == 0 then { Result.Ok(value) } else {
                    Result.Err([error(path, "non-finite", "a finite value")])
                }
            }
            Lookup.Found(_) -> Result.Err([error(path, "type", "Float")])
            Lookup.Missing -> Result.Err([error(path, "missing", "Float")])
            Lookup.Duplicated -> Result.Err([error(path, "duplicate", "Float")])
        }
    }

    // Canonical base-10 text: optional \`-\`, no leading \`+\`, no leading zeros except \`0\`, and
    // no negative zero. The unsigned scalars are additionally range-checked against their
    // maximum when their text is decoded.
    fn isDigit(char: Char): Bool {
        let code = Char.code(char)
        code >= Char.code('0') && code <= Char.code('9')
    }

    fn digitValue(char: Char): Int { Char.code(char) - Char.code('0') }

    fn allDigits(chars: List(Char)): Bool {
        match chars {
            [] -> true
            [char, ...rest] -> if isDigit(char) then allDigits(rest) else false
        }
    }

    fn canonicalDigits(chars: List(Char)): Bool {
        match chars {
            [] -> false
            ['0'] -> true
            ['0', ..._] -> false
            [first, ...rest] -> if first >= '1' && first <= '9' then allDigits(rest) else false
        }
    }

    fn canonicalInteger(text: String): Bool {
        match String.charList(text) {
            [] -> false
            ['-', ...rest] -> match rest {
                ['0'] -> false
                _ -> canonicalDigits(rest)
            }
            digits -> canonicalDigits(digits)
        }
    }

    fn notNegative(text: String): Bool {
        match String.charList(text) {
            ['-', ..._] -> false
            _ -> true
        }
    }

    fn admittedInteger(text: String, unsigned: Bool): Bool {
        if unsigned then canonicalInteger(text) && notNegative(text) else canonicalInteger(text)
    }

    fn integerText(
        found: Lookup(Input),
        path: List(String),
        unsigned: Bool,
    ): Result(String, List(ValidationError)) {
        match found {
            Lookup.Found(Input.IInteger(text)) -> {
                if admittedInteger(text, unsigned) then { Result.Ok(text) } else {
                    Result.Err([error(path, "canonical-integer", "canonical base-10 text")])
                }
            }
            Lookup.Found(_) -> Result.Err([error(path, "type", "Integer")])
            Lookup.Missing -> Result.Err([error(path, "missing", "Integer")])
            Lookup.Duplicated -> Result.Err([error(path, "duplicate", "Integer")])
        }
    }

    fn accumulateInt(acc: Int, chars: List(Char)): Int {
        match chars {
            [] -> acc
            [char, ...rest] -> accumulateInt(acc * 10 + digitValue(char), rest)
        }
    }

    fn accumulateU64(acc: U64, chars: List(Char)): U64 {
        match chars {
            [] -> acc
            [char, ...rest] -> accumulateU64(
                acc * U64.fromInteger(10) + U64.fromInteger(digitValue(char)),
                rest,
            )
        }
    }

    fn outOfRange(path: List(String)): Result(Int, List(ValidationError)) {
        Result.Err([error(path, "integer-range", "value out of range")])
    }

${decodeInt}

    fn charCount(chars: List(Char)): Int {
        match chars {
            [] -> 0
            [_, ...rest] -> 1 + charCount(rest)
        }
    }

    fn charAtMost(a: List(Char), b: List(Char)): Bool {
        match a {
            [] -> true
            [c, ...rest] -> match b {
                [] -> false
                [d, ...restB] -> {
                    if Char.code(c) < Char.code(d) then { true } else {
                        if Char.code(c) > Char.code(d) then { false } else { charAtMost(rest, restB) }
                    }
                }
            }
        }
    }

    fn digitsAtMost(digits: List(Char), maxText: String): Bool {
        let bound = String.charList(maxText)
        if charCount(digits) > charCount(bound) then { false } else {
            if charCount(digits) < charCount(bound) then { true } else { charAtMost(digits, bound) }
        }
    }

    fn integerFits(text: String, maxText: String): Bool {
        digitsAtMost(String.charList(text), maxText)
    }

    // The admitted Int domain. In exact mode it is 64-bit; otherwise it is the largest range
    // a JavaScript number represents exactly, so every backend admits the same values.
    fn intTextFits(text: String): Bool {
        match String.charList(text) {
            ['-', ...digits] -> digitsAtMost(digits, "${maxNegativeMagnitude}")
            digits -> digitsAtMost(digits, "${maxInt}")
        }
    }

    fn decodeU8(found: Lookup(Input), path: List(String)): Result(U8, List(ValidationError)) {
        match integerText(found, path, true) {
            Result.Ok(text) -> {
                if integerFits(text, "255") then {
                    Result.Ok(U8.fromInteger(accumulateInt(0, String.charList(text))))
                } else {
                    Result.Err([error(path, "integer-range", "value out of range")])
                }
            }
            Result.Err(errors) -> Result.Err(errors)
        }
    }

    fn decodeU32(found: Lookup(Input), path: List(String)): Result(U32, List(ValidationError)) {
        match integerText(found, path, true) {
            Result.Ok(text) -> {
                if integerFits(text, "4294967295") then {
                    Result.Ok(U32.fromInteger(accumulateInt(0, String.charList(text))))
                } else {
                    Result.Err([error(path, "integer-range", "value out of range")])
                }
            }
            Result.Err(errors) -> Result.Err(errors)
        }
    }

    fn decodeU64(found: Lookup(Input), path: List(String)): Result(U64, List(ValidationError)) {
        match integerText(found, path, true) {
            Result.Ok(text) -> {
                if integerFits(text, "18446744073709551615") then {
                    Result.Ok(accumulateU64(U64.fromInteger(0), String.charList(text)))
                } else {
                    Result.Err([error(path, "integer-range", "value out of range")])
                }
            }
            Result.Err(errors) -> Result.Err(errors)
        }
    }

    // Canonical base-10 text of a value, for generated encoders.
    fn digitChar(digit: Int): Char { Char.fromCode(48 + digit) }

    fn showNonNegativeInt(n: Int): String {
        if n < 10 then "\${digitChar(n)}" else "\${showNonNegativeInt(n / 10)}\${digitChar(n % 10)}"
    }

    // Prints a negative value without negating it, so Int's minimum needs no special case:
    // its leading digit comes from the remainder, which is always small enough to negate.
    fn showNegativeInt(n: Int): String {
        if n > -10 then { "-\${digitChar(0 - n)}" } else {
            "\${showNegativeInt(n / 10)}\${digitChar(0 - (n % 10))}"
        }
    }

    fn showInt(value: Int): String {
        try {
            if value < 0 then showNegativeInt(value) else showNonNegativeInt(value)
        } catch {
            _ -> "0"
        }
    }

    fn showNonNegativeU64(n: U64): String {
        let ten = U64.fromInteger(10)
        if n < ten then "\${digitChar(Int.fromInteger(n))}" else "\${showNonNegativeU64(n / ten)}\${digitChar(Int.fromInteger(n % ten))}"
    }

    fn showU64(value: U64): String {
        try {
            showNonNegativeU64(value)
        } catch {
            _ -> "0"
        }
    }
}
`;
}
