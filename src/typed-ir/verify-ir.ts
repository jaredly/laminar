import { closedShape } from '../display-shape.ts';
import { verifyRuntimeAuthority } from '../runtime-services.ts';
import { isResolvedEffect } from '../effects.ts';
import { cancelledIn } from './cancellation.ts';
import { CANCELLED, eachParameter, receiverType } from '../core/semantic.ts';
import { structuralEqual } from '../structural-equal.ts';
import { child, key, pathKey, structureKey } from '../keys.ts';
import type { SemanticEffects } from '../frontend/elaborated.ts';
import {
    borrowedArguments,
    borrowedParameters,
    placeComponent,
    scalarCopyType,
} from './place-semantics.ts';
import { stronglyConnected } from '../frontend/dependencies.ts';
import { coversPatterns, coveredConstructors } from '../pattern-coverage.ts';
import { semanticDomain, irPattern } from './pattern-coverage.ts';
import { isEncodedChar, isEncodedInt, isEncodedWord } from './typed-ir.ts';
import { isWordType, maxInt, maxWord, minInt } from '../scalars.ts';
import { nativeSemantics } from '../native-semantics.ts';
import {
    comparableUnions,
    requirements,
    linearUnions,
    isNumberPredicate,
    impliesPredicate,
    type Predicate,
} from '../frontend/constraints.ts';
import {
    semanticRecord,
    semanticUnion,
    semanticNeeds,
    type SemanticFlow,
    type SemanticType,
    type Step,
} from '../frontend/elaborated.ts';
import { BackendDiagnostic } from '../backend/target.ts';
import {
    typeKey,
    ownershipKey,
    ownershipFits,
    valueKey,
    irPlain,
    irCon,
    irUnit,
    mapSemantic,
    constructorsOfType,
    nominalCase,
    nestedBlocks,
    operands,
    eachElements,
    eachSource,
    subpatterns,
    armPatterns,
    patternBinders,
    unboundPattern,
    focusViewType,
    type FocusArm,
    type Instruction,
    type TypedProgram,
    type IRUnit,
    type IRBlock,
    type IRArmPattern,
    type IRPattern,
    type Instance,
    type SlotRef,
    type Cleanup,
    type IRScheme,
    type UnwindStep,
    wrapperStep,
    definedFunction,
    rewrapped,
} from './typed-ir.ts';
import { diverges } from '../ir-unwind.ts';
import { INDEX_DEFINITION, readOnlyLenses, type ReadOnlyLenses } from './read-only.ts';
import { erasedCases, listsError, withoutError } from '../lowering/erase-unions.ts';
import {
    avoidableError,
    ruledOutError,
    runtimeImportErrors,
    type NativeOperand,
} from '../runtime-imports.ts';
import { isHostService } from '../host-services.ts';
import { runtimeErrors } from '../runtime-errors.ts';
import type { VerifiedUnits } from './verified-units.ts';
import {
    nativeDefinition,
    isNative,
    withoutNativePrefix,
    constructorDefinition,
    isConstructor,
} from '../definition-names.ts';

const NATIVE_SLICE = nativeDefinition('slice');
const NATIVE_DUP = nativeDefinition('dup');

type Revision = { readonly path: Step[]; readonly count: number };
type Revisions = Map<string, Revision>;
type Slot = {
    type: SemanticType;
    empty: Step[][];
    version: Revisions;
    excluded?: ReadonlySet<string>;
    /**
     * A borrowed match bound this place, or it is a parameter that the caller keeps, so it is
     * not its scope's to dispose.
     */
    borrowed?: true;
    /**
     * A lens parameter that the function's lens result does not keep borrowed, once it is
     * returned: the caller has it again, so ending the result may not touch it.
     */
    released?: true;
};
/** What a `borrow-read` reads, which stays as it is while `bound`, what a match named of it, lives. */
type Borrow = { slot: SlotRef; bound: string[] };
type Cap =
    | { kind: 'place'; slot: SlotRef }
    | { kind: 'tuple'; items: Cap[] }
    /** A tag plus field lenses with no storage of its own; `fields` are the write field types. */
    | {
          kind: 'constructor';
          read: SemanticType;
          write: SemanticType;
          fields: SemanticType[];
          items: Cap[];
      }
    | {
          kind: 'call';
          read: SemanticType;
          write: SemanticType;
          effects: { cap: Cap; type: SemanticType }[];
          /** What ending this lens performs, beside what ending those it rests on does. */
          ends?: SemanticEffects;
          guards: { place: string; path: Step[]; version: number }[];
      }
    | { kind: 'scope'; inner: Cap; cleanup: Cleanup[]; retire: string[] }
    /**
     * What the loan on a `case-focus` view returns its fields to: ending it writes a `write`
     * into the owner's lens. `view` is the view's final type.
     */
    | { kind: 'focus'; owner: Cap; view: SemanticType; write: SemanticType }
    | {
          kind: 'aslens';
          backing: SlotRef;
          holds: SlotRef[];
          cleanup: IRBlock;
      }
    /**
     * An owned lens taken out of its holder. It borrows nothing, and ending it means leaving
     * `write` behind; `inner` is the producer's own capability when the holder was a scope.
     */
    | {
          kind: 'given';
          read: SemanticType;
          write: SemanticType;
          inner?: Cap;
          ends?: SemanticEffects;
      }
    | {
          kind: 'choice';
          read: SemanticType;
          refs: SlotRef[];
          places: string[];
          versions: Map<string, Revisions>;
          baseLoans: string[];
          guards: { place: string; path: Step[]; version: number }[];
          arms: { state: State; cap: Cap; restored: Cleanup[] }[];
      };
type Value = {
    type: SemanticFlow;
    cap?: Cap;
    excluded?: ReadonlySet<string>;
    /** A `borrow-read` made it, so it holds no reference of its own. */
    borrowed?: true;
};
type State = {
    slots: Map<string, Slot>;
    values: Map<string, Value>;
    loans: Map<string, { cap: Cap; type: SemanticFlow & { tag: 'flow' } }>;
    /**
     * Places holding an owned lens that is still theirs to end, with what it must hold and
     * what ending it performs.
     */
    held: Map<string, { write: SemanticType; effects?: SemanticEffects }>;
    /** By the value that was borrowed. */
    borrows: Map<string, Borrow>;
};

/**
 * Told, for a path through a place that names record fields, which positions those fields have
 * at that point of the program. A place can be reassigned a record of another shape.
 */
export type PositionObserver = (
    unit: string,
    place: string,
    path: Step[],
    positions: number[],
) => void;

/**
 * Independent typed-IR validation: does not inspect source ASTs, inference state, or evaluator values.
 * With `verified`, a unit that was already verified against the same surroundings is not again.
 */
export function verifyTypedProgram(
    program: TypedProgram,
    { observe, verified }: { observe?: PositionObserver; verified?: VerifiedUnits } = {},
): void {
    try {
        verifyRuntimeAuthority(program);
    } catch (error) {
        throw new BackendDiagnostic('invalid-ir', String(error));
    }
    const fail = (message: string, origin?: string): never => {
        throw new BackendDiagnostic('invalid-ir', message, origin);
    };
    const intLiteral = (v: unknown): boolean =>
        isEncodedInt(v) &&
        typeof v.int === 'string' &&
        /^(0|-?[1-9][0-9]*)$/.test(v.int) &&
        BigInt(v.int) >= minInt &&
        BigInt(v.int) <= maxInt;
    const floatLiteral = (v: unknown): boolean =>
        typeof v === 'number'
            ? Number.isFinite(v) && !Object.is(v, -0)
            : !!v &&
              typeof v === 'object' &&
              'number' in v &&
              ['NaN', 'Infinity', '-Infinity', '-0'].includes(String(v.number));
    const charLiteral = (v: unknown): boolean =>
        isEncodedChar(v) &&
        typeof v.char === 'string' &&
        [...v.char].length === 1 &&
        v.char.isWellFormed();
    const wordLiteral = (v: unknown): boolean =>
        isEncodedWord(v) &&
        isWordType(v.type) &&
        typeof v.word === 'string' &&
        /^(0|[1-9][0-9]*)$/.test(v.word) &&
        BigInt(v.word) <= maxWord(v.type);
    const numberLiteral = (v: unknown): boolean =>
        intLiteral(v) || floatLiteral(v) || wordLiteral(v);
    /** The type of a literal that is not a string. */
    const literalType = (v: unknown): string =>
        typeof v === 'boolean'
            ? 'Bool'
            : isEncodedWord(v)
              ? v.type
              : charLiteral(v)
                ? 'Char'
                : intLiteral(v)
                  ? 'Int'
                  : 'Float';
    /** Whether every error of the row `inner` is one of the row `outer`. */
    const throwsWithin = (
        inner: SemanticType | undefined,
        outer: SemanticType | undefined,
    ): boolean => {
        if (!inner) return true;
        if (!outer) return false;
        if (typeKey(inner) === typeKey(outer)) return true;
        const narrow = erasedCases(inner),
            wide = erasedCases(outer);
        if (narrow && wide)
            return [...narrow].every(([label, holds]) => {
                const there = wide.get(label);
                return (
                    !!there &&
                    there.length === holds.length &&
                    holds.every((t, i) => typeKey(t) === typeKey(there[i]!))
                );
            });
        // A row variable on its own lists no case and has itself as the rest.
        const [fields, rest] =
            inner.tag === 'variable'
                ? [[], inner]
                : inner.tag === 'record'
                  ? [inner.fields, inner.rest]
                  : [undefined, undefined];
        if (!fields || outer.tag !== 'record') return false;
        // Where `outer` has the reserved case, `inner` may only have it if it turns out to.
        const waits = cancelledIn(outer)?.tag === 'con';
        return (
            fields.every(
                (f) =>
                    (waits && f.name === CANCELLED) ||
                    outer.fields.some(
                        (g) => g.name === f.name && typeKey(g.type) === typeKey(f.type),
                    ),
            ) &&
            (!rest || (!!outer.rest && typeKey(rest) === typeKey(outer.rest)))
        );
    };
    /** Whether everything `inner` may perform is something `outer` lists. */
    const effectsWithin = (
        inner: SemanticEffects | undefined,
        outer: SemanticEffects | undefined,
    ): boolean => {
        if (!inner || inner.id === outer?.id) return true;
        // Limited to nothing, as `![]` says, and holding nothing.
        if (
            !inner.names.length &&
            !inner.includes.length &&
            inner.limits?.some((l) => !l.names.length && !l.vars.length)
        )
            return true;
        return (
            !!outer &&
            outer.includes.includes(inner.id) &&
            inner.names.every((n) => outer.names.includes(n))
        );
    };
    /**
     * Visit each pair of effect sets at one position of two function types of one shape.
     * `out` is false where a caller supplies the value. A type variable of `a` ends the walk.
     */
    const effectPairs = (
        a: SemanticType,
        b: SemanticType,
        visit: (a?: SemanticEffects, b?: SemanticEffects, out?: boolean) => void,
        out = true,
    ): void => {
        const each = (x: SemanticType, y: SemanticType | undefined, o = out) => {
            if (y) effectPairs(x, y, visit, o);
        };
        const position = (x: SemanticFlow, y: SemanticFlow, o: boolean) => {
            if (x.tag === 'plain') {
                if (y.tag === 'plain') each(x.value, y.value, o);
            } else if (y.tag === 'flow') {
                visit(x.effects, y.effects, o);
                each(x.read, y.read, o);
                each(x.write, y.write, !o);
            }
        };
        if (a.tag === 'fn' && b.tag === 'fn') {
            visit(a.effects, b.effects, out);
            a.args.forEach((x, n) => position(x, b.args[n]!, !out));
            position(a.result, b.result, out);
        } else if (a.tag === 'tuple' && b.tag === 'tuple')
            a.items.forEach((x, n) => each(x, b.items[n]));
        else if (a.tag === 'con' && b.tag === 'con') a.args.forEach((x, n) => each(x, b.args[n]));
        else if (a.tag === 'union' && b.tag === 'union') each(a.row, b.row);
        else if (a.tag === 'record' && b.tag === 'record')
            for (const f of a.fields) each(f.type, b.fields.find((g) => g.name === f.name)?.type);
    };
    /**
     * The effects counterpart of `throwsWithin`, over whole types of one definition: a value
     * of type `from` may go where `into` is expected only if it performs no more.
     */
    const effectsFit = (from: SemanticType, into: SemanticType, origin?: string): void => {
        if (!checksEffects) return;
        effectPairs(from, into, (a, b, out) => {
            if (!(out ? effectsWithin(a, b) : effectsWithin(b, a)))
                fail('A function performs effects where they are not expected', origin);
        });
    };
    /**
     * The same where the two name their sets differently: `use` must list what `general`, a
     * signature or the body behind one, says it performs, and keep within its limits.
     */
    const effectsCover = (general: SemanticType, use: SemanticType, origin?: string): void => {
        if (!checksEffects) return;
        const uses = new Map<string, (SemanticEffects | undefined)[]>();
        effectPairs(general, use, (a, b) => {
            if (!a) return;
            const found = uses.get(a.id);
            if (found) found.push(b);
            else uses.set(a.id, [b]);
        });
        effectPairs(general, use, (a, b, out) => {
            if (!a) return;
            if (out) {
                if (
                    !a.names.every((n) => b?.names.includes(n)) ||
                    !a.includes.every(
                        (id) => uses.get(id)?.some((u) => effectsWithin(u, b)) ?? true,
                    )
                )
                    fail('A type loses effects that its definition performs', origin);
            } else
                for (const limit of a.limits ?? []) {
                    const allowed = [
                        ...limit.names,
                        ...limit.vars.flatMap((id) =>
                            (uses.get(id) ?? []).flatMap((u) => u?.names ?? []),
                        ),
                    ];
                    if (!b?.names.every((n) => allowed.includes(n)) && b)
                        fail('An effect limit is exceeded', origin);
                }
        });
    };
    const validEffects = (e: SemanticEffects): void => {
        const sets = [e, ...(e.limits ?? []).map((l) => ({ names: l.names, includes: l.vars }))];
        if (
            typeof e.id !== 'string' ||
            sets.some(
                (s) =>
                    !s.names.every(isResolvedEffect) ||
                    !s.includes.every((id) => typeof id === 'string'),
            )
        )
            fail('Invalid effect set');
    };
    const valueType = (t: SemanticFlow): SemanticType =>
        t.tag === 'plain' ? t.value : fail('Expected an owned value type');
    const functionType = (t: SemanticType): SemanticType & { tag: 'fn' } =>
        t.tag === 'fn' ? t : fail('Expected a function type');
    /** Records are tuples of their name-sorted fields at the IR level. */
    const tupleItems = (t: SemanticType): SemanticType[] =>
        t.tag === 'tuple'
            ? t.items
            : t.tag === 'record'
              ? t.fields.map((f) => f.type)
              : fail('Expected a tuple type');
    /**
     * A row that no use constrains specializes to unit, which stands for the empty record.
     * Specialization is the only source of a unit where a record is expected.
     */
    const asRecord = (t: SemanticType): SemanticType =>
        t.tag === 'tuple' && !t.items.length ? { tag: 'record', fields: [] } : t;
    /** What a pattern sees, where a bare row is a record showing none of its fields. */
    const matchedRecord = (t: SemanticType): SemanticType =>
        t.tag === 'variable' ? { tag: 'record', fields: [], rest: t } : asRecord(t);
    /** A row of dependencies as its visible entries, the first of each name, and remainder. */
    const visible = (
        row: SemanticType | undefined,
    ): { entries: Map<string, SemanticType>; rest?: SemanticType } => {
        const entries = new Map<string, SemanticType>();
        if (!row || (row.tag === 'tuple' && !row.items.length)) return { entries };
        if (row.tag === 'variable') return { entries, rest: row };
        if (row.tag !== 'needs') return fail('Expected a row of dependencies');
        for (const e of row.entries) if (!entries.has(e.name)) entries.set(e.name, e.type);
        return { entries, rest: row.rest };
    };
    /** Code with `ambient` can call what needs `needed`: it holds each entry that can be read. */
    const supplies = (ambient: SemanticType, needed: SemanticType | undefined, at?: string) => {
        const has = visible(ambient),
            want = visible(needed);
        for (const [name, type] of want.entries) {
            const held = has.entries.get(name);
            if (!held || typeKey(held) !== typeKey(type))
                fail(`Dependency ${name} is not supplied`, at);
        }
        if (want.rest && (!has.rest || typeKey(has.rest) !== typeKey(want.rest)))
            fail('A row of dependencies is not supplied', at);
    };
    /** The type one step into `t`, and its position in the tuple that stores `t`. */
    const component = (
        t: SemanticType,
        step: Step,
    ): { type: SemanticType; at: number } | undefined => {
        return placeComponent(program.imports, t, step);
    };
    /** Whether `i` is the constructor `name`: a declared one, or one of an erased union. */
    const constructs = (i: Instance, name: string): boolean => {
        const result = i.type.tag === 'fn' && i.type.result.tag === 'plain' && i.type.result.value;
        return (
            !!result &&
            result.tag === 'con' &&
            i.definition === constructorDefinition(result.name, name)
        );
    };
    /** The cases of a nominal type over a union, as the row of a structural one. */
    const unwrapped = (type: SemanticType & { tag: 'con' }): SemanticType => {
        const tags = constructorsOfType(program.imports, type.name);
        if (!tags.length) return fail('`...rest` needs a union');
        return semanticRecord(
            tags.map((name) => ({
                name,
                type: { tag: 'tuple', items: nominalCase(program.imports, type, name)! },
            })),
        );
    };
    /** A `...rest` arm leaves out only cases that the arms before it always take. */
    const narrows = (p: IRPattern & { kind: 'others' }, earlier: IRPattern[]): void => {
        if (p.type.tag !== 'union' && p.type.tag !== 'con') return fail('`...rest` needs a union');
        const row = p.type.tag === 'con' ? unwrapped(p.type) : p.type.row;
        const fields = row.tag === 'record' ? row.fields : [];
        const covered = coveredConstructors(
            semanticDomain(p.type, program.imports, program.nominalTypes),
            earlier.map(irPattern),
        );
        for (const name of p.excluded)
            if (!fields.some((f) => f.name === name) || !covered.has(name))
                fail(`\`...rest\` leaves out ${name}, which earlier arms do not fully cover`);
        const narrowed = semanticUnion(
            semanticRecord(
                fields.filter((f) => !p.excluded.includes(f.name)),
                row.tag === 'record' ? row.rest : row,
            ),
        );
        if (typeKey(p.inner.type) !== typeKey(narrowed)) fail('`...rest` binds the wrong union');
    };
    /** The argument types of case `name` of the structural union `t`. */
    const unionCase = (t: SemanticType, name: string, arity: number): SemanticType[] => {
        if (t.tag !== 'union' || t.row.tag !== 'record')
            return fail(`Expected a union with a case ${name}`);
        const payload = t.row.fields.find((f) => f.name === name)?.type;
        if (!payload) return fail(`The union has no case ${name}`);
        if (payload.tag !== 'tuple' || payload.items.length !== arity)
            return fail(`Case ${name} arity mismatch`);
        return payload.items;
    };
    const validType = (t: SemanticType): void => {
        if (!t || typeof t !== 'object') fail('Missing semantic type');
        switch (t.tag) {
            case 'variable':
                if (typeof t.id !== 'string' || !t.id || t.rigid)
                    fail('Invalid or escaped rigid type variable');
                return;
            case 'con':
                if (typeof t.name !== 'string' || !t.name) fail('Invalid type constructor');
                t.args.forEach(validType);
                return;
            case 'tuple':
                t.items.forEach(validType);
                return;
            case 'record':
                t.fields.forEach((f) => validType(f.type));
                if (t.fields.some((f, i) => i && t.fields[i - 1].name >= f.name))
                    fail('Record fields must be unique and sorted');
                if (t.rest) {
                    if (t.rest.tag !== 'variable' || !t.fields.length)
                        fail('A record remainder must be a row variable');
                    validType(t.rest);
                }
                return;
            case 'union':
                if (t.row.tag !== 'variable') {
                    if (t.row.tag !== 'record') fail('A union needs a row of cases');
                    const cases = (t.row as SemanticType & { tag: 'record' }).fields;
                    if (cases.some((f) => f.type.tag !== 'tuple'))
                        fail('A union case holds the tuple of its arguments');
                }
                validType(t.row);
                return;
            case 'fn':
                if (t.effects) validEffects(t.effects);
                t.args.forEach(validFlow);
                validFlow(t.result);
                if (t.released !== undefined) {
                    if (!t.released.length || t.result.tag !== 'flow')
                        fail('Only a lens result releases arguments, and the set is not empty');
                    t.released.forEach((index, n) => {
                        const argument = t.args[index];
                        if (
                            !Number.isSafeInteger(index) ||
                            (n && t.released![n - 1]! >= index) ||
                            argument?.tag !== 'flow' ||
                            argument.lensMode === 'own'
                        )
                            fail('Released arguments must be sorted borrowed lens positions');
                    });
                }
                if (t.needs) validType(t.needs);
                if (t.throws) validType(t.throws);
                return;
            case 'needs':
                t.entries.forEach((e) => validType(e.type));
                if (t.entries.some((e, n) => n && t.entries[n - 1]!.name > e.name))
                    fail('Needs entries must be sorted');
                if (t.rest && (t.rest.tag !== 'variable' || !t.entries.length))
                    fail('A needs remainder must be a row variable');
                return;
            default:
                fail('Unknown semantic type');
        }
    };
    const validFlow = (t: SemanticFlow): void => {
        if (t.tag === 'plain') validType(t.value);
        else if (t.tag === 'flow') {
            if (t.effects) validEffects(t.effects);
            validType(t.read);
            validType(t.write);
            // Canonical, as in `verifyElaboration`: a read-only lens writes what it reads.
            if (t.lensMode === 'read') {
                if (t.replaceable !== false) fail('A read-only lens is replaceable');
                if (!structuralEqual(t.write, t.read))
                    fail('A read-only lens writes a type other than its read type');
            }
        } else fail('Invalid semantic mode');
    };
    if (program.phase !== 'checked' && program.phase !== 'specialized')
        fail('A program has no known phase');
    // `typeKey` ignores who owns what inside a function type, because the compiled code does
    // not depend on it. Safety does, so it is checked on what the checker produced. A
    // specialized program may share one instance between types that differ only in this.
    const checksOwnership = program.phase === 'checked';
    // Specialization works on a program whose effects are gone, and an instance of a
    // definition with a `where` clause has the effects of the clause: see `methodsResolved`.
    let checksEffects = checksOwnership && !program.effectsErased;
    /**
     * A value against the position it fills. A read-only lens position puts back what it read,
     * whether or not the whole of the lens that fills it could be replaced. So that lens writes
     * the type it reads, and any other position needs the same type in both directions.
     */
    const fillsPosition = (value: SemanticFlow, position: SemanticFlow): boolean =>
        value.tag === 'flow' && position.tag === 'flow' && position.lensMode === 'read'
            ? typeKey(value.read) === typeKey(position.read) &&
              typeKey(value.write) === typeKey(position.read)
            : valueKey(value) === valueKey(position);
    /**
     * A lens of an arm against the lens of the whole `match`. Where some arm is read-only the
     * whole is, and says that it cannot be replaced, whatever the other arms could do.
     */
    const joinsAs = (arm: SemanticFlow, whole: SemanticFlow): boolean =>
        arm.tag === 'flow' && whole.tag === 'flow' && whole.replaceable === false
            ? typeKey(arm.read) === typeKey(whole.read) &&
              typeKey(arm.write) === typeKey(whole.write)
            : fillsPosition(arm, whole);
    const eq = (a: SemanticType, b: SemanticType, origin?: string) => {
        validType(a);
        validType(b);
        if (typeKey(a) !== typeKey(b))
            fail(`Type mismatch: ${typeKey(a)} versus ${typeKey(b)}`, origin);
        if (checksOwnership && ownershipKey(a) !== ownershipKey(b))
            fail(
                `Function ownership mismatch: ${ownershipKey(a)} versus ${ownershipKey(b)}`,
                origin,
            );
    };
    const feq = (a: SemanticFlow, b: SemanticFlow, origin?: string) => {
        validFlow(a);
        validFlow(b);
        if (!fillsPosition(a, b)) fail('Value/lens type mismatch', origin);
        if (checksOwnership && a.tag === 'plain' && b.tag === 'plain') eq(a.value, b.value, origin);
    };
    /** A value of type `from` goes where `into` is expected: see `ownershipFits`. */
    const fits = (from: SemanticFlow, into: SemanticFlow, origin?: string) => {
        validFlow(from);
        validFlow(into);
        if (!fillsPosition(from, into))
            fail(`Value/lens type mismatch: ${valueKey(from)} versus ${valueKey(into)}`, origin);
        if (
            checksOwnership &&
            from.tag === 'plain' &&
            into.tag === 'plain' &&
            !ownershipFits(from.value, into.value)
        )
            fail(
                `A function is used with the wrong ownership: ${ownershipKey(from.value)} as ${ownershipKey(into.value)}`,
                origin,
            );
    };
    const prefix = (a: Step[], b: Step[]) => a.length <= b.length && a.every((v, i) => v === b[i]);
    const overlap = (a: Step[], b: Step[]) => prefix(a, b) || prefix(b, a);
    // Each exact write path has a counter. A focus observes writes to itself,
    // descendants, and ancestors, but not disjoint siblings of the same root.
    const revision = (versions: Revisions | undefined, path: Step[]): number =>
        versions
            ? [...versions.values()].reduce(
                  (n, entry) => n + (overlap(entry.path, path) ? entry.count : 0),
                  0,
              )
            : -1;
    const joinVersions = (versions: Revisions[]): Revisions => {
        const joined = new Map<string, Revision>();
        for (const version of versions)
            for (const [key, entry] of version) {
                const held = joined.get(key);
                if (!held) joined.set(key, entry);
                else if (entry.count > held.count)
                    joined.set(key, { path: held.path, count: entry.count });
            }
        return joined;
    };
    // Transfer writes since a branch join while retaining that arm's own history.
    const advance = (original: Revisions, current: Revisions, base: Revisions): Revisions => {
        const advanced = new Map<string, Revision>();
        for (const key of new Set([...original.keys(), ...current.keys(), ...base.keys()])) {
            const before = original.get(key),
                now = current.get(key),
                from = base.get(key);
            advanced.set(key, {
                path: (before ?? now ?? from)!.path,
                count: (before?.count ?? 0) + (now?.count ?? 0) - (from?.count ?? 0),
            });
        }
        return advanced;
    };
    /** The paths of a set, in canonical order, as keys for comparison. */
    const pathSet = (paths: Step[][]): string[] => [...new Set(paths.map(pathKey))].sort();
    if (program.schemaVersion !== 1) fail('Unknown IR version');
    const closedScheme = (scheme: IRUnit['signature'], definition: string): void => {
        validType(scheme.type);
        const allowed = new Set(scheme.quantified);
        if (
            allowed.size !== scheme.quantified.length ||
            scheme.quantified.some((p, i) => p !== `${definition}/q${i}`)
        )
            fail('Invalid quantified type parameters');
        for (const index of scheme.callsOnce ?? []) {
            const arg = scheme.type.tag === 'fn' && scheme.type.args[index];
            if (
                !Number.isInteger(index) ||
                !arg ||
                arg.tag !== 'plain' ||
                arg.mode === 'shared' ||
                arg.value.tag !== 'fn'
            )
                fail('Invalid exactly-once callback parameter');
        }
        for (const b of scheme.bounds ?? [])
            if (
                ![
                    'Display',
                    'Comparable',
                    'Hashable',
                    'Copyable',
                    'Droppable',
                    'Numeric',
                    'Ordered',
                    'Integer',
                    'Word',
                ].includes(b.predicate) ||
                !Number.isInteger(b.parameter) ||
                b.parameter < 0 ||
                b.parameter >= scheme.quantified.length
            )
                fail('Invalid scheme constraint');
        for (const r of scheme.rows ?? [])
            if (
                !Number.isInteger(r.parameter) ||
                r.parameter < 0 ||
                r.parameter >= scheme.quantified.length
            )
                fail('Invalid row constraint');
        const methodKeys = new Set<string>();
        for (const [index, c] of (scheme.constraints ?? []).entries()) {
            const key = `${typeKey(c.receiver)}.${c.member}`;
            if (!c.member || methodKeys.has(key)) fail('Invalid or duplicate method constraint');
            methodKeys.add(key);
            validType(c.receiver);
            validType(c.type);
            if (
                c.receiver.tag !== 'variable' ||
                !allowed.has(c.receiver.id) ||
                c.type.tag !== 'fn' ||
                !c.type.args[0]
            )
                return fail('Invalid method constraint');
            const receiver = c.type.args[0];
            eq(c.receiver, receiverType(receiver));
            if (receiver.tag === 'flow') {
                if (receiver.lensMode === 'own') fail('Invalid method constraint');
                eq(c.receiver, receiver.write);
            }
            const each = new Set(c.each);
            if (
                (c.each && !c.each.length) ||
                c.each?.some((id, k) => id !== eachParameter(definition, index, k))
            )
                fail('Invalid variables that uses of a method pick');
            mapSemantic(c.type, (id) => {
                if (!allowed.has(id) && !each.has(id))
                    fail('Unbound variable in method constraint');
                return undefined;
            });
        }
        mapSemantic(scheme.type, (id) => {
            if (!allowed.has(id)) fail('Unbound variable in exported signature');
            return undefined;
        });
    };
    const nominal = comparableUnions(program.imports, new Map(), program.nominalTypes);
    const linear = linearUnions(program.imports);
    const nominalNames = new Set<string>();
    for (const declared of program.nominalTypes ?? []) {
        if (nominalNames.has(declared.name)) fail('Duplicate nominal type metadata');
        nominalNames.add(declared.name);
        if (!Number.isInteger(declared.parameters) || declared.parameters < 0)
            fail('Invalid nominal type arity');
        const tags = constructorsOfType(program.imports, declared.name);
        if (!structuralEqual(tags, declared.cases))
            fail('Nominal constructor metadata disagrees with imports');
        if (declared.linear) linear.add(declared.name);
        if (
            declared.deriveEq &&
            (!declared.opaque || nominal.get(declared.name)?.equalityImpossible)
        )
            fail('Invalid derived equality metadata');
    }
    const definitions = new Map<string, IRScheme>();
    for (const imported of program.imports) {
        if (imported.opaqueResult) {
            const t = imported.type;
            if (
                !isConstructor(imported.definition) ||
                t.tag !== 'fn' ||
                t.result.tag !== 'plain' ||
                t.result.value.tag !== 'con'
            )
                fail('Invalid opaque constructor metadata');
            else {
                const name = t.result.value.name;
                if (!program.nominalTypes?.some((n) => n.name === name && n.opaque))
                    fail('Missing opaque nominal metadata');
            }
        }
        if (definitions.has(imported.definition)) fail('Duplicate import');
        closedScheme(imported, imported.definition);
        if (isNative(imported.definition)) {
            if (
                imported.definition === NATIVE_SLICE &&
                (imported.type.tag !== 'fn' ||
                    imported.type.result.tag !== 'flow' ||
                    imported.type.result.replaceable !== false)
            )
                fail('Native slice must return a fixed lens');
            const required = runtimeImportErrors(imported.definition);
            const row = imported.type.tag === 'fn' ? imported.type.throws : undefined;
            const cases =
                row?.tag === 'record'
                    ? new Map(
                          row.fields.map((f) => [
                              f.name,
                              f.type.tag === 'tuple' ? f.type.items : [],
                          ]),
                      )
                    : row
                      ? erasedCases(row)
                      : undefined;
            for (const label of required) {
                const payload =
                    cases?.get(label) ??
                    fail(`Native import ${imported.definition} omits checked error ${label}`);
                if (payload.length !== runtimeErrors[label].length)
                    fail(`Native import ${imported.definition} omits checked error ${label}`);
                if (
                    row?.tag === 'record' &&
                    payload.some(
                        (t, n) => typeKey(t) !== typeKey(runtimeErrors[label][n] as SemanticType),
                    )
                )
                    fail(
                        `Native import ${imported.definition} changes checked error ${label}'s payload`,
                    );
            }
        }
        // Effectful runtime services are reachable only through checked platform operations.
        if (
            isNative(imported.definition) &&
            isHostService(withoutNativePrefix(imported.definition))
        )
            fail(`Native import ${imported.definition} bypasses platform authority`);
        definitions.set(imported.definition, imported);
    }
    // Every signature is checked and registered before any body, which may name one that
    // comes after it. Each body is then held to its own signature.
    const units = new Set<string>();
    const defined = new Map<string, IRUnit>();
    for (const u of program.units) {
        if (units.has(u.id)) fail('Duplicate unit identity');
        units.add(u.id);
        closedScheme(u.signature, u.id);
        if (u.definition) {
            if (definitions.has(u.definition)) fail('Duplicate definition');
            definitions.set(u.definition, { definition: u.definition, ...u.signature });
            defined.set(u.definition, u);
        }
    }
    const recursive = recursionGroups(defined, verified);
    /** The body type a use in `u` of a definition of its own recursion group goes by. */
    const groupType = (u: IRUnit, definition: string): SemanticType | undefined =>
        u.definition && recursive.get(u.definition)?.has(definition)
            ? bodyType(defined.get(definition)!)
            : undefined;
    /** The other definitions that the unit being verified has used. */
    let uses = new Set<string>();
    if (!verified) program.units.forEach(verifyUnit);
    else {
        // What `verifyUnit` reads of the program, but for the definitions `instantiate` looks up.
        const context = structureKey([
            program.phase,
            program.effectsErased ?? false,
            program.imports,
            program.nominalTypes ?? null,
            program.runtimeAuthority ?? null,
        ]);
        const signatures = new Map<string, string>();
        const read = (u: IRUnit, definition: string): string => {
            let signature = signatures.get(definition);
            if (signature === undefined) {
                const scheme = definitions.get(definition);
                signature = scheme === undefined ? '' : structureKey(scheme);
                signatures.set(definition, signature);
            }
            const type = groupType(u, definition);
            return key(
                'definition-read',
                signature === '' ? null : child(signature),
                type ? child(structureKey(type)) : null,
            );
        };
        for (const u of program.units) {
            if (verified.holds(u, context, (definition) => read(u, definition))) continue;
            uses = new Set();
            verifyUnit(u);
            verified.remember(u, context, new Map([...uses].map((name) => [name, read(u, name)])));
        }
    }
    function verifyUnit(u: IRUnit): void {
        checksEffects = checksOwnership && !program.effectsErased && !u.methodsResolved;
        const origins = new Set(u.origins.map((n) => n.id));
        const emitted = new Set<string>();
        const replayed = new Set<IRBlock>();
        const fs = new Map(u.functions.map((f) => [f.id, f]));
        if (fs.size !== u.functions.length) fail('Duplicate function identity');
        const loans = new Map(u.loans.map((l) => [l.id, l]));
        if (loans.size !== u.loans.length) fail('Duplicate loan identity');
        /** Places of shared values, which nothing writes: see `IRUnit.shared`. */
        const shared = new Set(u.shared);
        if (shared.size !== (u.shared?.length ?? 0)) fail('Duplicate shared place');
        for (const loan of u.loans)
            if (!loan.owners && shared.has(loan.place)) fail('A shared value is borrowed');
        /** The lenses of the body being verified that are only read. */
        let reading: ReadOnlyLenses = { places: shared, lenses: new Set() };
        /** The values of `INDEX_DEFINITION`, and the loans of read-only lenses. */
        const indexCallees = new Set<string>(),
            /** What each `global` that names a definition here gives its function: `handed`. */
            handing = new Map<string, readonly number[]>(),
            readLoans = new Set<string>();
        /** The focus of `loan` may be a shared place only if its lens is of nothing else. */
        const checkSharedFocus = (place: string, lens: string, refs: SlotRef[]): void => {
            if (!shared.has(place)) return;
            if (!refs.length || refs.some((r) => !shared.has(r.place)) || !reading.lenses.has(lens))
                fail('A shared focus stands on storage that is not shared');
        };
        const source = (id: string) => {
            if (!origins.has(id)) fail('Missing source origin', id);
        };
        const backingPlaces = new Set<string>();
        const backingTransfers = new Set<Instruction>();
        const indexBlock = (b: IRBlock): void => {
            for (const i of b.instructions) {
                if (i.op === 'aslens') {
                    if (backingPlaces.has(i.backing)) fail('Duplicate temporary backing');
                    backingPlaces.add(i.backing);
                    const transfer = i.cleanup?.instructions[0];
                    if (
                        transfer?.op !== 'move' ||
                        transfer.slot.place !== i.backing ||
                        transfer.slot.path.length ||
                        transfer.slot.permit
                    )
                        fail('Cleanup must move the entire temporary backing first');
                    backingTransfers.add(transfer!);
                }
                nestedBlocks(i).forEach(indexBlock);
            }
        };
        const lexicalPlace = (place: string) => {
            if (backingPlaces.has(place)) fail('Temporary backing cannot be accessed directly');
        };
        for (const loan of u.loans) lexicalPlace(loan.place);
        indexBlock(u.entry);
        u.functions.forEach((f) => indexBlock(f.body));
        const fresh = (): State => ({
            slots: new Map(),
            values: new Map(),
            loans: new Map(),
            held: new Map(),
            borrows: new Map(),
        });
        const clone = (s: State): State => ({
            slots: new Map(
                [...s.slots].map(([id, v]) => [
                    id,
                    { ...v, empty: v.empty.map((p) => [...p]), version: new Map(v.version) },
                ]),
            ),
            values: new Map(s.values),
            loans: new Map(s.loans),
            held: new Map(s.held),
            borrows: new Map(s.borrows),
        });
        // Facts describe owned whole values only. Never infer them from mutable lens reads.
        const coverageDomain = (type: SemanticType, excluded?: ReadonlySet<string>) => {
            const domain = semanticDomain(type, program.imports, program.nominalTypes);
            const constructors = domain.constructors;
            return excluded?.size && constructors
                ? {
                      ...domain,
                      key: `${domain.key}/except:${[...excluded].sort().join(',')}`,
                      constructors: () => constructors().filter((c) => !excluded.has(c.tag)),
                  }
                : domain;
        };
        // Joins conservatively forget facts; no branch-specific evidence may leak out.
        const forgetFacts = (s: State): void => {
            for (const slot of s.slots.values()) delete slot.excluded;
            for (const [id, value] of s.values) s.values.set(id, { ...value, excluded: undefined });
        };
        const take = (s: State, id: string, mayBorrow = false): Value => {
            const v =
                s.values.get(id) ?? fail(`Undefined, out-of-scope, or consumed temporary ${id}`);
            if (v.borrowed && !mayBorrow) fail('A borrowed value is used where it may be kept');
            s.values.delete(id);
            return v;
        };
        /** Places that stand for what a lens is of, which are not bindings of a value. */
        const focusPlaces = new Set([
            ...u.loans.flatMap((l) => (l.owners ? [l.place] : [])),
            ...u.functions.flatMap((f) => [
                ...f.parameters.flatMap((p) => (p.lensPlace ? [p.lensPlace] : [])),
                ...f.captures.flatMap((c) => (c.lens ? [c.place] : [])),
            ]),
        ]);
        /** The borrows that a throw ends, while its unwinding is followed. */
        let leaving: ReadonlySet<string> = new Set();
        /** Forget borrow `id`, and with it what was bound by it or borrowed from that. */
        const endBorrow = (s: State, id: string): void => {
            const bound = s.borrows.get(id)?.bound ?? [];
            s.borrows.delete(id);
            s.values.delete(id);
            for (const [inner, borrow] of [...s.borrows])
                if (bound.includes(borrow.slot.place)) endBorrow(s, inner);
            bound.forEach((place) => s.slots.delete(place));
        };
        /** Check that slot `r` is not borrowed, now that it is moved, written or dropped. */
        const unborrowed = (s: State, r: SlotRef): void => {
            if (s.slots.get(r.place)?.borrowed)
                fail('A borrowed binding is moved, written or dropped');
            for (const [id, { slot }] of [...s.borrows]) {
                if (slot.place !== r.place || !overlap(slot.path, r.path)) continue;
                if (!leaving.has(id)) fail('A place is moved, written or dropped while borrowed');
                endBorrow(s, id);
            }
        };
        const plain = (v: Value): SemanticType => valueType(v.type);
        const cap = (v: Value): Cap =>
            v.type.tag === 'flow' && v.cap ? v.cap : fail('Expected a lens capability');
        const access = (s: State, r: SlotRef): Slot => {
            if (r.path.some((p) => typeof p !== 'string' && (!Number.isSafeInteger(p) || p < 0)))
                fail('Invalid slot path');
            const slot = s.slots.get(r.place) ?? fail(`Unknown or retired place ${r.place}`);
            if (slot.released)
                fail(`A lens result depends on a parameter that it releases: ${r.place}`);
            const permits = new Set<string>();
            let id = r.permit;
            while (id) {
                if (permits.has(id)) fail('Cyclic loan permission');
                const loan = loans.get(id) ?? fail('Unknown loan permission');
                if (!s.loans.has(id)) fail('Loan permission is out of scope');
                if (loan.place !== r.place || !prefix(loan.path, r.path))
                    fail('Loan permission does not cover the requested place');
                permits.add(id);
                id = loan.parent;
            }
            for (const [id] of shared.has(r.place) ? [] : s.loans) {
                const loan = loans.get(id)!;
                if (
                    [{ place: loan.place, path: loan.path }, ...(loan.owners ?? [])].some(
                        (owner) => owner.place === r.place && overlap(owner.path, r.path),
                    ) &&
                    !permits.has(id)
                )
                    fail('Use while exclusively borrowed');
            }
            return slot;
        };
        const focus = (s: State, r: SlotRef): SemanticType => {
            let type = access(s, r).type;
            const positions: number[] = [];
            for (const step of r.path) {
                const next = component(type, step) ?? fail('Invalid focus projection');
                positions.push(next.at);
                type = next.type;
            }
            observe?.(u.id, r.place, r.path, positions);
            return type;
        };
        /** Whether two lenses would alias storage that one of them might write. */
        const conflict = (a: SlotRef, b: SlotRef): boolean =>
            a.place === b.place && !shared.has(a.place) && overlap(a.path, b.path);
        const full = (s: State, r: SlotRef) => !access(s, r).empty.some((p) => overlap(p, r.path));
        /** Whether `place` still holds something that its scope has to dispose. */
        const owns = (s: State, place: string) =>
            !s.slots.get(place)?.borrowed && full(s, { place, path: [] });
        const write = (s: State, r: SlotRef, value: SemanticType, empty = false): void => {
            const slot = access(s, r);
            // Ending a lens of a shared value leaves it as it was; only its scope drops it.
            if (shared.has(r.place) && !empty) return eq(focus(s, r), value);
            unborrowed(s, r);
            const positions: number[] = [];
            const update = (t: SemanticType, path: Step[]): SemanticType => {
                if (!path.length) return value;
                const next = component(t, path[0]!) ?? fail('Cannot update this projection');
                positions.push(next.at);
                const inner = update(next.type, path.slice(1));
                const wrapper = wrapperStep(program.imports, t, path[0]!);
                if (wrapper) return rewrapped(program.imports, wrapper.whole, inner);
                return t.tag === 'record'
                    ? {
                          ...t,
                          fields: t.fields.map((f, i) =>
                              i === next.at ? { ...f, type: inner } : f,
                          ),
                      }
                    : {
                          tag: 'tuple',
                          items: (t as SemanticType & { tag: 'tuple' }).items.map((v, i) =>
                              i === next.at ? inner : v,
                          ),
                      };
            };
            delete slot.excluded;
            slot.type = update(slot.type, r.path);
            observe?.(u.id, r.place, r.path, positions);
            slot.empty = slot.empty.filter((p) => !overlap(p, r.path));
            if (empty) slot.empty.push(r.path);
            const path = pathKey(r.path);
            const prior = slot.version.get(path);
            slot.version.set(path, {
                path: prior?.path ?? [...r.path],
                count: (prior?.count ?? 0) + 1,
            });
        };
        const normalized = (refs: SlotRef[]): SlotRef[] =>
            refs.filter(
                (r, i, all) =>
                    !all.some(
                        (o, j) =>
                            o.place === r.place &&
                            o.permit === r.permit &&
                            prefix(o.path, r.path) &&
                            (o.path.length < r.path.length || j < i),
                    ),
            );
        const targets = (c: Cap): SlotRef[] =>
            c.kind === 'given'
                ? []
                : c.kind === 'aslens'
                  ? [c.backing, ...c.holds]
                  : c.kind === 'choice'
                    ? c.refs
                    : c.kind === 'place'
                      ? [c.slot]
                      : c.kind === 'tuple' || c.kind === 'constructor'
                        ? c.items.flatMap(targets)
                        : c.kind === 'scope'
                          ? targets(c.inner)
                          : c.kind === 'focus'
                            ? targets(c.owner)
                            : c.effects.flatMap((e) => targets(e.cap));
        const constructorTargets = (c: Cap): void => {
            const refs = targets(c);
            refs.forEach((a, n) =>
                refs.slice(n + 1).forEach((b) => {
                    if (conflict(a, b)) fail('Overlapping constructor lens fields');
                }),
            );
        };
        const read = (s: State, c: Cap): SemanticType =>
            c.kind === 'given'
                ? c.read
                : c.kind === 'aslens'
                  ? focus(s, c.backing)
                  : c.kind === 'choice'
                    ? c.read
                    : c.kind === 'place'
                      ? focus(s, c.slot)
                      : c.kind === 'tuple'
                        ? { tag: 'tuple', items: c.items.map((v) => read(s, v)) }
                        : c.kind === 'scope'
                          ? read(s, c.inner)
                          : c.kind === 'focus'
                            ? fail('A focus is read through its view')
                            : c.read;
        const empty = (s: State, c: Cap): Step[][] => {
            switch (c.kind) {
                case 'place':
                    return access(s, c.slot)
                        .empty.filter((p) => overlap(p, c.slot.path))
                        .map((p) => p.slice(c.slot.path.length));
                case 'tuple':
                case 'constructor':
                    return c.items.flatMap((v, i) => empty(s, v).map((p) => [i, ...p]));
                case 'aslens':
                    return empty(s, { kind: 'place', slot: c.backing });
                case 'scope':
                    return empty(s, c.inner);
                case 'focus':
                    return empty(s, c.owner);
                case 'call':
                case 'given':
                    return [];
                case 'choice':
                    return c.arms.flatMap((arm) => empty(arm.state, arm.cap));
            }
        };
        const mergeStates = (into: State, branches: State[], places: string[]): void => {
            branches.forEach(forgetFacts);
            forgetFacts(into);
            for (const place of places) {
                const first = branches[0].slots.get(place) ?? fail('Branch retired outer storage');
                for (const other of branches.slice(1)) {
                    const slot = other.slots.get(place) ?? fail('Branch retired outer storage');
                    eq(first.type, slot.type);
                    if (!structuralEqual(pathSet(first.empty), pathSet(slot.empty)))
                        fail('Branch availability was not normalized with edge drops');
                }
                into.slots.set(place, {
                    ...first,
                    empty: first.empty.map((p) => [...p]),
                    version: joinVersions(branches.map((s) => s.slots.get(place)!.version)),
                });
            }
        };
        const externalTargets = (outer: State, branch: State, c: Cap): SlotRef[] => {
            if (c.kind === 'choice')
                return c.arms.flatMap((a) => externalTargets(outer, a.state, a.cap));
            if (c.kind === 'scope') return externalTargets(outer, branch, c.inner);
            if (c.kind === 'focus') return externalTargets(outer, branch, c.owner);
            if (c.kind === 'given') return [];
            if (c.kind === 'aslens')
                return targets(c).flatMap((slot) =>
                    externalTargets(outer, branch, { kind: 'place', slot }),
                );
            if (c.kind === 'tuple' || c.kind === 'constructor')
                return c.items.flatMap((v) => externalTargets(outer, branch, v));
            if (c.kind === 'call')
                return c.effects.flatMap((e) => externalTargets(outer, branch, e.cap));
            // Preserve an outer computed focus and its permit; tracing its
            // frontend would expose owners already locked by that focus.
            const computed = [...branch.loans.entries()].find(
                ([id]) => loans.get(id)!.owners && loans.get(id)!.place === c.slot.place,
            );
            if (!outer.slots.has(c.slot.place))
                return computed ? externalTargets(outer, branch, computed[1].cap) : [];
            let permit = c.slot.permit;
            while (permit && !outer.loans.has(permit)) permit = loans.get(permit)?.parent;
            return [{ ...c.slot, permit }];
        };
        /**
         * What the code being verified may perform: its function's set, or that of the lens
         * whose end is being followed. A test or the entry expression may perform anything.
         */
        let current: SemanticEffects | 'any' | undefined = 'any';
        const performs = (effects: SemanticEffects | undefined, origin?: string): void => {
            if (checksEffects && current !== 'any' && !effectsWithin(effects, current))
                fail('Performs effects that are not listed here', origin);
        };
        /** Follow what someone else will perform: whoever has `effects`. */
        const performedBy = <T>(effects: SemanticEffects | undefined, run: () => T): T => {
            const surrounding = current;
            current = effects;
            try {
                return run();
            } finally {
                current = surrounding;
            }
        };
        const apply = (s: State, c: Cap, type: SemanticType): void => {
            switch (c.kind) {
                case 'given':
                    eq(type, c.write);
                    performs(c.ends);
                    if (c.inner) apply(s, c.inner, type);
                    return;
                case 'aslens':
                    write(s, c.backing, type);
                    {
                        const surrounding = ambient,
                            outer = handler;
                        ambient = irUnit();
                        handler = nowhere();
                        // One cleanup runs on every way its lens ends, throws included.
                        const again = (b: IRBlock): void =>
                            b.instructions.forEach((v) => {
                                if ('out' in v) emitted.delete(v.out.id);
                                if (v.op === 'try') emitted.delete(v.caught.id);
                                if (v.op === 'loop' && v.each)
                                    eachElements(v.each).forEach((e) => emitted.delete(e.id));
                                nestedBlocks(v).forEach(again);
                            });
                        if (replayed.has(c.cleanup)) again(c.cleanup);
                        replayed.add(c.cleanup);
                        plain(verifyBlock(c.cleanup, s));
                        ambient = surrounding;
                        handler = outer;
                    }
                    if (!c.cleanup.diverges && full(s, c.backing))
                        fail('Temporary backing was not consumed');
                    s.slots.delete(c.backing.place);
                    return;
                case 'choice': {
                    if (
                        c.guards.some(
                            (g) => revision(s.slots.get(g.place)?.version, g.path) !== g.version,
                        )
                    )
                        fail('Branch lens owner changed before restoration');
                    const branches = c.arms.map((arm) => {
                        const branch = clone(arm.state);
                        for (const place of c.places) {
                            const current =
                                s.slots.get(place) ??
                                fail('Branch owner retired before restoration');
                            const original = branch.slots.get(place)!;
                            branch.slots.set(place, {
                                ...current,
                                empty: current.empty.map((p) => [...p]),
                                version: advance(
                                    original.version,
                                    current.version,
                                    c.versions.get(place)!,
                                ),
                            });
                        }
                        for (const id of c.baseLoans) branch.loans.delete(id);
                        for (const [id, loan] of s.loans) branch.loans.set(id, loan);
                        apply(branch, arm.cap, type);
                        cleanup(branch, arm.restored);
                        for (const place of branch.slots.keys())
                            if (!c.places.includes(place)) {
                                if (full(branch, { place, path: [] }))
                                    fail('Branch-local storage has no deferred disposal');
                                branch.slots.delete(place);
                            }
                        if (
                            !structuralEqual(
                                [...branch.loans.keys()].sort(),
                                [...s.loans.keys()].sort(),
                            )
                        )
                            fail('Branch restoration leaks a lexical loan');
                        return branch;
                    });
                    mergeStates(s, branches, c.places);
                    return;
                }
                case 'place':
                    write(s, c.slot, type);
                    return;
                case 'focus':
                    eq(type, c.view);
                    apply(s, c.owner, c.write);
                    return;
                case 'tuple':
                    if (type.tag !== 'tuple' || type.items.length !== c.items.length)
                        fail('Tuple lens replacement shape mismatch');
                    c.items.forEach((v, i) =>
                        apply(s, v, (type as SemanticType & { tag: 'tuple' }).items[i]),
                    );
                    return;
                case 'constructor':
                    eq(type, c.write);
                    c.items.forEach((v, i) => apply(s, v, c.fields[i]));
                    return;
                case 'call':
                    eq(type, c.write);
                    performs(c.ends);
                    if (
                        c.guards.some(
                            (g) => revision(s.slots.get(g.place)?.version, g.path) !== g.version,
                        )
                    )
                        fail('Computed lens owner changed before restoration');
                    [...c.effects].reverse().forEach((e) => apply(s, e.cap, e.type));
                    return;
                case 'scope':
                    apply(s, c.inner, type);
                    cleanup(s, c.cleanup);
                    c.retire.forEach((p) => {
                        if (s.slots.has(p) && full(s, { place: p, path: [] }))
                            fail('Deferred scope value has no disposal');
                        s.slots.delete(p);
                    });
                    return;
            }
        };
        const cleanup = (s: State, actions: Cleanup[]): void => {
            for (const action of actions) {
                if (action.kind === 'release') {
                    const borrowed = s.loans.get(action.loan) ?? fail('Unbalanced loan release');
                    s.loans.delete(action.loan);
                    const loan = loans.get(action.loan)!;
                    if (loan.owners) {
                        const focus = { place: loan.place, path: [] };
                        if (!full(s, focus)) fail('Unrestored borrowed focus');
                        const replacement = read(s, { kind: 'place', slot: focus });
                        eq(replacement, borrowed.type.write);
                        apply(s, borrowed.cap, replacement);
                        if (loan.owners.length) s.slots.delete(loan.place);
                        else write(s, focus, irUnit(), true);
                        continue;
                    }
                    const refs = targets(borrowed.cap);
                    if (refs.some((r) => !full(s, r))) fail('Unrestored borrowed focus');
                    eq(read(s, borrowed.cap), borrowed.type.write);
                } else if (action.kind === 'end') {
                    lexicalPlace(action.slot.place);
                    const contract = s.held.get(action.slot.place) ?? fail('No owned lens to end');
                    if (action.slot.path.length || !full(s, action.slot))
                        fail('Unrestored owned lens');
                    eq(focus(s, action.slot), contract.write);
                    performs(contract.effects);
                    s.held.delete(action.slot.place);
                    write(s, action.slot, irUnit(), true);
                } else if (action.kind === 'restored') {
                    lexicalPlace(action.slot.place);
                    if (!full(s, action.slot)) fail('Unrestored lens parameter');
                    eq(focus(s, action.slot), action.type);
                } else if (action.kind === 'drop-place') {
                    lexicalPlace(action.slot.place);
                    access(s, action.slot);
                    write(s, action.slot, irUnit(), true);
                } else fail('Unknown cleanup operation');
            }
        };
        /**
         * Where an error goes from the code being verified: the nearest `try` around it, or
         * out of its function. `row` is what may arrive there, and the rest is what lies
         * outside, which the way there must leave as it is.
         */
        type Handler = {
            row: SemanticType | undefined;
            values: Set<string>;
            loans: Set<string>;
            places: Set<string>;
            borrows: Set<string>;
        } & (
            | { kind: 'try'; arrivals: State[] }
            | { kind: 'function'; lenses: { place: string; write: SemanticType }[] }
            | { kind: 'nowhere' }
        );
        const nowhere = (): Handler => ({
            kind: 'nowhere',
            row: undefined,
            values: new Set(),
            loans: new Set(),
            places: new Set(),
            borrows: new Set(),
        });
        let handler: Handler = nowhere();
        const thrownBy = (t: SemanticType): SemanticType | undefined => {
            // Erased, a thrown union is a nominal one, or unit if it has no cases.
            if (erasedCases(t)) return t;
            if (t.tag === 'tuple' && !t.items.length) return undefined;
            const row = t.tag === 'union' ? t.row : fail('Only a structural union can be thrown');
            return row.tag === 'record' && !row.fields.length && !row.rest ? undefined : row;
        };
        /** Follow the unwinding of one throw point on a copy of the state there. */
        const leave = (
            at: State,
            steps: UnwindStep[],
            row: SemanticType | undefined,
            origin: string,
            /** An `uncaught` throw may leave the unit: nothing there can catch it. */
            uncaught = false,
        ): void => {
            const to = handler;
            // An uncaught throw never reaches a handler, so no row there has to contain it.
            if (!uncaught) {
                if (to.kind === 'nowhere') fail('Nothing can be thrown from here', origin);
                else if (!throwsWithin(row, to.row))
                    fail('An error is thrown where it is not expected', origin);
            }
            const s = clone(at);
            const surrounding = handler;
            // Ending a lens may run a cleanup, from which nothing can be thrown.
            handler = nowhere();
            const outer = leaving;
            leaving = new Set([...s.borrows.keys()].filter((id) => !to.borrows.has(id)));
            for (const step of steps) {
                if (step.kind !== 'discard') {
                    cleanup(s, [step]);
                    continue;
                }
                const v = take(s, step.value);
                if (v.type.tag === 'flow') apply(s, cap(v), v.type.read);
            }
            leaving.forEach((id) => endBorrow(s, id));
            leaving = outer;
            handler = surrounding;
            const outside = (held: Iterable<string>, kept: Set<string>, what: string) => {
                for (const name of held)
                    if (!kept.has(name)) fail(`A throw leaves ${what} behind`, origin);
            };
            outside(s.values.keys(), to.values, 'a temporary');
            outside(s.loans.keys(), to.loans, 'a loan');
            for (const [place] of s.slots)
                if (!to.places.has(place)) {
                    if (owns(s, place)) fail('A throw loses a value', origin);
                    s.slots.delete(place);
                }
            // Nothing catches an uncaught throw, so it is not an arrival at a `try`.
            if (to.kind === 'try' && !uncaught) {
                to.arrivals.push(s);
                return;
            }
            if (s.held.size) fail('A throw leaves an owned lens unended', origin);
            if (to.kind === 'function')
                for (const lens of to.lenses) {
                    if (!full(s, { place: lens.place, path: [] }))
                        fail('A throw leaves a lens parameter empty', origin);
                    eq(focus(s, { place: lens.place, path: [] }), lens.write, origin);
                }
        };
        /** Make two states one, which they must already agree on. */
        const agree = (first: State, others: State[], places: string[]): void => {
            [first, ...others].forEach(forgetFacts);
            for (const other of others) {
                for (const key of ['loans', 'held', 'values', 'borrows'] as const)
                    if (
                        !structuralEqual(
                            [...first[key].keys()].sort(),
                            [...other[key].keys()].sort(),
                        )
                    )
                        fail(`Joined paths disagree about their ${key}`);
                for (const id of places) {
                    const a = first.slots.get(id) ?? fail('A path retired outer storage'),
                        b = other.slots.get(id) ?? fail('A path retired outer storage');
                    eq(a.type, b.type);
                    a.version = joinVersions([a.version, b.version]);
                    if (!structuralEqual(pathSet(a.empty), pathSet(b.empty)))
                        fail('Joined paths were not normalized with edge drops');
                }
            }
        };
        const allocate = (s: State, place: string, type: SemanticType, backing = false): void => {
            if (!backing) lexicalPlace(place);
            if (s.slots.has(place)) fail('Place allocated twice');
            s.slots.set(place, { type, empty: [], version: new Map() });
        };
        /** The variables bound by the evidence being verified, which stand for any type. */
        const picked = new Set<string>();
        /** A generic that can only be instantiated at a number, which is a scalar. */
        const numberVariable = (type: SemanticType): boolean =>
            type.tag === 'variable' &&
            !!u.signature.bounds?.some(
                (b) =>
                    isNumberPredicate(b.predicate) &&
                    u.signature.quantified[b.parameter] === type.id,
            );
        const requireBound = (predicate: Predicate, type: SemanticType) => {
            // Every number can be copied and dropped.
            if ((predicate === 'Copyable' || predicate === 'Droppable') && numberVariable(type))
                return;
            const remaining = requirements(predicate, type, nominal, (name) => linear.has(name));
            if (
                !remaining ||
                remaining.some((id) => {
                    const parameter = u.signature.quantified.indexOf(id);
                    if (picked.has(id)) fail(`Method evidence works only for ${predicate} types`);
                    return (
                        parameter >= 0 &&
                        !u.signature.bounds?.some(
                            (b) =>
                                b.parameter === parameter &&
                                impliesPredicate(b.predicate, predicate),
                        )
                    );
                })
            )
                fail(`Unsatisfied ${predicate} constraint`);
        };
        /** The whole numbers that constants of the unit give. */
        const literals = new Map<string, bigint>();
        /**
         * Natives whose type leaves out an error that only the arguments of a call can rule out,
         * by the values that name them.
         */
        const narrowed = new Map<string, Instance>();
        /** The error that a native's type and the arguments `args`, if given, rule out. */
        const ruledOut = (i: Instance, args: readonly string[] = []) =>
            ruledOutError(
                i.definition,
                functionType(i.type).args.map((a, n): NativeOperand => {
                    const literal = literals.get(args[n]!);
                    return {
                        ...(a.tag === 'plain' && a.value.tag === 'con'
                            ? { type: a.value.name }
                            : {}),
                        ...(literal === undefined ? {} : { literal }),
                    };
                }),
            );
        const requireRuledOut = (i: Instance, args: readonly string[], origin: string): void => {
            const error = avoidableError(i.definition);
            if (ruledOut(i, args) === undefined)
                fail(
                    `A use of ${i.definition} omits checked error ${error}, which its arguments do not rule out`,
                    origin,
                );
        };
        /** Nothing but a call of one takes a native that leaves out an error. */
        const requireNoneNarrowed = (values: readonly string[], origin: string): void => {
            for (const id of values)
                if (narrowed.has(id)) requireRuledOut(narrowed.get(id)!, [], origin);
        };
        /** Whether the type of a native leaves out the error that its arguments can rule out. */
        const isNarrowed = (i: Instance): boolean => {
            const error = isNative(i.definition) ? avoidableError(i.definition) : undefined;
            if (error === undefined || i.type.tag !== 'fn') return false;
            return !listsError(i.type.throws, error);
        };
        /** `owing`: a call is still to show that it rules out the error that `i` leaves out. */
        const instantiate = (i: Instance, owing = false): SemanticType => {
            if (i.constraint !== undefined) {
                const c =
                    Number.isSafeInteger(i.constraint) && u.signature.constraints?.[i.constraint];
                const each = (c && c.each) || [];
                if (
                    !c ||
                    i.constraint < 0 ||
                    i.arguments.length !== each.length ||
                    each.some((id, k) => i.arguments[k]!.parameter !== id) ||
                    i.evidence?.length
                )
                    return fail('Invalid forwarded method constraint');
                // Any instance of what the clause states, in the variables that a use picks.
                const args = new Map(i.arguments.map((a) => [a.parameter, a.type]));
                const type = mapSemantic(c.type, (id) => args.get(id));
                eq(type, i.type);
                return type;
            }
            uses.add(i.definition);
            if (
                i.display &&
                (i.definition !== nativeDefinition('assertEqual') || !closedShape(i.display))
            )
                fail(`Malformed display shape on ${i.definition}`);
            const scheme =
                definitions.get(i.definition) ?? fail(`Unknown definition ${i.definition}`);
            const args = new Map(i.arguments.map((a) => [a.parameter, a.type]));
            if (
                args.size !== i.arguments.length ||
                args.size !== scheme.quantified.length ||
                scheme.quantified.some((p) => !args.has(p))
            )
                fail(
                    `Wrong specialization type arguments for ${i.definition}: expected ${scheme.quantified.join(', ')}, got ${[...args.keys()].join(', ')}`,
                );
            if ((i.evidence?.length ?? 0) !== (scheme.constraints?.length ?? 0))
                fail('Wrong method evidence count');
            const evidence: SemanticType[] = [];
            for (const [index, c] of (scheme.constraints ?? []).entries()) {
                const given = i.evidence![index]!;
                const each = new Map(c.each?.map((id, k) => [id, given.each?.[k]] as const) ?? []);
                const names = new Set(given.each);
                if (
                    names.size !== each.size ||
                    names.size !== (given.each?.length ?? 0) ||
                    given.each?.some((id) => picked.has(id) || u.signature.quantified.includes(id))
                )
                    fail('Method evidence binds the wrong variables');
                for (const type of [i.type, ...i.arguments.map((a) => a.type)])
                    mapSemantic(type, (id) => {
                        if (names.has(id)) fail('A variable of method evidence escapes it');
                        return undefined;
                    });
                names.forEach((id) => picked.add(id));
                const actual = instantiate(given);
                names.forEach((id) => picked.delete(id));
                const required = mapSemantic(c.type, (id) => {
                    const name = each.get(id);
                    return name === undefined
                        ? args.get(id)
                        : { tag: 'variable', id: name, rigid: false };
                });
                if (actual.tag !== 'fn' || required.tag !== 'fn')
                    return fail('Method evidence must be a function');
                if (
                    actual.needs &&
                    (!required.needs || typeKey(actual.needs) !== typeKey(required.needs))
                )
                    fail('Method evidence needs more dependencies');
                if (!throwsWithin(actual.throws, required.throws))
                    fail('Method evidence throws more errors');
                const { needs: _n, throws: _t, ...from } = actual;
                const { needs: _rn, throws: _rt, ...into } = required;
                fits(irPlain(from), irPlain(into));
                evidence.push(actual);
            }
            for (const b of scheme.bounds ?? [])
                requireBound(b.predicate, args.get(scheme.quantified[b.parameter]!)!);
            for (const r of scheme.rows ?? []) {
                const row = args.get(scheme.quantified[r.parameter]!)!;
                if (row.tag === 'record' && row.fields.some((f) => r.lacks.includes(f.name)))
                    fail('Row argument has a label it must lack');
            }
            // A signature may publish an owned result as shared. A use within a recursion
            // group has the type the body has, which that definition's own verification
            // holds to its signature. Arguments, bounds and rows are the signature's.
            const body = groupType(u, i.definition);
            const whole = mapSemantic(body ?? scheme.type, (id) => args.get(id));
            const narrow = whole.tag === 'fn' && isNarrowed(i);
            if (narrow && !owing) requireRuledOut(i, [], u.entry.origin);
            const type = narrow ? withoutError(whole, avoidableError(i.definition)!) : whole;
            eq(type, i.type);
            // A use supplies the methods as it does its arguments, so what they perform is held
            // to the same limits.
            const supplied = (type: SemanticType, methods: readonly SemanticType[]) =>
                methods.length
                    ? { tag: 'tuple' as const, items: [type, methodsType(methods)] }
                    : type;
            effectsCover(
                supplied(body ?? scheme.type, scheme.constraints?.map((c) => c.type) ?? []),
                supplied(i.type, evidence),
            );
            return type;
        };
        const pattern = (
            s: State,
            p: IRPattern,
            t: SemanticType,
            alias?: string,
            path: Step[] = [],
            at: number[] = [],
        ): void => {
            eq(p.type, t);
            switch (p.kind) {
                case 'bind':
                    if (alias) {
                        if (p.slot.place !== alias || !structuralEqual(p.slot.path, path))
                            fail('Lens parameter binding has an invalid projection');
                        observe?.(u.id, p.slot.place, p.slot.path, at);
                    } else {
                        if (p.slot.path.length || p.slot.permit)
                            fail('Owned pattern binding is not an owning slot');
                        allocate(s, p.slot.place, t);
                    }
                    return;
                case 'drop':
                    return;
                case 'literal':
                    if (
                        !numberLiteral(p.value) &&
                        !charLiteral(p.value) &&
                        typeof p.value !== 'boolean' &&
                        typeof p.value !== 'string'
                    )
                        fail('Invalid literal pattern payload');
                    eq(t, irCon(typeof p.value === 'string' ? 'String' : literalType(p.value)));
                    return;
                case 'tuple':
                    if (t.tag !== 'tuple' || tupleItems(t).length !== p.items.length)
                        fail('Tuple pattern arity mismatch');
                    p.items.forEach((v, i) =>
                        pattern(s, v, tupleItems(t)[i]!, alias, [...path, i], [...at, i]),
                    );
                    return;
                case 'record': {
                    const matched = matchedRecord(t);
                    if (matched.tag !== 'record')
                        return fail('Record pattern on a value that is not one');
                    for (const f of p.fields) {
                        const part =
                            component(matched, f.name) ??
                            fail('Record pattern names a missing field');
                        pattern(
                            s,
                            f.pattern,
                            part.type,
                            alias,
                            [...path, f.name],
                            [...at, part.at],
                        );
                    }
                    if (new Set(p.fields.map((f) => f.name)).size !== p.fields.length)
                        fail('Record pattern repeats a field');
                    if (p.rest) {
                        if (alias) fail('A lens pattern cannot bind the other fields');
                        const others = semanticRecord(
                            matched.fields.filter((f) => !p.fields.some((g) => g.name === f.name)),
                            matched.rest,
                        );
                        eq(asRecord(p.rest.type), asRecord(others));
                        pattern(s, p.rest, p.rest.type);
                    }
                    return;
                }
                case 'constructor': {
                    if (alias) fail('Constructor alias patterns are unsupported');
                    if (!constructs(p.instance, p.name))
                        fail('Constructor pattern tag/signature mismatch');
                    const sig = functionType(instantiate(p.instance));
                    if (sig.args.length !== p.items.length)
                        fail('Invalid constructor pattern arity');
                    eq(valueType(sig.result), t);
                    p.items.forEach((v, i) => pattern(s, v, valueType(sig.args[i])));
                    return;
                }
                case 'variant': {
                    if (alias) fail('Constructor alias patterns are unsupported');
                    const payload = unionCase(t, p.name, p.items.length);
                    p.items.forEach((v, i) => pattern(s, v, payload[i]!));
                    return;
                }
                default:
                    fail('Unknown pattern kind');
            }
        };
        /** Only a whole arm has alternatives, and then more than one. */
        const armShape = (p: IRArmPattern): void => {
            if (p.kind !== 'or') return;
            if (p.alternatives.length < 2) fail('An `or` pattern needs several patterns');
            const single = (q: IRArmPattern): void => {
                if (q.kind === 'or' || q.kind === 'others')
                    fail('A pattern among several must be an ordinary one');
                else if (q.kind === 'record') subpatterns(q).forEach(single);
                else if ('items' in q) q.items.forEach(single);
            };
            p.alternatives.forEach(single);
        };
        /** Whichever pattern of an arm matched, its body finds the same places, at the same types. */
        const armPattern = (s: State, p: IRArmPattern, t: SemanticType): void => {
            if (p.kind !== 'or') return pattern(s, p, t);
            eq(p.type, t);
            const [first, ...others] = p.alternatives as [IRPattern, ...IRPattern[]];
            const bound = (q: IRPattern) =>
                new Map(patternBinders(q).map((b) => [b.slot.place, b.type]));
            const wanted = bound(first);
            for (const other of others) {
                pattern(clone(s), other, t);
                const found = bound(other);
                if (found.size !== wanted.size)
                    fail('The patterns of an arm bind different places');
                for (const [place, type] of found)
                    eq(
                        type,
                        wanted.get(place) ?? fail('The patterns of an arm bind different places'),
                    );
            }
            pattern(s, first, t);
        };
        /**
         * A focus pattern binds nothing: the arm reaches every position through its view. One of
         * several binds parts of the `view` of its arm.
         */
        const focusPattern = (p: IRPattern, view?: FocusArm): void => {
            switch (p.kind) {
                case 'bind':
                    if (!view) fail('A focus pattern binds nothing');
                    else if (p.slot.place !== view.place || p.slot.permit !== view.loan)
                        fail('A focus pattern binds something besides its view');
                    return;
                case 'drop':
                case 'literal':
                    return;
                case 'tuple':
                case 'constructor':
                case 'variant':
                    p.items.forEach((q) => focusPattern(q, view));
                    return;
                case 'record':
                    if (p.rest) fail('A focus pattern cannot bind the other fields');
                    p.fields.forEach((f) => focusPattern(f.pattern, view));
                    return;
                default:
                    fail('A focus pattern binds nothing');
            }
        };
        /** Everything about a pattern but the types it is matched at. */
        const shape = (p: IRPattern): unknown =>
            p.kind === 'literal'
                ? [p.kind, p.value]
                : p.kind === 'tuple'
                  ? [p.kind, p.items.map(shape)]
                  : p.kind === 'constructor' || p.kind === 'variant'
                    ? [p.kind, p.name, p.items.map(shape)]
                    : p.kind === 'record'
                      ? [p.kind, p.fields.map((f) => [f.name, shape(f.pattern)])]
                      : p.kind === 'bind'
                        ? [p.kind, p.slot]
                        : [p.kind];
        /**
         * The patterns of a focus arm that has several. Each binds every part of the view, once, at
         * the type the view has there, before the body and after. A part that one passes over is
         * not in the view, so nothing changes its type.
         */
        const focusAlternatives = (arm: FocusArm): void => {
            const read = armPatterns(arm.pattern),
                written = armPatterns(arm.written);
            const count = patternBinders(read[0]!).length;
            const view = [focusViewType(arm.pattern), focusViewType(arm.written)];
            const passedOver = (p: IRPattern): SemanticType[] =>
                p.kind === 'drop'
                    ? [p.type]
                    : p.kind === 'record'
                      ? subpatterns(p).flatMap(passedOver)
                      : 'items' in p
                        ? p.items.flatMap(passedOver)
                        : [];
            read.forEach((p, n) => {
                [p, written[n]!].forEach((q, side) => {
                    const parts = patternBinders(q);
                    const at = new Set(parts.map((b) => b.slot.path[0]));
                    if (parts.length !== count || at.size !== count)
                        fail('The patterns of a focus arm bind different parts of its view');
                    for (const { slot, type } of parts) {
                        const [step, ...deeper] = slot.path;
                        if (step === undefined ? count !== 1 : count === 1 || deeper.length)
                            fail('A focus pattern binds no part of its view');
                        const whole = view[side]!;
                        eq(
                            type,
                            step === undefined
                                ? whole
                                : (tupleItems(whole)[step as number] ??
                                      fail('A focus pattern binds no part of its view')),
                        );
                    }
                });
                const kept = passedOver(written[n]!);
                passedOver(p).forEach((type, i) => eq(type, kept[i]!));
            });
        };
        /** Lend an arm its view: a computed loan whose ending writes the owner back. */
        const enterFocus = (
            s: State,
            arm: FocusArm,
            lens: string,
            owner: Cap,
            type: SemanticFlow,
        ): void => {
            if (type.tag !== 'flow') return fail('A focus needs an owner lens');
            const several = arm.pattern.kind === 'or';
            const shapes = [arm.pattern, arm.written].map((p) => {
                armPatterns(p).forEach((q) => focusPattern(q, several ? arm : undefined));
                return [p.kind === 'or', armPatterns(p).map(shape)];
            });
            if (!structuralEqual(shapes[0], shapes[1]))
                fail('A focus changes the shape of what it matched');
            // Binding nothing, these only check the two trees' types.
            for (const [p, t] of [
                [arm.pattern, type.read],
                [arm.written, type.write],
            ] as const) {
                eq(p.type, t);
                armPatterns(p).forEach((q) => pattern(s, unboundPattern(q), t));
            }
            if (several) focusAlternatives(arm);
            const loan = loans.get(arm.loan) ?? fail('Unknown lexical loan');
            if (
                s.loans.has(arm.loan) ||
                !loan.owners?.length ||
                loan.place !== arm.place ||
                loan.path.length ||
                loan.parent
            )
                fail('Invalid focus loan');
            const refs = targets(owner);
            const key = (r: SlotRef) => [r.place, r.path, r.permit ?? null];
            if (!structuralEqual(refs.map(key), loan.owners!.map(key)))
                fail('Focus owner protection mismatch');
            refs.forEach((r) => access(s, r));
            checkSharedFocus(arm.place, lens, refs);
            const view = focusViewType(arm.pattern),
                left = focusViewType(arm.written);
            allocate(s, arm.place, view);
            s.loans.set(arm.loan, {
                cap: { kind: 'focus', owner, view: left, write: type.write },
                type: { tag: 'flow', read: view, write: left },
            });
        };
        /**
         * The shared contract of a call: ordered arguments, lent lenses finishing last-first,
         * checked unwinding, and a computed-lens result. A direct native call uses the same
         * effects without a callee value.
         */
        const verifyCall = (
            s: State,
            f: SemanticType & { tag: 'fn' },
            args: readonly string[],
            unwind: UnwindStep[] | undefined,
            out: SemanticFlow,
            origin: string,
            /** A marked call carries its error past the unit boundary, where nothing catches it. */
            uncaught = false,
            /** `v[i]`: see `INDEX_DEFINITION`, the one callee that takes a read-only lens writable. */
            indexing = false,
            /** The arguments that it lends. A native owns what it takes. */
            lends: readonly number[] = [],
        ): Cap | undefined => {
            if (f.args.length !== args.length) fail('Call arity mismatch');
            const borrows = new Set(lends);
            supplies(ambient, f.needs, origin);
            performs(f.effects, origin);
            const effects: { cap: Cap; type: SemanticType; index: number }[] = [];
            const lent: SlotRef[] = [];
            args.forEach((id, index) => {
                const v = take(s, id, borrows.has(index));
                if (borrows.has(index) && !v.borrowed)
                    fail('A shared argument is passed without being borrowed', origin);
                feq(v.type, f.args[index]);
                const expected = f.args[index]!;
                if (v.type.tag === 'plain' && expected.tag === 'plain')
                    effectsFit(v.type.value, expected.value, origin);
                if (v.type.tag === 'flow') {
                    const c = cap(v);
                    eq(read(s, c), v.type.read);
                    const refs = targets(c);
                    if (refs.some((a) => lent.some((b) => conflict(a, b))))
                        fail('Overlapping call lenses', origin);
                    lent.push(...refs);
                    const parameter = f.args[index];
                    // Passing a read-only lens where it may write: the callee type at this call
                    // decides. Only `v[i]` may, since its result is read-only in turn.
                    const onlyRead = reading.lenses.has(id) || v.type.lensMode === 'read';
                    if (
                        checksOwnership &&
                        onlyRead &&
                        parameter.tag === 'flow' &&
                        parameter.lensMode !== 'read' &&
                        !indexing
                    )
                        fail('A read-only lens is passed where it may be written', origin);
                    if (parameter.tag === 'flow' && parameter.lensMode === 'own') {
                        if (targets(c).length) fail('Moved lens borrows caller storage', origin);
                        // The callee now ends it, so this path is done with it.
                        const write = v.type.write;
                        performedBy(parameter.effects, () => apply(s, c, write));
                    } else effects.push({ cap: c, type: v.type.write, index });
                }
            });
            fits(f.result, out);
            // Restorations apply like nested scopes, the last argument first.
            // A lens result keeps argument order, which its targets are listed in.
            // What the call borrows is borrowed until then, so no lens argument may write it.
            const restore = (state: State): void => {
                [...effects].reverse().forEach((e) => apply(state, e.cap, e.type));
                borrows.forEach((n) => endBorrow(state, args[n]!));
            };
            const throws = !!f.throws;
            if (throws !== !!unwind)
                fail('Exactly a call that may throw says how to unwind', origin);
            if (throws) {
                // The callee leaves its lens arguments as a return would.
                const left = clone(s);
                restore(left);
                leave(left, unwind!, f.throws, origin, uncaught);
            }
            if (f.result.tag === 'plain') restore(s);
            else {
                const released = (e: { index: number }) => !!f.released?.includes(e.index);
                // What the result does not keep borrowed ends now, the last argument first.
                effects
                    .filter(released)
                    .reverse()
                    .forEach((e) => apply(s, e.cap, e.type));
                const kept = effects.filter((e) => !released(e));
                return {
                    kind: 'call',
                    read: f.result.read,
                    write: f.result.write,
                    effects: kept,
                    ends: f.result.effects,
                    guards: kept
                        .flatMap((e) => targets(e.cap))
                        .map((r) => ({
                            place: r.place,
                            path: [...r.path],
                            version: revision(access(s, r).version, r.path),
                        })),
                };
            }
            return undefined;
        };
        /** What the block being verified needs: its function's row, plus what it injected. */
        let ambient: SemanticType = irUnit();
        const verifyBlock = (b: IRBlock, s: State): Value => {
            source(b.origin);
            const oldPlaces = new Set(s.slots.keys()),
                localValues: string[] = [];
            for (const i of b.instructions) {
                source(i.origin);
                if (narrowed.size)
                    requireNoneNarrowed(i.op === 'call' ? i.args : operands(i), i.origin);
                if (i.op === 'bind') {
                    const taken = take(s, i.value);
                    const value = plain(taken);
                    if (
                        !coversPatterns(coverageDomain(value, taken.excluded), [
                            irPattern(i.pattern),
                        ])
                    )
                        fail('Refutable binding pattern', i.origin);
                    pattern(s, i.pattern, value);
                    if (i.pattern.kind === 'bind')
                        s.slots.get(i.pattern.slot.place)!.excluded = taken.excluded;
                    continue;
                }
                if (i.op === 'borrow') {
                    const v = take(s, i.lens),
                        c = cap(v),
                        loan = loans.get(i.loan) ?? fail('Unknown lexical loan');
                    if (loan.owners) {
                        if (s.loans.has(i.loan) || loan.path.length || loan.parent)
                            fail('Invalid computed loan acquisition');
                        const refs = targets(c);
                        const key = (r: SlotRef) => [r.place, r.path, r.permit ?? null];
                        if (!structuralEqual(refs.map(key), loan.owners.map(key)))
                            fail('Computed loan owner protection mismatch');
                        refs.forEach((r) => access(s, r));
                        checkSharedFocus(loan.place, i.lens, refs);
                        eq(read(s, c), (v.type as SemanticFlow & { tag: 'flow' }).read);
                        allocate(s, loan.place, (v.type as SemanticFlow & { tag: 'flow' }).read);
                        s.slots.get(loan.place)!.empty = empty(s, c);
                        s.loans.set(i.loan, {
                            cap: c,
                            type: v.type as SemanticFlow & { tag: 'flow' },
                        });
                        if (reading.lenses.has(i.lens)) readLoans.add(i.loan);
                        continue;
                    }
                    if (
                        s.loans.has(i.loan) ||
                        c.kind !== 'place' ||
                        loan.place !== c.slot.place ||
                        !structuralEqual(loan.path, c.slot.path) ||
                        loan.parent !== c.slot.permit
                    )
                        fail('Invalid lexical loan acquisition');
                    if (reading.lenses.has(i.lens)) readLoans.add(i.loan);
                    eq(read(s, c), (v.type as SemanticFlow & { tag: 'flow' }).read);
                    s.loans.set(i.loan, { cap: c, type: v.type as SemanticFlow & { tag: 'flow' } });
                    continue;
                }
                if (diverges(i) && (!b.diverges || i !== b.instructions.at(-1)))
                    fail('Code follows something that always throws', i.origin);
                if (emitted.has(i.out.id)) fail('Duplicate temporary identity', i.origin);
                emitted.add(i.out.id);
                validFlow(i.out.type);
                let result: Value = { type: i.out.type };
                switch (i.op) {
                    case 'constant':
                        if (
                            i.value !== null &&
                            !numberLiteral(i.value) &&
                            !charLiteral(i.value) &&
                            typeof i.value !== 'boolean'
                        )
                            fail('Invalid constant payload');
                        if (isEncodedInt(i.value)) literals.set(i.out.id, BigInt(i.value.int));
                        else if (isEncodedWord(i.value))
                            literals.set(i.out.id, BigInt(i.value.word));
                        feq(
                            i.out.type,
                            irPlain(i.value === null ? irUnit() : irCon(literalType(i.value))),
                        );
                        break;
                    case 'string':
                        i.parts.forEach((p) => requireBound('Display', plain(take(s, p.value))));
                        feq(i.out.type, irPlain(irCon('String')));
                        break;
                    case 'tuple': {
                        const items = i.items.map((v) => plain(take(s, v)));
                        const out = valueType(i.out.type);
                        if (out.tag === 'record') {
                            if (tupleItems(out).length !== items.length)
                                fail('Record construction arity mismatch', i.origin);
                            tupleItems(out).forEach((t, n) => eq(t, items[n], i.origin));
                        } else feq(i.out.type, irPlain({ tag: 'tuple', items }));
                        break;
                    }
                    case 'record': {
                        // Operands are read before any spread place is taken.
                        const fields = new Map<string, { type: SemanticType; hole: boolean }>();
                        let rest: SemanticType | undefined;
                        const add = (name: string, type: SemanticType, hole = false) => {
                            if (fields.has(name)) fail('Record update repeats a field', i.origin);
                            fields.set(name, { type, hole });
                        };
                        for (const part of i.parts) {
                            if (part.kind === 'field') {
                                const value = part.value ? plain(take(s, part.value)) : undefined;
                                if ((part.op === 'remove') !== !value)
                                    fail('Record operation has the wrong operand');
                                if (part.op === 'extend') {
                                    add(part.name, value!);
                                    continue;
                                }
                                const old =
                                    fields.get(part.name) ??
                                    fail('Record operation on a missing field', i.origin);
                                // The type an emptied field had is not retained.
                                if (part.op === 'update' && !old.hole) eq(old.type, value!);
                                if (part.op === 'remove') fields.delete(part.name);
                                else fields.set(part.name, { type: value!, hole: false });
                                continue;
                            }
                            let type: SemanticType,
                                holes: Step[] = [];
                            if ('slot' in part.source) {
                                const slot = part.source.slot;
                                lexicalPlace(slot.place);
                                const depth = slot.path.length;
                                const empty = access(s, slot).empty.filter((p) =>
                                    overlap(p, slot.path),
                                );
                                if (empty.some((p) => p.length <= depth))
                                    fail('Use after move', i.origin);
                                holes = empty.map((p) => p[depth]!);
                                type = focus(s, slot);
                                write(s, slot, irUnit(), true);
                            } else type = plain(take(s, part.source.value));
                            eq(part.type, type);
                            type = asRecord(type);
                            if (type.tag === 'record') {
                                for (const f of type.fields)
                                    add(f.name, f.type, holes.includes(f.name));
                                if (type.rest) {
                                    if (rest) fail('Record update merges two open records');
                                    rest = type.rest;
                                }
                            } else if (type.tag === 'variable') {
                                if (rest) fail('Record update merges two open records');
                                rest = type;
                            } else fail('Only a record can be spread', i.origin);
                        }
                        if ([...fields.values()].some((f) => f.hole))
                            fail('Record update keeps an emptied field', i.origin);
                        eq(
                            asRecord(valueType(i.out.type)),
                            semanticRecord(
                                [...fields].map(([name, f]) => ({ name, type: f.type })),
                                rest,
                            ),
                        );
                        break;
                    }
                    case 'variant': {
                        const items = i.items.map((v) => plain(take(s, v)));
                        const payload = unionCase(valueType(i.out.type), i.name, items.length);
                        items.forEach((t, n) => eq(t, payload[n]!));
                        break;
                    }
                    case 'construct': {
                        if (!constructs(i.instance, i.name))
                            fail('Constructor tag/signature mismatch');
                        const f = functionType(instantiate(i.instance));
                        if (f.args.length !== i.items.length) fail('Constructor arity mismatch');
                        const used = functionType(i.instance.type);
                        i.items.forEach((v, n) => {
                            const item = plain(take(s, v));
                            eq(item, valueType(f.args[n]));
                            effectsFit(item, valueType(used.args[n]!), i.origin);
                        });
                        feq(i.out.type, irPlain(valueType(f.result)));
                        break;
                    }
                    case 'global':
                        if (isConstructor(i.instance.definition))
                            fail('Constructor signature used as a global value');
                        if (i.instance.definition === INDEX_DEFINITION) indexCallees.add(i.out.id);
                        if (defined.has(i.instance.definition))
                            handing.set(
                                i.out.id,
                                definedFunction(defined.get(i.instance.definition)!)?.handed ?? [],
                            );
                        fits(irPlain(instantiate(i.instance, true)), i.out.type);
                        if (isNarrowed(i.instance) && ruledOut(i.instance) === undefined)
                            narrowed.set(i.out.id, i.instance);
                        effectsFit(i.instance.type, valueType(i.out.type), i.origin);
                        break;
                    case 'move': {
                        if (!backingTransfers.has(i)) lexicalPlace(i.slot.place);
                        if (reading.places.has(i.slot.place))
                            fail('Moved out of a read-only place', i.origin);
                        if (!full(s, i.slot)) fail('Use after move', i.origin);
                        fits(irPlain(focus(s, i.slot)), i.out.type);
                        if (!i.slot.path.length && !i.slot.permit)
                            result.excluded = access(s, i.slot).excluded;
                        write(s, i.slot, irUnit(), true);
                        break;
                    }
                    case 'copy-read':
                    case 'scalar-read': {
                        lexicalPlace(i.slot.place);
                        if (
                            i.out.type.tag !== 'plain' ||
                            (i.op === 'scalar-read' &&
                                !scalarCopyType(i.out.type.value) &&
                                !numberVariable(i.out.type.value))
                        )
                            fail('Scalar read requires a scalar result', i.origin);
                        if (!full(s, i.slot)) fail('Use after move', i.origin);
                        fits(irPlain(focus(s, i.slot)), i.out.type);
                        if (i.copy.definition !== NATIVE_DUP)
                            fail('Scalar read requires dup', i.origin);
                        const f = functionType(instantiate(i.copy));
                        const arg = f.args[0];
                        if (arg?.tag !== 'flow')
                            return fail('Invalid scalar copy signature', i.origin);
                        if (f.args.length !== 1 || arg.lensMode === 'own' || f.throws || f.needs)
                            fail('Invalid scalar copy signature', i.origin);
                        eq(arg.read, focus(s, i.slot));
                        eq(arg.write, arg.read);
                        fits(f.result, i.out.type);
                        break;
                    }
                    case 'borrow-read': {
                        lexicalPlace(i.slot.place);
                        if (i.slot.permit || focusPlaces.has(i.slot.place))
                            fail('Only a binding of a value can be borrowed', i.origin);
                        if (i.out.type.tag !== 'plain' || i.out.type.mode !== 'shared')
                            fail('A borrowed value is shared', i.origin);
                        if (!full(s, i.slot)) fail('Use after move', i.origin);
                        fits(irPlain(focus(s, i.slot)), i.out.type);
                        result.borrowed = true;
                        s.borrows.set(i.out.id, { slot: i.slot, bound: [] });
                        break;
                    }
                    case 'acquire':
                        lexicalPlace(i.slot.place);
                        if (i.out.type.tag !== 'flow') fail('Acquire produces a non-lens');
                        access(s, i.slot);
                        result.cap = { kind: 'place', slot: i.slot };
                        break;
                    case 'lens-tuple': {
                        const items = i.items.map((id) => take(s, id));
                        if (items.some((v) => v.type.tag !== 'flow') || i.out.type.tag !== 'flow')
                            fail('Invalid tuple lens modes');
                        const inputs = items.map((v) => v.type as SemanticFlow & { tag: 'flow' });
                        if (inputs.some((v) => v.replaceable === false))
                            fail('A non-replaceable lens cannot be a tuple lens item');
                        feq(i.out.type, {
                            tag: 'flow',
                            read: { tag: 'tuple', items: inputs.map((v) => v.read) },
                            write: { tag: 'tuple', items: inputs.map((v) => v.write) },
                        });
                        result.cap = { kind: 'tuple', items: items.map(cap) };
                        const refs = targets(result.cap);
                        refs.forEach((a, n) =>
                            refs.slice(n + 1).forEach((b) => {
                                if (conflict(a, b)) fail('Overlapping tuple lens');
                            }),
                        );
                        break;
                    }
                    case 'lens-variant': {
                        const items = i.items.map((id) => take(s, id));
                        const out = i.out.type;
                        if (items.some((v) => v.type.tag !== 'flow') || out.tag !== 'flow')
                            return fail('Invalid constructor lens modes');
                        if (out.replaceable !== false)
                            fail('A lens into a structural union cannot be replaced');
                        const inputs = items.map((v) => v.type as SemanticFlow & { tag: 'flow' });
                        if (inputs.some((v) => v.replaceable === false))
                            fail('A non-replaceable lens cannot be a constructor lens field');
                        const reads = unionCase(out.read, i.name, items.length),
                            writes = unionCase(out.write, i.name, items.length);
                        inputs.forEach((v, n) => {
                            eq(v.read, reads[n]!);
                            eq(v.write, writes[n]!);
                        });
                        result.cap = {
                            kind: 'constructor',
                            read: out.read,
                            write: out.write,
                            fields: writes,
                            items: items.map(cap),
                        };
                        constructorTargets(result.cap);
                        break;
                    }
                    case 'lens-construct': {
                        if (
                            !constructs(i.instance, i.name) ||
                            i.writeInstance.definition !== i.instance.definition
                        )
                            fail('Constructor lens tag/signature mismatch');
                        const items = i.items.map((id) => take(s, id));
                        if (items.some((v) => v.type.tag !== 'flow') || i.out.type.tag !== 'flow')
                            fail('Invalid constructor lens modes');
                        const inputs = items.map((v) => v.type as SemanticFlow & { tag: 'flow' });
                        // A field declared as the type itself may hold more of a fixed spine.
                        const declared = functionType(i.instance.type),
                            built = valueType(declared.result);
                        const recursive = declared.args.map((a) => {
                            const field = valueType(a);
                            return (
                                field.tag === 'con' &&
                                built.tag === 'con' &&
                                field.name === built.name
                            );
                        });
                        if (
                            inputs.some(
                                (v, n) =>
                                    v.replaceable === false &&
                                    !(
                                        recursive[n] &&
                                        i.out.type.tag === 'flow' &&
                                        i.out.type.replaceable === false
                                    ),
                            )
                        )
                            fail('A non-replaceable lens cannot be a constructor lens field');
                        const readSig = functionType(instantiate(i.instance)),
                            writeSig = functionType(instantiate(i.writeInstance));
                        if (
                            readSig.args.length !== items.length ||
                            writeSig.args.length !== items.length
                        )
                            fail('Constructor lens arity mismatch');
                        inputs.forEach((v, n) => {
                            eq(v.read, valueType(readSig.args[n]));
                            eq(v.write, valueType(writeSig.args[n]));
                        });
                        const read = valueType(readSig.result),
                            write = valueType(writeSig.result);
                        const out = i.out.type as SemanticFlow & { tag: 'flow' };
                        eq(out.read, read);
                        eq(out.write, write);
                        if (
                            out.replaceable !== false &&
                            (semanticDomain(
                                write,
                                program.imports,
                                program.nominalTypes,
                            ).constructors?.().length ?? 0) !== 1
                        )
                            fail('A multi-constructor lens cannot be replaced');
                        result.cap = {
                            kind: 'constructor',
                            read,
                            write,
                            fields: writeSig.args.map(valueType),
                            items: items.map(cap),
                        };
                        constructorTargets(result.cap);
                        break;
                    }
                    case 'give': {
                        const t = i.out.type;
                        if (t.tag !== 'flow') return fail('Giving away a lens produced data');
                        if ('loan' in i.from) {
                            const id = i.from.loan,
                                loan = loans.get(id) ?? fail('Unknown lens loan'),
                                borrowed = s.loans.get(id) ?? fail('Lens loan is not held');
                            if (readLoans.has(id) || t.lensMode === 'read')
                                fail('A read-only lens is given', i.origin);
                            // An owned lens protects no storage but its own focus.
                            if (!loan.owners || loan.owners.length)
                                fail('Only a lens that borrows nothing can move', i.origin);
                            const slot = { place: loan.place, path: [], permit: id };
                            if (!full(s, slot)) fail('Moved an unrestored lens', i.origin);
                            eq(focus(s, slot), t.read);
                            eq(t.write, borrowed.type.write);
                            write(s, slot, irUnit(), true);
                            s.loans.delete(id);
                            result.cap = {
                                kind: 'given',
                                read: t.read,
                                write: t.write,
                                inner: borrowed.cap,
                            };
                        } else {
                            const slot = { place: i.from.place, path: [] };
                            lexicalPlace(slot.place);
                            if (reading.places.has(slot.place) || t.lensMode === 'read')
                                fail('A read-only lens is given', i.origin);
                            const contract =
                                s.held.get(slot.place) ?? fail('Place holds no owned lens');
                            if (!full(s, slot)) fail('Moved an unrestored lens', i.origin);
                            eq(focus(s, slot), t.read);
                            eq(t.write, contract.write);
                            write(s, slot, irUnit(), true);
                            s.held.delete(slot.place);
                            result.cap = {
                                kind: 'given',
                                read: t.read,
                                write: t.write,
                                ends: contract.effects,
                            };
                        }
                        break;
                    }
                    case 'swap': {
                        const target = take(s, i.lens),
                            replacement = plain(take(s, i.value)),
                            c = cap(target);
                        const t = target.type as SemanticFlow & { tag: 'flow' };
                        if (reading.lenses.has(i.lens) || t.lensMode === 'read')
                            fail('A read-only lens is written', i.origin);
                        if (t.replaceable === false)
                            fail('Whole-value replacement of a non-replaceable lens', i.origin);
                        eq(read(s, c), t.read);
                        eq(replacement, t.write);
                        feq(i.out.type, irPlain(t.read));
                        apply(s, c, replacement);
                        break;
                    }
                    case 'call': {
                        const f = functionType(plain(take(s, i.callee)));
                        const native = narrowed.get(i.callee);
                        if (native) requireRuledOut(native, i.args, i.origin);
                        const handed = handing.get(i.callee) ?? [];
                        if (!structuralEqual(i.handed ?? [], handed))
                            fail(
                                'A call and the function it names disagree about what is handed over',
                                i.origin,
                            );
                        const computed = verifyCall(
                            s,
                            f,
                            i.args,
                            i.unwind,
                            i.out.type,
                            i.origin,
                            !!i.uncaught,
                            indexCallees.has(i.callee),
                            program.borrowsShared ? borrowedArguments(f, i.handed) : [],
                        );
                        if (computed) result.cap = computed;
                        break;
                    }
                    case 'native': {
                        // The direct form is deliberately a subset: the optimizer only produces
                        // supported, non-shared natives whose instance is the call.
                        if (!isNative(i.instance.definition))
                            fail('A direct native call names a non-native definition', i.origin);
                        if (i.share) fail('A direct native call is not shared', i.origin);
                        if (!nativeSemantics(i.instance.definition)?.directCall)
                            fail('Unsupported direct native operation', i.origin);
                        instantiate(i.instance, true);
                        if (isNarrowed(i.instance)) requireRuledOut(i.instance, i.args, i.origin);
                        // The instance, which says what this use performs.
                        const f = functionType(i.instance.type);
                        const computed = verifyCall(
                            s,
                            f,
                            i.args,
                            i.unwind,
                            i.out.type,
                            i.origin,
                            !!i.uncaught,
                            i.instance.definition === INDEX_DEFINITION,
                        );
                        if (computed) result.cap = computed;
                        break;
                    }
                    case 'closure': {
                        const f = fs.get(i.function) ?? fail('Unknown closure function');
                        fits(irPlain(f.type), i.out.type);
                        effectsFit(f.type, valueType(i.out.type), i.origin);
                        if (f.captures.length !== i.captures.length)
                            fail('Closure environment mismatch');
                        i.captures.forEach((c, n) => {
                            const expected = f.captures[n];
                            if (c.place !== expected.place) fail('Capture target mismatch');
                            const v = take(s, c.value);
                            if (!expected.lens) {
                                eq(plain(v), expected.type);
                                return;
                            }
                            if (v.type.tag !== 'flow') return fail('Lens capture received data');
                            const moved = cap(v);
                            if (targets(moved).length) fail('Captured lens borrows outer storage');
                            eq(v.type.read, expected.type);
                            eq(v.type.write, expected.lens.write);
                            const write = v.type.write;
                            performedBy(expected.lens.effects, () => apply(s, moved, write));
                        });
                        break;
                    }
                    case 'aslens': {
                        const backing = { place: i.backing, path: [] };
                        const initial = plain(take(s, i.initial));
                        const flow = i.out.type;
                        if (flow.tag !== 'flow') return fail('Temporary lens produced data');
                        // Its cleanup writes the lens back, which a read-only lens never does.
                        if (flow.lensMode === 'read')
                            fail('A computed lens cannot be read-only', i.origin);
                        eq(initial, flow.read);
                        const record = u.bindings.find(
                            (b) => b.place === i.backing && b.declaration === i.origin,
                        );
                        if (
                            !record ||
                            record.kind !== 'local' ||
                            record.path.length ||
                            record.borrow
                        )
                            return fail('Invalid temporary backing');
                        eq(record.initialType, initial);
                        allocate(s, i.backing, initial, true);
                        const local = new Set([backing.place]),
                            refs: SlotRef[] = [],
                            scopedLoans = new Set<string>();
                        const patternPlaces = (p: IRPattern): void => {
                            if (p.kind === 'bind') local.add(p.slot.place);
                            else if (p.kind === 'others') patternPlaces(p.inner);
                            else if (p.kind === 'record') subpatterns(p).forEach(patternPlaces);
                            else if (
                                p.kind === 'tuple' ||
                                p.kind === 'constructor' ||
                                p.kind === 'variant'
                            )
                                p.items.forEach(patternPlaces);
                        };
                        const scan = (b: IRBlock): void => {
                            for (const instruction of b.instructions) {
                                if (instruction.op === 'bind') patternPlaces(instruction.pattern);
                                else if (instruction.op === 'borrow') {
                                    scopedLoans.add(instruction.loan);
                                    const loan = loans.get(instruction.loan)!;
                                    if (loan?.owners) local.add(loan.place);
                                } else if (
                                    instruction.op === 'move' ||
                                    instruction.op === 'scalar-read' ||
                                    instruction.op === 'copy-read' ||
                                    instruction.op === 'borrow-read' ||
                                    instruction.op === 'acquire'
                                )
                                    refs.push(instruction.slot);
                                else if (instruction.op === 'record') {
                                    for (const part of instruction.parts)
                                        if (part.kind === 'spread' && 'slot' in part.source)
                                            refs.push(part.source.slot);
                                } else if (
                                    instruction.op === 'scope' ||
                                    instruction.op === 'loop' ||
                                    instruction.op === 'inject'
                                )
                                    scan(instruction.body);
                                else if (instruction.op === 'try') {
                                    scan(instruction.body);
                                    scan(instruction.handler);
                                } else if (instruction.op === 'case-focus')
                                    for (const arm of instruction.cases) {
                                        local.add(arm.place);
                                        scopedLoans.add(arm.loan);
                                        scan(arm.body);
                                        for (const a of [
                                            ...(arm.setup ?? []),
                                            ...(arm.restored ?? []),
                                        ])
                                            if (a.kind !== 'release') refs.push(a.slot);
                                    }
                                else if (instruction.op === 'case')
                                    for (const arm of instruction.cases) {
                                        armPatterns(arm.pattern).forEach(patternPlaces);
                                        scan(arm.body);
                                        for (const a of [
                                            ...(arm.setup ?? []),
                                            ...(arm.restored ?? []),
                                        ])
                                            if (a.kind !== 'release') refs.push(a.slot);
                                    }
                                else if (instruction.op === 'aslens') {
                                    local.add(instruction.backing);
                                    refs.push(...instruction.holds);
                                    scan(instruction.cleanup);
                                }
                            }
                            for (const a of b.cleanup) if (a.kind !== 'release') refs.push(a.slot);
                        };
                        scan(i.cleanup);
                        const held = normalized(
                            refs
                                .filter((r) => !local.has(r.place))
                                .map((r) => {
                                    let permit = r.permit;
                                    while (permit && scopedLoans.has(permit))
                                        permit = loans.get(permit)?.parent;
                                    return { ...r, permit };
                                }),
                        );
                        // As in the checker, a cleanup holds the whole of each binding it names,
                        // though it may use only a field of it: `doc` for `doc.title := v`.
                        const within = (outer: SlotRef, inner: SlotRef) =>
                            outer.place === inner.place &&
                            (outer.permit ?? null) === (inner.permit ?? null) &&
                            prefix(outer.path, inner.path);
                        const names = (r: SlotRef) =>
                            u.bindings.some((b) => {
                                // A projection is one use of a field, not a name.
                                if (b.kind === 'projection') return false;
                                const named = { place: b.place, path: b.path, permit: b.borrow };
                                return within(named, r) && within(r, named);
                            });
                        // Only a cleanup that has lost code after something that always throws
                        // may hold what it does not use, and it has to say so.
                        const cut = (b: IRBlock): boolean =>
                            !!b.diverges || b.instructions.some((v) => nestedBlocks(v).some(cut));
                        const accounted = (h: (typeof i.holds)[number]) =>
                            held.some((r) => within(h, r))
                                ? !h.unreached
                                : !!h.unreached && cut(i.cleanup);
                        if (
                            !held.every((r) => i.holds.some((h) => within(h, r))) ||
                            !i.holds.every((h) => names(h) && accounted(h))
                        )
                            fail('Temporary cleanup dependency protection mismatch');
                        i.holds.forEach((r) => {
                            lexicalPlace(r.place);
                            access(s, r);
                        });
                        result.cap = {
                            kind: 'aslens',
                            backing,
                            holds: i.holds,
                            cleanup: i.cleanup,
                        };
                        break;
                    }
                    case 'scope':
                        result = verifyBlock(i.body, s);
                        if (!i.body.diverges) feq(result.type, i.out.type);
                        break;
                    case 'loop': {
                        feq(i.out.type, irPlain(irUnit()), i.origin);
                        const { each } = i;
                        const source = each && take(s, eachSource(each));
                        const pass = clone(s);
                        // The first pass may rely only on the facts available on every pass.
                        forgetFacts(pass);
                        if (each) {
                            const whole = cap(source!);
                            const { type } = source!;
                            if (type.tag !== 'flow' || whole.kind !== 'place')
                                return fail('A loop goes over a source in a place', i.origin);
                            eq(read(s, whole), type.read);
                            if (!full(s, whole.slot)) fail('Use after move', i.origin);
                            for (const { id } of eachElements(each)) {
                                if (emitted.has(id)) fail('Duplicate temporary identity', i.origin);
                                emitted.add(id);
                            }
                            // Ending a part puts it back in the source, as ending `v[i]` does in `v`.
                            const part = (
                                lent: SemanticFlow & { tag: 'flow' },
                                guarded = true,
                            ): Value => ({
                                type: lent,
                                cap: {
                                    kind: 'call',
                                    read: lent.read,
                                    write: lent.write,
                                    effects: [{ cap: whole, type: type.write }],
                                    guards: guarded
                                        ? [
                                              {
                                                  place: whole.slot.place,
                                                  path: [...whole.slot.path],
                                                  version: revision(
                                                      access(pass, whole.slot).version,
                                                      whole.slot.path,
                                                  ),
                                              },
                                          ]
                                        : [],
                                },
                            });
                            if (each.kind === 'list') {
                                const { element } = each;
                                if (element.type.tag !== 'flow')
                                    return fail('A loop gives a lens on each element', i.origin);
                                eq(type.read, irCon('List', element.type.read), i.origin);
                                eq(type.write, irCon('List', element.type.write), i.origin);
                                pass.values.set(element.id, part(element.type));
                            } else {
                                const table = type.read;
                                const map = table.tag === 'con' && table.name === 'Map';
                                if (
                                    table.tag !== 'con' ||
                                    !(map || table.name === 'Set') ||
                                    table.args.length !== (map ? 2 : 1)
                                )
                                    return fail('A loop walks the slots of no table', i.origin);
                                // A table has no holes while it is borrowed, so its type stays.
                                eq(type.write, table, i.origin);
                                if (each.value && !map) fail('A set has no values', i.origin);
                                if (each.take) {
                                    const { place, path, permit } = whole.slot;
                                    if (
                                        permit ||
                                        path.length ||
                                        shared.has(place) ||
                                        focusPlaces.has(place) ||
                                        s.slots.get(place)!.borrowed
                                    )
                                        fail('A loop takes from a table it does not own', i.origin);
                                    if (!each.key || (map && !each.value))
                                        fail('A move takes all that a slot holds', i.origin);
                                } else if (!each.key && !each.value)
                                    fail('A loop is given nothing of a slot', i.origin);
                                [each.key, each.value].forEach((given, at) => {
                                    if (!given) return;
                                    const of = table.args[at]!;
                                    if (each.take) {
                                        if (given.type.tag !== 'plain')
                                            return fail('A move gives values', i.origin);
                                        eq(given.type.value, of, i.origin);
                                        pass.values.set(given.id, { type: given.type });
                                    } else {
                                        if (given.type.tag !== 'flow')
                                            return fail('A loop lends parts of a slot', i.origin);
                                        eq(given.type.read, of, i.origin);
                                        eq(given.type.write, of, i.origin);
                                        // The key and the value are lent at once, and ending one
                                        // puts the table back at its type, which must not count
                                        // as a change under the other.
                                        pass.values.set(given.id, part(given.type, false));
                                    }
                                });
                            }
                        }
                        const again = verifyBlock(i.body, pass);
                        if (!i.body.diverges) {
                            eq(plain(again), irCon('Bool'), i.origin);
                            agree(s, [pass], [...s.slots.keys()]);
                            if ([...s.loans].some(([id, loan]) => pass.loans.get(id) !== loan))
                                fail('A loop pass replaces a loan from outside it', i.origin);
                        }
                        break;
                    }
                    case 'trap': {
                        const d = i.diagnostic;
                        if (
                            !d ||
                            typeof d.code !== 'string' ||
                            !d.code ||
                            typeof d.message !== 'string' ||
                            !d.message
                        )
                            fail('A trap needs a diagnostic identity', i.origin);
                        if (
                            d.source &&
                            (!d.source.file ||
                                !d.source.span ||
                                !Number.isSafeInteger(d.source.span.start) ||
                                !Number.isSafeInteger(d.source.span.end) ||
                                d.source.span.start < 0 ||
                                d.source.span.end < d.source.span.start)
                        )
                            fail('Invalid trap source location', i.origin);
                        break;
                    }
                    case 'throw': {
                        const row = thrownBy(plain(take(s, i.value)));
                        leave(s, i.unwind, row, i.origin, !!i.uncaught);
                        break;
                    }
                    case 'try': {
                        validFlow(i.caught.type);
                        if (emitted.has(i.caught.id))
                            fail('Duplicate temporary identity', i.origin);
                        emitted.add(i.caught.id);
                        const surrounding = handler;
                        const here: Handler = {
                            kind: 'try',
                            row: thrownBy(valueType(i.caught.type)),
                            values: new Set(s.values.keys()),
                            loans: new Set(s.loans.keys()),
                            places: new Set(s.slots.keys()),
                            borrows: new Set(s.borrows.keys()),
                            arrivals: [],
                        };
                        const succeeded = clone(s);
                        handler = here;
                        const body = verifyBlock(i.body, succeeded);
                        handler = surrounding;
                        const [first, ...rest] = here.arrivals;
                        const places = [...s.slots.keys()];
                        if (first) agree(first, rest, places);
                        // A body that cannot throw leaves its `catch` unreachable.
                        const caught = first ?? clone(s);
                        caught.values.set(i.caught.id, { type: i.caught.type });
                        const handled = verifyBlock(i.handler, caught);
                        if (!i.body.diverges) feq(body.type, i.out.type);
                        if (!i.handler.diverges) feq(handled.type, i.out.type);
                        // Nor does it say what holds afterwards: nothing leaves by it.
                        const reached = [
                            ...(i.body.diverges ? [] : [succeeded]),
                            ...(!first || i.handler.diverges ? [] : [caught]),
                        ];
                        const [joined = succeeded, ...others] = reached;
                        agree(joined, others, places);
                        s.slots = joined.slots;
                        s.values = joined.values;
                        s.loans = joined.loans;
                        s.held = joined.held;
                        s.borrows = joined.borrows;
                        break;
                    }
                    case 'need': {
                        const held = visible(ambient).entries.get(i.name);
                        if (!held) fail(`Dependency ${i.name} is not available`, i.origin);
                        fits(irPlain(held!), i.out.type);
                        break;
                    }
                    case 'supply': {
                        const value = functionType(plain(take(s, i.value)));
                        supplies(ambient, value.needs, i.origin);
                        const { needs: _, ...supplied } = value;
                        eq(valueType(i.out.type), supplied);
                        break;
                    }
                    case 'widen': {
                        const value = functionType(plain(take(s, i.value)));
                        const out = functionType(valueType(i.out.type));
                        if (
                            value.needs &&
                            (!out.needs || typeKey(value.needs) !== typeKey(out.needs))
                        )
                            fail('Only a function that needs nothing can be given needs');
                        if (!throwsWithin(value.throws, out.throws))
                            fail('Widening cannot lose an error a function throws');
                        effectsFit(value, out, i.origin);
                        const { needs: _, throws: __, ...was } = value;
                        const { needs: ___, throws: ____, ...is } = out;
                        fits(irPlain(was), irPlain(is));
                        break;
                    }
                    case 'inject': {
                        const surrounding = ambient;
                        const entry = { name: i.name, type: plain(take(s, i.value)) };
                        ambient =
                            surrounding.tag === 'variable'
                                ? semanticNeeds([entry], surrounding)
                                : semanticNeeds(
                                      [
                                          entry,
                                          ...(surrounding.tag === 'needs'
                                              ? surrounding.entries
                                              : []),
                                      ],
                                      surrounding.tag === 'needs' ? surrounding.rest : undefined,
                                  );
                        result = verifyBlock(i.body, s);
                        ambient = surrounding;
                        if (!i.body.diverges) feq(result.type, i.out.type);
                        break;
                    }
                    case 'case':
                    case 'case-focus': {
                        const scrutinee = take(s, i.value, i.op === 'case');
                        const borrow = s.borrows.get(i.value);
                        if (borrow && i.out.type.tag !== 'plain')
                            fail('A borrowed match cannot give a lens', i.origin);
                        const owner = i.op === 'case-focus' ? cap(scrutinee) : undefined;
                        const t = owner ? read(s, owner) : plain(scrutinee);
                        if (owner && empty(s, owner).length) fail('Use after move', i.origin);
                        if (!i.cases.length) fail('Empty case');
                        i.cases.forEach((c) => armShape(c.pattern));
                        const domain = coverageDomain(t, owner ? undefined : scrutinee.excluded);
                        if (
                            !coversPatterns(
                                domain,
                                i.cases.flatMap((c) => armPatterns(c.pattern).map(irPattern)),
                            )
                        )
                            fail('Non-exhaustive case patterns', i.origin);
                        const branches = i.cases.map((c, index) => {
                            if (
                                i.out.type.tag === 'plain' &&
                                (c.setup?.length || c.restored?.length)
                            )
                                fail('Owned case edges must use block cleanup');
                            if (
                                [...(c.setup ?? []), ...(c.restored ?? [])].some(
                                    (a) => a.kind !== 'drop-place',
                                )
                            )
                                fail('Branch normalization must only discard places');
                            const branch = clone(s);
                            if (i.op === 'case-focus')
                                enterFocus(
                                    branch,
                                    i.cases[index]!,
                                    i.value,
                                    owner!,
                                    scrutinee.type,
                                );
                            else if (c.pattern.kind === 'others') {
                                eq(c.pattern.type, t);
                                const earlier = i.cases.slice(0, index);
                                narrows(
                                    c.pattern,
                                    earlier.flatMap((a) => armPatterns(a.pattern)),
                                );
                                if (earlier.length !== i.cases.length - 1)
                                    fail('A `...rest` arm must be the last one');
                                pattern(branch, c.pattern.inner, c.pattern.inner.type);
                            } else {
                                armPattern(branch, c.pattern, t);
                                if (c.pattern.kind === 'bind') {
                                    const excluded = coveredConstructors(
                                        domain,
                                        i.cases
                                            .slice(0, index)
                                            .flatMap((a) => armPatterns(a.pattern).map(irPattern)),
                                    );
                                    branch.slots.get(c.pattern.slot.place)!.excluded = new Set([
                                        ...(scrutinee.excluded ?? []),
                                        ...excluded,
                                    ]);
                                }
                            }
                            if (borrow) {
                                if (c.pattern.kind === 'others')
                                    fail('A borrowed match cannot convert what it binds', i.origin);
                                const bound = [...branch.slots.keys()].filter(
                                    (place) => !s.slots.has(place),
                                );
                                bound.forEach((p) => (branch.slots.get(p)!.borrowed = true));
                                branch.borrows.set(i.value, { ...borrow, bound });
                            }
                            const v = verifyBlock(c.body, branch);
                            if (c.body.diverges)
                                return {
                                    state: branch,
                                    result: v,
                                    restored: [],
                                    diverges: true,
                                };
                            if (v.type.tag === 'plain') feq(v.type, i.out.type);
                            else if (!joinsAs(v.type, i.out.type))
                                fail('Value/lens type mismatch', c.body.origin);
                            cleanup(branch, c.setup ?? []);
                            if (v.type.tag === 'plain') {
                                cleanup(branch, c.restored ?? []);
                                for (const place of branch.slots.keys())
                                    if (!s.slots.has(place)) {
                                        if (owns(branch, place))
                                            fail('Case pattern value has no disposal');
                                        branch.slots.delete(place);
                                    }
                            } else eq(read(branch, cap(v)), v.type.read);
                            return { state: branch, result: v, restored: c.restored ?? [] };
                        });
                        const reaching = branches.filter((v) => !v.diverges);
                        if (i.out.type.tag === 'flow' && reaching.length !== branches.length)
                            fail('A lens-valued case cannot throw from an arm', i.origin);
                        if (i.out.type.tag === 'flow') {
                            for (const branch of branches.slice(1))
                                if (
                                    !structuralEqual(
                                        [...branch.state.values.keys()],
                                        [...branches[0].state.values.keys()],
                                    )
                                )
                                    fail('Branch temporary consumption mismatch');
                            s.values = new Map(branches[0].state.values);
                            const refs = branches
                                .flatMap((b) => externalTargets(s, b.state, cap(b.result)))
                                .filter(
                                    (r, index, all) =>
                                        !all.some(
                                            (other, j) =>
                                                other.place === r.place &&
                                                other.permit === r.permit &&
                                                prefix(other.path, r.path) &&
                                                (other.path.length < r.path.length || j < index),
                                        ),
                                );
                            const places = [...s.slots.keys()];
                            mergeStates(
                                s,
                                branches.map((b) => b.state),
                                places,
                            );
                            result.cap = {
                                kind: 'choice',
                                read: i.out.type.read,
                                refs,
                                places,
                                versions: new Map(
                                    [...s.slots].map(([p, slot]) => [p, new Map(slot.version)]),
                                ),
                                baseLoans: [...s.loans.keys()],
                                guards: refs.map((r) => ({
                                    place: r.place,
                                    path: [...r.path],
                                    version: revision(access(s, r).version, r.path),
                                })),
                                arms: branches.map((b) => ({
                                    state: b.state,
                                    cap: cap(b.result),
                                    restored: b.restored,
                                })),
                            };
                            break;
                        }
                        // With every arm throwing nothing follows, and any state will do.
                        const joining = reaching.length ? reaching : branches.slice(0, 1);
                        joining.forEach((b) => forgetFacts(b.state));
                        const first = joining[0]!.state;
                        for (const other of joining.slice(1)) {
                            if (
                                !structuralEqual(
                                    [...first.loans.keys()],
                                    [...other.state.loans.keys()],
                                )
                            )
                                fail('Branch borrow-state mismatch');
                            for (const id of s.slots.keys()) {
                                const a = first.slots.get(id)!,
                                    b = other.state.slots.get(id)!;
                                eq(a.type, b.type);
                                a.version = joinVersions([a.version, b.version]);
                                if (!structuralEqual(pathSet(a.empty), pathSet(b.empty)))
                                    fail('Branch availability was not normalized with edge drops');
                            }
                            if (
                                !structuralEqual(
                                    [...first.values.keys()],
                                    [...other.state.values.keys()],
                                )
                            )
                                fail('Branch temporary consumption mismatch');
                        }
                        for (const other of joining.slice(1))
                            if (
                                !structuralEqual(
                                    [...first.held.keys()],
                                    [...other.state.held.keys()],
                                )
                            )
                                fail('Branch owned-lens state mismatch');
                        s.slots = first.slots;
                        s.values = first.values;
                        s.loans = first.loans;
                        s.held = first.held;
                        s.borrows.delete(i.value);
                        break;
                    }
                    default:
                        fail('Unknown IR operation');
                }
                s.values.set(i.out.id, result);
                localValues.push(i.out.id);
            }
            requireNoneNarrowed([b.result], b.origin);
            const result = take(s, b.result);
            if (b.diverges) {
                const last = b.instructions.at(-1);
                if (!last || !diverges(last) || b.cleanup.length)
                    fail('A block that never returns must end in what throws', b.origin);
                // Nothing runs after it, so what it still holds went out with the throw.
                for (const id of localValues) s.values.delete(id);
                for (const id of s.slots.keys()) if (!oldPlaces.has(id)) s.slots.delete(id);
                return result;
            }
            if (localValues.some((id) => s.values.has(id)))
                fail('Temporary was neither consumed nor explicitly discarded', b.origin);
            const retire = [...s.slots.keys()].filter((id) => !oldPlaces.has(id));
            if (result.type.tag === 'flow')
                result.cap = { kind: 'scope', inner: cap(result), cleanup: b.cleanup, retire };
            else {
                cleanup(s, b.cleanup);
                retire.forEach((id) => {
                    if (s.slots.has(id) && full(s, { place: id, path: [] }))
                        fail('Owned scope value has no disposal');
                    s.slots.delete(id);
                });
            }
            return result;
        };
        for (const f of u.functions) {
            source(f.origin);
            validType(f.type);
            const state = fresh();
            f.captures.forEach((c) => {
                allocate(state, c.place, c.type);
                if (c.lens) state.held.set(c.place, c.lens);
            });
            if (f.parameters.length !== f.type.args.length)
                fail('Function parameter arity mismatch');
            const lensPlaces = new Set<string>();
            const borrows = new Set(program.borrowsShared ? borrowedParameters(f) : []);
            if (f.handed) {
                const lent = program.borrowsShared ? borrowedArguments(f.type) : [];
                if (
                    !f.handed.length ||
                    f.handed.some((n, i) => !lent.includes(n) || n <= (f.handed![i - 1] ?? -1))
                )
                    fail('Only shared parameters are handed over', f.origin);
                if (f !== definedFunction(u))
                    fail('Only a function that calls can name is handed anything', f.origin);
            }
            f.parameters.forEach((p, n) => {
                const argument = f.type.args[n];
                const input = argument.tag === 'flow' ? argument.read : argument.value;
                if (
                    !coversPatterns(semanticDomain(input, program.imports, program.nominalTypes), [
                        irPattern(p.pattern),
                    ])
                )
                    fail('Refutable parameter pattern', f.origin);
                if (argument.tag === 'flow') {
                    if (!p.lensPlace) fail('Missing lens parameter place');
                    allocate(state, p.lensPlace!, argument.read);
                    lensPlaces.add(p.lensPlace!);
                    if (argument.lensMode === 'own')
                        state.held.set(p.lensPlace!, {
                            write: argument.write,
                            effects: argument.effects,
                        });
                    pattern(state, p.pattern, argument.read, p.lensPlace);
                } else {
                    if (p.lensPlace) fail('Plain parameter has a lens place');
                    const before = new Set(state.slots.keys());
                    pattern(state, p.pattern, argument.value);
                    if (borrows.has(n))
                        for (const [place, slot] of state.slots)
                            if (!before.has(place)) slot.borrowed = true;
                }
            });
            ambient = f.type.needs ?? irUnit();
            current = f.type.effects;
            handler = {
                kind: 'function',
                row: f.type.throws,
                values: new Set(),
                loans: new Set(),
                // What the caller owns stays; everything else is the function's to dispose.
                places: new Set(f.parameters.flatMap((p) => (p.lensPlace ? [p.lensPlace] : []))),
                borrows: new Set(),
                lenses: f.parameters.flatMap((p, n) => {
                    const argument = f.type.args[n]!;
                    return p.lensPlace && argument.tag === 'flow' && argument.lensMode !== 'own'
                        ? [{ place: p.lensPlace, write: argument.write }]
                        : [];
                }),
            };
            if ([...lensPlaces, ...f.captures.map((c) => c.place)].some((p) => shared.has(p)))
                fail('A shared place is not a binding of a value', f.origin);
            reading = readOnlyLenses(u, f.body, f);
            const result = verifyBlock(f.body, state);
            handler = nowhere();
            if (f.body.diverges) continue;
            feq(result.type, f.type.result);
            if (result.type.tag === 'plain' && f.type.result.tag === 'plain')
                effectsFit(result.type.value, f.type.result.value, f.origin);
            if (result.type.tag === 'flow') {
                const c = cap(result);
                const escapes = (state: State, c: Cap): boolean => {
                    if (c.kind === 'choice') return c.arms.some((a) => escapes(a.state, a.cap));
                    if (c.kind === 'scope') return escapes(state, c.inner);
                    if (c.kind === 'focus') return escapes(state, c.owner);
                    if (c.kind === 'aslens') return false;
                    if (c.kind === 'tuple' || c.kind === 'constructor')
                        return c.items.some((v) => escapes(state, v));
                    if (c.kind === 'call') return c.effects.some((e) => escapes(state, e.cap));
                    if (c.kind === 'given') return false;
                    const loan = [...state.loans.entries()].find(
                        ([id]) => loans.get(id)!.owners && loans.get(id)!.place === c.slot.place,
                    );
                    return loan ? escapes(state, loan[1].cap) : !lensPlaces.has(c.slot.place);
                };
                if (escapes(state, c)) fail('Lens return escapes owned local storage', f.origin);
                // The caller has each released parameter again from here, so it is as the
                // caller expects it now, and nothing below may reach it. This is checked
                // apart from whatever the checker found that the result holds.
                for (const n of f.type.released ?? []) {
                    const p = f.parameters[n]!,
                        argument = f.type.args[n]!;
                    if (!p.lensPlace || argument.tag !== 'flow')
                        return fail('A released parameter is not a lens', f.origin);
                    const slot = { place: p.lensPlace, path: [] };
                    if (!full(state, slot)) fail('Lens parameter was not restored', f.origin);
                    eq(focus(state, slot), argument.write, f.origin);
                    state.slots.get(p.lensPlace)!.released = true;
                }
                eq(read(state, c), result.type.read);
                // Ending what is returned is its holder's doing, not this function's.
                const write = result.type.write,
                    declared = f.type.result;
                performedBy(declared.tag === 'flow' ? declared.effects : undefined, () =>
                    apply(state, c, write),
                );
            }
            if (state.held.size) fail('An owned lens was neither ended nor moved', f.origin);
            f.parameters.forEach((p, n) => {
                const declared = f.type.args[n];
                if (state.slots.get(p.lensPlace ?? '')?.released) return;
                if (p.lensPlace && !(declared.tag === 'flow' && declared.lensMode === 'own')) {
                    if (!full(state, { place: p.lensPlace, path: [] }))
                        fail('Lens parameter was not restored');
                    const argument = f.type.args[n];
                    if (argument.tag !== 'flow') fail('Lens parameter has no flow contract');
                    eq(
                        focus(state, { place: p.lensPlace, path: [] }),
                        (argument as SemanticFlow & { tag: 'flow' }).write,
                    );
                }
            });
            if (state.loans.size || state.values.size)
                fail('Function has outstanding loans or temporaries');
            for (const [id] of state.slots)
                if (!lensPlaces.has(id) && owns(state, id))
                    fail('Function-owned value has no disposal');
        }
        if (
            u.definition &&
            (u.entry.instructions.length !== 1 ||
                u.entry.instructions[0].op !== 'closure' ||
                u.entry.instructions[0].captures.length)
        )
            fail('A reusable definition must create one closed function');
        ambient = irUnit();
        current = 'any';
        reading = readOnlyLenses(u, u.entry);
        const state = fresh(),
            entry = verifyBlock(u.entry, state);
        if (u.definition && !u.entry.diverges && entry.type.tag === 'plain')
            effectsCover(entry.type.value, u.signature.type);
        // A signature may publish an owned result as shared.
        if (!u.entry.diverges) fits(entry.type, irPlain(u.signature.type));
        if (!u.entry.diverges && (state.loans.size || state.values.size || state.slots.size))
            fail('Entry leaks owned slots, loans, or temporaries');
    }
}

/** The type of the function a definition creates, as its body was checked at. */
/** What takes `methods`, so that they stand where parameters do. */
const methodsType = (methods: readonly SemanticType[]): SemanticType => ({
    tag: 'fn',
    args: methods.map(irPlain),
    result: irPlain({ tag: 'tuple', items: [] }),
});
const bodyType = (u: IRUnit): SemanticType | undefined => definedFunction(u)?.type;

/**
 * For each definition that refers to itself, directly or around a cycle, the definitions on
 * such a cycle with it. This goes by what the bodies use, which nothing else declares.
 */
function recursionGroups(
    defined: ReadonlyMap<string, IRUnit>,
    verified?: VerifiedUnits,
): ReadonlyMap<string, ReadonlySet<string>> {
    const names = [...defined.keys()];
    const index = new Map(names.map((name, i) => [name, i]));
    const edges = [...defined.values()].map((u) =>
        [...(verified?.references(u, referencesOf) ?? referencesOf(u))].flatMap(
            (name) => index.get(name) ?? [],
        ),
    );
    const groups = new Map<string, ReadonlySet<string>>();
    for (const members of stronglyConnected(names.length, (i) => edges[i]!)) {
        if (members.length === 1 && !edges[members[0]!]!.includes(members[0]!)) continue;
        const group = new Set(members.map((i) => names[i]!));
        for (const name of group) groups.set(name, group);
    }
    return groups;
}

/** The definitions that the code of a unit names. */
function referencesOf(u: IRUnit): ReadonlySet<string> {
    const found = new Set<string>();
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        if ('definition' in value && 'arguments' in value) found.add(value.definition as string);
        Object.values(value).forEach(visit);
    };
    visit([u.entry, u.functions]);
    return found;
}
