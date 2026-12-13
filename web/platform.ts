import { prepareDefaultPlatform, usesDefaultPlatform } from '../src/default-platform.ts';
import { checkSourceWithItems, type SourceOptions } from '../src/frontend.ts';
import { parseSource } from '../src/parse.ts';
import {
    hostedDefinitions,
    playgroundRoot,
    prepareBundledPlatform,
    selectedBundledPlatform,
} from './bundled-platforms.ts';

/** The browser mounts the same bundled contract as the CLI; no filesystem is required. */
export function checkPlaygroundSource(
    source: string,
    options: Pick<SourceOptions, 'typeErrors' | 'onTypeErrors'> = {},
    defaultPlatform = false,
) {
    const bundled = selectedBundledPlatform(source);
    if (bundled !== undefined) {
        const path = `${playgroundRoot}/main.lm`;
        const project = prepareBundledPlatform({ id: path, path, text: source }, bundled, options);
        // Hosted operations are foreign: each is bound to the adapter's symbol for it.
        const symbols = project.adapter.operations ?? {};
        const hostOperations = new Map<string, string>();
        for (const [name, id] of hostedDefinitions(project.operations))
            if (symbols[name]) hostOperations.set(id, symbols[name]);
        return {
            program: project.program,
            platform: true,
            sources: project.checked.graph.sources,
            diagnostics: project.checked.diagnostics,
            items: [],
            throwProvenance: { definitions: [] },
            effectProvenance: { definitions: [] },
            /** What a host needs to run the program's hosted operations. */
            hosted: { operations: project.operations, hostOperations },
        };
    }
    if (!usesDefaultPlatform(source, defaultPlatform))
        return {
            ...checkSourceWithItems(source, options),
            platform: false,
            sources: source,
            hosted: undefined,
        };

    const path = '/playground/main.lm';
    const project = prepareDefaultPlatform(
        { id: path, path, text: source },
        { ...options, profile: 'ts-browser' },
    );
    return {
        program: project.program,
        platform: true,
        sources: project.checked.graph.sources,
        diagnostics: project.checked.diagnostics,
        // As with other module-backed checks, inspection does not yet expose per-item metadata.
        items: [],
        throwProvenance: { definitions: [] },
        effectProvenance: { definitions: [] },
        hosted: undefined,
    };
}

/** Default applications report status only on failure, never the final expression. */
export function playgroundResult(
    platform: boolean,
    value: unknown,
    format: (value: unknown) => string,
): string {
    return platform
        ? Number(value) === 0
            ? ''
            : `Program exited with status ${value}`
        : format(value);
}

/**
 * Why the playground cannot run this source, when it is a platform application, platform
 * definition or imported module. Those need a module host the playground does not provide, and
 * the compiler reports them all as `import-loader-required`; this says which host is missing.
 *
 * This module must stay free of React and evaluator imports: the compiler worker uses it.
 */
export function platformOnlyMessage(source: string): string | undefined {
    if (usesDefaultPlatform(source) || selectedBundledPlatform(source) !== undefined)
        return undefined;
    const report = parseSource(source);
    let imported: string | undefined;
    for (const item of report.items) {
        if (item.kind !== 'valid') continue;
        const value = item.value;
        if (value.type === 'app-header')
            return `This example needs a platform (app { ${value.alias.text}: platform "${value.path}" }); the playground only hosts standalone and laminar:default applications.`;
        if (
            value.type === 'platform-header' ||
            value.type === 'requires-header' ||
            value.type === 'exposes-header'
        )
            return 'This source is part of a platform definition; the playground only hosts standalone and laminar:default applications.';
        if (value.type === 'import') imported ??= value.path;
    }
    return imported === undefined
        ? undefined
        : `This example imports \`${imported}\`, which needs a module host; the playground only hosts standalone and laminar:default applications.`;
}
