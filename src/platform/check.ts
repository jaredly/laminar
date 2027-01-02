// Checking a platform application: the root must bind every requirement the platform declares,
// and every value requirement must be compatible with the root's published binding. Runtime
// services take their schemes from the modules that declare them, which are checked first.
import { analyzeModules, analyzeProgram, type CheckedProgram } from '../modules.ts';
import type { SplitOptions } from '../check-options.ts';
import type { SourceUnit } from '../sources.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { CompileError } from '../frontend.ts';
import { parseSource, type Parse } from '../parse.ts';
import { helpFor } from '../frontend/help.ts';
import { isElaboration } from '../frontend/elaborated.ts';
import type { TopItem } from '../frontend/ast.ts';
import type { Scheme } from '../frontend/types.ts';
import {
    declarationIdentity,
    decodeDeclarationIdentity,
    decodeDefinitionIdentity,
    definitionIdentity,
    unitIdentity,
} from '../frontend/identity.ts';
import {
    serviceForSlot,
    serviceScheme,
    type RuntimeAuthority,
    type ServiceBindingInput,
    type TaskServiceSlot,
} from '../runtime-services.ts';
import { fail, type LocalPlatform, type PlatformAdapter } from './manifest.ts';
import { qualifiedName, type LoadedModule } from './packages.ts';
import { platformRequirementChecker } from './requirements.ts';

/** Compiler-resolved bindings a checked program's runtime service slots name. */
export type CompilerServiceBindings = Map<
    string,
    { scheme: Scheme; definition: string; validated?: true; service?: string }
>;

/** Where an application type is declared, for a related diagnostic location. */
export function applicationTypeLocation(
    checked: CheckedProgram,
    written: string,
): { sourceId: string; span: { start: number; end: number } } | undefined {
    let identity = checked.rootScope.types.get(written);
    if (identity === undefined)
        for (const edge of checked.graph.root.imports) {
            const name = edge.item.alias?.text ?? edge.target.typeName;
            if (name === written && edge.target.typeName !== undefined) {
                identity = declarationIdentity(edge.target.source.id, [edge.target.typeName]);
                break;
            }
        }
    if (identity === undefined) return undefined;
    const decoded = decodeDeclarationIdentity(identity);
    if (!decoded) return undefined;
    const name = decoded.path[decoded.path.length - 1]!;
    const unit = checked.graph.units.get(decoded.sourceId);
    const items = (unit?.items ?? []) as readonly {
        type: string;
        name?: { text: string; loc: number };
    }[];
    const declaration = items.find(
        (item) =>
            (item.type === 'type-alias' || item.type === 'nominal') && item.name?.text === name,
    );
    const loc = declaration?.name?.loc;
    return {
        sourceId: decoded.sourceId,
        span: loc === undefined ? { start: 0, end: 1 } : { start: loc, end: loc + name.length },
    };
}

/**
 * Strict mode: the generated `Driver.run(main)` call rejects a `main` that throws more than the
 * platform's contract allows, and the diagnostic lands on code the user never wrote. When every
 * diagnostic is in that generated call, re-check permissively to learn which errors escape and
 * report `uncaught-error` at the user's `main` (or the first top-level expression of a synthesized
 * entry) instead. Returns undefined if this is not that case.
 */
function uncaughtMain(
    root: SourceUnit,
    split: SplitOptions,
    error: unknown,
    generatedStart: number | undefined,
): CompileError | undefined {
    if (generatedStart === undefined || !(error instanceof CompileError)) return undefined;
    const generated = (d: Diagnostic) =>
        d.stage === 'type' &&
        d.code === 'throws-mismatch' &&
        d.primary?.sourceId === root.id &&
        d.primary.span.start >= generatedStart;
    if (!error.diagnostics.length || !error.diagnostics.every(generated)) return undefined;
    let lenient: CheckedProgram;
    try {
        lenient = analyzeProgram(root, {
            ...split,
            check: { ...split.check, typeErrors: 'defer', onTypeErrors: undefined },
        });
    } catch {
        return undefined;
    }
    // The permissive check records, at each generated call, the cases the callee cannot catch.
    const escaping = new Set<string>();
    for (const definition of lenient.elaborations)
        if (isElaboration(definition))
            for (const { expected, actual } of definition.throwsCoercions ?? []) {
                if (expected.tag !== 'fn' || actual.tag !== 'fn') continue;
                const allowed = new Set(
                    expected.throws?.tag === 'record'
                        ? expected.throws.fields.map((f) => f.name)
                        : [],
                );
                if (actual.throws?.tag === 'record')
                    for (const { name } of actual.throws.fields)
                        if (!allowed.has(name)) escaping.add(name);
            }
    if (!escaping.size) return undefined;
    const main = lenient.rootScope.values.get('main');
    const loc = lenient.elaborations.find((e) => e.id === main)?.source.loc;
    if (loc === undefined) return undefined;
    // An explicit `main` is marked by its name; a synthesized entry marks its first expression
    // (which is never a `fn` definition).
    const explicit = root.text.startsWith('fn', loc);
    const name = explicit ? root.text.indexOf('main', loc) : -1;
    const mark = {
        sourceId: root.id,
        span:
            name >= loc && name - loc < 16
                ? { start: name, end: name + 4 }
                : { start: loc, end: loc + 1 },
    };
    return CompileError.inSources(lenient.graph.sources, [
        {
            stage: 'type',
            code: 'uncaught-error',
            message: `Nothing catches ${[...escaping].join(', ')}, thrown from \`main\``,
            primary: {
                ...mark,
                label: explicit ? '`main` may throw this' : 'this expression may throw',
            },
            related: [],
            help: helpFor('uncaught-error'),
        },
    ]);
}

export function checkPlatformApplication(
    root: SourceUnit,
    platform: LocalPlatform,
    split: SplitOptions,
    /** Where the compiler-appended driver call starts; text from here on is not the user's. */
    generatedStart: number | undefined = split.graph.entry?.linkStart,
    /** What the root's scope calls each contract module, as the signatures write it. */
    contractAliases?: ReadonlyMap<string, string>,
) {
    let checked: CheckedProgram;
    try {
        checked = analyzeProgram(root, split);
    } catch (error) {
        const uncaught = uncaughtMain(root, split, error, generatedStart);
        if (uncaught) throw uncaught;
        throw error;
    }
    for (const requirement of platform.requirements) {
        // A type requirement that asks for a derivation is resolved after the program is
        // checked, so the resolver reports the more precise `platform/missing-type`.
        if (requirement.kind === 'type' && requirement.derives?.length) continue;
        const bindings =
            requirement.kind === 'value' ? checked.rootScope.values : checked.rootScope.types;
        if (!bindings.has(requirement.name))
            fail(
                root,
                'missing-requirement',
                `Application must supply ${requirement.kind} ${requirement.name}`,
            );
    }
    const diagnostics = platformRequirementChecker({
        root,
        allowEntryThrows: split.check.typeErrors === 'defer',
        contractAliases,
    }).check(checked, platform);
    if (diagnostics.length) throw CompileError.inSources(checked.graph.sources, diagnostics);
    return checked;
}

/**
 * Resolve the platform's runtime service table against the complete canonical module inventory,
 * before any inference: operation and effect names are looked up in the platform's own and listed
 * modules, never through application scope. Returns the service bindings, the task slots, and the
 * compiler bindings the first check is given (provisional until `checkWithServices`).
 */
export function resolveRuntimeServices(
    config: SourceUnit,
    platform: LocalPlatform,
    runtimeTable: PlatformAdapter['runtimeServices'],
    declared: readonly LoadedModule[],
    parse: Parse = parseSource,
): {
    resolvedServices: Map<string, ServiceBindingInput>;
    slots: RuntimeAuthority['slots'];
    compilerBindings: CompilerServiceBindings;
} {
    const declaredEffects = new Map<string, string>();
    const declaredOperations = new Map<string, string>();
    for (const { owner, name: module, source } of declared) {
        const walk = (items: readonly TopItem[], prefix: string[] = []) => {
            for (const item of items) {
                if (item.type === 'impl') walk(item.items, [...prefix, item.name.text]);
                if (
                    (item.type === 'type-alias' && item.effectDeclaration) ||
                    (item.type === 'decl' && item.hosted)
                ) {
                    const path = [...prefix, item.name.text];
                    const name = qualifiedName(
                        owner.id,
                        (path[0] === module ? path : [module, ...path]).join('.'),
                        platform.id,
                    );
                    const identity = declarationIdentity(source.id, path);
                    (item.type === 'type-alias' ? declaredEffects : declaredOperations).set(
                        name,
                        item.type === 'type-alias'
                            ? identity
                            : definitionIdentity(unitIdentity(source.id), identity),
                    );
                }
            }
        };
        walk(parse(source.text).items.flatMap((i) => (i.kind === 'valid' ? [i.value] : [])));
    }
    const resolvedServices = new Map<string, ServiceBindingInput>();
    for (const [name, binding] of Object.entries(runtimeTable?.operations ?? {})) {
        const operation = declaredOperations.get(name);
        if (!operation)
            fail(config, 'runtime-services', `Unknown platform runtime operation ${name}`);
        const effects = binding.effects.map((name) => {
            const id = declaredEffects.get(name);
            if (!id) fail(config, 'runtime-services', `Unknown platform runtime effect ${name}`);
            return id;
        });
        try {
            serviceScheme(binding.service, effects);
        } catch (error) {
            fail(config, 'runtime-services', String(error));
        }
        resolvedServices.set(operation, { ...binding, effects });
    }
    const slots: RuntimeAuthority['slots'] = {};
    const compilerBindings: CompilerServiceBindings = new Map();
    for (const [slot, name] of Object.entries(runtimeTable?.slots ?? {})) {
        const operation = declaredOperations.get(name)!;
        const binding = resolvedServices.get(operation);
        if (!binding || binding.service !== serviceForSlot(slot as TaskServiceSlot))
            fail(config, 'runtime-services', `Invalid runtime service slot ${slot}`);
        slots[slot as TaskServiceSlot] = operation;
        compilerBindings.set(slot, {
            definition: operation,
            scheme: serviceScheme(binding.service, binding.effects),
            service: binding.service,
        });
    }
    for (const [operation, binding] of resolvedServices)
        compilerBindings.set(`#runtime/${operation}`, {
            definition: operation,
            scheme: serviceScheme(binding.service, binding.effects),
            service: binding.service,
        });
    return { resolvedServices, slots, compilerBindings };
}

/**
 * `bindings` with the schemes that the checked declarations of their operations publish, in place
 * of the provisional ones. One whose declaration is not among `analyses` is left out.
 */
function settledBindings(
    analyses: CheckedProgram['analyses'],
    bindings: CompilerServiceBindings,
): CompilerServiceBindings {
    const schemes = new Map<string, Scheme>();
    for (const { interface: declared } of analyses.values())
        for (const [name, { definition, scheme }] of declared.values)
            if (name.startsWith('@') && !schemes.has(definition)) schemes.set(definition, scheme);
    return new Map(
        [...bindings].flatMap(([name, { definition, service }]) => {
            const scheme = schemes.get(definition);
            return scheme
                ? [[name, { definition, scheme, service, validated: true as const }] as const]
                : [];
        }),
    );
}

/**
 * Check a program whose platform binds runtime services. An operation's declaration decides its
 * scheme, and its declaring module is itself checked with the operations bound. So the modules that
 * declare them are checked first, with provisional schemes, and then the program is checked with
 * the schemes they publish: no provisional scheme survives into executable IR.
 *
 * Where one of those modules has an error, the program is checked with the provisional schemes
 * instead, which reports everything wrong with it. `missing` is given the name of each binding
 * that is still without a checked declaration; those it accepts are not bound.
 */
export function checkWithServices<Checked extends Pick<CheckedProgram, 'analyses'>>(
    root: SourceUnit,
    split: SplitOptions,
    bindings: CompilerServiceBindings | undefined,
    check: (split: SplitOptions) => Checked,
    missing: (name: string) => void,
): { checked: Checked; split: SplitOptions } {
    if (!bindings?.size) return { checked: check(split), split };
    const declaring = new Set(
        [...bindings.values()].map(
            ({ definition }) => decodeDefinitionIdentity(definition)!.sourceId,
        ),
    );
    const { graph, analyses } = analyzeModules(root, split, declaring);
    const checkedIds = new Set([...analyses.keys()].map((unit) => unit.source.id));
    const failed = [...declaring].some((id) => graph.units.has(id) && !checkedIds.has(id));
    const settled = settledBindings(failed ? check(split).analyses : analyses, bindings);
    for (const name of bindings.keys()) if (!settled.has(name)) missing(name);
    const { serviceBindings: _provisional, ...authority } = split.authority;
    const validated = {
        ...split,
        authority: settled.size ? { ...authority, serviceBindings: settled } : authority,
    };
    return { checked: check(validated), split: validated };
}

/** Check the application with its runtime service slots; see `checkWithServices`. */
export function checkWithSlots(input: {
    root: SourceUnit;
    contract: SourceUnit;
    config: SourceUnit;
    platform: LocalPlatform;
    split: SplitOptions;
    /** `generatedStart` as `checkPlatformApplication` takes it. */
    generatedStart: number | undefined;
    contractAliases: ReadonlyMap<string, string>;
    compilerBindings: CompilerServiceBindings;
}): { checked: CheckedProgram; split: SplitOptions } {
    const { root, contract, config, platform, generatedStart, contractAliases } = input;
    const check = (split: SplitOptions) => {
        const checked = checkPlatformApplication(
            root,
            platform,
            split,
            generatedStart,
            contractAliases,
        );
        checked.graph.sources.add(contract);
        checked.graph.sources.add(config);
        return checked;
    };
    return checkWithServices(root, input.split, input.compilerBindings, check, (name) =>
        fail(config, 'runtime-services', `No checked task slot ${name}`),
    );
}
