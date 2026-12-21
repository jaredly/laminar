// Platform value requirements, checked as a query on the checked program: each signature is
// elaborated once in the application root's scope and compared with the scheme the root
// published, by the checker's own compatibility rules. No source is synthesized and the module
// graph is not analyzed again.
import { isCompatible } from '../frontend/compatibility.ts';
import { typeDiagnostic } from '../frontend/unit-check.ts';
import { TypeDiagnostic, type Scheme } from '../frontend/types.ts';
import type { Diagnostic } from '../diagnostics.ts';
import type { CheckedProgram } from '../modules.ts';
import type { SourceUnit } from '../sources.ts';
import type { LocalPlatform } from './manifest.ts';

/**
 * A top-level constant is published as a zero-argument function whose result is the value: in
 * dual mode that result is owned, as each use makes a fresh value. A platform requirement names
 * the value's type, so compare a constant by its result rather than by the function around it.
 */
function valueScheme(scheme: Scheme): Scheme {
    const { body } = scheme;
    if (body.tag !== 'fn' || body.args.length !== 0 || body.result.tag !== 'plain') return scheme;
    return { ...scheme, body: body.result.value };
}

export interface PlatformRequirementChecker {
    /** The diagnostics of every value requirement that the application root does not satisfy. */
    check(checked: CheckedProgram, platform: LocalPlatform): readonly Diagnostic[];
}

export type RequirementCheckerOptions = {
    root: SourceUnit;
    /** Defer mode: a function value may throw cases its parameter's row does not list. */
    allowEntryThrows?: boolean;
    /**
     * What the root's scope calls each module of the platform contract, by the name its
     * signatures write (`Clock` is `PlatformContract0`), so that they mean the same in the
     * application whatever it imports.
     */
    contractAliases?: ReadonlyMap<string, string>;
};

export function platformRequirementChecker(
    options: RequirementCheckerOptions,
): PlatformRequirementChecker {
    const { root } = options;
    return {
        check(checked, platform) {
            // A root with deferred errors published recovery signatures, which say nothing
            // about what the application means; its errors are already reported.
            if (checked.root.recoveries.length || checked.root.poisoned.size) return [];
            const diagnostics: Diagnostic[] = [];
            for (const requirement of platform.requirements) {
                if (requirement.kind !== 'value') continue;
                const definition = checked.rootScope.values.get(requirement.name);
                const actual = [...checked.root.interface.values.values()].find(
                    (value) => value.definition === definition,
                );
                if (!actual) continue;
                const loc = checked.elaborations.find((e) => e.id === definition)?.source.loc ?? 0;
                const mark = {
                    sourceId: root.id,
                    span: { start: loc, end: loc + 1 },
                    label: `required ${requirement.name} interface`,
                };
                try {
                    const required = checked.root.elaborateSignature(
                        requirement.signature,
                        options.contractAliases,
                    );
                    const published = checked.rootBindings.constants.has(requirement.name)
                        ? valueScheme(actual.scheme)
                        : actual.scheme;
                    const result = isCompatible(published, required, {
                        linearTypes: checked.graph.policy.linearTypes,
                        allowEntryThrows: options.allowEntryThrows,
                        types: checked.root.interface.types,
                    });
                    if (result.compatible) continue;
                    // The checker's reason, at the definition rather than at a call.
                    diagnostics.push({
                        ...typeDiagnostic(root.text, result.error),
                        primary: mark,
                        related: [],
                    });
                } catch (error) {
                    if (!(error instanceof TypeDiagnostic)) throw error;
                    diagnostics.push({
                        ...typeDiagnostic(requirement.signature, error),
                        primary: mark,
                        related: [],
                    });
                }
            }
            return diagnostics;
        },
    };
}
