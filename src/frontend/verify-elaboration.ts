import type { Elaboration } from './elaborated.ts';
import type { PlaceState, SemanticFlow, SemanticType, Step } from '../core/semantic.ts';
import { BackendDiagnostic } from '../core/errors.ts';
import { structuralEqual } from '../structural-equal.ts';

/** Validate retained metadata without depending on solver objects or JavaScript identity. */
export function verifyElaboration(e: Elaboration): void {
    const fail = (message: string, node?: string): never => {
        throw new BackendDiagnostic('invalid-elaboration', message, node);
    };
    const unique = (ids: string[], label: string) => {
        if (new Set(ids).size !== ids.length) fail(`Duplicate ${label} identity`);
        return new Set(ids);
    };
    if (e.schemaVersion !== 1) fail('Unsupported elaboration version');
    const nodes = unique(
        e.nodes.map((n) => n.id),
        'node',
    );
    const bindings = unique(
        e.bindings.map((b) => b.id),
        'binding',
    );
    const loans = unique(
        e.borrows.map((b) => b.id),
        'borrow',
    );
    const shared = unique(e.shared ?? [], 'shared place');
    if ([...shared].some((p) => !p.startsWith(`${e.id}/p`))) fail('Unscoped shared place');
    if (e.borrows.some((b) => !b.owners && shared.has(b.place)))
        fail('A lens of a shared value borrows it');
    const node = (id: string) => {
        if (!nodes.has(id)) fail(`Unknown source node ${id}`, id);
    };
    const binding = (id: string) => {
        if (!bindings.has(id)) fail(`Unknown binding ${id}`);
    };
    const type = (t: SemanticType): void => {
        switch (t.tag) {
            case 'variable':
                if (!t.id.startsWith(`${e.id}/`) || t.rigid)
                    fail('Unscoped or escaped rigid type variable');
                return;
            case 'con':
                t.args.forEach(type);
                return;
            case 'tuple':
                t.items.forEach(type);
                return;
            case 'record':
                t.fields.forEach((f) => type(f.type));
                if (t.rest) type(t.rest);
                if (t.fields.some((f, i) => i && t.fields[i - 1].name >= f.name))
                    fail('Record fields must be unique and sorted');
                return;
            case 'union':
                type(t.row);
                return;
            case 'fn':
                t.args.forEach(flow);
                flow(t.result);
                if (t.needs) type(t.needs);
                if (t.throws) type(t.throws);
                return;
            case 'needs':
                t.entries.forEach((e) => type(e.type));
                if (t.rest) type(t.rest);
                return;
            default:
                fail('Unknown semantic type');
        }
    };
    const flow = (f: SemanticFlow): void => {
        if (f.tag === 'plain') type(f.value);
        else if (f.tag === 'flow') {
            type(f.read);
            type(f.write);
            if (f.lensMode !== undefined && f.lensMode !== 'read' && f.lensMode !== 'own')
                fail('Unknown lens mode');
            // A read-only lens is canonical: it writes what it reads and is never replaced whole.
            if (f.lensMode === 'read') {
                if (f.replaceable !== false) fail('A read-only lens is replaceable');
                if (!structuralEqual(f.write, f.read))
                    fail('A read-only lens writes a type other than its read type');
            }
        } else fail('Unknown semantic mode');
    };
    const path = (p: Step[]) => {
        if (p.some((i) => (typeof i === 'string' ? !i : !Number.isSafeInteger(i) || i < 0)))
            fail('Invalid place projection');
    };
    const state = (s: PlaceState) => {
        // A wildcard lens parameter can own a place without declaring a binding.
        if (!s.place.startsWith(`${e.id}/p`)) fail('Unscoped place identity');
        type(s.type);
        s.empty.forEach(path);
        if (new Set(s.borrows).size !== s.borrows.length) fail('Duplicate active borrow');
        if (s.borrows.some((id) => !loans.has(id))) fail('Unknown active borrow');
    };
    const span = ([start, end]: [number, number]) => {
        if (
            !Number.isSafeInteger(start) ||
            !Number.isSafeInteger(end) ||
            start < 0 ||
            end < start ||
            end > e.transitions.length
        )
            fail('Invalid transition region');
    };
    node(e.root);
    if ((e.source as typeof e.source & { nodeId?: string }).nodeId !== e.root)
        fail('Source snapshot root does not match metadata');
    e.nodes.forEach((n) => {
        if (n.type) flow(n.type);
    });
    e.bindings.forEach((b) => {
        if (b.declaration) node(b.declaration);
        if (!b.place.startsWith(`${e.id}/p`)) fail('Unscoped binding place');
        if (b.borrow && !loans.has(b.borrow)) fail('Binding refers to an unknown borrow');
        // Lens parameters receive their protection from the caller's flow contract.
        const parameter = e.functions.some((f) => f.parameters.some((ps) => ps.includes(b.id)));
        // An alias of a shared value borrows nothing, since nothing writes it.
        if (b.kind === 'alias' && !b.borrow && !parameter && !shared.has(b.place))
            fail('Alias has no owner protection');
        if (b.borrow) {
            const loan = e.borrows.find((loan) => loan.id === b.borrow)!;
            if (
                loan.place !== b.place ||
                loan.path.length > b.path.length ||
                loan.path.some((part, i) => part !== b.path[i])
            )
                fail('Alias is outside its borrowed focus');
        }
        path(b.path);
        type(b.initialType);
        if (b.kind === 'global' && b.access !== 'shared') fail('A definition is not shared');
        if (b.kind === 'alias' && (b.access === 'shared' || b.access === 'mut'))
            fail('An alias is not a lens');
        b.alternatives?.forEach((id) => {
            node(id);
            const found = e.nodes.find((n) => n.id === id)!;
            if (found.kind !== 'id' || found.type?.tag !== 'plain')
                fail('A pattern binds a name with something else', id);
            else if (!structuralEqual(found.type.value, b.initialType))
                fail('Patterns of an arm bind a name at different types', id);
        });
    });
    unique(
        e.bindings.flatMap((b) => b.alternatives ?? []),
        'later binder',
    );
    e.borrows.forEach((b) => {
        node(b.node);
        path(b.path);
        if (b.owners) {
            if (b.path.length || b.parent) fail('Computed focus has a parent or projection');
            b.owners.forEach((owner) => {
                if (!owner.place.startsWith(`${e.id}/p`)) fail('Unscoped computed owner');
                path(owner.path);
                if (owner.permit && !loans.has(owner.permit)) fail('Unknown computed owner permit');
            });
        }
        const seen = new Set([b.id]);
        let parent = b.parent;
        while (parent) {
            if (!loans.has(parent) || seen.has(parent)) fail('Invalid or cyclic borrow parent');
            seen.add(parent);
            const p = e.borrows.find((b) => b.id === parent)!;
            if (p.place !== b.place || p.path.some((v, i) => b.path[i] !== v))
                fail('Borrow is outside its parent focus');
            parent = p.parent;
        }
    });
    const snapshotNodes = new Map<string, Record<string, any>>();
    const snapshot = (v: unknown): void => {
        if (!v || typeof v !== 'object') return;
        if ('nodeId' in v && typeof v.nodeId === 'string') {
            if (snapshotNodes.has(v.nodeId)) return;
            snapshotNodes.set(v.nodeId, v as Record<string, any>);
        }
        Object.values(v).forEach(snapshot);
    };
    snapshot(e.source);
    // Each arm that borrows what it matches lends a view of it, and says what it leaves.
    for (const [id, source] of snapshotNodes) {
        if (source.type !== 'case') continue;
        for (const arm of source.cases) {
            if (!arm.focus) continue;
            const written = arm.focus.written.nodeId;
            if (e.borrows.filter((b) => b.node === written && b.owners?.length === 1).length !== 1)
                fail('Missing focus loan', id);
            if (e.nodes.find((n) => n.id === written)?.type?.tag !== 'plain')
                fail('Missing focus written type', id);
            for (const { nodeId } of arm.focus.written.alternatives ?? [])
                if (e.nodes.find((n) => n.id === nodeId)?.type?.tag !== 'plain')
                    fail('Missing focus written type of a pattern', id);
        }
    }
    // The patterns of an arm bind the same names, declared in the first and bound again by each
    // of the others, in order.
    const binders = (pat: unknown): string[] => {
        if (!pat || typeof pat !== 'object') return [];
        const p = pat as { type?: string; nodeId?: string; args?: unknown[] };
        if (p.type === 'id') return [p.nodeId!];
        const { args, items, fields, rest, inner } = pat as Record<string, any>;
        return [
            ...(args ?? []),
            ...(items ?? []),
            ...(fields ?? []).map((f: { pat: unknown }) => f.pat),
            rest,
            inner,
        ].flatMap(binders);
    };
    for (const [id, source] of snapshotNodes) {
        if (source.type !== 'case' && source.type !== 'try') continue;
        for (const { pat } of source.cases) {
            if (pat.type !== 'or') continue;
            const [first, ...others] = pat.alternatives.map(binders) as string[][];
            const declared = first!.map((d) => e.bindings.find((b) => b.declaration === d));
            // Nothing is declared where recovery put a trap in place of the match.
            if (!e.branches.some((b) => b.node === id)) continue;
            others.forEach((bound, i) => {
                if (
                    bound.length !== declared.length ||
                    !declared.every((b) => bound.includes(b?.alternatives?.[i] ?? ''))
                )
                    fail('The patterns of an arm bind different names', id);
            });
        }
    }
    const temporaryLenses = e.temporaryLenses ?? [];
    unique(
        temporaryLenses.map((m) => m.node),
        'temporary lens',
    );
    for (const n of e.nodes)
        if (n.kind === 'aslens' && n.type && !temporaryLenses.some((m) => m.node === n.id))
            fail('Missing temporary lens metadata', n.id);
    temporaryLenses.forEach((m) => {
        node(m.node);
        node(m.initial);
        node(m.cleanup);
        if (
            e.nodes.find((n) => n.id === m.node)!.kind !== 'aslens' ||
            e.nodes.find((n) => n.id === m.initial)!.type?.tag !== 'plain'
        )
            fail('Invalid temporary lens source', m.node);
        for (const phase of [m.staged, m.cleaned]) {
            if (!Array.isArray(phase)) fail('Missing temporary lens phase', m.node);
            phase.forEach(state);
        }
        const backing =
            e.bindings.find((b) => b.id === m.temporary) ??
            fail('Missing temporary lens backing retention', m.node);
        if (
            backing.kind !== 'local' ||
            backing.declaration !== m.node ||
            !m.dependencies.includes(backing.id)
        )
            fail('Missing temporary lens backing retention', m.node);
        if (
            !m.staged.some((s) => s.place === backing.place && !s.empty.length) ||
            !m.cleaned.some((s) => s.place === backing.place && s.empty.some((p) => !p.length))
        )
            fail('Invalid temporary lens lifetime phases', m.node);
        unique(m.dependencies, 'cleanup dependency');
        m.dependencies.forEach(binding);
    });
    e.uses.forEach((u) => {
        node(u.node);
        binding(u.binding);
    });
    e.methodCalls?.forEach((m) => {
        node(m.node);
        node(m.callee);
        if (e.nodes.find((n) => n.id === m.callee)!.kind !== 'id')
            fail('Method call target is not a member name', m.callee);
    });
    const loops = unique(
        (e.loops ?? []).map((l) => l.node),
        'loop',
    );
    for (const n of e.nodes)
        if (n.kind === 'for' && n.type && !loops.has(n.id)) fail('Missing loop metadata', n.id);
    e.loops?.forEach((l) => {
        node(l.node);
        if (e.nodes.find((n) => n.id === l.node)!.kind !== 'for')
            fail('Loop metadata is not of a loop', l.node);
        if (!l.builtIn === !l.evidence) fail('A loop has no one walker', l.node);
        type(l.element);
        if (l.evidence) type(l.evidence.type);
        for (const p of [...l.env, ...l.view, ...l.captured, ...l.local]) {
            if (p.permit && !loans.has(p.permit)) fail('Unknown loop place permit', l.node);
            if (!p.place.startsWith(`${e.id}/p`)) fail('Unscoped loop place', l.node);
            path(p.path);
            type(p.type);
        }
    });
    e.supplies?.forEach(node);
    e.moves?.forEach(node);
    e.copies?.forEach(node);
    e.instantiations.forEach((i) => {
        node(i.node);
        type(i.type);
        unique(
            i.arguments.map((a) => a.parameter),
            'instantiation parameter',
        );
        i.arguments.forEach((a) => {
            const owner =
                i.constraint === undefined ? `${i.definition}/q` : `${e.id}/c${i.constraint}.`;
            if (!a.parameter.startsWith(owner))
                fail('Instantiation names a parameter from another definition', i.node);
            type(a.type);
        });
    });
    e.captures.forEach((c) => {
        node(c.node);
        binding(c.from);
        binding(c.to);
        type(c.type);
        if (e.bindings.find((b) => b.id === c.to)!.kind !== 'capture')
            fail('Capture destination is not an owned capture', c.node);
    });
    e.lensMoves.forEach((m) => {
        node(m.node);
        binding(m.binding);
    });
    e.transitions.forEach((t) => {
        if (t.kind === 'move' && shared.has(t.before.place))
            fail('A shared value is moved out of', t.node);
        node(t.node);
        path(t.path);
        state(t.before);
        state(t.after);
        if (t.before.place !== t.after.place)
            fail('A transition changes logical place identity', t.node);
    });
    e.scopes.forEach((s) => {
        node(s.node);
        s.bindings.forEach(binding);
        s.exit.forEach(state);
    });
    e.functions.forEach((f) => {
        node(f.node);
        node(f.body);
        span(f.transitions);
        if (f.parameters.length !== f.parameterPlaces.length)
            fail('Missing parameter/place correspondence', f.node);
        if (f.parameterPlaces.flat().some((p) => !f.entry.some((s) => s.place === p)))
            fail('Parameter place is absent from function entry', f.node);
        f.parameters.flat().forEach(binding);
        f.entry.forEach(state);
        f.exit.forEach(state);
        if (f.type) type(f.type);
    });
    e.branches.forEach((b) => {
        node(b.node);
        const kind = e.nodes.find((n) => n.id === b.node)!;
        if (kind.type?.tag === 'flow' && (!b.restored || b.arms.some((a) => !a.restored)))
            fail('Lens branch is missing restoration states', b.node);
        b.held?.forEach((h) => {
            if (!h.place.startsWith(`${e.id}/p`)) fail('Unscoped held place', b.node);
        });
        b.input.forEach(state);
        b.output.forEach(state);
        b.restored?.forEach(state);
        b.arms.forEach((a) => {
            node(a.node);
            span(a.transitions);
            a.output.forEach(state);
            a.restored?.forEach(state);
        });
    });
    type(e.signature.type);
    type(e.signature.bodyType);
    unique(e.signature.quantified, 'quantified variable');
    if (e.signature.quantified.some((id) => !id.startsWith(`${e.id}/q`)))
        fail('Unscoped exported type parameter');
    e.signature.bodyVariables.forEach((v) => type(v.type));
}
