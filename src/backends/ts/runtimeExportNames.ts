import { mainRuntimeSource, numericRuntimeSource } from './build.ts';

/** Top-level names the inlined runtime already exports; a public definition may not reuse them. */

export const exportNames = (text: string) => {
    const names = new Set<string>();
    for (const match of text.matchAll(
        /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:class|const|let|function|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm,
    )) {
        names.add(match[1]!);
    }
    // `export { A, B };` lists, such as the throw vocabulary re-exported from `runtime/errors.ts`.
    for (const match of text.matchAll(/^export\s*\{([^}]*)\}\s*;/gm))
        for (const item of match[1]!.split(',')) {
            const name = item
                .trim()
                .split(/\s+as\s+/)
                .pop()!;
            if (name) names.add(name);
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
