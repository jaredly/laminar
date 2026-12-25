import { parseSource, type Parse } from '../parse.ts';
import { SourceRegistry, type SourceUnit } from '../sources.ts';
import { CompileError } from '../core/errors.ts';
import { isHeader, type HeaderItem } from '../frontend/ast.ts';
import { fail, type LocalPlatform } from './manifest.ts';

/** Link text for an application root: where compiler-injected imports go and the wrapper source. */
/**
 * Where an app root receives compiler-injected imports: after its headers, before its own
 * imports and definitions. Without a header it is after a leading integer pragma, so a
 * `// laminar: ints` line still selects the file's integer representation.
 */
export function importInsertionPoint(
    source: SourceUnit,
    parse: Parse = parseSource,
): {
    at: number;
    needsNewline: boolean;
} {
    const items = parse(source.text).items.flatMap((item) =>
        item.kind === 'valid' ? [item.value] : [],
    );
    const app = items.find((item) => item.type === 'app-header');
    if (app) {
        const line = /^[^\n]*\n?/.exec(source.text.slice(app.loc))![0];
        return { at: app.loc + line.length, needsNewline: !line.endsWith('\n') };
    }
    let at = 0;
    for (const line of source.text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !/^\/\/\s*laminar:\s*ints\b/.test(trimmed)) break;
        at += line.length + 1;
    }
    at = Math.min(at, source.text.length);
    return { at, needsNewline: at > 0 && source.text[at - 1] !== '\n' };
}

export function headerItems(source: SourceUnit, parse: Parse = parseSource): HeaderItem[] {
    const parsed = parse(source.text);
    if (parsed.diagnostics.length)
        throw CompileError.inSources(
            new SourceRegistry([source]),
            parsed.diagnostics.map((d) => ({
                ...d,
                primary: d.primary && { ...d.primary, sourceId: source.id },
            })),
        );
    const items = parsed.items.flatMap((i) => (i.kind === 'valid' ? [i.value] : []));
    const headers = items.filter(isHeader);
    if (headers.some((h, i) => headers.findIndex((other) => other.type === h.type) !== i))
        fail(source, 'duplicate-header', 'Duplicate package header');
    if (
        items.some(
            (item, i) =>
                isHeader(item) && items.slice(0, i).some((previous) => !isHeader(previous)),
        )
    )
        fail(source, 'header-position', 'Package headers must precede imports and definitions');
    return headers;
}

/** Insert the link imports after the application header and append the wrapper source. */
export function linkApplication(
    root: SourceUnit,
    platform: LocalPlatform,
    alias: string,
    link: string,
    parse: Parse = parseSource,
) {
    const header = headerItems(root, parse).find((h) => h.type === 'app-header')!;
    const rest = root.text.slice(header.loc);
    const line = /^[^\n]*\n?/.exec(rest)![0];
    const at = header.loc + line.length;
    const imports = platform.linkImports
        .map(
            (name) => `import ${alias}.${name}
`,
        )
        .join('');
    const needsNewline = line.endsWith('\n') ? '' : '\n';
    const text = root.text.slice(0, at) + needsNewline + imports + root.text.slice(at);
    return {
        root: { ...root, text: text + (link ? `\n${link}\n` : '') },
        linkStart: text.length,
        insertion: { at, length: needsNewline.length + imports.length },
    };
}
