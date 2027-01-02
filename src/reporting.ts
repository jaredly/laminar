/** Serializable reporting metadata, independent of storage and source visibility. */
import { decodeDeclarationIdentity } from './frontend/identity.ts';
import type { SemanticType } from './frontend/elaborated.ts';
import type { IRNominalType } from './typed-ir/typed-ir.ts';
import type { ConcreteLayout } from './concrete-ir/concrete-ir.ts';

/** Public spelling for diagnostic/result output; canonical IDs remain execution metadata. */
export const reportingName = (name: string): string =>
    decodeDeclarationIdentity(name)?.path.join('.') ?? name;

export type ReportingDescriptor = { opaque: string };
export function reportingDescriptors(
    types: readonly IRNominalType[] = [],
): Map<string, ReportingDescriptor> {
    const names = new Map(
        types.filter((t) => t.opaque).map((t) => [t.name, reportingName(t.name)]),
    );
    const groups = new Map<string, string[]>();
    for (const [id, name] of names) groups.set(name, [...(groups.get(name) ?? []), id]);
    return new Map(
        [...names].map(([id, name]) => {
            const ids = groups.get(name)!.sort();
            return [
                id,
                { opaque: `<${name}${ids.length > 1 ? '#' + (ids.indexOf(id) + 1) : ''}>` },
            ];
        }),
    );
}
export const reportingDescriptor = (
    type: SemanticType,
    descriptors: ReadonlyMap<string, ReportingDescriptor>,
) => (type.tag === 'con' ? descriptors.get(type.name) : undefined);

/** Physical data layouts retain their semantic type for optimized wrappers. */
export function layoutReportingDescriptor(
    layout: ConcreteLayout,
    descriptors: ReadonlyMap<string, ReportingDescriptor>,
) {
    return layout.origin.kind === 'data'
        ? reportingDescriptor(layout.origin.type, descriptors)
        : undefined;
}

/** Metadata follows copies, never replaces the live payload or affects comparison. */
export function markReported<T>(value: T, descriptor?: ReportingDescriptor): T {
    // A constant is marked before it is shared (and, under verification, frozen), so what already
    // has the marker is left alone.
    if (
        descriptor &&
        value &&
        typeof value === 'object' &&
        reportedMarker(value) !== descriptor.opaque
    )
        Object.assign(value, { $opaque: descriptor.opaque });
    return value;
}
export const reportedMarker = (value: unknown): string | undefined =>
    value && typeof value === 'object' && '$opaque' in value && typeof value.$opaque === 'string'
        ? value.$opaque
        : undefined;
