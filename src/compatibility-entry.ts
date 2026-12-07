/** The compatibility linker roots the existing expression in a compiler/driver wrapper.
 * The wrapper formats its result purely, invokes the checked output operation, and applies
 * the driver's existing single-run shutdown policy. It is a driver service root, rather than
 * a language closure: this keeps formatting, unit handling and checked-error presentation
 * specific to each existing execution path without adding a callable or allocation. */
import {
    compatibilityOperation,
    compatibilityEffectAliases,
    compatibilityPlatform,
} from './compatibility-platform.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';

export function installCompatibilityEntry(program: TypedProgram): void {
    const authority = program.runtimeAuthority;
    if (
        !authority?.compatibility ||
        authority.ownerId !== compatibilityPlatform.id ||
        authority.entry
    )
        return;
    const root = program.units.findLast((u) => !u.definition);
    if (!root) return;
    const output = compatibilityOperation('print');
    if (!authority.bindings.some((b) => b.operation === output && b.service === 'runtime.print'))
        throw Error('Compatibility display requires the selected output operation');
    const wrapper = `${root.id}/compatibility-display`;
    root.origins.push({
        id: `${wrapper}/origin`,
        sourceId: `package/${encodeURIComponent(authority.ownerId)}/Console.lm`,
    });
    authority.entry = {
        version: 1,
        root: root.id,
        wrapper,
        output,
        expressionOrigin: root.entry.origin,
        effects: [compatibilityEffectAliases.get('Stdout')!],
        lifecycle: 'single-run',
    };
}
