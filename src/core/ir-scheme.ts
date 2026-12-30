// Importing a checked scheme into the typed IR's vocabulary, and the `IRScheme` type itself.
// Both live in core so the runtime services and the lowering can share them without one
// importing the other.
import { BackendDiagnostic } from './errors.ts';
import {
    REPLACEABLE_NAME,
    eachParameter,
    effectSealer,
    FIXED_NAME,
    serializedLensMode,
    type Bound,
    type FlowTy,
    type RowConstraint,
    type Scheme,
    type SemanticFlow,
    type SemanticType,
    schemeEffects,
    semanticNeeds,
    semanticRecord,
    semanticUnion,
    needsProperty,
    releasedProperty,
    SHARED_NAME,
    throwsProperty,
    type Ty,
} from './semantic.ts';

export type IRScheme = {
    /** Coordinator-provided provisional task signature, replaced by the checked declaration. */
    serviceTemplate?: true;
    /** The methods a use supplies evidence for, in order. */
    constraints?: {
        receiver: SemanticType;
        member: string;
        type: SemanticType;
        /** The variables of `type` that each use picks: see `MethodRequirement`. */
        each?: string[];
    }[];
    definition: string;
    linearResult?: true;
    /** Requires the nominal registry even when no source representation is visible. */
    opaqueResult?: true;
    quantified: string[];
    bounds?: Bound[];
    rows?: RowConstraint[];
    callsOnce?: readonly number[];
    type: SemanticType;
};

export function importScheme(definition: string, scheme: Scheme): IRScheme {
    const vars = new Map(scheme.quantified.map((id, i) => [id, `${definition}/q${i}`]));
    const picked = new Map(
        scheme.constraints?.flatMap(({ each = [] }, i) =>
            each.map((id, k) => [id, eachParameter(definition, i, k)] as const),
        ),
    );
    const effects = effectSealer();
    const type = (t: Ty): SemanticType => {
        switch (t.tag) {
            case 'meta': {
                const id = vars.get(t.id);
                if (!id)
                    throw new BackendDiagnostic(
                        'open-import',
                        `Import ${definition} has unbound type variables`,
                    );
                return { tag: 'variable', id, rigid: false };
            }
            case 'rigid': {
                const id = picked.get(t.id);
                if (!id) throw new BackendDiagnostic('open-import', 'Rigid variable in import');
                return { tag: 'variable', id, rigid: false };
            }
            case 'con':
                return { ...t, args: t.args.map(type) };
            case 'tuple':
                return { ...t, items: t.items.map(type) };
            case 'record':
                return semanticRecord(
                    t.fields.map((f) => ({ name: f.name, type: type(f.type) })),
                    t.rest && type(t.rest),
                );
            case 'union':
                return semanticUnion(type(t.row));
            case 'fn': {
                const made: SemanticType & { tag: 'fn' } = {
                    tag: 'fn',
                    args: t.args.map((a) => position(a, false)),
                    result: position(t.result, true),
                    ...(t.capture ? { capture: t.capture } : {}),
                    ...needsProperty(t.needs && type(t.needs)),
                    ...throwsProperty(t.throws && type(t.throws)),
                    ...releasedProperty(t.released),
                };
                effects.mark(made, t.effects);
                return made;
            }
            case 'needs':
                return semanticNeeds(
                    t.entries.map((e) => ({ name: e.name, type: type(e.type) })),
                    t.rest && type(t.rest),
                );
        }
    };
    const flow = (f: FlowTy): SemanticFlow =>
        f.tag === 'plain'
            ? {
                  tag: 'plain',
                  value: type(f.value),
                  ...(isSharedMode(f) ? { mode: 'shared' as const } : {}),
              }
            : {
                  tag: 'flow',
                  read: type(f.read),
                  write: type(f.write),
                  ...(isFixedPermission(f) ? { replaceable: false as const } : {}),
                  ...(!isFixedPermission(f) && !isReplaceablePermission(f)
                      ? { replaceability: type(f.replaceable) }
                      : {}),
                  ...serializedLensMode(f.lensMode),
              };
    const position = (f: FlowTy, result: boolean): SemanticFlow => {
        const made = flow(f);
        // The variable of a borrowed parameter means nothing.
        if (f.tag === 'flow' && made.tag === 'flow' && (result || made.lensMode === 'own'))
            effects.mark(made, f.effects);
        return made;
    };
    const imported: IRScheme = {
        definition,
        ...(scheme.constraints && {
            constraints: scheme.constraints.map(({ each, ...c }) => ({
                ...c,
                receiver: type(c.receiver),
                type: type(c.type),
                ...(each ? { each: each.map((id) => picked.get(id)!) } : {}),
            })),
        }),
        ...(scheme.bounds && { bounds: structuredClone(scheme.bounds) }),
        ...(scheme.rows && { rows: structuredClone(scheme.rows) }),
        ...(scheme.callsOnce && { callsOnce: scheme.callsOnce }),
        quantified: [...vars.values()],
        type: type(scheme.body),
    };
    effects.seal(definition, schemeEffects(scheme.effects));
    return imported;
}

// The permissions below are read off a fresh `Solver`, whose substitution map is empty, so
// `prune` is the identity and each answer is exactly what the syntactic shape says: what
// `Solver.ownership`, `Solver.replaceability` and `Solver.lensMode` would return for a
// type no constraint has decided.
const isSharedMode = (f: FlowTy & { tag: 'plain' }): boolean =>
    f.mode.tag === 'con' && f.mode.name === SHARED_NAME;
const isFixedPermission = (f: FlowTy & { tag: 'flow' }): boolean =>
    f.replaceable.tag === 'con' && f.replaceable.name === FIXED_NAME;
const isReplaceablePermission = (f: FlowTy & { tag: 'flow' }): boolean =>
    f.replaceable.tag === 'con' && f.replaceable.name === REPLACEABLE_NAME;
