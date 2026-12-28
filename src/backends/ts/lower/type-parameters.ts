import type { IRScheme } from '../../../core/ir-scheme.ts';

/**
 * The quantified variables of a definition that TypeScript takes as type parameters. A variable
 * that only says whether a lens can be replaced names no type, and TypeScript has nothing to
 * write it as.
 */
export function typeParameters(
    signature: Pick<IRScheme, 'type' | 'quantified'>,
): readonly string[] {
    const permissions = new Set<string>();
    const named = new Set<string>();
    const visit = (node: unknown, permission: boolean): void => {
        if (typeof node === 'string') (permission ? permissions : named).add(node);
        else if (node && typeof node === 'object')
            for (const [key, child] of Object.entries(node))
                visit(child, permission || key === 'replaceability');
    };
    visit(signature.type, false);
    return signature.quantified.filter((p) => named.has(p) || !permissions.has(p));
}
