// Internal fixture builder. It checks ordinary Laminar source through the existing checker,
// associates hosted-operation declarations with their checked signatures, and removes every
// operation body from the lowered program. The fixture therefore reaches exactly the boundary
// representation production will supply; there is no second, fixture-only lowering path.
import {
    MemoryModuleHost,
    analyzeProgram,
    lowerCheckedProgram,
    type ModuleGraphOptions,
} from '@/src/modules.ts';
import type { SourceRegistry, SourceUnit } from '@/src/sources.ts';
import { importScheme } from '@/src/typed-ir/lower-typed.ts';
import type { IRScheme } from '@/src/typed-ir/typed-ir.ts';
import { isElaboration, type Elaboration, type SemanticType } from '@/src/frontend/elaborated.ts';
import type {
    AssemblyInput,
    BindingFileInput,
    BoundaryLanguagePolicy,
    BoundaryProfile,
    BoundarySpec,
    CheckedProgram,
    EntryPolicy,
    HostedOperationInput,
    SourceMark,
    ValidatedBoundary,
    Validation,
    WrapperExportInput,
} from '@/src/boundary/types.ts';
import { SUPPORTED_ABI_VERSION } from '@/src/boundary/types.ts';
import { validateBoundary } from '@/src/boundary/validate.ts';
import type { TargetConfig } from '@/src/backend/target.ts';

export class FixtureError extends Error {
    constructor(
        readonly code: string,
        message: string,
    ) {
        super(message);
        this.name = 'FixtureError';
    }
}

/**
 * A hosted operation declared in fixture source. `module` and `name` identify the checked
 * declaration (`name` is its source spelling, e.g. `Console.line`). The resolved definition
 * identity is used as the stable operation ID; supplying `id` makes a mismatch fail loudly.
 */
export type FixtureOperation = {
    module: string;
    name: string;
    ownerId: string;
    id?: string;
    /** Offset of the declaration in its module source. */
    loc?: number;
    convention?: 'sync' | 'suspending';
};

/** A selected export wrapper, by source spelling or by already-resolved definition identity. */
export type FixtureExport = {
    name?: string;
    definition?: string;
    loc?: number;
};

export type BuildBoundaryFixtureInput = {
    /** Canonical path of the root program; must be a key of `modules`. */
    root: string;
    /** Source text by path, including the root and any operation modules. */
    modules: Readonly<Record<string, string>>;
    operations: readonly FixtureOperation[];
    exports: readonly FixtureExport[];
    profile: BoundaryProfile;
    target: TargetConfig;
    abiVersion?: number;
    bindings?: BindingFileInput;
    assembly?: AssemblyInput;
    languagePolicy?: BoundaryLanguagePolicy;
    authorizedOpaqueTypes?: readonly string[];
    suspendingEffects?: readonly string[];
    /** Short effect spellings a test fixture writes, resolved as if by a selected platform. */
    effectAliases?: ReadonlyMap<string, string>;
    adapterId?: string;
    ownerId?: string;
    /** The adapter's declared entry policy; the profile's default when omitted. */
    entryPolicy?: EntryPolicy;
    mode?: 'pure' | 'dual';
    typeErrors?: 'strict' | 'defer';
};

export type BoundaryFixture = {
    /** Lowered checked program with no hosted-operation bodies. */
    program: CheckedProgram;
    /** The complete operation table (resolved IDs and checked signatures). */
    operations: readonly HostedOperationInput[];
    /** The selected export wrappers (resolved definition identities). */
    exports: readonly WrapperExportInput[];
    /** Ready for `validateBoundary`. */
    spec: BoundarySpec;
    sources: SourceRegistry;
    /** Convenience: validate the fixture's own program and spec. */
    validate(): Validation<ValidatedBoundary>;
};

const sourceMark = (sourceId: string, loc: number | undefined): SourceMark | undefined =>
    loc === undefined ? undefined : { sourceId, span: { start: loc, end: loc + 1 } };

/**
 * Check fixture modules and build a boundary spec. Any disagreement between the supplied
 * operation/export table and the checked declarations throws `FixtureError`; valid fixture
 * problems (unsupported types, missing bindings, and so on) are left to `validateBoundary`.
 */
export function buildBoundaryFixture(input: BuildBoundaryFixtureInput): BoundaryFixture {
    if (input.operations.some((operation) => operation.module === input.root))
        throw new FixtureError(
            'operation-root',
            'Hosted declarations belong in a dependency module',
        );
    const rootText = input.modules[input.root];
    if (rootText === undefined)
        throw new FixtureError('missing-root', `Fixture root ${input.root} is not in modules`);
    const root: SourceUnit = { id: input.root, path: input.root, text: rootText };
    const options: ModuleGraphOptions = {
        host: new MemoryModuleHost(input.modules),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.typeErrors ? { typeErrors: input.typeErrors } : {}),
        ...(input.effectAliases ? { effectAliases: input.effectAliases } : {}),
    };
    const checked = analyzeProgram(root, options);
    const units = [...checked.graph.units.values()];
    const unitForPath = (path: string) => units.find((unit) => unit.source.path === path);

    const operationIds = new Set<string>();
    const operations: HostedOperationInput[] = [];
    const operationImports: IRScheme[] = [];
    for (const operation of input.operations) {
        const unit = unitForPath(operation.module);
        if (!unit)
            throw new FixtureError(
                'missing-operation-module',
                `No fixture module ${operation.module} for operation ${operation.name}`,
            );
        const bindings = checked.bindings.get(unit);
        const definition = bindings?.values.get(operation.name);
        if (!definition)
            throw new FixtureError(
                'missing-operation',
                `No checked definition ${operation.name} in ${operation.module}. Available: ${[
                    ...(bindings?.values.keys() ?? []),
                ].join(', ')}`,
            );
        if (operation.id !== undefined && operation.id !== definition)
            throw new FixtureError(
                'operation-id-mismatch',
                `Supplied operation ID ${operation.id} does not match checked definition ${definition}`,
            );
        if (operationIds.has(definition))
            throw new FixtureError(
                'duplicate-operation',
                `Hosted operation ${definition} is declared more than once in the fixture table`,
            );
        operationIds.add(definition);
        const elaboration = checked.elaborations.find(
            (entry): entry is Elaboration => isElaboration(entry) && entry.id === definition,
        );
        if (!elaboration)
            throw new FixtureError(
                'operation-not-executable',
                `Hosted operation ${definition} is not a checked executable declaration`,
            );
        const signature: SemanticType = elaboration.signature.type;
        const loc = sourceMark(
            unit.source.id,
            operation.loc ?? elaboration.declaration?.loc ?? elaboration.source.loc,
        );
        operations.push({
            id: definition,
            ownerId: operation.ownerId,
            signature,
            ...(loc ? { loc } : {}),
            ...(operation.convention ? { convention: operation.convention } : {}),
        });
        // The fixture operation still needs an IR import so later stages can identify the
        // stable definition. Its body is removed before lowering.
        const iface = checked.interfaces.get(unit);
        const value = iface
            ? [...iface.checked.values].find(([, entry]) => entry.definition === definition)?.[1]
            : undefined;
        if (!value)
            throw new FixtureError(
                'operation-interface',
                `Checked operation ${definition} is missing from its module interface`,
            );
        try {
            operationImports.push(importScheme(definition, value.scheme));
        } catch (error) {
            throw new FixtureError(
                'operation-import',
                `Cannot lower the signature of ${definition}: ${(error as Error).message}`,
            );
        }
    }

    const exports: WrapperExportInput[] = [];
    const exportDefinitions = new Set<string>();
    for (const exported of input.exports) {
        let definition = exported.definition;
        if (exported.name !== undefined) {
            let byName = checked.rootBindings.values.get(exported.name);
            if (!byName)
                for (const unit of units) {
                    const found = checked.bindings.get(unit)?.values.get(exported.name);
                    if (found) {
                        byName = found;
                        break;
                    }
                }
            if (!byName)
                throw new FixtureError(
                    'missing-export',
                    `No checked definition for export ${JSON.stringify(exported.name)}`,
                );
            if (definition !== undefined && definition !== byName)
                throw new FixtureError(
                    'export-mismatch',
                    `Export name ${JSON.stringify(exported.name)} resolves to ${byName}, not ${definition}`,
                );
            definition = byName;
        }
        if (!definition)
            throw new FixtureError(
                'missing-export',
                'An export needs a source name or a resolved definition identity',
            );
        if (operationIds.has(definition))
            throw new FixtureError(
                'operation-exported',
                `Hosted operation ${definition} cannot also be an exported wrapper`,
            );
        if (exportDefinitions.has(definition))
            throw new FixtureError(
                'duplicate-export',
                `Wrapper ${definition} is selected more than once`,
            );
        exportDefinitions.add(definition);
        const elaboration = checked.elaborations.find(
            (entry): entry is Elaboration => isElaboration(entry) && entry.id === definition,
        );
        const loc = sourceMark(
            elaboration?.sourceId ?? input.root,
            exported.loc ?? elaboration?.declaration?.loc ?? elaboration?.source.loc,
        );
        exports.push({ definition, ...(loc ? { loc } : {}) });
    }

    // Re-check callers against synthetic checked interfaces, not source implementations.
    // Building these interfaces uses the ordinary checker above; only compiler callers can
    // inject them. Keeping non-host definitions preserves ordinary helper implementations.
    const hostedModules = new Set(input.operations.map((operation) => operation.module));
    const moduleInterfaces = new Map(
        [...checked.interfaces].flatMap(([unit, iface]) =>
            hostedModules.has(unit.source.path) ? [[unit.source.id, iface] as const] : [],
        ),
    );
    const callers = moduleInterfaces.size
        ? analyzeProgram(root, { ...options, moduleInterfaces })
        : checked;
    const originalHostUnits = new Set(
        [...checked.graph.units.values()]
            .filter((unit) => hostedModules.has(unit.source.path))
            .map((unit) => unit.source.id),
    );
    // Remove hosted-operation bodies. Only the checked signature survives, in the spec's
    // complete operation table; `program.units` never contains an executable host stub.
    const operationImportIds = new Set(operations.map((operation) => operation.id));
    const lowered = lowerCheckedProgram({
        ...callers,
        // This is the explicit low-level library path, with no compatibility startup.
        runtimeAuthority: undefined,
        analyses: new Map([
            ...[...checked.analyses].filter(([unit]) => originalHostUnits.has(unit.source.id)),
            ...callers.analyses,
        ]),
        elaborations: [
            ...callers.elaborations,
            ...(callers === checked
                ? []
                : checked.elaborations.filter((entry) =>
                      originalHostUnits.has(entry.sourceId ?? ''),
                  )),
        ].filter((entry) => !operationImportIds.has(entry.id)),
        imports: [
            ...new Map(
                [...checked.imports, ...callers.imports, ...operationImports].map((entry) => [
                    entry.definition,
                    entry,
                ]),
            ).values(),
        ],
    });

    const program: CheckedProgram = { ...lowered, hostedDeclarations: operationImports };

    const spec: BoundarySpec = {
        operations,
        exports,
        ...(input.bindings ? { bindings: input.bindings } : {}),
        profile: input.profile,
        target: input.target,
        ...(input.entryPolicy ? { entryPolicy: input.entryPolicy } : {}),
        abiVersion: input.abiVersion ?? SUPPORTED_ABI_VERSION,
        ...(input.assembly ? { assembly: input.assembly } : {}),
        languagePolicy: {
            mode: input.mode ?? 'pure',
            ...(input.languagePolicy ?? { typeErrors: input.typeErrors ?? 'strict' }),
        },
        sources: checked.graph.sources,
        ...(input.adapterId !== undefined ? { adapterId: input.adapterId } : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
        ...(input.authorizedOpaqueTypes
            ? { authorizedOpaqueTypes: input.authorizedOpaqueTypes }
            : {}),
        ...(input.suspendingEffects ? { suspendingEffects: input.suspendingEffects } : {}),
    };

    return {
        program,
        operations,
        exports,
        spec,
        sources: checked.graph.sources,
        validate: () => validateBoundary(program, spec),
    };
}
