// A deliberately small TOML reader for the stage-3 assembly manifest.
//
// It supports exactly what the assembly schema needs: top-level assignments, dotted table
// headers (`[targets.c-native]`), basic/literal strings, integers, booleans, arrays (including
// multiline arrays) and inline tables. Duplicate keys and duplicate table declarations are
// errors. Anything else is rejected rather than guessed. No dependency is added.

export type TomlValue = string | number | boolean | readonly TomlValue[] | TomlTable;
export type TomlTable = { [key: string]: TomlValue };

export type TomlParseResult =
    | { readonly ok: true; readonly value: TomlTable }
    | { readonly ok: false; readonly error: string };

class TomlError extends Error {}

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

const fail = (message: string): never => {
    throw new TomlError(message);
};

/** Remove a `#` comment that is outside a basic string. */
function stripComment(line: string): string {
    let inString = false;
    let escape = false;
    for (let index = 0; index < line.length; index++) {
        const char = line[index]!;
        if (inString) {
            if (escape) {
                escape = false;
            } else if (char === '\\') {
                escape = true;
            } else if (char === '"') {
                inString = false;
            }
            continue;
        }
        if (char === '"') {
            inString = true;
        } else if (char === '#') {
            return line.slice(0, index);
        }
    }
    return line;
}

/** Whether a value expression has closed all strings/brackets and can be parsed. */
function valueComplete(text: string): boolean {
    let arrays = 0;
    let tables = 0;
    let inString = false;
    let inLiteral = false;
    let escape = false;
    for (const char of text) {
        if (inString) {
            if (escape) escape = false;
            else if (char === '\\') escape = true;
            else if (char === '"') inString = false;
            continue;
        }
        if (inLiteral) {
            if (char === "'") inLiteral = false;
            continue;
        }
        if (char === '"') inString = true;
        else if (char === "'") inLiteral = true;
        else if (char === '[') arrays++;
        else if (char === ']') arrays--;
        else if (char === '{') tables++;
        else if (char === '}') tables--;
        if (arrays < 0 || tables < 0) return false;
    }
    return !inString && !inLiteral && arrays === 0 && tables === 0;
}

class ValueParser {
    private index = 0;
    constructor(private readonly text: string) {}

    parse(): TomlValue {
        const value = this.value();
        this.space();
        if (this.index !== this.text.length) fail('Unexpected trailing characters in value');
        return value;
    }

    private space(): void {
        while (this.index < this.text.length && /\s/.test(this.text[this.index]!)) this.index++;
    }

    private value(): TomlValue {
        this.space();
        const char = this.text[this.index];
        if (char === undefined) fail('Missing value');
        if (char === '"') return this.basicString();
        if (char === "'") return this.literalString();
        if (char === '[') return this.array();
        if (char === '{') return this.inlineTable();
        if (this.text.startsWith('true', this.index)) {
            this.index += 4;
            return true;
        }
        if (this.text.startsWith('false', this.index)) {
            this.index += 5;
            return false;
        }
        const match = /^-?\d+/.exec(this.text.slice(this.index));
        if (match) {
            this.index += match[0].length;
            return Number(match[0]);
        }
        return fail(`Unsupported TOML value ${JSON.stringify(this.text.slice(this.index))}`);
    }

    private basicString(): string {
        this.index++; // opening quote
        let value = '';
        while (this.index < this.text.length) {
            const char = this.text[this.index++]!;
            if (char === '"') return value;
            if (char !== '\\') {
                value += char;
                continue;
            }
            const escape = this.text[this.index++];
            switch (escape) {
                case '"':
                    value += '"';
                    break;
                case '\\':
                    value += '\\';
                    break;
                case 'n':
                    value += '\n';
                    break;
                case 'r':
                    value += '\r';
                    break;
                case 't':
                    value += '\t';
                    break;
                case 'b':
                    value += '\b';
                    break;
                case 'f':
                    value += '\f';
                    break;
                case 'u':
                    value += this.unicode(4);
                    break;
                case 'U':
                    value += this.unicode(8);
                    break;
                default:
                    fail(`Unsupported string escape \\${String(escape)}`);
            }
        }
        return fail('Unterminated string');
    }

    private unicode(length: number): string {
        const hex = this.text.slice(this.index, this.index + length);
        if (!new RegExp(`^[0-9A-Fa-f]{${length}}$`).test(hex))
            fail('Invalid unicode escape in string');
        this.index += length;
        return String.fromCodePoint(parseInt(hex, 16));
    }

    private literalString(): string {
        this.index++; // opening quote
        const end = this.text.indexOf("'", this.index);
        if (end < 0) fail('Unterminated literal string');
        const value = this.text.slice(this.index, end);
        this.index = end + 1;
        return value;
    }

    private array(): TomlValue[] {
        this.index++; // [
        const values: TomlValue[] = [];
        while (true) {
            this.space();
            if (this.text[this.index] === ']') {
                this.index++;
                return values;
            }
            values.push(this.value());
            this.space();
            if (this.text[this.index] === ',') {
                this.index++;
                continue;
            }
            if (this.text[this.index] === ']') {
                this.index++;
                return values;
            }
            return fail('Expected "," or "]" in array');
        }
    }

    private inlineTable(): TomlTable {
        this.index++; // {
        const table: TomlTable = {};
        while (true) {
            this.space();
            if (this.text[this.index] === '}') {
                this.index++;
                return table;
            }
            const key = this.key();
            this.space();
            if (this.text[this.index] !== '=') fail('Expected "=" in inline table');
            this.index++;
            if (Object.prototype.hasOwnProperty.call(table, key))
                fail(`Duplicate key ${JSON.stringify(key)} in inline table`);
            table[key] = this.value();
            this.space();
            if (this.text[this.index] === ',') {
                this.index++;
                continue;
            }
            if (this.text[this.index] === '}') {
                this.index++;
                return table;
            }
            return fail('Expected "," or "}" in inline table');
        }
    }

    private key(): string {
        this.space();
        const char = this.text[this.index];
        if (char === '"') return this.basicString();
        if (char === "'") return this.literalString();
        const match = /^[A-Za-z0-9_-]+/.exec(this.text.slice(this.index));
        if (!match) return fail('Expected a key');
        this.index += match[0].length;
        return match[0];
    }
}

function parseKey(raw: string): string {
    const key = raw.trim();
    if (!key) return fail('Empty key');
    if (key.startsWith('"') || key.startsWith("'")) {
        const parsed = new ValueParser(key).parse();
        if (typeof parsed !== 'string') fail('Table/key names must be strings');
        return parsed as string;
    }
    if (!BARE_KEY.test(key)) fail(`Invalid key ${JSON.stringify(key)}`);
    return key;
}

function tableFor(root: TomlTable, parts: readonly string[], declared: Set<string>): TomlTable {
    let current = root;
    for (let index = 0; index < parts.length; index++) {
        const part = parts[index]!;
        const existing = current[part];
        if (existing === undefined) {
            const created: TomlTable = {};
            current[part] = created;
            current = created;
            continue;
        }
        if (typeof existing !== 'object' || existing === null || Array.isArray(existing))
            fail(`Key ${JSON.stringify(parts.slice(0, index + 1).join('.'))} is not a table`);
        current = existing as TomlTable;
    }
    return current;
}

/** Parse an assembly manifest. Errors carry the 1-based line where the problem was found. */
export function parseToml(text: string): TomlParseResult {
    try {
        const root: TomlTable = {};
        const declaredTables = new Set<string>();
        const lines = text.split(/\r?\n/);
        let current = root;
        let line = 0;
        while (line < lines.length) {
            const lineNumber = line + 1;
            let content = stripComment(lines[line]!).trim();
            line++;
            if (!content) continue;
            try {
                if (content.startsWith('[')) {
                    if (content.startsWith('[[') || !content.endsWith(']'))
                        fail('Only single-bracket table headers are supported');
                    const name = content.slice(1, -1).trim();
                    const parts = name.split('.').map(parseKey);
                    const canonical = parts.join('.');
                    if (declaredTables.has(canonical)) fail(`Duplicate table [${canonical}]`);
                    declaredTables.add(canonical);
                    current = tableFor(root, parts, declaredTables);
                    continue;
                }
                const equals = findEquals(content);
                if (equals < 0) fail('Expected "key = value"');
                const key = parseKey(content.slice(0, equals));
                let valueText = content.slice(equals + 1).trim();
                while (!valueComplete(valueText) && line < lines.length) {
                    valueText += '\n' + stripComment(lines[line]!).trim();
                    line++;
                }
                if (!valueComplete(valueText)) fail('Unterminated value');
                if (Object.prototype.hasOwnProperty.call(current, key))
                    fail(`Duplicate key ${JSON.stringify(key)}`);
                current[key] = new ValueParser(valueText).parse();
            } catch (error) {
                if (error instanceof TomlError)
                    return { ok: false, error: `line ${lineNumber}: ${error.message}` };
                throw error;
            }
        }
        return { ok: true, value: root };
    } catch (error) {
        if (error instanceof TomlError) return { ok: false, error: error.message };
        throw error;
    }
}

function findEquals(text: string): number {
    let inString = false;
    let escape = false;
    for (let index = 0; index < text.length; index++) {
        const char = text[index]!;
        if (inString) {
            if (escape) escape = false;
            else if (char === '\\') escape = true;
            else if (char === '"') inString = false;
            continue;
        }
        if (char === '"') inString = true;
        else if (char === '=') return index;
    }
    return -1;
}
