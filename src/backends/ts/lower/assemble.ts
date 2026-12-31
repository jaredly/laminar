import { BackendDiagnostic } from '@/src/backend/target.ts';
import type { IRFunction, IRUnit } from '@/src/typed-ir/typed-ir.ts';
import type { WireValuePlan } from '@/src/backend/boundary-plan.ts';
import {
    WIRE_HELPERS,
    needsAdapter,
    recursiveRecordsIn,
    unionAdapters,
    unionsIn,
} from '../wire.ts';
import { functionCode } from './instructions.ts';
import { authoredDefinitionName, checksHost, tableKey, type TsModule } from './module.ts';
import type { lowerExports } from './exports.ts';
import { typeParameters } from './type-parameters.ts';

const q = JSON.stringify;

type Exported = ReturnType<typeof lowerExports>;

/** What the steps before assembly have printed: the exports, the definitions and the entry. */
export type Lowered = Exported & { readonly definitions: string; readonly entry: string };

/** The pieces of a module's text. */
type Parts = {
    readonly definitions: string;
    readonly entry: string;
    readonly registration: string;
    readonly declarations: string;
    readonly typeImport: string;
    readonly hostImport: string;
    readonly hostCheck: string;
    readonly adapters: string;
    readonly libraryEntry: string;
    readonly guardState: string;
    readonly wrappers: string;
    /** How many exports there are, for the guards that exist only when there is one. */
    readonly exportCount: number;
};

/**
 * The text of the module, from what the earlier steps printed. The declarations are read last, once
 * every body has been printed.
 */
export function assembleModule(m: TsModule, lowered: Lowered): string {
    const { options, js, library, hot } = m;
    const { entry, wrappers, factoryExports } = lowered;
    const hashers = m.hasherDeclarations();
    const definitions = hashers ? hashers + '\n' + lowered.definitions : lowered.definitions;
    const expressions = mainUnits(m);
    const registration = hot ? registrationText(m) : '';
    const declarations = js
        ? ''
        : `${m.declarations()}\n${expressions
              .flatMap((u) =>
                  u.signature.quantified
                      .filter((p) => m.usedVariables.has(p))
                      .map((p) => `type ${m.name(p)} = unknown;`),
              )
              .join('\n')}\n`;
    const hostImport = checksHost(m)
        ? `import * as __laminar_host from ${q(options.hostModule!)};\n`
        : '';
    const typeImport = typeImportText(m);
    const adapted = library && !js ? adaptedPlans(m) : [];
    const adapters = adapted.length
        ? `${WIRE_HELPERS}${unionAdapters(adapted, options.boundary?.aggregates ?? [])}\n`
        : '';
    // Library hosts configure input/output once, before invoking an exported wrapper. The host
    // stays module-local so exported signatures contain only application values.
    const libraryEntry = library
        ? `export function setHost(host${m.annotation('TsHost')}={}) { rt.setHost(host); }\nexport function disposalCount() { return rt.disposalCount(); }`
        : '';
    let guardState = '';
    if (options.entryGuard && wrappers.length) {
        if (!options.sharedLifecycleError)
            guardState += `${js ? '' : 'export '}${lifecycleErrorClass(m.annotation)}\n`;
        guardState += `let entryActive${m.annotation('boolean')} = false;\n`;
    }
    const parts: Parts = {
        definitions,
        entry,
        registration,
        declarations,
        typeImport,
        hostImport,
        hostCheck: checksHost(m) ? hostCheckText(options) : '',
        adapters,
        libraryEntry,
        guardState,
        wrappers: wrappers.join('\n'),
        exportCount: wrappers.length,
    };
    if (options.reference) return referenceModule(m, parts, factoryExports, options.reference);
    if (hot) return hotModule(definitions, registration, entry);
    return library ? libraryModule(m, parts) : programModule(m, parts);
}

/**
 * The function that every entry calls first. It covers every bound operation, by symbol, whether or
 * not the program calls it: C and Go hosts must supply them all too. `in` also sees an export its
 * module has not initialized yet.
 */
function hostCheckText(options: TsModule['options']): string {
    const bound = [...(options.hostOperations ?? [])].map(([id, symbol]) => [
        symbol,
        authoredDefinitionName(id) ?? id,
    ]);
    return `let __lm_host_checked = false;
function __lm_check_host(): void {
    if (__lm_host_checked) return;
    const missing = Object.entries(${q(Object.fromEntries(bound))}).filter(([symbol]) => !(symbol in __laminar_host));
    if (missing.length) throw new TypeError(missing.map(([symbol, name]) => 'the host does not export \`' + symbol + '\` for \`' + name + '\`').join('; '));
    __lm_host_checked = true;
}
`;
}

/** The error of an entry that overlaps another. Ordinary programs each declare their own. */
export const lifecycleErrorClass = (annotation: TsModule['annotation']): string =>
    `class LifecycleError extends Error { constructor(message${annotation('string')}) { super(message); this.name = 'LifecycleError'; } }`;

/** A hot module: the definitions, the registration and the entry. */
function hotModule(definitions: string, registration: string, entry: string): string {
    return `${definitions}\n${registration}\n${entry}`;
}

/** A program module: the runtime, the definitions and the entry. */
function programModule(m: TsModule, p: Parts): string {
    return `${p.typeImport}${p.declarations}${runtimeLine(m)}${p.definitions}\n${p.guardState}${p.wrappers}\n${p.entry}\n`;
}

/** A library module: the program module, plus the host hooks and the exported host entry. */
function libraryModule(m: TsModule, p: Parts): string {
    return `${p.typeImport}${p.hostImport}${p.declarations}${p.adapters}${runtimeLine(m)}${p.definitions}\n${p.hostCheck}${p.guardState}${p.wrappers}\n${p.entry}\n${p.libraryEntry}`;
}

/**
 * ABI 3: nothing runs when the module is imported. `createProgram` allocates the runtime, the
 * definition closures, the entry guard and the helpers once per instance, and binds that
 * instance's hosted operations; the declared exports and `values` are its result. With
 * `sharedRuntime` the caller allocates the runtime.
 */
function referenceModule(
    m: TsModule,
    p: Parts,
    factoryExports: readonly string[],
    reference: NonNullable<TsModule['options']['reference']>,
): string {
    const { options, annotation, hostShims, suspending } = m;
    const operations = [...(options.hostOperations?.values() ?? [])];
    const hostRecord = `const __lm_ops${annotation('Record<string, any>')} = {};\nfor (const symbol of ${q(operations)}) { const operation = (hostOperations as any)[symbol]; if (typeof operation !== 'function') throw new TypeError('createProgram: the hosted operation ' + symbol + ' is not a function'); __lm_ops[symbol] = operation.bind(hostOperations); }\n`;
    const shims = [...hostShims].map(
        ([shim, id]) => `const ${id}${annotation('any')} = ${shim};\n`,
    );
    const shared = reference.sharedRuntime ?? false;
    const runtimeOptions = `{debug:${options.debug ?? false}${suspending ? ',suspending:true' : ''}}`;
    const { qualifier } = reference;
    const head = shared
        ? `export const runtimeOptions = ${runtimeOptions};\nexport function createProgram(hostOperations: ${qualifier}.LmHostOperations, rt: ReturnType<typeof createRuntime>): ${qualifier}.LmProgram {\n`
        : `export const hot: ${qualifier}.LmHot | undefined = undefined;\nexport function createProgram(hostOperations: ${qualifier}.LmHostOperations): ${qualifier}.LmProgram {\nconst rt = createRuntime(${runtimeOptions});\n`;
    const factory = `${head}${hostRecord}${shims.join('')}let entryActive${annotation('boolean')} = false;\n${p.definitions}\n${p.wrappers}\nconst values${annotation(`${qualifier}.LmValues`)} = ${reference.values};\nreturn { ${[...factoryExports, 'values', 'setHost: (host: any) => rt.setHost(host)', 'disposalCount: () => rt.disposalCount()'].join(', ')} };\n}`;
    const lifecycle =
        options.entryGuard && p.exportCount && !shared
            ? `export ${lifecycleErrorClass(annotation)}\n`
            : '';
    return `${p.typeImport}${p.declarations}${lifecycle}${factory}\n`;
}

/** The runtime each module creates, with the debug and suspending flags it was emitted for. */
function runtimeLine(m: TsModule): string {
    return `const rt = createRuntime({debug:${m.options.debug ?? false}${m.suspending ? ',suspending:true' : ''}});\n`;
}

function typeImportText(m: TsModule): string {
    const { options } = m;
    const unionPlans = options.boundary?.unions ?? [];
    const publicTypes = new Set<string>();
    const publicRecords = new Set<string>();
    for (const entry of options.boundary?.exports ?? []) {
        for (const plan of [...entry.signature.parameters, entry.signature.result])
            if (needsAdapter(plan)) {
                unionsIn(plan, publicTypes);
                recursiveRecordsIn(plan, publicRecords);
            }
    }
    const importedTypes = [
        ...unionPlans.filter((entry) => publicTypes.has(entry.fingerprint)).map((e) => e.name),
        ...(options.boundary?.records ?? [])
            .filter((entry) => publicRecords.has(entry.fingerprint))
            .map((entry) => entry.name),
    ];
    return options.reference
        ? `import type * as ${options.reference.qualifier} from ${q(options.bindingsModule ?? './bindings.js')};\n`
        : importedTypes.length && options.bindingsModule
          ? `import type { ${importedTypes.join(', ')} } from ${q(options.bindingsModule)};\n`
          : '';
}

/** Every signature-position plan that crosses in public form; the adapters are generated from
 * these (not from the shared aggregates) because a list's container is a per-position fact. */
function adaptedPlans(m: TsModule): WireValuePlan[] {
    const boundary = m.options.boundary;
    const adapted: WireValuePlan[] = [];
    for (const entry of boundary?.exports ?? [])
        adapted.push(
            ...[...entry.signature.parameters, entry.signature.result].filter(needsAdapter),
        );
    for (const entry of boundary?.hosts ?? [])
        adapted.push(
            ...[
                ...entry.signature.parameters,
                entry.signature.result,
                ...entry.signature.errors.cases.flatMap((errorCase) => errorCase.payload),
            ].filter(needsAdapter),
        );
    return adapted;
}

/** Installs this module's definitions into the caller's table without running anything. A
 * module may be compiled just for this (registerOnly), or as a full hot module. */
function registrationText(m: TsModule): string {
    return `function __lm_register(only) {${[...m.units.values()]
        .map((u) => {
            const key = q(tableKey(u));
            return `if(!only||only.includes(${key}))__lm_defs[${key}]=${m.name(u.definition!)};`;
        })
        .join('')}}`;
}

/** The helper that freezes what a constant holds, made only where the program has one. Its name
 * is allocated before any definition is printed. */
export function lowerDefinitions(m: TsModule): string {
    const { moduleNames, js, units } = m;
    const freezeName = moduleNames.get('constants/freeze', 'freezeConstant');
    const copiers = m.copierDeclarations();
    // Iterative, so a long list does not recurse once per cell. Freezing a parent first does not
    // change what its children are, so the result is the same as freezing children first.
    const freezing = [...units.values()].some((u) => u.constant)
        ? `function ${freezeName}${js ? '(value)' : '<T>(value: T): T'} {
    const pending${js ? '' : ': unknown[]'} = [value];
    while (pending.length) {
        const current = pending.pop()${js ? '' : ' as object'};
        if (current && typeof current === 'object' && !Object.isFrozen(current)) {
            for (const item of Object.values(current)) pending.push(item);
            Object.freeze(current);
        }
    }
    return value;
}\n`
        : '';
    return (
        freezing +
        (copiers ? copiers + '\n' : '') +
        [...units.values()]
            .map((u) => {
                const closure = u.entry.instructions.find((i) => i.op === 'closure');
                if (!closure || closure.op !== 'closure')
                    throw new BackendDiagnostic(
                        'ts-unsupported',
                        'Definition entry is not a closure',
                    );
                const f = u.functions.find((f) => f.id === closure.function)!;
                const code = functionCode(m, u, f, u.definition);
                return u.constant ? permanent(m, u, f, code, freezeName) : code;
            })
            .join('\n')
    );
}

/**
 * A constant's definition: its function is the builder of the value, which runs the first
 * time the constant is read, once for the loaded program. The value is kept (deeply frozen,
 * so nothing can change it through any alias) and every read is that same object.
 */
function permanent(
    m: TsModule,
    u: IRUnit,
    f: IRFunction,
    code: string,
    freezeName: string,
): string {
    const { moduleNames, name, typeArgs, annotation, flow, cast, suspending } = m;
    const id = name(u.definition!);
    const build = moduleNames.get(`${u.definition}/build`, `${id}_build`);
    const kept = moduleNames.get(`${u.definition}/kept`, `${id}_kept`);
    const ready = moduleNames.get(`${u.definition}/ready`, `${id}_ready`);
    const head = suspending ? 'function*' : 'function';
    if (!code.startsWith(`${head} ${id}`))
        throw new BackendDiagnostic('ts-unsupported', 'A constant is not a plain function');
    const parameters = typeParameters(u.signature);
    const generic = parameters.length ? typeArgs(parameters.map(name)) : '';
    const result = flow(f.type.result);
    const made = suspending ? `yield* ${build}()` : `${build}()`;
    return `${head} ${build}${code.slice(`${head} ${id}`.length)}
let ${kept}${annotation('unknown')}; let ${ready}${annotation('boolean')} = false;
${head} ${id}${generic}()${annotation(suspending ? `Run<${result}>` : result)} { if (!${ready}) { ${kept} = ${freezeName}(${made}); ${ready} = true; } return ${cast(kept, result, true)}; }`;
}

/** The units run as the program: the top-level expressions, none for a library. */
export function mainUnits(m: TsModule): IRUnit[] {
    return m.library ? [] : m.program.units.filter((u) => !u.definition);
}

/** The main functions of a program and the entry text that runs them. */
export function lowerEntry(m: TsModule): string {
    const expressions = mainUnits(m);
    const { options, hot, library, suspending, annotation } = m;
    // A hot document may be definitions-only: the session registers them and stays idle, and a
    // register-only module never runs an entry even when one exists.
    if (!hot && !library && !expressions.length)
        throw new BackendDiagnostic('missing-entry', 'No top-level expression');
    const mains = expressions.map((u) =>
        functionCode(
            m,
            u,
            {
                id: u.id,
                origin: u.entry.origin,
                type: { tag: 'fn', args: [], result: { tag: 'plain', value: u.signature.type } },
                captures: [],
                parameters: [],
                body: u.entry,
            },
            undefined,
            expressions.length === 1 ? 'program' : undefined,
        ),
    );
    const steps = mains
        .map(
            (e, k) =>
                `${k === mains.length - 1 ? 'return ' : ''}${suspending ? 'yield* ' : ''}(${e})();`,
        )
        .join('\n');
    const hostType = annotation('TsHost');
    const js = m.js;
    return hot && (options.registerOnly || !expressions.length)
        ? ''
        : expressions.length > 0
          ? suspending
              ? `${expressions.length === 1 ? mains[0] : `function* program() {${steps}}`}\n\n${js ? '' : 'export '}function disposalCount() {return rt.disposalCount();}\n${js ? '' : 'export '}function main(host${hostType}={}) {rt.setHost(host);return rt.runProgram(program());}\n${js ? '' : 'export '}function* startProgram(host${hostType}={}) {rt.setHost(host);return yield* rt.scheduleProgram(program());}`
              : `${expressions.length === 1 ? mains[0] : `function program() {${steps}}`}\n\n${js ? '' : 'export '}function disposalCount() {return rt.disposalCount();}\n${js ? '' : 'export '}function main(host${hostType}={}) {rt.setHost(host);return program();}\n${js ? '' : 'export '}function* startProgram(host${hostType}={}) {rt.setHost(host);return program();}`
          : '';
}
