import { mainRuntimeSource, numericRuntimeSource } from './build.ts';

/** Top-level names the inlined runtime already exports; a public definition may not reuse them. */

export const exportNames = (text: string) => {
    const names = new Set<string>();
    for (const match of text.matchAll(
        /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:class|const|let|function|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm,
    )) {
        names.add(match[1]!);
    }
    return names;
};

export function mainRuntimeExportNames(): ReadonlySet<string> {
    return exportNames(mainRuntimeSource());
}

export function numericRuntimeExportNames(): ReadonlySet<string> {
    const names = exportNames(numericRuntimeSource());
    names.add('numU32');
    names.add('numU64');
    return names;
}

export function runtimeExportNames(): ReadonlySet<string> {
    return mainRuntimeExportNames().union(numericRuntimeExportNames());
}
