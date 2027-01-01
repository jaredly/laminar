// The source names of the types a wire boundary carries, from the checked program's nominal
// declarations and type aliases. Backends turn them into identifiers (`claimTypeNames`).
import { decodeDeclarationIdentity } from '../frontend/identity.ts';
import { compareCodePoints } from '../core/text.ts';
import { errorRowFingerprint, wireFingerprint } from './emit/wire-plan.ts';
import { resolveDeclaredType, type TransferPolicy } from './transfer.ts';
import type {
    BoundarySourceNames,
    CheckedProgram,
    ErrorRow,
    SourceName,
    WireTypeGraph,
    WireTypeId,
} from './types.ts';

const sourceName = (identity: string, declaration: SourceName['declaration']): SourceName => {
    const decoded = decodeDeclarationIdentity(identity);
    return {
        name: decoded?.path.join('.') ?? identity,
        sourceId: decoded?.sourceId ?? '',
        declaration,
    };
};

/** Nominal declarations first, then by qualified name. */
const canonicalOrder = (a: SourceName, b: SourceName): number =>
    Number(a.declaration === 'alias') - Number(b.declaration === 'alias') ||
    compareCodePoints(a.name, b.name) ||
    compareCodePoints(a.sourceId, b.sourceId);

const rowFingerprint = (graph: WireTypeGraph, row: ErrorRow): string => {
    const shapeOf = (id: WireTypeId) => graph.nodes.get(id)!.shape;
    return errorRowFingerprint(
        row.cases.map((entry) => ({
            name: entry.name,
            discriminator: entry.discriminator,
            payload: entry.payload.map((id) => ({
                kind: shapeOf(id).tag,
                fingerprint: wireFingerprint(shapeOf(id)),
            })),
        })),
    );
};

/**
 * Names only what crosses: a record or union of `graph`, or one of the `errors` rows. An unused
 * declaration therefore never competes for an identifier. A generic nominal gets no name, as its
 * instantiations would share it; an alias of one instantiation names that one.
 */
export function collectSourceNames(
    program: CheckedProgram,
    policy: TransferPolicy,
    graph: WireTypeGraph,
    errors: readonly ErrorRow[],
): BoundarySourceNames {
    const types = new Map<string, SourceName[]>();
    const rows = new Map<string, SourceName[]>();
    const add = (table: Map<string, SourceName[]>, fingerprint: string, name: SourceName) => {
        const names = table.get(fingerprint);
        if (names) names.push(name);
        else table.set(fingerprint, [name]);
    };

    const nominals = new Map(
        (program.nominalTypes ?? []).map((entry) => [entry.name, entry] as const),
    );
    const crossing = new Set<string>();
    for (const { shape } of graph.nodes.values()) {
        if (shape.tag !== 'record' && shape.tag !== 'union') continue;
        const fingerprint = wireFingerprint(shape);
        crossing.add(fingerprint);
        if (shape.nominalId !== undefined && nominals.get(shape.nominalId)?.parameters === 0)
            add(types, fingerprint, sourceName(shape.nominalId, 'nominal'));
    }
    const thrown = new Set(
        errors.filter((row) => row.cases.length).map((row) => rowFingerprint(graph, row)),
    );

    const seen = new Set<string>();
    for (const alias of program.typeAliases ?? []) {
        if (seen.has(alias.identity)) continue;
        seen.add(alias.identity);
        const resolved = resolveDeclaredType(program, alias.type, policy);
        if (!resolved) continue;
        const shape = resolved.graph.nodes.get(resolved.id)!.shape;
        if (shape.tag !== 'record' && shape.tag !== 'union') continue;
        const name = sourceName(alias.identity, 'alias');
        const fingerprint = wireFingerprint(shape);
        if (crossing.has(fingerprint)) add(types, fingerprint, name);
        // An error row is structural: a nominal sum with the same cases is not its name.
        if (shape.tag === 'union' && shape.nominalId === undefined) {
            const row = rowFingerprint(resolved.graph, { cases: [...shape.cases] });
            if (thrown.has(row)) add(rows, row, name);
        }
    }

    for (const table of [types, rows])
        for (const names of table.values()) names.sort(canonicalOrder);
    return { types, errors: rows };
}
