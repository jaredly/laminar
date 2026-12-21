// The compiler-supplied `Schema` module for `derive schema` (docs/done/derive-schema-plan.md).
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
 * Version of the canonical binary `Input` transport (docs/done/platforms-plan-phase5.md,
 * stage 2). It is not carried in the byte stream; it participates in `schemaFingerprint`, so a
 * format change invalidates every generated parser, form and bundle artifact. Version 2 adds
 * the list and case tags (9 and 10); every version-1 byte string is still valid version 2. Version
 * 3 adds the nesting limit to the writers (`Snapshot.encodeInput` and the generated `encodeInput`
 * refuse a value nested deeper than the reader accepts, which recursive types can reach); the bytes
 * are unchanged, so every version-2 byte string is still valid version 3.
 */
export const schemaTransportVersion = 3;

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
        match integerText(found, path, false, "Int") {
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
        match integerText(found, path, false, "Int") {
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
        IList(List(Input)),
        ICase(String, List(Input)),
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
        ListKind(Descriptor),
        UnionKind(List(UnionCase)),
        // A back-reference to the nearest enclosing NominalKind of that name, so a recursive
        // type's descriptor is finite. It is never the root of a descriptor.
        RefKind(String),
    ]
    // A field carries its declaration's documentation comment, if it has one, and the
    // declared default value as portable Input, if it has one; the generated decoder is the
    // authority for using either.
    type Field := {key: String, description: Option(String), default: Option(Input), schema: Descriptor}
    type Case := {key: String, description: Option(String)}
    // A union case with positional, unnamed payload descriptors. Cases of a union are ordered
    // alphabetically by key (code-point order); a nullary case has an empty payload.
    type UnionCase := {key: String, description: Option(String), payload: List(Descriptor)}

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
    fn listKind(inner: Descriptor): Descriptor { Descriptor.ListKind(inner) }
    fn unionKind(cases: List(UnionCase)): Descriptor { Descriptor.UnionKind(cases) }
    fn refKind(name: String): Descriptor { Descriptor.RefKind(name) }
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
    fn unionCase(key: String, description: Option(String), payload: List(Descriptor)): UnionCase {
        UnionCase.{key: key, description: description, payload: payload}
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

    // Linear reversal, for accumulating results in reverse and flipping them once.
    fn reverseInto(items: List(t), acc: List(t)): List(t) {
        match items {
            [] -> acc
            [first, ...rest] -> reverseInto(rest, [first, ...acc])
        }
    }

    fn reverse(items: List(t)): List(t) { reverseInto(items, []) }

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

    // ---- List and payload-union decoding helpers for generated codecs ----

    fn itemCountFrom(items: List(t), count: Int): Int {
        match items {
            [] -> count
            [_, ...rest] -> itemCountFrom(rest, count + 1)
        }
    }

    fn itemCount(items: List(t)): Int { itemCountFrom(items, 0) }

    // True when a union case carries exactly \`expected\` payload values.
    fn hasArity(items: List(t), expected: Int): Bool { itemCount(items) == expected }

    // The failure for a case whose payload has the wrong number of values.
    fn arityError(path: List(String), expected: Int): ValidationError {
        error(path, "case-arity", "\${showInt(expected)} values")
    }

    // The path of the element at a zero-based index below \`path\`.
    fn indexPath(path: List(String), index: Int): List(String) {
        child(path, showInt(index))
    }

    fn decodeItems(
        items: List(Input),
        decodeOne: (Input, List(String)) ={![]}> Result(t, List(ValidationError)),
        path: List(String),
        index: Int,
        values: List(t),
        failures: List(ValidationError),
    ): Result(List(t), List(ValidationError)) {
        match items {
            [] -> {
                match failures {
                    [] -> Result.Ok(reverse(values))
                    _ -> Result.Err(reverse(failures))
                }
            }
            [item, ...rest] -> {
                match decodeOne(item, indexPath(path, index)) {
                    Result.Ok(value) -> decodeItems(
                        rest,
                        decodeOne,
                        path,
                        index + 1,
                        [value, ...values],
                        failures,
                    )
                    Result.Err(errors) -> decodeItems(
                        rest,
                        decodeOne,
                        path,
                        index + 1,
                        values,
                        reverseInto(errors, failures),
                    )
                }
            }
        }
    }

    // Decode every element with \`decodeOne\`, which receives the element's own path
    // (\`path\` plus its zero-based index). All element errors are reported, in order. Linear.
    fn decodeList(
        items: List(Input),
        decodeOne: (Input, List(String)) ={![]}> Result(t, List(ValidationError)),
        path: List(String),
    ): Result(List(t), List(ValidationError)) {
        decodeItems(items, decodeOne, path, 0, [], [])
    }

    fn encodeItems(
        items: List(t),
        encodeOne: (t, List(String)) ={![]}> Result(Input, List(ValidationError)),
        path: List(String),
        index: Int,
        values: List(Input),
        failures: List(ValidationError),
    ): Result(Input, List(ValidationError)) {
        match items {
            [] -> {
                match failures {
                    [] -> Result.Ok(Input.IList(reverse(values)))
                    _ -> Result.Err(reverse(failures))
                }
            }
            [item, ...rest] -> {
                match encodeOne(item, indexPath(path, index)) {
                    Result.Ok(value) -> encodeItems(
                        rest,
                        encodeOne,
                        path,
                        index + 1,
                        [value, ...values],
                        failures,
                    )
                    Result.Err(errors) -> encodeItems(
                        rest,
                        encodeOne,
                        path,
                        index + 1,
                        values,
                        reverseInto(errors, failures),
                    )
                }
            }
        }
    }

    // Encode every element with \`encodeOne\` (which receives the element's own path) into an
    // \`IList\`; all element errors are reported, in order. Linear.
    fn encodeList(
        items: List(t),
        encodeOne: (t, List(String)) ={![]}> Result(Input, List(ValidationError)),
        path: List(String),
    ): Result(Input, List(ValidationError)) {
        encodeItems(items, encodeOne, path, 0, [], [])
    }

    fn errorsOf(result: Result(a, List(ValidationError))): List(ValidationError) {
        match result {
            Result.Ok(_) -> []
            Result.Err(errors) -> errors
        }
    }

    // ---- Canonical binary transport (schemaTransportVersion ${schemaTransportVersion}) ----
    //
    // \`decodeBytes\` is the one byte parser both native host tokenization and browser POJO
    // encoding end at. Every multi-byte integer is little-endian. Tags are: 1 Bool, 2 String,
    // 3 Integer, 4 Float (IEEE-754 binary64), 5 Record, 6 Enum, 7 None, 8 Some, 9 List, 10 Case.
    // Strings and integer/enum text are a u32 byte length followed by UTF-8; records are a u32
    // entry count followed by ordered (key, value) pairs; a list is a u32 element count followed
    // by the values; a case is its name as text, a u32 payload count, then the payload values.
    // Tags 9 and 10 were added in transport version 2. The parser is total for bounded input: malformed,
    // truncated, over-limit or over-deep data is a structured \`transport-*\` error, never a trap.

    type Parse := [ParseOk(Input, Int), ParseErr(List(ValidationError))]

    fn transportLimit(): Int { 1048576 }

    fn transportDepthLimit(): Int { 64 }

    fn transportError(code: String, expected: String): List(ValidationError) {
        [error([], code, expected)]
    }

    fn byteAt(at: Int, ~bytes: ~Vector(U8)): Result(U8, List(ValidationError)) {
        try {
            if at >= 0 && at < Vector.size(~bytes) then {
                Result.Ok(dup(~bytes[at]))
            } else {
                Result.Err(transportError("transport-truncated", "more bytes"))
            }
        } catch {
            _ -> Result.Err(transportError("transport-truncated", "more bytes"))
        }
    }

    fn readU32(at: Int, ~bytes: ~Vector(U8)): Result(U32, List(ValidationError)) {
        try {
            if at >= 0 && at + 4 <= Vector.size(~bytes) then {
                let b0 = U32.fromInteger(dup(~bytes[at]))
                let b1 = U32.fromInteger(dup(~bytes[at + 1]))
                let b2 = U32.fromInteger(dup(~bytes[at + 2]))
                let b3 = U32.fromInteger(dup(~bytes[at + 3]))
                Result.Ok(bitOr(
                    bitOr(b0, bitShiftLeft(b1, 8)),
                    bitOr(bitShiftLeft(b2, 16), bitShiftLeft(b3, 24)),
                ))
            } else {
                Result.Err(transportError("transport-truncated", "a 4-byte length"))
            }
        } catch {
            _ -> Result.Err(transportError("transport-truncated", "a 4-byte length"))
        }
    }

    fn readU64At(at: Int, index: Int, acc: U64, ~bytes: ~Vector(U8)): U64 {
        if index == 8 then acc else {
            let byte = U64.fromInteger(dup(~bytes[at + index]))
            readU64At(at, index + 1, bitOr(acc, bitShiftLeft(byte, index * 8)), ~bytes)
        }
    }

    fn readU64(at: Int, ~bytes: ~Vector(U8)): Result(U64, List(ValidationError)) {
        try {
            if at >= 0 && at + 8 <= Vector.size(~bytes) then {
                Result.Ok(readU64At(at, 0, U64.fromInteger(0), ~bytes))
            } else {
                Result.Err(transportError("transport-truncated", "8 float bytes"))
            }
        } catch {
            _ -> Result.Err(transportError("transport-truncated", "8 float bytes"))
        }
    }

    fn utf8Continue(at: Int, end: Int, ~bytes: ~Vector(U8)): Result(Int, List(ValidationError)) {
        if at >= end then {
            Result.Err(transportError("transport-malformed", "valid UTF-8"))
        } else {
            match byteAt(at, ~bytes) {
                Result.Ok(byte) -> {
                    let value = Int.fromInteger(byte)
                    if value >= 128 && value <= 191 then { Result.Ok(value) } else {
                        Result.Err(transportError("transport-malformed", "valid UTF-8"))
                    }
                }
                Result.Err(errors) -> Result.Err(errors)
            }
        }
    }

    fn utf8CodePoint(
        at: Int,
        end: Int,
        ~bytes: ~Vector(U8),
    ): Result((Int, Int), List(ValidationError)) {
        match byteAt(at, ~bytes) {
            Result.Err(errors) -> Result.Err(errors)
            Result.Ok(byte) -> {
                let b0 = Int.fromInteger(byte)
                if b0 < 128 then {
                    Result.Ok((b0, at + 1))
                } else if b0 >= 194 && b0 <= 223 then {
                    match utf8Continue(at + 1, end, ~bytes) {
                        Result.Err(errors) -> Result.Err(errors)
                        Result.Ok(b1) -> Result.Ok(((b0 - 192) * 64 + (b1 - 128), at + 2))
                    }
                } else if b0 >= 224 && b0 <= 239 then {
                    match utf8Continue(at + 1, end, ~bytes) {
                        Result.Err(errors) -> Result.Err(errors)
                        Result.Ok(b1) -> {
                            if (b0 == 224 && b1 < 160) || (b0 == 237 && b1 > 159) then {
                                Result.Err(transportError("transport-malformed", "valid UTF-8"))
                            } else {
                                match utf8Continue(at + 2, end, ~bytes) {
                                    Result.Err(errors) -> Result.Err(errors)
                                    Result.Ok(b2) -> Result.Ok((
                                        (b0 - 224) * 4096 + (b1 - 128) * 64 + (b2 - 128),
                                        at + 3,
                                    ))
                                }
                            }
                        }
                    }
                } else if b0 >= 240 && b0 <= 244 then {
                    match utf8Continue(at + 1, end, ~bytes) {
                        Result.Err(errors) -> Result.Err(errors)
                        Result.Ok(b1) -> {
                            if (b0 == 240 && b1 < 144) || (b0 == 244 && b1 > 143) then {
                                Result.Err(transportError("transport-malformed", "valid UTF-8"))
                            } else {
                                match utf8Continue(at + 2, end, ~bytes) {
                                    Result.Err(errors) -> Result.Err(errors)
                                    Result.Ok(b2) -> match utf8Continue(at + 3, end, ~bytes) {
                                        Result.Err(errors) -> Result.Err(errors)
                                        Result.Ok(b3) -> {
                                            let high = (b0 - 240) * 262144 + (b1 - 128) * 4096
                                            let code = high + (b2 - 128) * 64 + (b3 - 128)
                                            Result.Ok((code, at + 4))
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    Result.Err(transportError("transport-malformed", "valid UTF-8"))
                }
            }
        }
    }

    fn decodeUtf8At(
        at: Int,
        end: Int,
        ~bytes: ~Vector(U8),
    ): Result(String, List(ValidationError)) {
        if at >= end then { Result.Ok("") } else {
            match utf8CodePoint(at, end, ~bytes) {
                Result.Err(errors) -> Result.Err(errors)
                Result.Ok(pair) -> {
                    let (code, next) = pair
                    match decodeUtf8At(next, end, ~bytes) {
                        Result.Ok(rest) -> Result.Ok("\${Char.fromCode(code)}\${rest}")
                        Result.Err(errors) -> Result.Err(errors)
                    }
                }
            }
        }
    }

    // A u32 byte length then that many UTF-8 bytes, giving the text and the next position.
    fn parseText(at: Int, ~bytes: ~Vector(U8)): Result((String, Int), List(ValidationError)) {
        match readU32(at, ~bytes) {
            Result.Err(errors) -> Result.Err(errors)
            Result.Ok(length) -> {
                let start = at + 4
                let end = start + Int.fromInteger(length)
                try {
                    if end > Vector.size(~bytes) then {
                        Result.Err(transportError("transport-truncated", "a complete string"))
                    } else {
                        match decodeUtf8At(start, end, ~bytes) {
                            Result.Ok(text) -> Result.Ok((text, end))
                            Result.Err(errors) -> Result.Err(errors)
                        }
                    }
                } catch {
                    _ -> Result.Err(transportError("transport-malformed", "valid UTF-8"))
                }
            }
        }
    }

    fn pow2(exponent: Int): Float {
        if exponent == 0 then { 1.0 } else if exponent > 0 then {
            2.0 * pow2(exponent - 1)
        } else {
            0.5 * pow2(exponent + 1)
        }
    }

    // Rebuild the exact binary64 from its bits. The mantissa plus its implicit bit is at most
    // 2^53 - 1, so it is exact as an Int; multiplying by a power of two only adjusts the
    // exponent. Signed zero is produced as -1.0 * 0.0, not by subtracting zero from zero.
    fn floatFromBits(bits: U64): Float {
        let sign = bitShiftRight(bits, 63) == U64.fromInteger(1)
        let exponent = Int.fromInteger(bitAnd(bitShiftRight(bits, 52), U64.fromInteger(2047)))
        let mantissa = Int.fromInteger(bitAnd(bits, U64.fromInteger(4503599627370495)))
        let magnitude = if exponent == 0 then {
            Float.fromInt(mantissa) * pow2(0 - 1074)
        } else {
            Float.fromInt(mantissa + 4503599627370496) * pow2(exponent - 1075)
        }
        if sign then {
            if exponent == 0 && mantissa == 0 then { 0.0 * (0.0 - 1.0) } else {
                0.0 - magnitude
            }
        } else {
            magnitude
        }
    }

    fn parseBool(at: Int, depth: Int, ~bytes: ~Vector(U8)): Parse {
        match byteAt(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(byte) -> {
                let value = Int.fromInteger(byte)
                if value == 0 then { Parse.ParseOk(Input.IBool(false), at + 1) } else if value == 1 then {
                    Parse.ParseOk(Input.IBool(true), at + 1)
                } else {
                    Parse.ParseErr(transportError("transport-malformed", "0 or 1"))
                }
            }
        }
    }

    fn parseStringInput(at: Int, depth: Int, ~bytes: ~Vector(U8)): Parse {
        match parseText(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(pair) -> {
                let (text, next) = pair
                Parse.ParseOk(Input.IString(text), next)
            }
        }
    }

    fn parseIntegerInput(at: Int, depth: Int, ~bytes: ~Vector(U8)): Parse {
        match parseText(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(pair) -> {
                let (text, next) = pair
                Parse.ParseOk(Input.IInteger(text), next)
            }
        }
    }

    fn parseEnumInput(at: Int, depth: Int, ~bytes: ~Vector(U8)): Parse {
        match parseText(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(pair) -> {
                let (text, next) = pair
                Parse.ParseOk(Input.IEnum(text), next)
            }
        }
    }

    fn parseFloatInput(at: Int, depth: Int, ~bytes: ~Vector(U8)): Parse {
        match readU64(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(bits) -> {
                let exponent = Int.fromInteger(
                    bitAnd(bitShiftRight(bits, 52), U64.fromInteger(2047)),
                )
                if exponent == 2047 then {
                    Parse.ParseErr(transportError("transport-malformed", "a finite binary64 value"))
                } else {
                    Parse.ParseOk(Input.IFloat(floatFromBits(bits)), at + 8)
                }
            }
        }
    }

    fn parseSome(at: Int, depth: Int, ~bytes: ~Vector(U8)): Parse {
        match parseValue(at, depth + 1, ~bytes) {
            Parse.ParseErr(errors) -> Parse.ParseErr(errors)
            Parse.ParseOk(value, next) -> Parse.ParseOk(Input.ISome(value), next)
        }
    }

    // Entries and items are accumulated in reverse and flipped once, so parsing stays linear.
    fn parseEntries(
        count: Int,
        at: Int,
        acc: List((String, Input)),
        depth: Int,
        ~bytes: ~Vector(U8),
    ): Parse {
        if count == 0 then { Parse.ParseOk(Input.IRecord(reverse(acc)), at) } else {
            match parseText(at, ~bytes) {
                Result.Err(errors) -> Parse.ParseErr(errors)
                Result.Ok(pair) -> {
                    let (key, next) = pair
                    match parseValue(next, depth + 1, ~bytes) {
                        Parse.ParseErr(errors) -> Parse.ParseErr(errors)
                        Parse.ParseOk(value, after) -> parseEntries(
                            count - 1,
                            after,
                            [(key, value), ...acc],
                            depth,
                            ~bytes,
                        )
                    }
                }
            }
        }
    }

    fn parseRecord(at: Int, depth: Int, ~bytes: ~Vector(U8)): Parse {
        match readU32(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(count) -> {
                let entries = Int.fromInteger(count)
                if entries > transportLimit() then {
                    Parse.ParseErr(transportError("transport-too-large", "a bounded record"))
                } else {
                    parseEntries(entries, at + 4, [], depth, ~bytes)
                }
            }
        }
    }

    type Items := [ItemsOk(List(Input), Int), ItemsErr(List(ValidationError))]

    fn parseItems(count: Int, at: Int, acc: List(Input), depth: Int, ~bytes: ~Vector(U8)): Items {
        if count == 0 then { Items.ItemsOk(reverse(acc), at) } else {
            match parseValue(at, depth + 1, ~bytes) {
                Parse.ParseErr(errors) -> Items.ItemsErr(errors)
                Parse.ParseOk(value, after) -> parseItems(count - 1, after, [value, ...acc], depth, ~bytes)
            }
        }
    }

    // A u32 count and then that many values; \`what\` names the container in the limit error.
    fn parseCounted(at: Int, depth: Int, what: String, ~bytes: ~Vector(U8)): Items {
        match readU32(at, ~bytes) {
            Result.Err(errors) -> Items.ItemsErr(errors)
            Result.Ok(count) -> {
                let items = Int.fromInteger(count)
                if items > transportLimit() then {
                    Items.ItemsErr(transportError("transport-too-large", what))
                } else {
                    parseItems(items, at + 4, [], depth, ~bytes)
                }
            }
        }
    }

    fn parseList(at: Int, depth: Int, ~bytes: ~Vector(U8)): Parse {
        match parseCounted(at, depth, "a bounded list", ~bytes) {
            Items.ItemsErr(errors) -> Parse.ParseErr(errors)
            Items.ItemsOk(items, next) -> Parse.ParseOk(Input.IList(items), next)
        }
    }

    fn parseCase(at: Int, depth: Int, ~bytes: ~Vector(U8)): Parse {
        match parseText(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(pair) -> {
                let (name, next) = pair
                match parseCounted(next, depth, "a bounded payload", ~bytes) {
                    Items.ItemsErr(errors) -> Parse.ParseErr(errors)
                    Items.ItemsOk(items, after) -> Parse.ParseOk(Input.ICase(name, items), after)
                }
            }
        }
    }

    fn parseValue(at: Int, depth: Int, ~bytes: ~Vector(U8)): Parse {
        if depth > transportDepthLimit() then {
            Parse.ParseErr(transportError("transport-depth", "nested at most 64 deep"))
        } else {
            match byteAt(at, ~bytes) {
                Result.Err(errors) -> Parse.ParseErr(errors)
                Result.Ok(byte) -> {
                    let tag = Int.fromInteger(byte)
                    if tag == 1 then { parseBool(at + 1, depth, ~bytes) } else if tag == 2 then {
                        parseStringInput(at + 1, depth, ~bytes)
                    } else if tag == 3 then {
                        parseIntegerInput(at + 1, depth, ~bytes)
                    } else if tag == 4 then {
                        parseFloatInput(at + 1, depth, ~bytes)
                    } else if tag == 5 then {
                        parseRecord(at + 1, depth, ~bytes)
                    } else if tag == 6 then {
                        parseEnumInput(at + 1, depth, ~bytes)
                    } else if tag == 7 then {
                        Parse.ParseOk(Input.INone, at + 1)
                    } else if tag == 8 then {
                        parseSome(at + 1, depth, ~bytes)
                    } else if tag == 9 then {
                        parseList(at + 1, depth, ~bytes)
                    } else if tag == 10 then {
                        parseCase(at + 1, depth, ~bytes)
                    } else {
                        Parse.ParseErr(transportError("transport-tag", "an Input tag 1 through 10"))
                    }
                }
            }
        }
    }

    // Parse one canonical Input value and decode it with the same typed decoder as \`decode\`.
    // The buffer is borrowed, never copied: parsing only reads it.
    fn decodeBytes(schema: Schema(a), ~bytes: ~Vector(U8)): Result(a, List(ValidationError)) {
        try {
            let size = Vector.size(~bytes)
            if size > transportLimit() then {
                Result.Err(transportError("transport-too-large", "at most 1048576 bytes"))
            } else {
                match parseValue(0, 0, ~bytes) {
                    Parse.ParseErr(errors) -> Result.Err(errors)
                    Parse.ParseOk(input, at) -> {
                        if at == size then { decode(schema, input) } else {
                            Result.Err(transportError("transport-trailing", "no trailing bytes"))
                        }
                    }
                }
            }
        } catch {
            _ -> Result.Err(transportError("transport-malformed", "well-formed transport bytes"))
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

    // \`name\` is the scalar being decoded (Int, U8, U32 or U64): the expected text of a mistyped,
    // missing or duplicated value, matching the other scalars and the external JavaScript artifact.
    fn integerText(
        found: Lookup(Input),
        path: List(String),
        unsigned: Bool,
        name: String,
    ): Result(String, List(ValidationError)) {
        match found {
            Lookup.Found(Input.IInteger(text)) -> {
                if admittedInteger(text, unsigned) then { Result.Ok(text) } else {
                    Result.Err([error(path, "canonical-integer", "canonical base-10 text")])
                }
            }
            Lookup.Found(_) -> Result.Err([error(path, "type", name)])
            Lookup.Missing -> Result.Err([error(path, "missing", name)])
            Lookup.Duplicated -> Result.Err([error(path, "duplicate", name)])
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
        match integerText(found, path, true, "U8") {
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
        match integerText(found, path, true, "U32") {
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
        match integerText(found, path, true, "U64") {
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
