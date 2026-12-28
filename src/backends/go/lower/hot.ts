/**
 * Hot reload in generated Go: the statement a replaceable function starts with, the table of the
 * program's replaceable functions, and how versions share the state of the runtime.
 * `../hot-runtime.ts` has the declarations and the goroutine that loads new versions.
 */
import { Declaration } from '@/src/backend/reachable.ts';
import type { HotSlot, HotVersion } from '@/src/backend/hot.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import type { GoFile, Statement } from '../syntax.ts';
import { hotBindingsImport } from '../hot-runtime.ts';
import { goScalars } from '../types.ts';
import type { GoLowering } from './module.ts';

const scalarTypes = new Set(Object.values(goScalars));

/** The version being emitted, and the slot of each replaceable code. */
export type GoHot = {
    version: HotVersion;
    slots: ReadonlyMap<string, HotSlot>;
    /** The bindings package, which a module is not a part of. */
    packageName: string;
};

export const startHot = (
    version: HotVersion,
    program: ConcreteProgram,
    packageName: string,
): GoHot => ({ version, slots: version.assign(program), packageName });

/** A name that the bindings package exports for hot reload, as this version spells it. */
export const hotName = (
    { version, packageName }: GoHot,
    name:
        | 'HotHost'
        | 'HotHosting'
        | 'HotReturned'
        | 'HotWork'
        | 'HotProceed'
        | 'HotInterrupted'
        | 'HotLeaveTask'
        | 'HotShared'
        | 'HotBox'
        | 'HotUnbox'
        | 'HotInstance',
): string => (version.module ? `${packageName}.${name}` : name);

/** What the bindings of ABI 3 have for the program's calls of the host and its tasks. */
const instanceNames = {
    returned: 'HotReturned',
    work: 'HotWork',
    proceed: 'HotProceed',
    interrupted: 'HotInterrupted',
    leaveTask: 'HotLeaveTask',
} as const;

/** A call of a method of the instance, which a module makes through what `hot.go` exports. */
export function onInstance(
    { hot }: Pick<GoLowering, 'hot'>,
    method: keyof typeof instanceNames,
    ...given: string[]
): string {
    if (hot?.version.module)
        return `${hotName(hot, instanceNames[method])}(${['instance', ...given].join(', ')})`;
    return method === 'work' ? 'instance.work' : `instance.${method}(${given.join(', ')})`;
}

/**
 * What a replaceable function does first: if the current table has another function in its slot,
 * it returns that function's result for the same arguments. Nothing if the code has no slot.
 * Each version has types of its own, but those of one slot have the same layouts.
 */
export function forwardToCurrent(
    { hot, layouts, names }: GoLowering,
    codeId: string,
    signature: string,
): Statement[] {
    const slot = hot?.slots.get(codeId);
    if (!slot) return [];
    const name = names.codes.get(codeId)!;
    const type = signature.replace(`func ${name}(`, 'func(');
    const given = [
        ...(layouts.usesEnvironment(codeId) ? ['environment'] : []),
        ...(layouts.takesTask(layouts.abi(layouts.code(codeId).abi)) ? ['task'] : []),
        ...names.bodies.get(codeId)!.parameterNames,
    ].join(', ');
    return [
        {
            head: `if next := hot.Load()[${slot.index}]; next != unsafe.Pointer(&${name})`,
            body: [`return (*(*${type})(next))(${given})`],
        },
    ];
}

/**
 * What tells apart the values that channels and tasks carry, as a Go literal. It differs exactly
 * when the Go types do: an `Int` and a `Chan` have layouts of their own, and are both `int64`.
 * Structs have a type for each layout, but their names can differ between versions.
 */
export function messageLayout({ names }: GoLowering, layout: string): string {
    const type = names.spelling(layout);
    return JSON.stringify(scalarTypes.has(type) ? type : layout);
}

/** State of the runtime that outlives a version, as a package variable. */
export type SharedState = {
    name: string;
    /** It must be a type that the program does not declare. */
    type: string;
    initial?: string;
    uses?: readonly string[];
};

/** Declares runtime state. With hot reload the variable is a pointer to what all versions use. */
export function declareState(low: GoLowering, { name, type, initial, uses }: SharedState): void {
    const { hot, registry } = low;
    const own = initial === undefined ? `var ${name} ${type}` : `var ${name} = ${initial}`;
    const first = initial === undefined ? 'nil' : `func() ${type} { return ${initial} }`;
    registry.declareOnce(
        name,
        hot ? `var ${name} = ${hotName(hot, 'HotShared')}[${type}]("${name}", ${first})` : own,
        uses,
    );
}

/** The value of runtime state. A method call needs only its name. */
export const stateValue = ({ hot }: GoLowering, name: string): string =>
    hot ? `(*${name})` : name;

/**
 * The declaration of a value that a panic carries, which says what it is in `fields`. The host
 * asks for that through a method, since a module's type is not the one it knows.
 */
export const failureType = (
    { hot }: GoLowering,
    declaration: string,
    name: string,
    fields: readonly [code: string, message: string],
): string =>
    hot
        ? `${declaration}\n\nfunc (f ${name}) HotFailure() (string, string) { return ${fields.join(
              ', ',
          )} }`
        : declaration;

/** The table of the functions in `kept`: pointers to their variables, by slot. */
export function hotTable({ hot, names }: GoLowering, kept: ReadonlySet<string>): string {
    const { slots, version } = hot!;
    const filled = [...slots].filter(([code]) => kept.has(names.codes.get(code)!));
    version.claim(filled.map(([, slot]) => slot));
    const entries = filled.map(
        ([code, { index }]) => `\t\t${index}: unsafe.Pointer(&${names.codes.get(code)!}),\n`,
    );
    return `[]unsafe.Pointer{\n${entries.join('')}\t}`;
}

/** The packages that the text of `forwardToCurrent` and `hotTable` needs. */
export const hotImports = ({ version }: GoHot): string[] => [
    'unsafe',
    ...(version.module ? [hotBindingsImport] : []),
];

/** The names that the text of the bindings package exports, with their kinds. */
function exportedNames(bindings: string): Map<string, 'type' | 'const'> {
    const names = new Map<string, 'type' | 'const'>();
    for (const [, name] of bindings.matchAll(/^type ([A-Z]\w*) /gm)) names.set(name!, 'type');
    for (const [, name] of bindings.matchAll(/^\t([A-Z]\w*) \w+ = /gm)) names.set(name!, 'const');
    return names;
}

/**
 * A module's file, with a name of its own for each type and constant of the bindings package
 * that `text`, its other text, mentions. The host's text is in that package and needs none.
 * `own` is what the module declares for itself instead.
 */
export function withBindingNames(
    file: GoFile,
    text: string,
    bindings: string,
    packageName: string,
    own: readonly string[] = [],
): GoFile {
    const mentioned = new Set([text, ...own].flatMap((t) => t.match(/\b[A-Z]\w*/g) ?? []));
    const declared = own.map((t) => /^\w+ (\w+)/.exec(t)![1]!);
    const names = [...exportedNames(bindings)].filter(
        ([name]) => mentioned.has(name) && !declared.includes(name),
    );
    return {
        ...file,
        declarations: [
            ...names.map(
                ([name, kind]) => new Declaration(name, `${kind} ${name} = ${packageName}.${name}`),
            ),
            ...own.map((t, n) => new Declaration(declared[n]!, t)),
            ...file.declarations!,
        ],
    };
}
