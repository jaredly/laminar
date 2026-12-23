// The exports of one module, the private nominal types they would expose, and the check that every
// export is fully specified. A public path that exposes a private type is withdrawn, and so is each
// path that exposes a withdrawn type in turn. The functions here read their inputs and return
// results; none of them changes the program state.
import type { Diagnostic } from '../diagnostics.ts';
import type { CheckedInterface } from '../frontend/check.ts';
import { decodeDeclarationIdentity, declarationIdentity } from '../frontend/identity.ts';
import type { Inferencer } from '../frontend/infer.ts';
import type { Names } from '../frontend/impls.ts';
import { schemaModuleId } from '../frontend/schema-library.ts';
import { mapFlow, mapType, type Ty } from '../frontend/types.ts';
import type { ModuleExport } from '../module-interface.ts';
import type { ModuleUnit } from '../module-graph.ts';
import { inferredExports } from '../published.ts';
import type { Reporter } from './report.ts';

/** What a leak is judged against: the declarations of the unit and the aliases they may expand. */
export type LeakScope = Pick<CheckedInterface, 'values' | 'types'> & { aliases: Inferencer };

/** The exports of a unit, before any is withdrawn: its type and its members, by path from the type. */
export function collectExports(unit: ModuleUnit, names: Names): Map<string, ModuleExport> {
    const exports = new Map<string, ModuleExport>();
    const typeName = unit.typeName;
    if (!typeName) return exports;
    const identity = (name: string) => declarationIdentity(unit.source.id, name.split('.'));
    const add = (name: string, kind: ModuleExport['kind'], loc: number) => {
        if (name !== typeName && !name.startsWith(`${typeName}.`)) return;
        const path = name === typeName ? '' : name.slice(typeName.length + 1);
        exports.set(path, {
            identity: identity(name),
            kind,
            loc,
            constant: names.constants.has(name),
        });
    };
    names.types.forEach((loc, name) => add(name, 'type', loc));
    names.members.forEach((loc, name) => add(name, 'value', loc));
    return exports;
}

/**
 * The private types each public export exposes, by identity. A nominal type is public when it is
 * in `reachable`.
 */
export function exposedPrivateTypes(
    exp: ModuleExport,
    scope: LeakScope,
    reachable: ReadonlySet<string>,
): Set<string> {
    const hidden = new Set<string>();
    const inspect = (type: Ty) =>
        mapType(type, (t) => {
            if (t.tag === 'con' && decodeDeclarationIdentity(t.name) && !reachable.has(t.name))
                hidden.add(t.name);
            return undefined;
        });
    if (exp.kind === 'value') {
        const scheme = scope.values.get(exp.identity)!.scheme;
        inspect(scheme.body);
        scheme.constraints?.forEach((constraint) => inspect(constraint.type));
    } else {
        const definition = scope.types.get(exp.identity)!;
        if (definition.kind === 'nominal') {
            if (!definition.opaque) inspect(definition.backing);
        } else if (definition.kind === 'alias')
            mapFlow(scope.aliases.nominal.aliasBody(exp.identity), inspect);
    }
    return hidden;
}

/** The `private-type-leak` for the export at `path`, which exposes the private type `name`. */
export function leakDiagnostic(
    unit: ModuleUnit,
    names: Names,
    path: string,
    exp: ModuleExport,
    name: string,
): Diagnostic {
    const declaration = decodeDeclarationIdentity(name)!;
    const privateName = declaration.path.join('.');
    // Only a type this file declares has a position in it. Another module's type of the same name
    // is not in `names`, and must not be marked at this file's declaration of its own.
    const loc = declaration.sourceId === unit.source.id ? names.types.get(privateName) : undefined;
    return {
        stage: 'type',
        code: 'private-type-leak',
        message: `Public \`${unit.typeName}${path ? '.' + path : ''}\` exposes private nominal type \`${privateName}\``,
        primary: {
            sourceId: unit.source.id,
            span: { start: exp.loc, end: exp.loc + 1 },
        },
        related:
            loc === undefined
                ? []
                : [
                      {
                          sourceId: declaration.sourceId,
                          span: {
                              start: loc,
                              end: loc + privateName.split('.').at(-1)!.length,
                          },
                          label: 'private nominal type declared here',
                      },
                  ],
        help: [
            'Expose the nominal declaration through its declaring module’s impl, or use a public type in this interface',
        ],
    };
}

/**
 * Every leak of the exports, and the first leak of each path that leaks. A leak is not withdrawn
 * here: the caller decides whether to throw it or to withdraw.
 */
export function findLeaks(
    unit: ModuleUnit,
    names: Names,
    exports: ReadonlyMap<string, ModuleExport>,
    reachable: ReadonlySet<string>,
    scope: LeakScope,
): { leaks: Diagnostic[]; leaking: Map<string, Diagnostic> } {
    const leaks: Diagnostic[] = [];
    const leaking = new Map<string, Diagnostic>();
    for (const [path, exp] of exports) {
        for (const name of exposedPrivateTypes(exp, scope, reachable)) {
            const leak = leakDiagnostic(unit, names, path, exp, name);
            leaks.push(leak);
            if (!leaking.has(path)) leaking.set(path, leak);
        }
    }
    return { leaks, leaking };
}

/**
 * Withdraws the leaking exports, and then each export that exposes a withdrawn type, until none is
 * left. Every withdrawal in a later round is recorded with the first cause of that round. The
 * arguments are not changed: the exports that remain, and the paths that are unpublished, are
 * returned.
 */
export function withdrawLeaks(
    exports: ReadonlyMap<string, ModuleExport>,
    reachable: ReadonlySet<string>,
    unpublished: ReadonlyMap<string, Diagnostic>,
    leaking: ReadonlyMap<string, Diagnostic>,
    scope: LeakScope,
    report: Reporter,
): { exports: Map<string, ModuleExport>; unpublished: Map<string, Diagnostic> } {
    const remaining = new Map(exports);
    const visible = new Set(reachable);
    const withdrawn = new Map(unpublished);
    let pending = new Map(leaking);
    // Withdrawing a type can leave others exposing it, which are withdrawn too.
    while (pending.size) {
        for (const [path, leak] of pending) {
            const exp = remaining.get(path)!;
            if (exp.kind === 'type') visible.delete(exp.identity);
            remaining.delete(path);
            withdrawn.set(path, report([leak])[0]!);
        }
        const [cause] = pending.values();
        pending = new Map();
        for (const [path, exp] of remaining)
            if (exposedPrivateTypes(exp, scope, visible).size) pending.set(path, cause!);
    }
    return { exports: remaining, unpublished: withdrawn };
}

/** The inputs of the inferred-export check, which reads the exports after withdrawal. */
type PublishedInputs = Omit<Parameters<typeof inferredExports>[0], 'sourceId' | 'publicName'>;

/**
 * The `inferred-export` diagnostics of a published module. The compiler-supplied Schema module is
 * trusted, so it is not checked.
 */
export function checkPublished(
    unit: ModuleUnit,
    published: boolean,
    inputs: PublishedInputs,
): Diagnostic[] {
    if (!published || !unit.typeName || unit.source.id === schemaModuleId) return [];
    const typeName = unit.typeName;
    return inferredExports({
        ...inputs,
        sourceId: unit.source.id,
        publicName: (path) => (path ? `${typeName}.${path}` : typeName),
    });
}
