// Escape sequences accepted by the Laminar lexer, including literal interpolation openers.
export const sourceEscapes: readonly (readonly [string, string])[] = [
    ['\\', '\\\\'],
    ['"', '\\"'],
    ['${', '\\${'],
    ['\n', '\\n'],
    ['\t', '\\t'],
    ['\r', '\\r'],
    ['\b', '\\b'],
    ['\x1b', '\\e'],
];

/** What a quoted String escapes: the keys of `sourceEscapes`. */
export const sourceEscapePattern = /\\|"|\$\{|\n|\t|\r|\x08|\x1b/g;

/** A `Char` as source would write it. */
export function displayChar(value: string): string {
    const escaped =
        value === "'" ? "\\'" : (sourceEscapes.find(([key]) => key === value)?.[1] ?? value);
    return `'${escaped}'`;
}

/** A `Float` as source would write it, so an integral one keeps its point. */
export function displayFloat(value: number): string {
    const text = String(value);
    if (!Number.isInteger(value)) return text;
    return Object.is(value, -0) ? '-0.0' : text.includes('e') ? text : `${text}.0`;
}

export function displayValue(value: unknown, nested = false): string {
    if (value === null) return '()';
    if (Array.isArray(value)) return '(' + value.map((v) => displayValue(v, true)).join(', ') + ')';
    if (nested && typeof value === 'string') {
        const escaped = value.replace(
            sourceEscapePattern,
            (part) => sourceEscapes.find(([key]) => key === part)![1],
        );
        return '"' + escaped + '"';
    }
    return String(value);
}
