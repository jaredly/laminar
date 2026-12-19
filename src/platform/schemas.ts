import type { CheckedProgram } from '../modules.ts';
import type { Requirement } from '../frontend/ast.ts';
import type { SourceUnit } from '../sources.ts';
import { resolveRequiredSchemas, type SchemaRequirementInput } from '../schema-js.ts';
import { collectSchemaShapes, schemaFingerprint } from '../schema-shapes.ts';
import { failRequirement, type LocalPlatform } from './manifest.ts';
import { applicationTypeLocation } from './check.ts';

/**
 * Resolve `derives schema` requirements after the checked program settles and before any
 * schema-derived artifact exists. Eligibility is independent of the selected adapter. A type that
 * cannot derive a schema fails at its contract requirement, related to the application type.
 */
export function resolveSchemaRequirements(
    checked: CheckedProgram,
    platform: LocalPlatform,
    requirementItems: readonly Requirement[],
    contract: SourceUnit,
) {
    const schemaRequirements = requirementItems.flatMap((item, index) => {
        if (item.kind !== 'type') return [];
        const requirement = platform.requirements[index]!;
        if (requirement.kind !== 'type' || !requirement.derives?.includes('schema')) return [];
        return [
            {
                item,
                input: { name: requirement.name, loc: item.loc } satisfies SchemaRequirementInput,
            },
        ];
    });
    // The external artifact types are named for the contract's requirement (`ConfigInput`),
    // not the underlying declaration's own name (`SettingsInput`), so hosts import one stable
    // public name even through an alias.
    const resolvedSchemas = resolveRequiredSchemas(
        checked,
        schemaRequirements.map((one) => one.input),
        {
            ints: checked.graph.ints,
            typeName: (written) => `${written}Input`,
        },
    );
    for (const [index, { resolution }] of resolvedSchemas.entries()) {
        if (resolution.ok) continue;
        const { item } = schemaRequirements[index]!;
        const related = applicationTypeLocation(checked, item.name.text);
        const detail = resolution.detail
            ? ` (${resolution.detail.code}: ${resolution.detail.message})`
            : '';
        failRequirement(
            contract,
            item,
            resolution.reason,
            `${resolution.message}${detail}`,
            related ? [{ ...related, label: `application type \`${item.name.text}\`` }] : [],
        );
    }
    const shapes = collectSchemaShapes(checked.interfaces.values());
    return resolvedSchemas.map(({ requirement, resolution }) => {
        if (!resolution.ok) throw Error('unreachable: failed schema resolution was reported');
        return {
            written: requirement.name,
            identity: resolution.identity,
            member: resolution.member,
            artifact: resolution.artifact,
            fingerprint: schemaFingerprint(resolution.identity, shapes),
        };
    });
}
