// The compiler-supplied `Json` module: a pure JSON syntax tree, parser and printer
// (docs/plans/standard-library-from-go-chat.md, Phase 5).
//
// It is ordinary Laminar source, checked like any dependency under the stable identity
// `laminar:json`. A program imports it with a bare `import Json`; the module graph resolves
// that name without a module host, so single-file checking, the compiler APIs, the CLI and the
// playground all see the same module. A local file named `Json.lm` is imported with `./Json`.
//
// The tree preserves object order and duplicate keys, and keeps every number as its JSON
// lexeme text, so integers never pass through a machine float. Limits are fixed: a document
// (input text or printed output) is at most 1 MiB and at most 64 arrays/objects nest.

/** The virtual module's path and identity. The basename must be the exported type's name. */
export const jsonModulePath = '/laminar/Json.lm';
export const jsonModuleId = 'laminar:json';

/** The document byte limit, shared by parsing and printing. */
export const jsonMaxBytes = 1048576;
/** The deepest array/object nesting accepted, counting the outermost container as one. */
export const jsonMaxDepth = 64;

export const jsonLibrarySource = `// The JSON module: a syntax tree separate from Schema.Input, a strict parser and a printer.
//
// Numbers keep their lexeme text instead of becoming binary floats; object members keep their
// order and duplicates. A document is at most ${jsonMaxBytes} UTF-8 bytes, with at most
// ${jsonMaxDepth} nested arrays or objects. Syntax errors have a zero-based Unicode scalar offset.
type Json = []

impl Json {
    // A parse syntax error's offset (zero-based Unicode scalar index) and description.
    type SyntaxError = {offset: Int, message: String}

    // Why a parse or print operation failed. \`Syntax\` describes malformed input text and
    // carries an offset; \`TooDeep\` and \`TooLarge\` are the documented limits; \`InvalidNumber\`
    // is a \`Number\` lexeme that is not valid JSON number text.
    type Error = [
        Syntax(SyntaxError),
        InvalidNumber(String),
        TooDeep,
        TooLarge,
    ]

    type Member = {key: String, value: Value}

    // One JSON document value. Object members are an ordered list with duplicates preserved.
    type Value = [
        Null,
        Bool(Bool),
        Number(String),
        String(String),
        Array(List(Value)),
        Object(List(Member)),
    ]

    // The largest accepted document, in UTF-8 bytes.
    fn maxBytes(): Int { ${jsonMaxBytes} }

    // The deepest accepted array/object nesting, counting the outermost as one.
    fn maxDepth(): Int { ${jsonMaxDepth} }

    // Parse exactly one complete JSON document. Leading and trailing JSON whitespace is allowed;
    // anything else after the value is a syntax error at its offset.
    fn parse(text: String): Result(Value, Error) {
        if String.byteCount(text) > maxBytes() {
            Result.Err(Error.TooLarge)
        } else {
            jsonParseDocument(text)
        }
    }

    // Print a value as JSON text with no insignificant whitespace. Strings are UTF-8 with only
    // the required escapes; numbers are printed exactly as their stored lexeme.
    fn stringify(value: Value): Result(String, Error) {
        match jsonEmitValue(value, 0, [], 0) {
            Result.Err(error) -> Result.Err(error)
            Result.Ok(state) -> {
                let (pieces, _bytes) = state
                Result.Ok(String.join(reverseJson(pieces), ""))
            }
        }
    }
}

// ---- Parsing -------------------------------------------------------------------------------

fn reverseJsonInto(items: List(a), acc: List(a)): List(a) {
    match items {
        [] -> acc
        [first, ...rest] -> reverseJsonInto(rest, [first, ...acc])
    }
}

fn reverseJson(items: List(a)): List(a) { reverseJsonInto(items, []) }

fn jsonTextOf(chars: List(Char)): String {
    String.join(jsonCharPieces(chars, []), "")
}

fn jsonCharPieces(chars: List(Char), acc: List(String)): List(String) {
    match chars {
        [] -> reverseJson(acc)
        [char, ...rest] -> jsonCharPieces(rest, ["\${char}", ...acc])
    }
}

fn jsonSyntax(at: Int, message: String): Json.Error {
    Json.Error.Syntax(Json.SyntaxError.{offset: at, message: message})
}

fn jsonSpace(char: Char): Bool {
    let code = Char.code(char)
    code == 32 || code == 9 || code == 10 || code == 13
}

fn jsonSkipSpace(chars: List(Char), at: Int): (List(Char), Int) {
    match chars {
        [] -> ([], at)
        [char, ...rest] -> {
            if jsonSpace(char) { jsonSkipSpace(rest, at + 1) } else { (chars, at) }
        }
    }
}

fn jsonParseDocument(text: String): Result(Json.Value, Json.Error) {
    let chars = String.charList(text)
    let (start, at) = jsonSkipSpace(chars, 0)
    match jsonParseValue(start, at, 0) {
        Result.Err(error) -> Result.Err(error)
        Result.Ok(parsed) -> {
            let (value, rest, nextAt) = parsed
            let (tail, endAt) = jsonSkipSpace(rest, nextAt)
            match tail {
                [] -> Result.Ok(value)
                _ -> Result.Err(jsonSyntax(endAt, "trailing characters after the document"))
            }
        }
    }
}

fn jsonStripWord(
    word: List(Char),
    chars: List(Char),
    at: Int,
): Option((List(Char), Int)) {
    match word {
        [] -> Option.Some((chars, at))
        [want, ...moreWord] -> match chars {
            [] -> Option.None
            [char, ...rest] -> {
                if char == want {
                    jsonStripWord(moreWord, rest, at + 1)
                } else {
                    Option.None
                }
            }
        }
    }
}

fn jsonParseLiteral(
    word: String,
    chars: List(Char),
    startAt: Int,
    value: Json.Value,
): Result((Json.Value, List(Char), Int), Json.Error) {
    match jsonStripWord(String.charList(word), chars, startAt + 1) {
        Option.None -> Result.Err(jsonSyntax(startAt, "invalid literal"))
        Option.Some(rest) -> {
            let (after, nextAt) = rest
            Result.Ok((value, after, nextAt))
        }
    }
}

fn jsonDigit(char: Char): Bool {
    let code = Char.code(char)
    code >= 48 && code <= 57
}

fn jsonTakeNumberChars(chars: List(Char), acc: List(Char)): (List(Char), List(Char)) {
    match chars {
        [] -> (reverseJson(acc), [])
        [char, ...rest] -> {
            let code = Char.code(char)
            let numeric = (code >= 48 && code <= 57) || code == 43 || code == 45 || code == 46 || code == 69 || code == 101
            if numeric {
                jsonTakeNumberChars(rest, [char, ...acc])
            } else {
                (reverseJson(acc), chars)
            }
        }
    }
}

fn jsonValidInt(chars: List(Char)): Bool {
    match chars {
        [] -> false
        ['0', ...rest] -> jsonValidAfterInt(rest)
        [first, ...rest] -> {
            if first >= '1' && first <= '9' { jsonValidIntTail(rest) } else { false }
        }
    }
}

fn jsonValidIntTail(chars: List(Char)): Bool {
    match chars {
        [] -> true
        [char, ...rest] -> {
            if jsonDigit(char) { jsonValidIntTail(rest) } else { jsonValidAfterInt(chars) }
        }
    }
}

fn jsonValidAfterInt(chars: List(Char)): Bool {
    match chars {
        [] -> true
        ['.', ...rest] -> jsonValidFraction(rest)
        ['e', ...rest] -> jsonValidExponent(rest)
        ['E', ...rest] -> jsonValidExponent(rest)
        _ -> false
    }
}

fn jsonValidFraction(chars: List(Char)): Bool {
    match chars {
        [] -> false
        [first, ...rest] -> {
            if jsonDigit(first) { jsonValidFractionTail(rest) } else { false }
        }
    }
}

fn jsonValidFractionTail(chars: List(Char)): Bool {
    match chars {
        [] -> true
        ['e', ...rest] -> jsonValidExponent(rest)
        ['E', ...rest] -> jsonValidExponent(rest)
        [char, ...rest] -> {
            if jsonDigit(char) { jsonValidFractionTail(rest) } else { false }
        }
    }
}

fn jsonValidExponent(chars: List(Char)): Bool {
    match chars {
        [] -> false
        ['+', ...rest] -> jsonValidExponentDigits(rest)
        ['-', ...rest] -> jsonValidExponentDigits(rest)
        _ -> jsonValidExponentDigits(chars)
    }
}

fn jsonValidExponentDigits(chars: List(Char)): Bool {
    match chars {
        [] -> false
        [first, ...rest] -> {
            if jsonDigit(first) { jsonValidExponentTail(rest) } else { false }
        }
    }
}

fn jsonValidExponentTail(chars: List(Char)): Bool {
    match chars {
        [] -> true
        [char, ...rest] -> {
            if jsonDigit(char) { jsonValidExponentTail(rest) } else { false }
        }
    }
}

fn jsonValidNumber(chars: List(Char)): Bool {
    match chars {
        [] -> false
        ['-', ...rest] -> jsonValidInt(rest)
        _ -> jsonValidInt(chars)
    }
}

fn jsonParseNumber(
    chars: List(Char),
    at: Int,
): Result((Json.Value, List(Char), Int), Json.Error) {
    let (token, rest) = jsonTakeNumberChars(chars, [])
    if jsonValidNumber(token) {
        let consumed = jsonCharCount(token)
        Result.Ok((Json.Value.Number(jsonTextOf(token)), rest, at + consumed))
    } else {
        Result.Err(jsonSyntax(at, "invalid number"))
    }
}

fn jsonCharCount(chars: List(Char)): Int {
    match chars {
        [] -> 0
        [_, ...rest] -> 1 + jsonCharCount(rest)
    }
}

fn jsonChar(code: Int): Char {
    try {
        Char.fromCode(code)
    } catch {
        _ -> '?'
    }
}

fn jsonHexValue(char: Char): Option(Int) {
    let code = Char.code(char)
    if code >= 48 && code <= 57 { Option.Some(code - 48) } else if code >= 97 && code <= 102 {
        Option.Some(10 + code - 97)
    } else if code >= 65 && code <= 70 { Option.Some(10 + code - 65) } else { Option.None }
}

fn jsonParseHex4(
    chars: List(Char),
    remaining: Int,
    acc: Int,
    at: Int,
): Result((Int, List(Char), Int), Json.Error) {
    if remaining == 0 {
        Result.Ok((acc, chars, at))
    } else {
        match chars {
            [] -> Result.Err(jsonSyntax(at, "expected a hexadecimal digit"))
            [char, ...rest] -> match jsonHexValue(char) {
                Option.None -> Result.Err(jsonSyntax(at, "expected a hexadecimal digit"))
                Option.Some(value) -> jsonParseHex4(
                    rest,
                    remaining - 1,
                    acc * 16 + value,
                    at + 1,
                )
            }
        }
    }
}

fn jsonParseUnicodeEscape(
    chars: List(Char),
    backslashAt: Int,
): Result((Char, List(Char), Int), Json.Error) {
    match jsonParseHex4(chars, 4, 0, backslashAt + 2) {
        Result.Err(error) -> Result.Err(error)
        Result.Ok(parsed) -> {
            let (code, rest, nextAt) = parsed
            if code >= 55296 && code <= 56319 {
                match rest {
                    ['\\\\', 'u', ...lowChars] -> match jsonParseHex4(lowChars, 4, 0, nextAt + 2) {
                        Result.Err(_) -> Result.Err(
                            jsonSyntax(backslashAt, "invalid low surrogate escape"),
                        )
                        Result.Ok(lowParsed) -> {
                            let (low, more, moreAt) = lowParsed
                            if low >= 56320 && low <= 57343 {
                                let scalar = 65536 + (code - 55296) * 1024 + (low - 56320)
                                Result.Ok((jsonChar(scalar), more, moreAt))
                            } else {
                                Result.Err(jsonSyntax(backslashAt, "invalid low surrogate escape"))
                            }
                        }
                    }
                    _ -> Result.Err(jsonSyntax(backslashAt, "unpaired high surrogate"))
                }
            } else if code >= 56320 && code <= 57343 {
                Result.Err(jsonSyntax(backslashAt, "unpaired low surrogate"))
            } else {
                Result.Ok((jsonChar(code), rest, nextAt))
            }
        }
    }
}

fn jsonParseEscape(
    chars: List(Char),
    backslashAt: Int,
): Result((Char, List(Char), Int), Json.Error) {
    match chars {
        ['"', ...rest] -> Result.Ok(('"', rest, backslashAt + 2))
        ['\\\\', ...rest] -> Result.Ok(('\\\\', rest, backslashAt + 2))
        ['/', ...rest] -> Result.Ok(('/', rest, backslashAt + 2))
        ['b', ...rest] -> Result.Ok((jsonChar(8), rest, backslashAt + 2))
        ['f', ...rest] -> Result.Ok((jsonChar(12), rest, backslashAt + 2))
        ['n', ...rest] -> Result.Ok((jsonChar(10), rest, backslashAt + 2))
        ['r', ...rest] -> Result.Ok((jsonChar(13), rest, backslashAt + 2))
        ['t', ...rest] -> Result.Ok((jsonChar(9), rest, backslashAt + 2))
        ['u', ...rest] -> jsonParseUnicodeEscape(rest, backslashAt)
        [] -> Result.Err(jsonSyntax(backslashAt + 1, "unterminated escape"))
        _ -> Result.Err(jsonSyntax(backslashAt + 1, "invalid escape"))
    }
}

fn jsonParseString(
    chars: List(Char),
    at: Int,
    acc: List(Char),
): Result((String, List(Char), Int), Json.Error) {
    match chars {
        [] -> Result.Err(jsonSyntax(at, "unterminated string"))
        ['"', ...rest] -> Result.Ok((jsonTextOf(reverseJson(acc)), rest, at + 1))
        ['\\\\', ...rest] -> match jsonParseEscape(rest, at) {
            Result.Err(error) -> Result.Err(error)
            Result.Ok(escaped) -> {
                let (char, more, nextAt) = escaped
                jsonParseString(more, nextAt, [char, ...acc])
            }
        }
        [char, ...rest] -> {
            if Char.code(char) < 32 {
                Result.Err(jsonSyntax(at, "unescaped control character in string"))
            } else {
                jsonParseString(rest, at + 1, [char, ...acc])
            }
        }
    }
}

fn jsonParseArray(
    chars: List(Char),
    at: Int,
    depth: Int,
): Result((Json.Value, List(Char), Int), Json.Error) {
    let (rest, pos) = jsonSkipSpace(chars, at)
    match rest {
        [']', ...more] -> Result.Ok((Json.Value.Array([]), more, pos + 1))
        _ -> jsonParseArrayItems(rest, pos, depth, [])
    }
}

fn jsonParseArrayItems(
    chars: List(Char),
    at: Int,
    depth: Int,
    acc: List(Json.Value),
): Result((Json.Value, List(Char), Int), Json.Error) {
    match jsonParseValue(chars, at, depth) {
        Result.Err(error) -> Result.Err(error)
        Result.Ok(parsed) -> {
            let (value, rest, nextAt) = parsed
            let (tail, tailAt) = jsonSkipSpace(rest, nextAt)
            match tail {
                [',', ...more] -> {
                    let (next, nextAtItem) = jsonSkipSpace(more, tailAt + 1)
                    jsonParseArrayItems(next, nextAtItem, depth, [value, ...acc])
                }
                [']', ...more] -> Result.Ok((
                    Json.Value.Array(reverseJson([value, ...acc])),
                    more,
                    tailAt + 1,
                ))
                _ -> Result.Err(jsonSyntax(tailAt, "expected , or ] in array"))
            }
        }
    }
}

fn jsonParseObject(
    chars: List(Char),
    at: Int,
    depth: Int,
): Result((Json.Value, List(Char), Int), Json.Error) {
    let (rest, pos) = jsonSkipSpace(chars, at)
    match rest {
        ['}', ...more] -> Result.Ok((Json.Value.Object([]), more, pos + 1))
        _ -> jsonParseObjectEntries(rest, pos, depth, [])
    }
}

fn jsonParseObjectEntries(
    chars: List(Char),
    at: Int,
    depth: Int,
    acc: List(Json.Member),
): Result((Json.Value, List(Char), Int), Json.Error) {
    let (rest, pos) = jsonSkipSpace(chars, at)
    match rest {
        ['"', ...afterQuote] -> match jsonParseString(afterQuote, pos + 1, []) {
            Result.Err(error) -> Result.Err(error)
            Result.Ok(parsedKey) -> {
                let (key, afterKey, keyAt) = parsedKey
                let (colonRest, colonAt) = jsonSkipSpace(afterKey, keyAt)
                match colonRest {
                    [':', ...afterColon] -> {
                        let (valueStart, valueAt) = jsonSkipSpace(afterColon, colonAt + 1)
                        match jsonParseValue(valueStart, valueAt, depth) {
                            Result.Err(error) -> Result.Err(error)
                            Result.Ok(parsedValue) -> {
                                let (value, afterValue, nextAt) = parsedValue
                                let (tail, tailAt) = jsonSkipSpace(afterValue, nextAt)
                                let entry = Json.Member.{key: key, value: value}
                                match tail {
                                    [',', ...more] -> {
                                        let (next, nextAtEntry) = jsonSkipSpace(
                                            more,
                                            tailAt + 1,
                                        )
                                        jsonParseObjectEntries(
                                            next,
                                            nextAtEntry,
                                            depth,
                                            [entry, ...acc],
                                        )
                                    }
                                    ['}', ...more] -> Result.Ok((
                                        Json.Value.Object(reverseJson([entry, ...acc])),
                                        more,
                                        tailAt + 1,
                                    ))
                                    _ -> Result.Err(
                                        jsonSyntax(tailAt, "expected , or } in object"),
                                    )
                                }
                            }
                        }
                    }
                    _ -> Result.Err(jsonSyntax(colonAt, "expected : after object key"))
                }
            }
        }
        [] -> Result.Err(jsonSyntax(pos, "unterminated object"))
        _ -> Result.Err(jsonSyntax(pos, "expected a string key in object"))
    }
}

fn jsonParseValue(
    chars: List(Char),
    at: Int,
    depth: Int,
): Result((Json.Value, List(Char), Int), Json.Error) {
    match chars {
        [] -> Result.Err(jsonSyntax(at, "expected a value"))
        ['{', ...rest] -> {
            if depth >= Json.maxDepth() {
                Result.Err(Json.Error.TooDeep)
            } else {
                jsonParseObject(rest, at + 1, depth + 1)
            }
        }
        ['[', ...rest] -> {
            if depth >= Json.maxDepth() {
                Result.Err(Json.Error.TooDeep)
            } else {
                jsonParseArray(rest, at + 1, depth + 1)
            }
        }
        ['"', ...rest] -> match jsonParseString(rest, at + 1, []) {
            Result.Err(error) -> Result.Err(error)
            Result.Ok(parsed) -> {
                let (text, after, nextAt) = parsed
                Result.Ok((Json.Value.String(text), after, nextAt))
            }
        }
        ['t', ...rest] -> jsonParseLiteral("rue", rest, at, Json.Value.Bool(true))
        ['f', ...rest] -> jsonParseLiteral("alse", rest, at, Json.Value.Bool(false))
        ['n', ...rest] -> jsonParseLiteral("ull", rest, at, Json.Value.Null)
        ['-', ..._] -> jsonParseNumber(chars, at)
        [first, ..._] -> {
            if jsonDigit(first) {
                jsonParseNumber(chars, at)
            } else {
                Result.Err(jsonSyntax(at, "unexpected character"))
            }
        }
    }
}

// ---- Printing ------------------------------------------------------------------------------

fn jsonPushPiece(
    pieces: List(String),
    bytes: Int,
    text: String,
): Result((List(String), Int), Json.Error) {
    let next = bytes + String.byteCount(text)
    if next > Json.maxBytes() {
        Result.Err(Json.Error.TooLarge)
    } else {
        Result.Ok(([text, ...pieces], next))
    }
}

// A JSON string token is its quotes (2 bytes) plus at least its UTF-8 bytes; check that lower
// bound before escaping, so a huge string is refused without building its escaped pieces.
fn jsonPushString(
    pieces: List(String),
    bytes: Int,
    text: String,
    wrapping: Int,
): Result((List(String), Int), Json.Error) {
    if bytes + String.byteCount(text) + wrapping > Json.maxBytes() {
        Result.Err(Json.Error.TooLarge)
    } else if wrapping == 2 {
        jsonPushPiece(pieces, bytes, "\\"\${jsonEscapeString(text)}\\"")
    } else {
        jsonPushPiece(pieces, bytes, "\\"\${jsonEscapeString(text)}\\":")
    }
}

fn jsonHexDigit(value: Int): Char {
    if value < 10 { jsonChar(48 + value) } else { jsonChar(87 + value) }
}

fn jsonEscapeString(text: String): String {
    String.join(jsonEscapePieces(String.charList(text), []), "")
}

fn jsonEscapePieces(chars: List(Char), acc: List(String)): List(String) {
    match chars {
        [] -> reverseJson(acc)
        [char, ...rest] -> jsonEscapePieces(rest, [jsonEscapePiece(char), ...acc])
    }
}

fn jsonEscapePiece(char: Char): String {
    let code = Char.code(char)
    if code == 34 { "\\\\\\"" } else if code == 92 { "\\\\\\\\" } else if code == 8 {
        "\\b"
    } else if code == 12 { "\\f" } else if code == 10 { "\\n" } else if code == 13 {
        "\\r"
    } else if code == 9 {
        "\\t"
    } else if code < 32 {
        let high = if code >= 16 { 1 } else { 0 }
        "\\\\u00\${jsonHexDigit(high)}\${jsonHexDigit(code - high * 16)}"
    } else {
        "\${char}"
    }
}

fn jsonEmitValue(
    value: Json.Value,
    depth: Int,
    pieces: List(String),
    bytes: Int,
): Result((List(String), Int), Json.Error) {
    match value {
        Json.Value.Null -> jsonPushPiece(pieces, bytes, "null")
        Json.Value.Bool(true) -> jsonPushPiece(pieces, bytes, "true")
        Json.Value.Bool(false) -> jsonPushPiece(pieces, bytes, "false")
        Json.Value.Number(token) -> {
            if jsonValidNumber(String.charList(token)) {
                jsonPushPiece(pieces, bytes, token)
            } else {
                Result.Err(Json.Error.InvalidNumber(token))
            }
        }
        Json.Value.String(text) -> jsonPushString(pieces, bytes, text, 2)
        Json.Value.Array(items) -> {
            if depth >= Json.maxDepth() {
                Result.Err(Json.Error.TooDeep)
            } else {
                match jsonPushPiece(pieces, bytes, "[") {
                    Result.Err(error) -> Result.Err(error)
                    Result.Ok(started) -> {
                        let (openPieces, openBytes) = started
                        match jsonEmitArrayItems(
                            items,
                            depth + 1,
                            true,
                            openPieces,
                            openBytes,
                        ) {
                            Result.Err(error) -> Result.Err(error)
                            Result.Ok(finished) -> {
                                let (itemPieces, itemBytes) = finished
                                jsonPushPiece(itemPieces, itemBytes, "]")
                            }
                        }
                    }
                }
            }
        }
        Json.Value.Object(members) -> {
            if depth >= Json.maxDepth() {
                Result.Err(Json.Error.TooDeep)
            } else {
                match jsonPushPiece(pieces, bytes, "{") {
                    Result.Err(error) -> Result.Err(error)
                    Result.Ok(started) -> {
                        let (openPieces, openBytes) = started
                        match jsonEmitObjectMembers(
                            members,
                            depth + 1,
                            true,
                            openPieces,
                            openBytes,
                        ) {
                            Result.Err(error) -> Result.Err(error)
                            Result.Ok(finished) -> {
                                let (memberPieces, memberBytes) = finished
                                jsonPushPiece(memberPieces, memberBytes, "}")
                            }
                        }
                    }
                }
            }
        }
    }
}

fn jsonEmitSeparator(
    first: Bool,
    pieces: List(String),
    bytes: Int,
): Result((List(String), Int), Json.Error) {
    if first { Result.Ok((pieces, bytes)) } else { jsonPushPiece(pieces, bytes, ",") }
}

fn jsonEmitArrayItems(
    items: List(Json.Value),
    depth: Int,
    first: Bool,
    pieces: List(String),
    bytes: Int,
): Result((List(String), Int), Json.Error) {
    match items {
        [] -> Result.Ok((pieces, bytes))
        [item, ...rest] -> match jsonEmitSeparator(first, pieces, bytes) {
            Result.Err(error) -> Result.Err(error)
            Result.Ok(separated) -> {
                let (sepPieces, sepBytes) = separated
                match jsonEmitValue(item, depth, sepPieces, sepBytes) {
                    Result.Err(error) -> Result.Err(error)
                    Result.Ok(emitted) -> {
                        let (itemPieces, itemBytes) = emitted
                        jsonEmitArrayItems(rest, depth, false, itemPieces, itemBytes)
                    }
                }
            }
        }
    }
}

fn jsonEmitObjectMembers(
    members: List(Json.Member),
    depth: Int,
    first: Bool,
    pieces: List(String),
    bytes: Int,
): Result((List(String), Int), Json.Error) {
    match members {
        [] -> Result.Ok((pieces, bytes))
        [member, ...rest] -> match jsonEmitSeparator(first, pieces, bytes) {
            Result.Err(error) -> Result.Err(error)
            Result.Ok(separated) -> {
                let (sepPieces, sepBytes) = separated
                match jsonPushString(sepPieces, sepBytes, member.key, 3) {
                    Result.Err(error) -> Result.Err(error)
                    Result.Ok(keys) -> {
                        let (keyPieces, keyBytes) = keys
                        match jsonEmitValue(member.value, depth, keyPieces, keyBytes) {
                            Result.Err(error) -> Result.Err(error)
                            Result.Ok(emitted) -> {
                                let (valuePieces, valueBytes) = emitted
                                jsonEmitObjectMembers(
                                    rest,
                                    depth,
                                    false,
                                    valuePieces,
                                    valueBytes,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
`;
