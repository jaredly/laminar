import { parseSource } from '../src/parse.ts';

/**
 * Why the playground cannot run this source, when it is a platform application, platform
 * definition or imported module. Those need a module host the playground does not provide, and
 * the compiler reports them all as `import-loader-required`; this says which host is missing.
 *
 * This module must stay free of React and evaluator imports: the compiler worker uses it.
 */
export function platformOnlyMessage(source: string): string | undefined {
    const report = parseSource(source);
    let imported: string | undefined;
    for (const item of report.items) {
        if (item.kind !== 'valid') continue;
        const value = item.value;
        if (value.type === 'app-header')
            return `This example needs a platform (app { ${value.alias}: platform "${value.path}" }); the playground runs platformless programs.`;
        if (
            value.type === 'platform-header' ||
            value.type === 'requires-header' ||
            value.type === 'exposes-header'
        )
            return 'This source is part of a platform definition; the playground runs platformless programs.';
        if (value.type === 'import') imported ??= value.path;
    }
    return imported === undefined
        ? undefined
        : `This example imports \`${imported}\`, which needs a module host; the playground runs platformless programs.`;
}
