// Local package example using production source contracts and hosted declarations.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { detectTarget } from '@/src/backend/host.ts';
import type { TargetConfig } from '@/src/backend/target.ts';
import {
    emitBoundary,
    memoryInputMaterializer,
    validateAssemblyDeclaration,
    type AssemblyFile,
    type BoundaryProfile,
    type ValidatedBoundary,
    type Validation,
} from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { GENERATED_BINDINGS_PATH, deriveAssemblyFiles } from '@/src/platform-project.ts';

export const CLI_CONTRACT = {
    id: 'local:portable-cli',
    applicationEntry: 'main',
    publicModules: ['Console'],
    hostedOperation: 'Console.line',
    wrapper: 'platformRun',
    completion: 'sync',
} as const;

export const CLI_PLATFORMS = {
    portable: { id: 'local:portable-cli', profiles: ['c-native', 'go-native'] },
    'go-only': { id: 'local:go-only-cli', profiles: ['go-native'] },
} as const;
export type CliPlatform = keyof typeof CLI_PLATFORMS;

/** Availability is checked before target detection (which can invoke a foreign tool). */
export function selectCliAdapter(
    platform: CliPlatform,
    profile: BoundaryProfile,
): Validation<BoundaryProfile> {
    const selected = CLI_PLATFORMS[platform];
    if (!(selected.profiles as readonly string[]).includes(profile))
        return {
            ok: false,
            diagnostics: [
                {
                    stage: 'build',
                    code: 'platform/unsupported-adapter',
                    message: `Platform ${selected.id} does not support ${profile}; supported profiles: ${selected.profiles.join(', ')}`,
                    related: [],
                    help: [],
                },
            ],
        };
    return { ok: true, value: profile };
}

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
export const exampleApplication = (): string => read('main.lm');

export type LocalCliOptions = {
    profile: BoundaryProfile;
    platform?: CliPlatform;
    /** A caller may supply a target without probing local toolchains, e.g. emit-only. */
    resolveTarget?: () => TargetConfig;
    application?: string;
    mode?: 'pure' | 'dual';
    typeErrors?: 'defer' | 'strict';
};

export function prepareLocalCli(options: LocalCliOptions): Validation<{
    boundary: ValidatedBoundary;
    files: readonly AssemblyFile[];
}> {
    const platform = options.platform ?? 'portable';
    const adapter = selectCliAdapter(platform, options.profile);
    if (!adapter.ok) return adapter;
    const profile = adapter.value;
    const target =
        options.resolveTarget?.() ?? detectTarget(profile === 'c-native' ? 'native' : 'go');
    // Virtual paths are identical for both adapters: neither checked module identities nor
    // application source depend on the chosen backend or a temporary staging directory.
    const root = '/local-cli/main.lm';
    const packageRoot = '/local-cli/platform';
    const contract = {
        id: `${packageRoot}/platform.lm`,
        path: `${packageRoot}/platform.lm`,
        text: read('platform.lm'),
    };
    const modules = {
        [`${packageRoot}/Console.lm`]: read('Console.lm'),
        [`${packageRoot}/Driver.lm`]: read('Driver.lm'),
    };
    const application = `app { pf: platform "./platform" }\nimport pf.Driver\n${options.application ?? exampleApplication()}\n`;
    const fixture = preparePlatformProject({
        root: { id: root, path: root, text: `${application}${read('entry.lm')}` },
        linkStart: application.length,
        contract,
        config: {
            id: `${packageRoot}/platform.json`,
            path: `${packageRoot}/platform.json`,
            text: JSON.stringify({
                ...JSON.parse(read('platform.json')),
                adapters: JSON.parse(read('platform.json'))
                    .adapters.filter((a: { profile: string }) =>
                        (CLI_PLATFORMS[platform].profiles as readonly string[]).includes(a.profile),
                    )
                    .map((a: { profile: string }) => ({
                        ...a,
                        id: `${CLI_PLATFORMS[platform].id}/${a.profile}`,
                    })),
            }),
        },
        host: new MemoryModuleHost(modules),
        profile,
        target,
        mode: options.mode ?? 'pure',
        typeErrors: options.typeErrors ?? 'defer',
    });
    const bindings = {
        schemaVersion: 1 as const,
        abiVersion: 1,
        hosted: [
            {
                operation: fixture.operations[0].id,
                symbol: profile === 'c-native' ? 'host_line' : 'Line',
            },
        ],
        exports: [
            {
                definition: fixture.exports[0].definition,
                symbol: profile === 'c-native' ? 'app_run' : 'Run',
            },
        ],
    };
    fixture.spec.bindings = { kind: 'parsed', file: bindings };
    const diskRoot = fileURLToPath(new URL('.', import.meta.url));
    // The adapter's assembly declaration names the host files; the coordinator assigns the
    // generated binding file a fixed reserved path.
    const section = validateAssemblyDeclaration(
        {
            root: diskRoot,
            profile,
            declaration: fixture.adapter.assembly,
            bindings: GENERATED_BINDINGS_PATH,
        },
        profile,
    );
    if (!section.ok) return section;
    const encode = (text: string) => new TextEncoder().encode(text);
    const files: AssemblyFile[] = [
        ...deriveAssemblyFiles(diskRoot, section.value),
        { path: GENERATED_BINDINGS_PATH, bytes: encode(JSON.stringify(bindings)) },
    ];
    fixture.spec.assembly = {
        root: diskRoot,
        profile,
        declaration: fixture.adapter.assembly,
        bindings: GENERATED_BINDINGS_PATH,
        files,
    };
    const validated = fixture.validate();
    if (!validated.ok) return validated;
    return { ok: true, value: { boundary: validated.value, files } };
}

/** Uses the existing production generator; there is no platform-specific lowering. */
export function emitLocalCli(options: LocalCliOptions & { optimize?: boolean }) {
    const prepared = prepareLocalCli(options);
    if (!prepared.ok) return prepared;
    return {
        ok: true as const,
        value: {
            boundary: prepared.value.boundary,
            emitted: emitBoundary(prepared.value.boundary, defaultBoundaryTargets, {
                optimization: { optimize: options.optimize ?? false },
            }),
            inputs: memoryInputMaterializer({ files: prepared.value.files }),
        },
    };
}
