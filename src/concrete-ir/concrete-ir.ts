import type { DisplayShape } from '../display-shape.ts';
import { type ScalarStorage } from '../scalars.ts';
import type { TargetConfig } from '../backend/target.ts';
import type { SemanticType } from '../frontend/elaborated.ts';
import type { SpecializedProgram } from '../specialize/specialize.ts';
import type { FloatDisplay } from '../specialize/float-display.ts';
import type {
    CallableMember,
    RepresentationAnalysis,
    ValueRepresentation,
} from '../representations/infer-representations.ts';
import type {
    Instruction,
    IRArmPattern,
    IRPattern,
    IRValue,
    Cleanup,
    UnwindStep,
    FocusArm,
} from '../typed-ir/typed-ir.ts';

export type ConcreteField = { name: string } & (
    | { kind: 'value'; layout: string }
    | { kind: 'pointer'; layout?: string }
    | { kind: 'code'; abi: string }
    /** The constructor tag of a union layout, as that union's own tag type. */
    | { kind: 'tag'; layout: string }
);
/**
 * What a physical layout is. The verifier rebuilds each layout's key from this, so the origin is
 * the fact and the key follows from it.
 */
export type LayoutOrigin =
    | { kind: 'data'; type: SemanticType }
    | { kind: 'aggregate'; items: string[] }
    | { kind: 'lens'; shape: string }
    | { kind: 'environment'; captures: string[] }
    | { kind: 'callable'; abis: string[] }
    /** Made up by a backend while lowering. Never in a `ConcreteProgram`. */
    | { kind: 'synthetic' };
export type ConcreteLayout = {
    id: string;
    /**
     * Opaque. Its text names layouts and is hashed into names, so it is compared or hashed, never
     * parsed. Use `origin` to learn what a layout is.
     */
    key: string;
    origin: LayoutOrigin;
    kind: ScalarStorage | 'unit' | 'record' | 'union' | 'vector' | 'map' | 'set' | 'string_builder';
    fields: ConcreteField[];
};
/** Every callable entry receives one opaque environment pointer before its typed arguments. */
export type ConcreteABI = {
    id: string;
    key: string;
    environment: 'opaque-pointer';
    arguments: string[];
    result: string;
    /** A call returns either `result` or an error of this layout. */
    error?: string;
    /**
     * The arguments, by position, that the caller lends: it keeps each until the call returns or
     * throws, and the code called neither drops nor keeps it without adding a reference. All
     * others are given to it. Absent when there are none.
     */
    borrowed?: number[];
};
export type ConcreteWrapper = {
    id: string;
    key: string;
    abi: string;
    environment: string;
} & (
    | { kind: 'invoke'; code: string; ownership: 'transfer-captures-and-free' }
    | {
          kind: 'native';
          definition: string;
          /** On `assertEqual`: how a failure spells its operands. */
          display?: DisplayShape;
          ownership: 'no-environment';
      }
    /**
     * A hosted operation supplied by the foreign host (stage 2 of the host-bindings plan). It
     * has no Laminar body and no runtime import: `definition` is the stable operation identity
     * the generated glue dispatches on. Keeping this distinct from `native` is what lets the
     * backends generate host-call glue rather than a builtin implementation.
     */
    | { kind: 'host'; definition: string; ownership: 'no-environment' }
    | {
          kind: 'adapt-lens-result';
          source: string;
          from: string;
          to: string;
          ownership: 'restore-source-and-release';
          order: ['restore-source', 'release'];
      }
    /**
     * Calls `source` where the two disagree about which arguments are borrowed. A native, a
     * hosted operation, a task and a function used at a type that owns its arguments need it.
     */
    | {
          kind: 'adapt-borrows';
          source: string;
          /** What the caller lends and `source` takes for its own: one more reference each. */
          shared: number[];
          /** What the caller gives and `source` borrows: dropped once `source` returns or throws. */
          dropped: number[];
          ownership: 'share-before-and-drop-after';
      }
    | { kind: 'dispose'; captures: string[]; ownership: 'drop-captures-and-free' }
);
export type CallableLayout = {
    id: string;
    /** The callable type's record (`{ kind: 'callable', type }`), or a member's code. */
    descriptor: Extract<ValueRepresentation, { kind: 'callable' }> | CallableMember;
    /** The semantic function type key every value of this record has. */
    type: string;
    layout: string;
    environment: string;
    dispose: string;
    /** Type records declare ABI slots; member records also supply each slot's code. */
    entries: { wrapper?: string; abi: string; field: string }[];
};
type ConcreteOutput = {
    out: Instruction extends infer I
        ? I extends { out: infer O }
            ? O & { layout: string }
            : never
        : never;
};
/** `LoopEach`, with the layout of what a pass is given. */
export type ConcreteEach =
    | { kind: 'list'; list: string; element: ConcreteElement }
    | {
          kind: 'table';
          table: string;
          key?: ConcreteElement;
          value?: ConcreteElement;
          take: boolean;
      };
export type ConcreteElement = IRValue & { layout: string };
export type ConcreteInstruction =
    | Extract<Instruction, { op: 'bind' | 'borrow' }>
    | (Extract<Instruction, { op: 'trap' }> & {
          out: Extract<Instruction, { op: 'trap' }>['out'] & { layout?: never };
      })
    | (Exclude<
          Instruction,
          {
              op:
                  | 'bind'
                  | 'borrow'
                  | 'scope'
                  | 'loop'
                  | 'case'
                  | 'case-focus'
                  | 'call'
                  | 'native'
                  | 'global'
                  | 'closure'
                  | 'aslens'
                  | 'try'
                  | 'trap';
          }
      > &
          ConcreteOutput)
    | (Omit<Extract<Instruction, { op: 'aslens' }>, 'cleanup' | 'out'> &
          ConcreteOutput & { cleanup: ConcreteBlock })
    | ({
          op: 'scope';
          origin: string;
          body: ConcreteBlock;
      } & ConcreteOutput)
    | ({
          op: 'loop';
          origin: string;
          /** One pass. It gives a `Bool`, and `true` begins another. */
          body: ConcreteBlock;
          /** What each pass is given: see the typed loop. */
          each?: ConcreteEach;
      } & ConcreteOutput)
    | ({
          op: 'try';
          origin: string;
          body: ConcreteBlock;
          /** The value the handler is given: the error, in the layout of everything caught. */
          caught: { id: string; layout: string };
          handler: ConcreteBlock;
          /** A cleanup that may wait: a task cancelled during `body` is told only after it. */
          masked?: true;
          forwarding: readonly import('../optimized-ir/errors.ts').ErrorRoute[];
      } & ConcreteOutput)
    | ({
          op: 'case';
          origin: string;
          value: string;
          cases: {
              /** Of several, each binds the same places, so there is one body for them. */
              pattern: IRArmPattern;
              body: ConcreteBlock;
              setup?: Cleanup[];
              restored?: Cleanup[];
          }[];
          lensJoin?: { kind: 'selected'; arms: string[]; result: string };
      } & ConcreteOutput)
    | ({
          op: 'case-focus';
          origin: string;
          /** The owner's lens. */
          value: string;
          cases: (Omit<FocusArm, 'body' | 'pattern' | 'written'> & {
              /** Optimized IR has an arm of its own for each pattern of a borrowed match. */
              pattern: IRPattern;
              written: IRPattern;
              body: ConcreteBlock;
              /**
               * `in-place`: every field keeps its layout, so the view may be the owner's own
               * storage. `rebuild`: the fields are copied out, and ending the focus builds
               * the owner's new value and writes it once.
               */
              form: 'in-place' | 'rebuild';
          })[];
          lensJoin?: { kind: 'selected'; arms: string[]; result: string };
      } & ConcreteOutput)
    | (Extract<Instruction, { op: 'native' }> &
          ConcreteOutput & { abi: string; wrapper: string; field?: never })
    | ({
          op: 'invoke';
          origin: string;
          callee: string;
          args: string[];
          /** A read of a plain binding; see `share` on the typed call. */
          share?: true;
          /**
           * The lens arguments that the lens result does not keep borrowed, which the caller
           * ends as the call returns. Layouts erase the function type that says so.
           */
          released?: readonly number[];
          /** Present when the call may throw: see the typed call. */
          unwind?: UnwindStep[];
          /** This call cannot be caught: it reports and aborts. See the typed call. */
          uncaught?: true;
          abi: string;
          /** The callee record's entry for an indirect call; absent for a direct call
           * of statically known code, which alone names a `wrapper`. */
      } & ({ wrapper: string; field?: never } | { field: string; wrapper?: never }) &
          ConcreteOutput)
    | ({
          op: 'make-callable';
          origin: string;
          callable: string;
          captures: { place: string; value: string }[];
      } & ConcreteOutput);
/** The blocks a concrete instruction holds. */
export function concreteBlocks(i: ConcreteInstruction): ConcreteBlock[] {
    switch (i.op) {
        case 'scope':
        case 'loop':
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
export type ConcreteBlock = {
    origin: string;
    instructions: ConcreteInstruction[];
    result: string;
    layout: string;
    cleanup: Cleanup[];
    /** The block ends in something that always throws. */
    diverges?: true;
};
export type ConcreteCode = {
    id: string;
    unit: string;
    function?: string;
    abi: string;
    environment: string;
    captures: { place: string; layout: string }[];
    parameters: { pattern: IRPattern; lensPlace?: string; layout: string }[];
    body: ConcreteBlock;
};
/** A function type in the published types, whose record a host holds. */
export type PublishedFunction = {
    type: SemanticType & { tag: 'fn' };
    /** The record, which types that are called alike can share. */
    layout: string;
    /** How the host calls one, and is called itself. Absent if it only holds them. */
    call?: {
        /** The entry of the record that lends and gives what the type does. */
        abi: string;
        field: string;
        /** Each argument, by the layout of the whole variable where it is a lens. */
        parameters: { how: 'given' | 'lent' | 'lens'; layout: string }[];
        result: { layout: string; alone: boolean };
    };
};
export type ConcreteProgram = {
    schemaVersion: 1;
    target: TargetConfig;
    /** Hash of the definitions, variants and callable contracts of the program. */
    graphKey: string;
    /** Diagnostic/reference inputs; these are not emitted generic code. */
    semantic: SpecializedProgram;
    analysis: RepresentationAnalysis;
    layouts: ConcreteLayout[];
    abis: ConcreteABI[];
    wrappers: ConcreteWrapper[];
    callables: CallableLayout[];
    code: ConcreteCode[];
    entries: string[];
    /**
     * The codes that show a Float, for the backend to call where it makes text itself. They are
     * compiled from `laminar:float-display`, and nothing in the program need call them.
     *
     * - `display` is present if some interpolation or `StringBuilder.append` has a Float, also
     *   inside a tuple. For C and Go,
     *   whose test program prints the result of each entry, it is present if a result holds a Float
     *   too. It gives what ECMAScript `Number::toString` does, for every Float.
     * - `literal` is present if the display shape of some `assertEqual` has a Float. It gives the
     *   Float as source writes it, such as `1.0` and `-0.0`.
     *
     * The verifier checks that each is present where it is needed, and that it is called like this:
     *
     * - It is an ordinary code of `ConcreteProgram.code`, called by its name and not through a
     *   wrapper, which it may not have. Its ABI takes one argument, in the layout of `Float`, and
     *   its result has the layout of `String`. Neither is a lens, and nothing is borrowed.
     * - The result is the caller's own: it appends it, and then drops it as any String it was given.
     * - It captures nothing, so its environment is never read: pass a null pointer. It needs
     *   nothing and throws nothing, so there is no error to test for, and it cannot wait, so a Go
     *   call is given no task. Go leaves the environment out as well (`Code.callCode`).
     * - It changes nothing but what it allocates, and its result holds nothing of its caller's.
     *
     * A backend drops a function that nothing it emits calls, so a code that it does not call costs
     * nothing. One that it calls has to be mentioned like any other callee, which keeps it. The
     * direct ABI of Wasm takes the Float as a raw `f64`, and the boxed one as a pointer to it; both
     * give a pointer to the String.
     */
    floatDisplay?: FloatDisplay;
    /** C emitters declare these names before definitions, including pointer-recursive data. */
    forward: { layouts: string[]; abis: string[]; code: string[] };
    /**
     * Stable identities of hosted operations (repository boundary lowering). A wrapper whose
     * target is listed here has `kind: 'host'` instead of `kind: 'native'`. Absent for ordinary
     * programs, where only runtime natives exist.
     */
    hostOperations?: readonly string[];
    /** The layout of each type of `semantic.published`, in its order. */
    published?: readonly string[];
    /** The function types that those hold: see `boundaryFunctions`. */
    publishedFunctions?: readonly PublishedFunction[];
};
