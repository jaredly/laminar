/**
 * Whether a new version of a compiled program can take over from the running one
 * (docs/done/hot-reload-compiled.md). Code that is in the middle of a call may return into the
 * new version, and values that the old version made are read by the new one, so what both name
 * must mean the same. The answer is conservative: anything else needs a restart.
 */
import type { HotVersion } from '@/src/backend/hot.ts';
import { constructorDefinition } from '@/src/definition-names.ts';
import type { EmittedBoundary, EmittedFile } from '@/src/boundary/emit/types.ts';
import type { PreparedPlatformProject } from '@/src/platform-project.ts';
import { child, key, structureKey } from '@/src/keys.ts';
import {
    definitionDisplayName,
    programDefinitionFingerprints,
    readableType,
    schemeFingerprint,
    typeDisplayName,
} from '@/src/runtime/fingerprint.ts';
import {
    findScheme,
    type IRNominalType,
    type IRScheme,
    type IRUnit,
    type TypedProgram,
} from '@/src/typed-ir/typed-ir.ts';
import type { HotDisagreement } from '../protocol.ts';
import {
    definitionDisagreement,
    distinct,
    hostedDisagreements,
    hostedFingerprints,
} from '../session-core.ts';

/** One version of the program, as far as another one has to agree with it. */
export type HotBuild = {
    project: Pick<PreparedPlatformProject, 'program' | 'platform' | 'operations' | 'files'>;
    emitted: Pick<EmittedBoundary, 'files' | 'abiFingerprint'>;
    version: HotVersion;
};

/** Every reason that `next` cannot replace the running `old`. */
export function disagreements(old: HotBuild, next: HotBuild): HotDisagreement[] {
    const found = [
        ...typeDisagreements(old.project.program, next.project.program),
        ...definitionDisagreements(old.project.program, next.project.program),
        ...platformDisagreements(old, next),
    ];
    // The others are what a person wrote. This is only worth saying when none of them explains it.
    return distinct(
        found.length
            ? found
            : [...interfaceDisagreements(old, next), ...abiDisagreements(old, next)],
    );
}

/**
 * What the running host was compiled against, if the new version has another interface. Under
 * ABI 3 the fingerprint covers the layout of every value that the host may hold, and how the
 * program calls the functions in them. That can change when no type does: the first call of a
 * function type with a lens on two variables adds an entry to the record of all its functions.
 */
export function interfaceDisagreements(old: HotBuild, next: HotBuild): HotDisagreement[] {
    if (old.emitted.abiFingerprint === next.emitted.abiFingerprint) return [];
    const functions = [...old.version.held].filter(([key, { called }]) => {
        const after = next.version.held.get(key);
        return after && after.called !== called;
    });
    if (functions.length)
        return functions.map(([, { type }]) => ({
            kind: 'type',
            name: readableType(type),
            oldType: 'a function that the host may hold, laid out for the calls in the program',
            newType: 'laid out for other calls',
        }));
    return [
        {
            kind: 'platform',
            name: 'values that the host holds',
            oldType: 'laid out as the host was built for',
            newType: 'laid out in another way',
        },
    ];
}

const definitionUnits = (program: TypedProgram): Map<string, IRUnit> =>
    new Map(program.units.flatMap((unit) => (unit.definition ? [[unit.definition, unit]] : [])));

/**
 * An instance made for a `where` clause (`resolveMethodEvidence`). It comes and goes with its
 * uses, so an edit that no longer uses it has not removed a definition.
 */
const isEvidenceInstance = (definition: string): boolean => definition.includes('~');

/** The definitions of the old program that are gone, or have another type. */
export function definitionDisagreements(old: TypedProgram, next: TypedProgram): HotDisagreement[] {
    const [before, after] = [old, next].map(programDefinitionFingerprints) as [
        Map<string, string>,
        Map<string, string>,
    ];
    const [oldUnits, newUnits] = [definitionUnits(old), definitionUnits(next)];
    return [...before]
        .filter(([definition, fingerprint]) => after.get(definition) !== fingerprint)
        .filter(([definition]) => after.has(definition) || !isEvidenceInstance(definition))
        .map(([definition]) =>
            definitionDisagreement(definition, oldUnits.get(definition), newUnits.get(definition)),
        );
}

const constructorScheme = (
    program: TypedProgram,
    type: string,
    tag: string,
): IRScheme | undefined => findScheme(program.imports, constructorDefinition(type, tag));

/** What a value of a nominal type can be: its constructors in order, and what each holds. */
const nominalFingerprint = (program: TypedProgram, type: IRNominalType): string =>
    key(
        'nominal-fingerprint',
        type.parameters,
        type.linear ?? false,
        type.resource ?? false,
        ...type.cases.map((tag) => {
            const scheme = constructorScheme(program, type.name, tag);
            return child(key('case', tag, scheme ? schemeFingerprint(scheme) : null));
        }),
    );

/** A constructor and its payload as they are declared, or only what a `:=` type wraps. */
function readableCase(program: TypedProgram, type: IRNominalType, tag: string): string {
    const scheme = constructorScheme(program, type.name, tag);
    const held =
        scheme?.type.tag === 'fn'
            ? scheme.type.args.map((a) =>
                  readableType(a.tag === 'plain' ? a.value : a.read, scheme.quantified),
              )
            : [];
    if (tag === type.name) return held.join(', ');
    return held.length ? `${tag}(${held.join(', ')})` : tag;
}

function readableNominal(program: TypedProgram, type: IRNominalType): string {
    const cases = type.cases.map((tag) => readableCase(program, type, tag));
    return type.cases.length === 1 && type.cases[0] === type.name
        ? cases[0]!
        : `[${cases.join(', ')}]`;
}

/** The nominal types that both programs have, and whose values differ. */
export function typeDisagreements(old: TypedProgram, next: TypedProgram): HotDisagreement[] {
    const after = new Map((next.nominalTypes ?? []).map((type) => [type.name, type]));
    return (old.nominalTypes ?? []).flatMap((type) => {
        const replacement = after.get(type.name);
        if (!replacement) return [];
        if (nominalFingerprint(old, type) === nominalFingerprint(next, replacement)) return [];
        return [
            {
                kind: 'type' as const,
                name: typeDisplayName(type.name),
                oldType: readableNominal(old, type),
                newType: readableNominal(next, replacement),
            },
        ];
    });
}

const hosted = ({ project }: HotBuild) =>
    hostedFingerprints({
        program: project.program,
        hosted: { platform: project.platform.id, operations: project.operations },
    });

type Files = ReadonlyMap<string, Uint8Array | undefined>;

/** The generated part of an emission that the running host was built with, by path. */
const bindingFiles = (files: readonly EmittedFile[]): Files =>
    new Map(
        files
            .filter(({ path, role }) => role === 'binding' && !/(^|\/)hot\.[a-z]+$/.test(path))
            .map(({ path, bytes }) => [path, bytes]),
    );

const hostFiles = ({ project }: HotBuild): Files =>
    new Map(project.files.map(({ path, bytes }) => [path, bytes]));

/** The paths whose bytes are not the same in both, or that only one has. */
function changedFiles(old: Files, next: Files): string[] {
    return [...new Set([...old.keys(), ...next.keys()])].filter((path) => {
        const [before, after] = [old.get(path), next.get(path)];
        return !before || !after || !Buffer.from(before).equals(after);
    });
}

/**
 * The hosted operations whose types changed, and the files of the platform that did. The host
 * is built once, so a module cannot bring new ones.
 */
export function platformDisagreements(old: HotBuild, next: HotBuild): HotDisagreement[] {
    const operations = hostedDisagreements(hosted(old), hosted(next));
    if (operations.length) return operations;
    return [
        ...changedFiles(hostFiles(old), hostFiles(next)),
        // With another interface they differ too, and `interfaceDisagreements` says more.
        ...(old.emitted.abiFingerprint === next.emitted.abiFingerprint
            ? changedFiles(bindingFiles(old.emitted.files), bindingFiles(next.emitted.files))
            : []),
    ].map((name) => ({
        kind: 'platform',
        name,
        oldType: 'built into the running program',
        newType: 'changed',
    }));
}

/** The keys that each instance has slots with. */
function instanceKeys(version: HotVersion): Map<string, Set<string>> {
    const keys = new Map<string, Set<string>>();
    for (const { instance, key } of version.claimed.values())
        keys.set(instance, (keys.get(instance) ?? new Set()).add(key));
    return keys;
}

/**
 * The definitions whose types are the same but which now pass their values another way. Old
 * callers would go on to use the old code. An instance that nothing uses any more is fine.
 */
export function abiDisagreements(old: HotBuild, next: HotBuild): HotDisagreement[] {
    const after = instanceKeys(next.version);
    return [...old.version.claimed.values()]
        .filter(({ instance, key }) => after.get(instance)?.has(key) === false)
        .map(({ definition }) => ({
            kind: 'definition',
            name: definitionDisplayName(definition),
            oldType: 'compiled for one layout of its arguments and result',
            newType: 'compiled for another',
        }));
}

/** A unit without the positions of its source, which an edit above it moves. */
const unitText = (unit: IRUnit): string =>
    structureKey(unit, (name) => name === 'origin' || name === 'loc');

/** The names of the definitions that are new or have another body, for the message of a reload. */
export function changedDefinitions(old: TypedProgram, next: TypedProgram): string[] {
    const before = definitionUnits(old);
    const changed = [...definitionUnits(next)].filter(([definition, unit]) => {
        const running = before.get(definition);
        return !running || unitText(running) !== unitText(unit);
    });
    return [...new Set(changed.map(([definition]) => definitionDisplayName(definition)))].sort();
}
