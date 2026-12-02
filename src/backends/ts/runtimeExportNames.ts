import { runtimeSource } from './build.ts';

/** Top-level names the inlined runtime already exports; a public definition may not reuse them. */

export function runtimeExportNames(): ReadonlySet<string> {
    const names = new Set<string>();
    for (const match of runtimeSource().matchAll(
        /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:class|const|let|function|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm,
    ))
        names.add(match[1]!);
    // These share an `export const` line with the declaration before them.
    names.add('numU32');
    names.add('numU64');
    return names;
}
