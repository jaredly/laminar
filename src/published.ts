/**
 * A published library states every part of every export, with nothing inferred
 * (docs/plans/effects-tracking-plan.md, "Published libraries"). Otherwise a change to a body
 * could silently change what the library promises. There is no publish step, so this is an
 * option of the checker. A `:=` type already has to say everything, so what is left are the
 * signatures of values, and exported aliases.
 */
import type { Decl, FlatTopItem, Type } from './frontend/ast.ts';
import { attachSignatures } from './frontend/dependencies.ts';
import type { TypeDefinitions } from './frontend/infer.ts';
import { decodeDeclarationIdentity } from './frontend/identity.ts';
import {
    OWN_LENS,
    mapFlow,
    mapType,
    printType,
    type FlowTy,
    type Scheme,
    type Ty,
} from './frontend/types.ts';
import { READ_LENS_NAME, WRITE_LENS_NAME } from './core/semantic.ts';
import type { Diagnostic } from './diagnostics.ts';

/** Where a written type is, which says whether a lens there has effects to state. */
type Position = 'parameter' | 'result' | 'other';

/** What a written type leaves to inference, each said once. */
function omissions(written: Type, types: TypeDefinitions, dual: boolean): string[] {
    const found = new Set<string>();
    /** An owned lens is written `own ~A` in dual mode, `mut ~A` in the pure language. */
    const owned = (t: Type & { type: 'lens' }) => t.access === (dual ? 'own' : 'mut');
    const walk = (t: Type, position: Position, via: string, seen: ReadonlySet<string>): void => {
        const missing = (what: string) => found.add(`${what}${via}`);
        const each = (items: readonly Type[]) =>
            items.forEach((item) => walk(item, 'other', via, seen));
        const named = (name: string) => {
            const definition = types.get(name);
            if (definition?.kind !== 'alias' || seen.has(name)) return;
            walk(
                definition.body,
                position,
                // An identity, which reporting shows as the name this file has for it.
                ` in the alias \`${name}\``,
                new Set([...seen, name]),
            );
        };
        const row = (rest: { text: string } | undefined) => {
            if (rest?.text === '_') missing('`..._` is inferred');
        };
        switch (t.type) {
            case 'id':
                return named(t.text);
            case 'constr':
                each(t.args ?? []);
                return named(t.name.text);
            case 'mut':
                return walk(t.value, position, via, seen);
            case 'tuple':
                return each(t.items);
            case 'record':
                row(t.rest);
                return each(t.fields.map((f) => f.type));
            case 'union':
                row(t.rest);
                return each(t.cases.flatMap((c) => c.args));
            case 'lens':
                // A borrowed parameter is never ended by who has it, so has no effects.
                if (!t.effects && (position === 'result' || (position === 'parameter' && owned(t))))
                    missing(
                        `${position === 'result' ? 'a lens result' : dual ? 'an `own ~` parameter' : 'a `mut ~` parameter'} has no \`!\` suffix`,
                    );
                return each([t.left, ...(t.right ? [t.right] : [])]);
            case 'fn':
                if (!t.needs)
                    missing('`=>` leaves needs, errors and effects to be inferred, in an arrow');
                else if (!t.needs.some((item) => 'effects' in item))
                    missing('an arrow has no `!` term, so its effects are inferred,');
                for (const item of t.needs ?? []) {
                    if ('effects' in item) continue;
                    if ('rest' in item) row(item.rest);
                    else walk('name' in item ? item.type : item.include, 'other', via, seen);
                }
                t.args.forEach((a) => walk(a, 'parameter', via, seen));
                return walk(t.body, 'result', via, seen);
        }
    };
    walk(written, 'other', '', new Set());
    return [...found].map((text) => text.replace(/,$/, ''));
}

/**
 * `type` with each lens result owned as writing it requires: a function that borrows no lens
 * returns an owned one. A callee that is only known by its calls may not have said so.
 */
function writable(type: Ty): Ty {
    return mapType(type, (t) => {
        if (t.tag !== 'fn') return undefined;
        const position = (p: FlowTy) => mapFlow(p, writable);
        const args = t.args.map(position);
        let result = position(t.result);
        const borrows = args.some((a) => a.tag === 'flow' && isBorrowed(a.lensMode));
        if (result.tag === 'flow' && !borrows) result = { ...result, lensMode: OWN_LENS };
        return {
            ...t,
            args,
            result,
            ...(t.needs ? { needs: writable(t.needs) } : {}),
            ...(t.throws ? { throws: writable(t.throws) } : {}),
        };
    });
}
/** A lens that stays with the caller: writable or read-only, not owned. */
const isBorrowed = (mode: Ty): boolean =>
    mode.tag === 'con' && (mode.name === WRITE_LENS_NAME || mode.name === READ_LENS_NAME);

/** The signature that states what was inferred, as it is written before the definition. */
function inferred(name: string, scheme: Scheme, constant: boolean, marks: boolean): string[] {
    // A constant's signature is the type of its value.
    const body =
        constant && scheme.body.tag === 'fn' && scheme.body.result.tag === 'plain'
            ? scheme.body.result.value
            : scheme.body;
    // `where` clauses cannot be written yet: a body's requirements are always inferred.
    const [type, where] = printType(writable(body), scheme, marks).split(' where ');
    return [
        `write the signature \`${name} :: ${type}\``,
        ...(where
            ? [
                  `\`where ${where}\` is left out of it: that cannot be written, and is still inferred`,
              ]
            : []),
    ];
}

/** An `inferred-export` for each export of a module that is not fully specified. */
export function inferredExports(options: {
    sourceId: string;
    /** The module's items with each `impl` expanded and names resolved. */
    items: readonly FlatTopItem[];
    exports: ReadonlyMap<
        string,
        { identity: string; kind: 'type' | 'value'; constant: boolean; loc: number }
    >;
    /** The name a diagnostic gives the export at `path`. */
    publicName: (path: string) => string;
    values: ReadonlyMap<string, { scheme: Scheme }>;
    types: TypeDefinitions;
    marks: boolean;
    /** The identities of the types that this file has a name for. */
    named: ReadonlySet<string>;
}): Diagnostic[] {
    const signatures = new Map<string, Decl>();
    for (const { item, pending } of attachSignatures(options.items).items)
        if (item.type === 'fn' && item.name && pending?.name.text === item.name)
            signatures.set(item.name, pending);
    const found: Diagnostic[] = [];
    for (const [path, exported] of options.exports) {
        const report = (what: string, loc: number, help: string[]) =>
            found.push({
                stage: 'type',
                code: 'inferred-export',
                message: `Published \`${options.publicName(path)}\` is not fully specified: ${what}`,
                primary: { sourceId: options.sourceId, span: { start: loc, end: loc + 1 } },
                related: [],
                help,
            });
        if (exported.kind === 'type') {
            const definition = options.types.get(exported.identity);
            if (definition?.kind !== 'alias') continue;
            const missing = omissions(definition.body, options.types, options.marks);
            if (missing.length)
                report(missing.join('; '), exported.loc, [
                    'give every arrow `={...}>` with a `!` term, as in `() ={![]}> ()`',
                ]);
            continue;
        }
        const value = options.values.get(exported.identity);
        if (!value) continue;
        const signature = signatures.get(exported.identity);
        // A constant's signature has been made that of the function standing for it, whose
        // own arrow is not something anyone wrote.
        const written =
            exported.constant && signature?.ann.type === 'fn' ? signature.ann.body : signature?.ann;
        const missing = written
            ? omissions(written, options.types, options.marks)
            : ['it has no signature'];
        if (!missing.length) continue;
        const unnamed = new Set<string>();
        mapType(value.scheme.body, (t) => {
            if (t.tag !== 'con' || options.named.has(t.name)) return undefined;
            const declaration = decodeDeclarationIdentity(t.name);
            if (declaration && declaration.sourceId !== options.sourceId) unnamed.add(t.name);
            return undefined;
        });
        report(missing.join('; '), signature?.name.loc ?? exported.loc, [
            ...inferred(path.split('.').at(-1)!, value.scheme, exported.constant, options.marks),
            ...[...unnamed].map(
                (name) =>
                    `\`${name}\` has no name in this file: import the module that declares it, and write the name the import gives`,
            ),
        ]);
    }
    return found.sort((a, b) => a.primary!.span.start - b.primary!.span.start);
}
