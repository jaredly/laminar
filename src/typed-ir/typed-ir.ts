import type { DisplayShape } from '../display-shape.ts';
import type { IRScheme } from '../core/ir-scheme.ts';
import type { WordType } from '../scalars.ts';
import { lensFits } from '../core/semantic.ts';
import {
    semanticRecord,
    semanticUnion,
    semanticNeeds,
    needsProperty,
    throwsProperty,
    releasedProperty,
    type BindingRecord,
    type DefinitionId,
    type SemanticFlow,
    type SemanticType,
    type SemanticEffects,
    type Step,
    OPENED,
    UNWRAP,
} from '../frontend/elaborated.ts';
import type { RecordOp } from '../frontend/ast.ts';
import type { Span } from '../diagnostics.ts';
import type { ConstantEntry } from '../constants.ts';
import { constructorDefinition, constructorPrefix } from '../definition-names.ts';
import { child, key, structureKey } from '../keys.ts';

/**
 * The values an instruction reads. `block.result` and the values named by unwind steps are
 * counted separately, so a callee that is also returned or cleaned up is not treated as dead.
 */
export function operands(i: Instruction): readonly ValueId[] {
    switch (i.op) {
        case 'string':
            return i.parts.map((p) => p.value);
        case 'tuple':
        case 'construct':
        case 'variant':
        case 'lens-tuple':
        case 'lens-variant':
        case 'lens-construct':
            return i.items;
        case 'record':
            return i.parts.flatMap((p) =>
                p.kind === 'field'
                    ? p.value
                        ? [p.value]
                        : []
                    : 'value' in p.source
                      ? [p.source.value]
                      : [],
            );
        case 'inject':
        case 'supply':
        case 'widen':
        case 'bind':
        case 'case':
        case 'case-focus':
        case 'throw':
            return [i.value];
        case 'aslens':
            return [i.initial];
        case 'swap':
            return [i.lens, i.value];
        case 'borrow':
            return [i.lens];
        case 'call':
            return [i.callee, ...i.args];
        case 'native':
            return i.args;
        case 'closure':
            return i.captures.map((c) => c.value);
        case 'constant':
        case 'trap':
        case 'need':
        case 'global':
        case 'copy-read':
        case 'borrow-read':
        case 'scalar-read':
        case 'move':
        case 'acquire':
        case 'give':
        case 'try':
        case 'scope':
            return [];
        case 'loop':
            return i.each ? [eachSource(i.each)] : [];
    }
}

/** What a `loop` moves along, one element a run. */
export type LoopEach =
    | { kind: 'list'; list: ValueId; element: IRValue }
    | { kind: 'table'; table: ValueId; key?: IRValue; value?: IRValue; take: boolean };
/** `each` with what a pass is given replaced, by `of`. */
export const mapEach = <T>(
    each: LoopEach,
    of: (value: IRValue) => T,
):
    | { kind: 'list'; list: ValueId; element: T }
    | { kind: 'table'; table: ValueId; key?: T; value?: T; take: boolean } =>
    each.kind === 'list'
        ? { kind: 'list', list: each.list, element: of(each.element) }
        : {
              kind: 'table',
              table: each.table,
              ...(each.key ? { key: of(each.key) } : {}),
              ...(each.value ? { value: of(each.value) } : {}),
              take: each.take,
          };
/** The lens on what a loop goes over. */
export const eachSource = (each: LoopEach): ValueId =>
    each.kind === 'list' ? each.list : each.table;
/** What a run is given, the key of a table ahead of its value. */
export const eachElements = (each: LoopEach): IRValue[] =>
    each.kind === 'list'
        ? [each.element]
        : [each.key, each.value].filter((part): part is IRValue => !!part);

export type ValueId = string;
export type EncodedNumber = number | { number: 'NaN' | 'Infinity' | '-Infinity' | '-0' };
/** An `Int`, as digits: it can be outside what a JSON number holds exactly. */
export type EncodedInt = { int: string };
/** A `Char`, which is not a `String` one character long. */
export type EncodedChar = { char: string };
/** A `U8`, `U32` or `U64`, as digits. */
export type EncodedWord = { word: string; type: WordType };
export const isEncodedWord = (value: unknown): value is EncodedWord =>
    !!value && typeof value === 'object' && 'word' in value;
/** A number or `Char` literal or pattern. */
export type EncodedLiteral = EncodedNumber | EncodedInt | EncodedChar | EncodedWord;
export const isEncodedChar = (value: unknown): value is EncodedChar =>
    !!value && typeof value === 'object' && 'char' in value;
/** A `Char` as the reference evaluator holds one: a Unicode scalar value. */
export type CharValue = { kind: 'char'; code: number };
/** An unsigned word as the reference evaluator holds one, so it is not taken for an `Int`. */
export type WordValue = { kind: 'word'; type: WordType; value: bigint };
export const encodeInt = (value: bigint): EncodedInt => ({ int: String(value) });
export const isEncodedInt = (value: unknown): value is EncodedInt =>
    !!value && typeof value === 'object' && 'int' in value;
/** An `Int` is a `bigint` and a `Float` a `number`. */
export const decodeLiteral = (value: EncodedLiteral): number | bigint | CharValue | WordValue =>
    isEncodedWord(value)
        ? { kind: 'word', type: value.type, value: BigInt(value.word) }
        : isEncodedChar(value)
          ? { kind: 'char', code: value.char.codePointAt(0)! }
          : isEncodedInt(value)
            ? BigInt(value.int)
            : decodeNumber(value);
export function encodeNumber(value: number): EncodedNumber {
    return Number.isNaN(value)
        ? { number: 'NaN' }
        : value === Infinity
          ? { number: 'Infinity' }
          : value === -Infinity
            ? { number: '-Infinity' }
            : Object.is(value, -0)
              ? { number: '-0' }
              : value;
}
export function decodeNumber(value: EncodedNumber): number {
    return typeof value === 'number'
        ? value
        : value.number === 'NaN'
          ? NaN
          : value.number === 'Infinity'
            ? Infinity
            : value.number === '-Infinity'
              ? -Infinity
              : -0;
}
/**
 * A step to a field, by name. `of` is the record that it is a field of, its names and row, with
 * nothing for what the fields hold: record erasure makes the step a position from it. It is on the
 * step so that no pass that copies, slices or joins paths can leave it behind. Two steps are the
 * same if they name the same field.
 */
export type FieldStep = { field: string; of: SemanticType };
/** `Step`, as the IR has it. `UNWRAP` needs no type, as it is always position 0. */
export type IRStep = number | typeof UNWRAP | FieldStep;
export const stepName = (step: IRStep | Step): Step =>
    typeof step === 'object' ? step.field : step;
export const pathNames = (path: readonly (IRStep | Step)[]): Step[] => path.map(stepName);
export const sameStep = (a: IRStep | Step, b: IRStep | Step | undefined): boolean =>
    b !== undefined && stepName(a) === stepName(b);
/** Whether the place at `path` is at or holds the one at `other`. */
export const pathPrefix = (path: readonly IRStep[], other: readonly IRStep[]): boolean =>
    path.length <= other.length && path.every((step, n) => sameStep(step, other[n]));
export const pathsOverlap = (a: readonly IRStep[], b: readonly IRStep[]): boolean =>
    pathPrefix(a, b) || pathPrefix(b, a);
export type SlotRef = { place: string; path: IRStep[]; permit?: string };
/** A binding of a unit: its path has what record erasure needs on its steps. */
export type IRBinding = Omit<BindingRecord, 'path' | 'records'> & {
    path: IRStep[];
};
/** A path in specialized IR, where records are gone and every step is a position. */
export const positions = (path: IRStep[]): number[] => path as number[];
export type IRPattern = { type: SemanticType } & (
    | { kind: 'bind'; slot: SlotRef }
    | { kind: 'drop' }
    | { kind: 'literal'; value: EncodedLiteral | boolean | string }
    | { kind: 'tuple'; items: IRPattern[] }
    /**
     * Matches a record by field name. Without `rest`, the unnamed fields are dropped, or in a
     * lens pattern left alone. Specialization turns it into a tuple pattern.
     */
    | { kind: 'record'; fields: { name: string; pattern: IRPattern }[]; rest?: IRPattern }
    | { kind: 'constructor'; name: string; items: IRPattern[]; instance: Instance }
    /** A case of a structural union. Specialization turns it into a constructor pattern. */
    | { kind: 'variant'; name: string; items: IRPattern[] }
    /**
     * A case arm that binds, at a narrower structural union, what earlier arms leave: its type
     * is the whole union, `inner`'s the one without the cases in `excluded`. Specialization
     * turns it into a conversion.
     */
    | { kind: 'others'; excluded: string[]; inner: IRPattern }
);
/**
 * What an arm matches: one pattern, or several tried in order, the first of which that matches
 * goes on to the arm's one body. Each binds the same places at the same types, so the body does
 * not depend on which it was, and drops what else it matched. In a focus arm they bind parts of
 * the arm's view instead: see `FocusArm`. Only an arm has several patterns, never a part of one.
 */
export type IRArmPattern =
    | IRPattern
    | { kind: 'or'; type: SemanticType; alternatives: IRPattern[] };
/** The patterns of an arm, in the order they are tried. */
export const armPatterns = (p: IRArmPattern): readonly IRPattern[] =>
    p.kind === 'or' ? p.alternatives : [p];
/** `p` with `f` applied to each of its patterns. */
export const mapArmPattern = (
    p: IRArmPattern,
    f: (p: IRPattern, at: number) => IRPattern,
): IRArmPattern =>
    p.kind === 'or' ? { ...p, alternatives: p.alternatives.map((q, at) => f(q, at)) } : f(p, 0);
/** What a pattern binds, in the order it does. */
export const patternBinders = (p: IRPattern): (IRPattern & { kind: 'bind' })[] => {
    switch (p.kind) {
        case 'bind':
            return [p];
        case 'tuple':
        case 'constructor':
        case 'variant':
            return p.items.flatMap(patternBinders);
        case 'record':
            return subpatterns(p).flatMap(patternBinders);
        case 'others':
            return patternBinders(p.inner);
        default:
            return [];
    }
};
/** `p` binding nothing. */
export const unboundPattern = (p: IRPattern): IRPattern => {
    switch (p.kind) {
        case 'bind':
            return { kind: 'drop', type: p.type };
        case 'tuple':
        case 'constructor':
        case 'variant':
            return { ...p, items: p.items.map(unboundPattern) };
        case 'record':
            return {
                ...p,
                fields: p.fields.map((f) => ({
                    name: f.name,
                    pattern: unboundPattern(f.pattern),
                })),
            };
        default:
            return p;
    }
};
/** The patterns nested directly in a record pattern. */
export const subpatterns = (p: IRPattern & { kind: 'record' }): IRPattern[] => [
    ...p.fields.map((f) => f.pattern),
    ...(p.rest ? [p.rest] : []),
];
export type Instance = {
    /** A clause callee, resolved by specialization using the enclosing evidence. */
    constraint?: number;
    evidence?: Instance[];
    /** Of evidence only: the variables it binds, which each use of the method fills in. */
    each?: string[];
    definition: DefinitionId;
    arguments: { parameter: string; type: SemanticType }[];
    type: SemanticType;
    /** On a specialized `assertEqual`: how a failure spells its operands. */
    display?: DisplayShape;
};
export type IRValue = { id: ValueId; type: SemanticFlow };
export type RecordPart =
    | {
          kind: 'spread';
          source: { slot: SlotRef } | { value: ValueId };
          /** What the source holds when it is taken; emptied parts are unit. */
          type: SemanticType;
      }
    | { kind: 'field'; op: RecordOp; name: string; value?: ValueId };
export type Cleanup =
    | { kind: 'drop-place'; slot: SlotRef }
    /** Run the restore of the owned lens held in this place: a `mut ~` parameter or capture. */
    | { kind: 'end'; slot: SlotRef }
    | { kind: 'release'; loan: string }
    | { kind: 'restored'; slot: SlotRef; type: SemanticType };
export type IRBlock = {
    origin: string;
    instructions: Instruction[];
    result: ValueId;
    cleanup: Cleanup[];
    /** The block ends in something that always throws, so nothing follows it. */
    diverges?: true;
};
/**
 * One thing done on the way out of a scope when an error is thrown: a cleanup, or giving up a
 * temporary that nothing will now use. A temporary lens is ended with what it holds.
 */
export type UnwindStep = Cleanup | { kind: 'discard'; value: ValueId };
type Output = { origin: string; out: IRValue };
/** A fatal compiler-recovery diagnostic, not a checked language exception. */
export type TrapDiagnostic = {
    code: string;
    message: string;
    source?: { file: string; span: Span };
};
export type Instruction =
    | (Output & { op: 'constant'; value: EncodedLiteral | boolean | null })
    | (Output & { op: 'string'; head: string; parts: { value: ValueId; tail: string }[] })
    | (Output & { op: 'tuple'; items: ValueId[] })
    /**
     * A record update: the parts apply in order to an empty record. A spread takes its source,
     * a value or a place whose emptied fields a later part removes or replaces. Specialization
     * expands it into moves and a tuple.
     */
    | (Output & { op: 'record'; parts: RecordPart[] })
    /** A copy of the visible entry `name` of what the enclosing function needs. */
    | (Output & { op: 'need'; name: string })
    /** Run `body` needing `name` too: the value goes in front, hiding any other of that name. */
    | (Output & { op: 'inject'; name: string; value: ValueId; body: IRBlock })
    /** Supply a function what it needs, from here: the result needs nothing. */
    | (Output & { op: 'supply'; value: ValueId })
    /** The converse: a function that needs nothing, as one with needs, which it ignores. */
    | (Output & { op: 'widen'; value: ValueId })
    | (Output & { op: 'construct'; name: string; items: ValueId[]; instance: Instance })
    /** A case of a structural union. Specialization turns it into a `construct`. */
    | (Output & { op: 'variant'; name: string; items: ValueId[] })
    | (Output & { op: 'global'; instance: Instance })
    /**
     * A native called directly, with its arguments already evaluated in order. The same
     * language operation as a `global` native plus a `call` of it, without materializing the
     * first-class native value. `instance` fixes the operation and its dictionary
     * instantiation; this form neither implies purity nor authorizes moving the call.
     */
    | (Output & {
          op: 'native';
          instance: Instance;
          args: ValueId[];
          share?: true;
          unwind?: UnwindStep[];
          /** This call cannot be caught: no enclosing `try` names its cases. It reports and aborts. */
          uncaught?: true;
          /** The compiler has seen that this call throws nothing. Such a call is also `uncaught`. */
          throwsNothing?: true;
      })
    | (Output & { op: 'move'; slot: SlotRef })
    | (Output & { op: 'acquire'; slot: SlotRef })
    /** Non-consuming copy snapshot at this sequencing point, including the ordinary
     * fullness observation. `copy` retains the verified dup instance for expansion;
     * copy-read preserves the full language copy, including generic/aggregate/closure copies.
     * scalar-read additionally proves scalar identity in the TS representation.
     * The slot reference owns no restoration, even for an incoming/scoped source. */
    | (Output & { op: 'scalar-read' | 'copy-read'; slot: SlotRef; copy: Instance })
    /**
     * The shared value in a place, without a reference of its own. Only a `case` may take it,
     * or a call that borrows this argument (`borrowedArguments`). Until that ends, nothing
     * moves, writes or drops the place, and what the arms bind is borrowed too: its scope does
     * not drop it. Keeping either takes a `copy-read`. `src/optimized-ir/borrow.ts` makes
     * these, in specialized programs.
     */
    | (Output & { op: 'borrow-read'; slot: SlotRef })
    | (Output & { op: 'lens-tuple'; items: ValueId[] })
    /**
     * A constructor of lenses: a tag plus one lens per field, with no storage of its own.
     * `instance` is the constructor at the fields' read types and `writeInstance` at their
     * write types; `out` is a lens from the first result type to the second. Over a
     * multi-constructor type `out` is not replaceable.
     */
    /** A constructor of lenses into a structural union. Specialization turns it into one. */
    | (Output & { op: 'lens-variant'; name: string; items: ValueId[] })
    | (Output & {
          op: 'lens-construct';
          name: string;
          items: ValueId[];
          instance: Instance;
          writeInstance: Instance;
      })
    | (Output & {
          op: 'aslens';
          initial: ValueId;
          backing: string;
          /**
           * The outer bindings the cleanup names, locked while the lens lives. `unreached`:
           * only code after something that always throws named it, and lowering dropped that.
           */
          holds: (SlotRef & { unreached?: true })[];
          cleanup: IRBlock;
      })
    | (Output & { op: 'swap'; lens: ValueId; value: ValueId })
    /**
     * Take an owned lens out of whatever holds it, a scope's loan or a place, without restoring
     * it. Its restore leaves with the value, which a `mut ~` argument or a capture consumes.
     */
    | (Output & { op: 'give'; from: { loan: string } | { place: string } })
    /**
     * `share` marks the read of a plain binding: the result is shared storage (the out type's
     * mode is `shared`) instead of a fresh owned copy. A backend may alias it; until then it
     * is still a `dup`.
     */
    /**
     * `unwind` is there when the callee may throw: what to do, newest first, before the error
     * reaches the nearest enclosing `try` or leaves the function. The callee's own lens
     * arguments are ended first, as after a return.
     */
    | (Output & {
          op: 'call';
          callee: ValueId;
          args: ValueId[];
          share?: true;
          /**
           * This call reads the constant defined by this unit (`IRUnit.constant`): the callee
           * takes no arguments, and `out` is the value read, at the type it is used at. Until
           * constants are finalized the read still runs the initializer, as any call.
           */
          constant?: DefinitionId;
          /** The callee is known, and this is its `IRFunction.handed`. */
          handed?: number[];
          unwind?: UnwindStep[];
          /** This call cannot be caught: no enclosing `try` names its cases. It reports and aborts. */
          uncaught?: true;
          /** The compiler has seen that this call throws nothing. Such a call is also `uncaught`. */
          throwsNothing?: true;
      })
    /**
     * Stop fatally with a stable diagnostic. `out` is only the block's nominal result: it has
     * no runtime value or storage representation and no checked-error unwind follows.
     */
    | (Output & { op: 'trap'; diagnostic: TrapDiagnostic })
    /** Throw the union `value`. The instruction's output is never produced. */
    | (Output & {
          op: 'throw';
          value: ValueId;
          unwind: UnwindStep[];
          /** This throw cannot be caught: no enclosing `try` names its cases. It reports and aborts. */
          uncaught?: true;
      })
    /**
     * Run `body`. An error thrown in it and not caught further in is bound to `caught`, a
     * union of everything `body` can throw, and `handler` runs. Both give the result.
     * `masked` marks a cleanup that may wait: a task cancelled during `body` is told only after it.
     */
    | (Output & {
          op: 'try';
          body: IRBlock;
          caught: IRValue;
          handler: IRBlock;
          masked?: true;
      })
    | (Output & { op: 'closure'; function: string; captures: { place: string; value: ValueId }[] })
    | (Output & { op: 'scope'; body: IRBlock })
    /**
     * Run `body` again and again until it gives `false`, then give unit. Each run finds and leaves
     * the places and loans around it the same. A throw leaves the loop.
     *
     * With `each` of a list, a run is given as `element` a lens on the next element of the list
     * that the lens `list` is of, and there is none after the last. The run borrows it and ends
     * that loan. No other instruction can move a lens along a list from one run to the next.
     *
     * With `each` of a table, the lens `table` is of a `Map` or a `Set`, and a run is given the
     * next occupied slot, in ascending slot order. A `Set` has a key and no value. Without `take`,
     * `key` is a lens that only reads the slot's key and `value` a lens on its value: the two are
     * disjoint, and a part that is not asked for is absent. Ending either leaves it in the table.
     * With `take`, both are owned values moved out of the slot, which is left empty, and the table
     * is one that the loop owns. Every part is then given, so that the code here disposes it. A
     * throw leaves the slots not yet come to in the table.
     */
    | (Output & { op: 'loop'; body: IRBlock; each?: LoopEach })
    | (Output & {
          op: 'case';
          value: ValueId;
          cases: {
              pattern: IRArmPattern;
              body: IRBlock;
              setup?: Cleanup[];
              restored?: Cleanup[];
          }[];
      })
    /**
     * A borrowed match (docs/done/focus-spec.md): `value` is the owner's lens, which is
     * never emptied. The arm that matches borrows a view of its fields until its body
     * releases the arm's loan, which writes the view back into the owner.
     */
    | (Output & { op: 'case-focus'; value: ValueId; cases: FocusArm[] })
    | { op: 'bind'; origin: string; value: ValueId; pattern: IRPattern }
    | { op: 'borrow'; origin: string; loan: string; lens: ValueId };
export type FocusArm = {
    /**
     * Matched against what the owner holds. One pattern binds nothing: the view has every part it
     * passes over (`focusPatternView`). Of several, each passes over something else, so the view
     * is only of what they all name: each binds slots of `place`, which say where in the view that
     * part of the owner is. The view is that part itself if its slot has no path, and else a tuple
     * of them. A `_` part is not in the view and stays in the owner, or, where the end of the arm
     * builds the owner's value again, is kept for that.
     */
    pattern: IRArmPattern;
    /**
     * The same tree, and the same slots, at the types the arm leaves behind. Of several patterns,
     * the one that puts the view back is the one that matched. They all leave the same type.
     */
    written: IRArmPattern;
    /** Where the view is while the arm runs. */
    place: string;
    /** The loan on the view, which the body releases. */
    loan: string;
    body: IRBlock;
    setup?: Cleanup[];
    restored?: Cleanup[];
};
/** A semantic source path, before representation/layout lowering. Constructor
 * fields are distinct from tuple positions and record names. */
export type FocusPathStep = number | string | { constructor: string; field: number };
export type FocusPatternView = {
    type: SemanticType;
    fields: { source: FocusPathStep[]; view: number[]; type: SemanticType }[];
    preserved: { path: FocusPathStep[]; kind: 'tag' | 'literal' | 'omitted'; value?: unknown }[];
    /** Partial/open records cannot be reconstructed as the same complete value. */
    complete: boolean;
};
/** The single semantic pattern-to-view mapping. A one-field constructor unwraps;
 * tuples and records retain their product positions, including literal unit slots.
 * `others` borrows the whole value, rather than narrowing its representation. */
export function focusPatternView(p: IRPattern): FocusPatternView {
    const fields: FocusPatternView['fields'] = [];
    const preserved: FocusPatternView['preserved'] = [];
    let complete = true;
    const walk = (p: IRPattern, source: FocusPathStep[], view: number[]): SemanticType => {
        switch (p.kind) {
            case 'drop':
            case 'bind':
            case 'others':
                fields.push({ source, view, type: p.type });
                return p.type;
            case 'literal':
                preserved.push({ path: source, kind: 'literal', value: p.value });
                return { tag: 'tuple', items: [] };
            default: {
                const parts = p.kind === 'record' ? p.fields.map((f) => f.pattern) : p.items;
                const wrapped = p.kind === 'constructor' || p.kind === 'variant';
                if (wrapped) preserved.push({ path: source, kind: 'tag', value: p.name });
                if (p.kind === 'record') {
                    if (p.type.tag !== 'record' || p.type.rest || p.rest) complete = false;
                    if (p.type.tag === 'record')
                        for (const field of p.type.fields)
                            if (!p.fields.some((f) => f.name === field.name)) {
                                complete = false;
                                preserved.push({ path: [...source, field.name], kind: 'omitted' });
                            }
                }
                const types = parts.map((part, n) =>
                    walk(
                        part,
                        [
                            ...source,
                            p.kind === 'record'
                                ? p.fields[n]!.name
                                : wrapped
                                  ? { constructor: p.name, field: n }
                                  : n,
                        ],
                        wrapped && parts.length === 1 ? view : [...view, n],
                    ),
                );
                return wrapped && types.length === 1 ? types[0]! : { tag: 'tuple', items: types };
            }
        }
    };
    const type = walk(p, [], []);
    return { type, fields, preserved, complete };
}
/** What a focus borrows; also used by typed verification and reference execution. */
export const focusViewType = (p: IRArmPattern): SemanticType => {
    if (p.kind !== 'or') return focusPatternView(p).type;
    const parts = patternBinders(p.alternatives[0]!);
    if (parts.length === 1 && !parts[0]!.slot.path.length) return parts[0]!.type;
    const items: SemanticType[] = [];
    for (const { slot, type } of parts) items[slot.path[0] as number] = type;
    return { tag: 'tuple', items };
};
/** The blocks an instruction holds. */
export function nestedBlocks(i: Instruction): IRBlock[] {
    switch (i.op) {
        case 'scope':
        case 'loop':
        case 'inject':
            return [i.body];
        case 'aslens':
            return [i.cleanup];
        case 'case':
        case 'case-focus':
            return i.cases.map((c) => c.body);
        case 'try':
            return [i.body, i.handler];
        default:
            return [];
    }
}
export type IRFunction = {
    id: string;
    origin: string;
    type: SemanticType & { tag: 'fn' };
    /** `lens`: the capture is an owned lens focusing `type`, which must end holding `write`. */
    captures: {
        place: string;
        type: SemanticType;
        lens?: { write: SemanticType; effects?: SemanticEffects };
    }[];
    parameters: { pattern: IRPattern; lensPlace?: string }[];
    /**
     * The shared parameters, by position, that this function owns though its type says that it
     * borrows them: a call that names the function gives it a reference to each. A call that does
     * not, as through a function value, lends them as ever, and a wrapper adds the reference.
     * `src/optimized-ir/handed.ts` decides, in specialized programs. Absent when there are none.
     */
    handed?: number[];
    /** The body of a loop over a user type, whose closure is `visit` in the call of a walker. */
    loop?: true;
    body: IRBlock;
};
/** The function that a definition makes, which a `global` of it stands for. */
export function definedFunction(u: IRUnit): IRFunction | undefined {
    const made = u.entry.instructions[0];
    return made?.op === 'closure' ? u.functions.find((f) => f.id === made.function) : undefined;
}
export type IRUnit = {
    id: string;
    definition?: string;
    /**
     * The definition is a constant: its function takes no arguments and gives the value, which
     * is evaluated at compile time (`src/eval-constants.ts`) or reused from the session.
     */
    constant?: true;
    /**
     * An instance of a definition with a `where` clause, whose calls of the clause's methods
     * are now of members (`resolveMethodEvidence`). Its effect sets are still those of the
     * clause, so they are no longer checked: the unit it was made from was.
     */
    methodsResolved?: true;
    signature: Pick<
        IRScheme,
        'quantified' | 'bounds' | 'rows' | 'callsOnce' | 'constraints' | 'type'
    >;
    origins: { id: string; loc?: number; sourceId?: string }[];
    bindings: IRBinding[];
    loans: {
        id: string;
        place: string;
        path: IRStep[];
        parent?: string;
        owners?: SlotRef[];
    }[];
    /**
     * Places of shared values that some lens is of (`Elaboration.shared`). Other holders may
     * see what they hold, so nothing writes them or moves out of them, a loan does not lock
     * them, and ending a lens of one puts nothing back: see `readOnlyLenses`.
     */
    shared?: readonly string[];
    functions: IRFunction[];
    entry: IRBlock;
};
// `IRScheme` is defined beside `importScheme` in core, so the runtime services and lowering
// share it without importing each other; re-exported here for existing import sites.
export type { IRScheme } from '../core/ir-scheme.ts';
/**
 * What lowering asks of a program's imports. An array answers by scanning. An index answers by
 * lookup, and the unit cache (`src/unit-cache.ts`) uses one that records what was asked, so that
 * a cached lowered unit can be checked against the imports it is wanted with.
 */
export interface SchemeSource {
    /** The first import for `definition`. */
    scheme(definition: string): IRScheme | undefined;
    /** The tags of the constructors that make the nominal type `name`, in declared order. */
    constructors(name: string): string[];
}
export type Schemes = readonly IRScheme[] | SchemeSource;
const isSource = (imports: Schemes): imports is SchemeSource => !Array.isArray(imports);
/** The import for `definition`. */
export const findScheme = (imports: Schemes, definition: string): IRScheme | undefined =>
    isSource(imports)
        ? imports.scheme(definition)
        : (imports as readonly IRScheme[]).find((i) => i.definition === definition);
/**
 * `definition` used at `args`, one type for each of its quantified variables, or `undefined` if
 * the imports have no such definition or it quantifies a different number.
 */
export function specializeScheme(
    imports: Schemes,
    definition: string,
    args: readonly SemanticType[],
): Instance | undefined {
    const scheme = findScheme(imports, definition);
    if (!scheme || scheme.quantified.length !== args.length) return undefined;
    const filled = new Map(scheme.quantified.map((parameter, i) => [parameter, args[i]!]));
    return {
        definition,
        arguments: scheme.quantified.map((parameter, i) => ({ parameter, type: args[i]! })),
        type: mapSemantic(scheme.type, (id) => filled.get(id)),
    };
}
/** The tags of the constructors that make the nominal type `name`, in declared order. */
export const constructorsOfType = (imports: Schemes, name: string): string[] => {
    if (isSource(imports)) return imports.constructors(name);
    const prefix = constructorPrefix(name);
    return (imports as readonly IRScheme[]).flatMap((i) =>
        i.definition.startsWith(prefix) ? [i.definition.slice(prefix.length)] : [],
    );
};
/**
 * What the case `tag` of the nominal type `type` holds, as the program's constructors say,
 * with the type's arguments filled in.
 */
export function nominalCase(
    imports: Schemes,
    type: SemanticType & { tag: 'con' },
    tag: string,
): SemanticType[] | undefined {
    const scheme = findScheme(imports, constructorDefinition(type.name, tag))?.type;
    if (scheme?.tag !== 'fn' || scheme.result.tag !== 'plain' || scheme.result.value.tag !== 'con')
        return undefined;
    const filled = new Map(
        scheme.result.value.args.flatMap((a, i) =>
            a.tag === 'variable' ? [[a.id, type.args[i]!] as const] : [],
        ),
    );
    return scheme.args.map((a) =>
        mapSemantic((a as SemanticFlow & { tag: 'plain' }).value, (id) => filled.get(id)),
    );
}
/**
 * Whether `step` goes from a nominal type to the one value it wraps, as `UNWRAP` or, once record
 * erasure has made it one, position 0. It does where the type has the one case named like it,
 * and the type is returned as it is whole.
 */
export function wrapperStep(
    imports: Schemes,
    type: SemanticType,
    step: Step,
): { whole: SemanticType & { tag: 'con' }; held: SemanticType } | undefined {
    if ((step !== UNWRAP && step !== 0) || type.tag !== 'con') return undefined;
    if (type.name === OPENED) {
        const [whole, held] = type.args;
        return whole?.tag === 'con' && held ? { whole, held } : undefined;
    }
    const cases = constructorsOfType(imports, type.name);
    if (cases.length !== 1 || cases[0] !== type.name) return undefined;
    const held = nominalCase(imports, type, type.name);
    return held?.length === 1 ? { whole: type, held: held[0]! } : undefined;
}
/**
 * The type of a place of type `type`, a wrapper, once what it holds is `held`: its own type
 * if nothing under it differs, and the opened one otherwise.
 */
export function rewrapped(
    imports: readonly IRScheme[],
    whole: SemanticType & { tag: 'con' },
    held: SemanticType,
): SemanticType {
    const pristine = nominalCase(imports, whole, whole.name)![0]!;
    return typeKey(pristine) === typeKey(held) ? whole : irCon(OPENED, whole, held);
}
/** Nominal properties that exist independently of constructors, including empty namespaces. */
export type IRNominalType = {
    name: string;
    parameters: number;
    cases: string[];
    linear?: true;
    opaque?: true;
    /** A platform-owned resource, authorized by the selected package for the foreign boundary. */
    resource?: true;
    deriveEq?: { loc: number };
};
export type TypedProgram = {
    runtimeAuthority?: import('../runtime-services.ts').RuntimeAuthority;
    /**
     * Source aliases for target presentation; never consulted by semantic checking. `name` is the
     * qualified source name and `identity` the declaration identity. Covers union aliases, and
     * non-generic record and nominal aliases without functions.
     */
    typeAliases?: { name: string; identity: string; type: SemanticType }[];
    schemaVersion: 1;
    /**
     * What the program promises. `checked`: it is what lowering made of the checker's output, so
     * every unit keeps the ownership the checker gave it. `specialized`: it is an instance graph
     * from `src/specialize/`, whose units may share one instance between types that differ only in
     * ownership. Passes that copy a program keep its phase; nothing else may tell the two apart.
     */
    phase: 'checked' | 'specialized';
    ints?: 'default' | 'exact';
    /** `eraseEffects` has run, so the types no longer say what anything performs. */
    effectsErased?: true;
    /**
     * Calls borrow their shared arguments (`borrowedArguments` in `place-semantics.ts`), and
     * functions do not drop them. `src/optimized-ir/borrow.ts` sets this, once, on every
     * specialized program. Before it, a function owns each argument and drops it.
     */
    borrowsShared?: true;
    nominalTypes?: IRNominalType[];
    imports: IRScheme[];
    units: IRUnit[];
    /**
     * The value of every constant of the program, evaluated once at compile time
     * (`src/finalize-constants.ts`), present once constants are finalized. A unit marked
     * `constant` then only builds its entry's value, and a read of a scalar one is a literal.
     */
    constants?: readonly ConstantEntry[];
};

export const irPlain = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value });
export const irUnit = (): SemanticType => ({ tag: 'tuple', items: [] });
export const irCon = (name: string, ...args: SemanticType[]): SemanticType => ({
    tag: 'con',
    name,
    args,
});

export function mapSemantic(
    type: SemanticType,
    variable: (id: string) => SemanticType | undefined,
): SemanticType {
    switch (type.tag) {
        case 'variable':
            return variable(type.id) ?? type;
        case 'con':
            return { ...type, args: type.args.map((t) => mapSemantic(t, variable)) };
        case 'tuple':
            return { ...type, items: type.items.map((t) => mapSemantic(t, variable)) };
        case 'record':
            return semanticRecord(
                type.fields.map((f) => ({ name: f.name, type: mapSemantic(f.type, variable) })),
                type.rest && mapSemantic(type.rest, variable),
            );
        case 'union':
            return semanticUnion(mapSemantic(type.row, variable));
        case 'fn':
            return {
                tag: 'fn',
                args: type.args.map((t) => mapSemanticFlow(t, variable)),
                result: mapSemanticFlow(type.result, variable),
                ...(type.capture ? { capture: type.capture } : {}),
                ...needsProperty(type.needs && mapSemantic(type.needs, variable)),
                ...throwsProperty(type.throws && mapSemantic(type.throws, variable)),
                ...releasedProperty(type.released),
                ...(type.effects ? { effects: type.effects } : {}),
            };
        case 'needs':
            return semanticNeeds(
                type.entries.map((e) => ({ name: e.name, type: mapSemantic(e.type, variable) })),
                type.rest && mapSemantic(type.rest, variable),
            );
    }
}
export function mapSemanticFlow(
    type: SemanticFlow,
    variable: (id: string) => SemanticType | undefined,
): SemanticFlow {
    const permission =
        type.tag === 'flow' && type.replaceability
            ? mapSemantic(type.replaceability, variable)
            : undefined;
    const flag = permission?.tag === 'con' ? permission.name : undefined;
    return type.tag === 'plain'
        ? { ...type, value: mapSemantic(type.value, variable) }
        : {
              tag: 'flow',
              read: mapSemantic(type.read, variable),
              write: mapSemantic(type.write, variable),
              ...(type.replaceable === false || flag === '$fixed'
                  ? { replaceable: false as const }
                  : {}),
              ...(permission && flag !== '$fixed' && flag !== '$replaceable'
                  ? { replaceability: permission }
                  : {}),
              ...(type.lensMode ? { lensMode: type.lensMode } : {}),
              ...(type.effects ? { effects: type.effects } : {}),
          };
}
/**
 * Remove every effect set, in place, saying whether there was one. Effects change nothing
 * about a compiled program, so nothing from preparation onwards may tell types apart by them.
 */
export function eraseEffects(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false;
    const node = value as Record<string, unknown>;
    let erased = false;
    if (node.effects && Array.isArray((node.effects as { includes?: unknown }).includes)) {
        delete node.effects;
        erased = true;
    }
    for (const [key, child] of Object.entries(node))
        if (key !== 'runtimeAuthority') erased = eraseEffects(child) || erased;
    return erased;
}
/** A type as text, with everything it says except effects. */
export const withoutEffects = (type: unknown): string | undefined =>
    type === undefined ? undefined : structureKey(type, (name) => name === 'effects');
/**
 * Types are structural; property insertion order, solver-local identities and effects do not
 * participate. So no specialization or layout depends on what a function performs.
 */
export function typeKey(type: SemanticType): string {
    switch (type.tag) {
        case 'variable':
            return key('variable', type.id, type.rigid);
        case 'con':
            return key('con', type.name, ...type.args.map((arg) => child(typeKey(arg))));
        case 'tuple':
            return key('tuple', ...type.items.map((item) => child(typeKey(item))));
        case 'record':
            return key(
                'record',
                ...type.fields.flatMap((field) => [field.name, child(typeKey(field.type))]),
                type.rest ? child(typeKey(type.rest)) : null,
            );
        case 'union':
            return key('union', child(typeKey(type.row)));
        case 'fn':
            return key(
                'fn',
                ...type.args.map((arg) => child(positionKey(arg))),
                child(positionKey(type.result)),
                type.needs ? child(typeKey(type.needs)) : null,
                type.throws ? child(typeKey(type.throws)) : null,
                // Only where there is one, so that other identities are what they were.
                ...(type.released ? [child(key('released', ...type.released))] : []),
            );
        case 'needs':
            return key(
                'needs',
                ...type.entries.flatMap((entry) => [entry.name, child(typeKey(entry.type))]),
                type.rest ? child(typeKey(type.rest)) : null,
            );
    }
}
/** Whether the whole value of a lens can be replaced, as far as that is known. */
const permissionKey = (type: SemanticFlow & { tag: 'flow' }): string =>
    key(
        'permission',
        type.replaceable === false,
        type.replaceability ? child(typeKey(type.replaceability)) : null,
    );
/**
 * A lens that is only read is passed on just as one that is written, so `~A` and `mut ~A` are
 * one here: see `ownershipKey`. An owned one is not, being its holder's to end.
 */
export const flowKey = (type: SemanticFlow): string =>
    type.tag === 'plain'
        ? key('value', child(typeKey(type.value)))
        : key(
              'lens',
              child(permissionKey(type)),
              type.lensMode === 'own',
              child(typeKey(type.read)),
              child(typeKey(type.write)),
          );
/**
 * A position of a function type. Whether the whole value of its lens can be replaced is, like
 * what may be done through it, for the checker alone: a function that gives a constructor of
 * lenses is called as any other that gives a lens of the type.
 */
const positionKey = (type: SemanticFlow): string =>
    flowKey(
        type.tag === 'flow' && (type.replaceable === false || type.replaceability)
            ? { ...type, replaceable: undefined, replaceability: undefined }
            : type,
    );
/**
 * `typeKey`, but telling apart what only the checker's rules depend on: which positions inside
 * function types are shared, and what a function may do through the lenses it takes and gives.
 */
export function ownershipKey(type: SemanticType): string {
    const flows = (f: SemanticFlow) =>
        f.tag === 'plain'
            ? `${f.mode ?? 'owned'}:${ownershipKey(f.value)}`
            : `lens${permissionKey(f)}${f.lensMode ?? ''}:${ownershipKey(f.read)}:${ownershipKey(f.write)}`;
    switch (type.tag) {
        case 'variable':
            return '_';
        case 'con':
            return `(${type.args.map(ownershipKey).join()})`;
        case 'tuple':
            return `[${type.items.map(ownershipKey).join()}]`;
        case 'record':
            return `{${type.fields.map((f) => `${f.name}:${ownershipKey(f.type)}`).join()}${type.rest ? ownershipKey(type.rest) : ''}}`;
        case 'union':
            return `|${ownershipKey(type.row)}`;
        case 'fn':
            return `fn(${type.args.map(flows).join()})${flows(type.result)}${type.needs ? ownershipKey(type.needs) : ''}${type.throws ? `!${ownershipKey(type.throws)}` : ''}${type.released ? `-${type.released.join()}` : ''}`;
        case 'needs':
            return `<${type.entries.map((e) => `${e.name}:${ownershipKey(e.type)}`).join()}${type.rest ? ownershipKey(type.rest) : ''}>`;
    }
}
/**
 * Whether a value of function type `from` may go where `into` is expected, the two having one
 * `typeKey`. Its owned result may be taken as shared, and a parameter it only reads may be
 * given something owned. A lens it only reads may be a writable one, and a writable lens it
 * gives may only be read. Inside a parameter the directions reverse. Nothing but a function
 * type converts, so a container of functions must match exactly.
 */
export function ownershipFits(from: SemanticType, into: SemanticType): boolean {
    if (from.tag !== 'fn' || into.tag !== 'fn') return ownershipKey(from) === ownershipKey(into);
    // What a lens result keeps borrowed converts neither way.
    if (String(from.released ?? []) !== String(into.released ?? [])) return false;
    /** A lens given as `a` is taken as `b`: exactly, or to be read where it could be written. */
    const lens = (a: SemanticFlow, b: SemanticFlow) =>
        a.tag === 'flow' &&
        b.tag === 'flow' &&
        lensFits(a.lensMode ?? 'write', b.lensMode ?? 'write') &&
        (a.lensMode !== b.lensMode || permissionKey(a) === permissionKey(b)) &&
        ownershipKey(a.read) === ownershipKey(b.read) &&
        ownershipKey(a.write) === ownershipKey(b.write);
    const parameter = (f: SemanticFlow, i: SemanticFlow) =>
        f.tag === 'plain' && i.tag === 'plain'
            ? (f.mode === i.mode || (f.mode === 'shared' && !i.mode)) &&
              ownershipFits(i.value, f.value)
            : lens(i, f);
    const result = (f: SemanticFlow, i: SemanticFlow) =>
        f.tag === 'plain' && i.tag === 'plain'
            ? (f.mode === i.mode || (!f.mode && i.mode === 'shared')) &&
              ownershipFits(f.value, i.value)
            : lens(f, i);
    return (
        from.args.every((a, n) => parameter(a, into.args[n]!)) &&
        result(from.result, into.result) &&
        (!from.needs || !into.needs || ownershipKey(from.needs) === ownershipKey(into.needs)) &&
        (!from.throws || !into.throws || ownershipKey(from.throws) === ownershipKey(into.throws))
    );
}
/** A lens value against the position it fills: ownership belongs to the position alone. */
export const valueKey = (type: SemanticFlow): string =>
    flowKey(type.tag === 'flow' ? { ...type, lensMode: undefined } : type);

/**
 * Backends never see record types: a record is stored as the tuple of its
 * name-sorted fields. Open records stay, for the generic program a specialization keeps
 * beside its output; specialization itself erases only after substituting rows.
 */
export function eraseRecords<T>(value: T): T {
    if (Array.isArray(value)) return value.map(eraseRecords) as T;
    if (!value || typeof value !== 'object') return value;
    const node = value as Record<string, unknown>;
    // A union's row keeps its labels; only what its cases hold is erased.
    const row = node.tag === 'union' ? (node.row as Record<string, unknown>) : undefined;
    if (row?.tag === 'record')
        return {
            tag: 'union',
            row: {
                ...row,
                fields: (row.fields as { name: string; type: unknown }[]).map((f) => ({
                    name: f.name,
                    type: eraseRecords(f.type),
                })),
            },
        } as T;
    if (node.tag === 'record' && Array.isArray(node.fields) && !node.rest)
        return {
            tag: 'tuple',
            items: (node.fields as { type: unknown }[]).map((f) => eraseRecords(f.type)),
        } as T;
    return Object.fromEntries(
        Object.entries(node).map(([k, v]) => [k, k === 'runtimeAuthority' ? v : eraseRecords(v)]),
    ) as T;
}

/** First source use of a definition, for backend-wide import availability diagnostics. */
export function definitionOrigin(program: TypedProgram, definition: string): string | undefined {
    const visit = (block: IRBlock): string | undefined => {
        for (const instruction of block.instructions) {
            if (instruction.op === 'global' && instruction.instance.definition === definition)
                return instruction.origin;
            for (const nested of nestedBlocks(instruction)) {
                const found = visit(nested);
                if (found) return found;
            }
        }
        return undefined;
    };
    for (const unit of program.units)
        for (const block of [unit.entry, ...unit.functions.map((f) => f.body)]) {
            const found = visit(block);
            if (found) return found;
        }
    return undefined;
}
