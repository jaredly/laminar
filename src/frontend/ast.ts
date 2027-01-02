// import { Patd } from '../expr1.ts';

/** A name token from the original source, carried through AST rewrites. */
export type WrittenName = { loc: Loc; end: Loc };

export type Id = {
    type: 'id';
    text: string;
    loc: Loc;
    sourceName?: WrittenName;
    /**
     * In a generated definition, what the value that this use of it serves is a component of,
     * for a diagnostic about a requirement of the use.
     */
    componentOf?: string;
    /** A name the grammar wrote, such as the `dup` of `!x`, which always means the builtin. */
    invented?: true;
    /**
     * A lens names a shared value here, so it is read-only and borrows nothing. The binding-mode
     * desugar says so, with how a message names the value.
     */
    shared?: string;
    /**
     * A read in `dup(x)` of a `mut` binding named so, which has to be a copy: the binding-mode
     * desugar says so, before anything says what `x` holds.
     */
    dupOfOwned?: string;
};

export type Pat =
    | Id
    | { type: 'bool'; value: boolean; loc: Loc }
    /** A `Char` literal; `value` is its one code point. */
    | { type: 'char'; value: string; loc: Loc }
    /**
     * A number literal. `int` is the digits, with any sign, of one written without a point: it
     * is an `Int` or a `Float` as its surroundings decide, and `value` is only approximate.
     */
    | { type: 'number'; value: number; int?: string; loc: Loc }
    /** `lent` is set by `normalizeBorrowed`: a borrowed match puts back what `_` passes over. */
    | { type: 'drop'; lent?: true; loc: Loc }
    | { type: 'tuple'; items: Pat[]; loc: Loc }
    /**
     * `of` names the type of a qualified constructor, as in `Color.Red`. `wrapper` marks
     * `UserId.(x)` and `Point.{...}`, which build or take apart a type that wraps something
     * other than a union; `name` is then the type's, and `args` is what it wraps.
     */
    | {
          type: 'constructor';
          name: string;
          of?: Id;
          wrapper?: true;
          args: Pat[];
          loc: Loc;
          tagAt?: { loc: Loc; end?: Loc };
      }
    /**
     * A record with at least these fields; field order is never significant. `rest` binds the
     * others; without it an owned pattern drops them. `exact` is set by `normalizeBorrowed`:
     * a borrowed record is rebuilt from the fields the pattern names.
     */
    | {
          type: 'record';
          fields: { name: string; pat: Pat; loc: Loc }[];
          rest?: Pat;
          exact?: boolean;
          loc: Loc;
      }
    | { type: 'string'; text: string; loc: Loc }
    // | { type: 'list'; items: Pat[]; tail?: Pat; loc: Loc }
    | { type: 'lens'; inner: Pat; loc: Loc }
    /**
     * `...rest`, a whole match arm: any value no earlier arm takes, bound at a structural
     * union without the cases those arms handle.
     */
    | { type: 'others'; inner: Pat; loc: Loc };

/**
 * `P1 | P2`: patterns that share the body of one arm, in the order they are tried. Each keeps the
 * `loc` it was written at. Only an arm has them: `Pat` does not include this, so they never nest,
 * and none of them is `...rest`.
 */
export type OrPat = { type: 'or'; alternatives: [Pat, ...Pat[]]; loc: Loc; end?: Loc };
/** What an arm matches. An arm with one pattern holds that pattern itself. */
export type ArmPat = Pat | OrPat;

/** The patterns of an arm, in the order they are tried. */
export const alternatives = (pat: ArmPat): readonly [Pat, ...Pat[]] =>
    pat.type === 'or' ? pat.alternatives : [pat];

/** `pat` with each of its alternatives replaced by what `each` makes of it. */
export const mapAlternatives = (pat: ArmPat, each: (pat: Pat) => Pat): ArmPat => {
    if (pat.type !== 'or') return each(pat);
    const [first, ...more] = pat.alternatives;
    return { ...pat, alternatives: [each(first), ...more.map(each)] };
};

export type Loc = number;

export type Type =
    | Id
    /**
     * `~A` is `A/A`; `=A` is `A/=A`. `replaceable: false` marks a lens whose whole value
     * cannot be replaced (a constructor of borrowed fields); absent means replaceable.
     */
    | {
          type: 'lens';
          left: Type;
          right?: Type;
          replaceable?: boolean;
          /**
           * How the lens was spelled: `mut ~A` is `'mut'` and `own ~A` is `'own'`; a bare `~A`
           * has none and is read-only. `rewritePure` gives every lens of pure syntax a word.
           */
          access?: 'mut' | 'own';
          /** The `!` suffix: what ending it may perform. Absent means inferred. */
          effects?: EffectTerm[];
          loc?: Loc;
      }
    | { type: 'constr'; name: Id; args?: Type[]; loc: Loc }
    /** `mut T`, a parameter of a function type that its callee takes ownership of. */
    | { type: 'mut'; value: Type; loc: Loc }
    | { type: 'tuple'; items: Type[]; loc?: Loc }
    /** `rest` names the row of other fields; `_` is an anonymous one. */
    | {
          type: 'record';
          fields: { name: string; type: Type; loc: Loc; default?: Linear }[];
          rest?: Id;
          loc: Loc;
      }
    /** `[A(T), B, ...rest]`: a structural union, closed without a `rest`. */
    | {
          type: 'union';
          cases: { name: string; args: Type[]; loc: Loc; effectReference?: string }[];
          rest?: Id;
          loc: Loc;
      }
    /**
     * `needs` absent means inferred; empty means the function needs nothing. `kind` absent
     * means reusable; `once` is a closure with state, and `linear` one that must be called.
     */
    | {
          type: 'fn';
          args: Type[];
          needs?: NeedsItem[];
          body: Type;
          kind?: FunctionKind;
          /** The label of each parameter that has one, by position; absent where none does. */
          labels?: (TypeLabel | undefined)[];
          /** `borrows [a]` after the result: the parameters a lens result keeps borrowed. */
          borrows?: { names: TypeLabel[]; loc: Loc };
          loc?: Loc;
      }
    /**
     * `R borrows [a]`, as the parser reads a result before its arrow takes the clause. One
     * that is left anywhere else is refused.
     */
    | { type: 'borrows'; result: Type; names: TypeLabel[]; loc: Loc };
/** A parameter label of a written function type, or a use of one. Not a name of a type. */
export type TypeLabel = { text: string; loc: Loc; end?: Loc };
export type TypeParam = { label?: TypeLabel; type: Type };
export type FunctionKind = 'once' | 'linear';
/** One part of `={...}>`: a field, `...row`, or a record alias or row variable by name. */
/** A part of `!X` or `![...]`: an effect, an alias for some, or a variable. */
export type EffectTerm = { name: Id; loc: Loc };
/** `effects` is one `!` term; empty is `![]`. */
export type NeedsItem =
    | TypeField
    | { include: Type; loc: Loc }
    | { effects: EffectTerm[]; loc: Loc };
export type Needs = NeedsItem[];

export type TypeDecl =
    | {
          type: 'type-alias';
          /** Parsed associated effect; only the package coordinator may assign its identity. */
          effectDeclaration?: true;
          effectId?: string;
          name: Id;
          alias: Type;
          loc: Loc;
          args?: Id[];
          linear?: boolean;
          opaque?: boolean;
      }
    /** `type Name = Backing`: a new type that wraps its backing type. */
    | {
          type: 'nominal';
          name: Id;
          backing: Type;
          loc: Loc;
          args?: Id[];
          linear?: boolean;
          opaque?: boolean;
          /**
           * `type resource Name`: a platform-owned opaque handle. Linearity and opacity are
           * implied; the backing is a compiler-chosen handle scalar and is never written.
           */
          resource?: boolean;
          /** An impl request attached by name resolution; validated after backing resolution. */
          deriveEq?: { loc: Loc };
          /** `derive schema`, with `wire` when the owner chose an explicit conversion. */
          deriveSchema?: { loc: Loc; wire?: true };
      };
export const isTypeDecl = <T extends { type: string }>(item: T): item is T & TypeDecl =>
    item.type === 'type-alias' || item.type === 'nominal';

export type Requirement =
    | { kind: 'type'; name: Id; derives: readonly Id[]; loc: Loc }
    | { kind: 'value'; name: Id; ann: Type; loc: Loc };
/** One or more capability names after `derives`; the parser's helper rule yields a list. */
export type Derivation = Id[];
/** `alias: "path" [Module, ...]`: the modules a contract brings in from another platform. */
export type UsesEntry = { alias: Id; path: Id; modules: Id[]; loc: Loc };
/** `Name`, `alias.Name` or `alias.Name as Other` in an `exposes` header. */
export type Exposure = { alias?: Id; name: Id; as?: Id; loc: Loc };
export type HeaderItem =
    | { type: 'app-header'; alias: Id; path: string; loc: Loc }
    | { type: 'platform-header'; name: string; loc: Loc }
    | { type: 'requires-header'; items: Requirement[]; loc: Loc }
    | { type: 'uses-header'; entries: UsesEntry[]; loc: Loc }
    | { type: 'exposes-header'; items: Exposure[]; loc: Loc };
export const isHeader = (item: TopItem): item is HeaderItem =>
    item.type === 'app-header' ||
    item.type === 'platform-header' ||
    item.type === 'requires-header' ||
    item.type === 'uses-header' ||
    item.type === 'exposes-header';
export type File = TopItem[];
/** An item of a program. */
export type FileItem = Linear | Decl | TypeDecl | ImplItem | ConstItem | DeriveItem;
/** Anything written at the top of a file. */
export type TopItem = FileItem | TestItem | RejectsItem | ImportItem | HeaderItem;
/** File-only dependency declaration, consumed before preparation and checking. */
export type ImportItem = {
    compilerOnly?: true;
    /** Supplied by the compiler, so a name the file already has keeps its own meaning. */
    implicit?: true;
    type: 'import';
    path: string;
    alias?: Id;
    exposing?: Id[];
    loc: Loc;
};
export type ImportPath = string;
export type ImportPathToken = string;
export type Exposures = Id[];
/**
 * An item once each `impl` is expanded to its members and each constant is a function, as
 * everything after `prepareFile` sees them.
 */
export type FlatItem = Exclude<FileItem, ImplItem | ConstItem | DeriveItem>;
export type FlatTopItem = Exclude<
    TopItem,
    ImplItem | ConstItem | DeriveItem | ImportItem | HeaderItem
>;
/** `impl Name { items }`: the members of a type declared in the same scope. */
export type ImplItem = { type: 'impl'; name: Id; items: FileItem[]; loc: Loc };
/** One clause of a `derive` block, such as `wire PublicWire`. */
export type DeriveClause = { type: 'wire'; target: Type; loc: Loc };
/** A contextual impl item, consumed by expansion rather than emitted as a member. */
export type DeriveItem = { type: 'derive'; name: Id; clauses: DeriveClause[]; loc: Loc };
/** `const name = value`, at the top of a file or in an `impl`. */
export type ConstItem = { type: 'const'; name: Id; value: Linear; loc: Loc; end?: Loc };
/** `test "name" { body }`, which only a test run executes. */
export type TestItem = {
    type: 'test';
    name: string;
    sourceName?: WrittenName;
    body: Linear;
    loc: Loc;
};
/**
 * `rejects "code" { items }`: the last of the items, a signature counting with its function,
 * must be refused with that code, and with `message` somewhere in what it says. The items
 * refer to each other as a file's do, so what must be refused is the whole group the last one
 * is in; every group it does not need to be checked first must check. The block sees the
 * file's definitions, and the file sees none of the block's.
 */
export type RejectedItems = FileItem[];
export type RejectsItem = {
    type: 'rejects';
    code: string;
    message?: string;
    items: RejectedItems;
    loc: Loc;
};
/** Source method requirement; elaboration gives its type the signature's variables. */
export type MethodConstraint = { receiver: Type; member: Id; ann: Type; loc: Loc };
export type PredicateConstraint = { predicate: 'Hashable'; variable: Id; loc: Loc };
export type WhereRequirement = MethodConstraint | PredicateConstraint;
export type WhereClause = WhereRequirement[];
/** The type of a signature with a `where` clause, which the grammar reads as one. */
export type ConstrainedType = {
    ann: Type;
    constraints: MethodConstraint[];
    predicateConstraints?: PredicateConstraint[];
};
export type Decl = {
    type: 'decl';
    name: Id;
    ann: Type;
    constraints?: MethodConstraint[];
    predicateConstraints?: PredicateConstraint[];
    loc: number;
    hosted?: true;
};

export type Lens =
    | Id
    | {
          type: 'aslens';
          pat: Pat;
          value: Linear;
          body: Linear;
          loc: Loc;
      }
    | {
          type: 'let';
          pat: Pat;
          value: Term;
          body: Lens;
          loc: Loc;
          borrowedOwner?: boolean;
          mut?: boolean;
          evaluated?: true;
          /** The binding of a constant's value that name resolution makes a lens of it from. */
          constant?: true;
          /** A shared dot-call receiver copy, skipped when a lens-receiver method borrows the place. */
          receiverCopy?: true;
      }
    | {
          type: 'apply';
          fn: Linear;
          args: Term[];
          share?: boolean;
          loc: Loc;
          /** The member after the dot of a direct `receiver.member(args)` lens call. */
          method?: MethodCandidate;
      }
    /** Field `name` of the record focused by `target`. */
    | { type: 'field'; target: Lens; name: string; loc: Loc; sourceName?: WrittenName }
    /** Element `index` of the vector focused by `target`. */
    | { type: 'index'; target: Lens; index: Term; loc: Loc }
    | { type: 'tuple'; items: Lens[]; loc: Loc }
    /**
     * A constructor of lenses. Not a lens to a stored value: over a multi-constructor
     * type it is not replaceable as a whole (see docs/done/scattered-constructor-lenses.md).
     */
    | { type: 'constructor'; name: string; of?: Id; wrapper?: true; args: Lens[]; loc: Loc }
    | { type: 'case'; value: Term; matchType?: Id; cases: LensCase[]; loc: Loc }
    /** `async f(x)`: a task that makes the call. `desugarAsync` replaces it. */
    | { type: 'async'; call: AsyncCall; loc: Loc };
/** Element or field steps from the variable `root`. Plain data, so nothing takes it for a use. */
export type AssignedPlace = {
    root: string;
    steps: ({ element: true } | { field: string })[];
};
export type AsyncCall = Linear & { type: 'apply' };

export type Term = Linear | { type: 'lens'; lens: Lens };

/**
 * Set by `normalizeBorrowed` on an arm that borrows what it matches. The case's value is then
 * the name of the borrowed lens, and `written` is the arm's pattern binding nothing, standing
 * for what the arm leaves in it.
 */
export type Focus = { written: ArmPat };
export type LinearCase = { pat: ArmPat; body: Linear; mut?: boolean; focus?: Focus };
/** The arms of a `catch`. */
export type CatchArms = LinearCase[];
/** The operand of a short `try`: a primary or unary expression with its suffixes, or a block. */
export type TightOperand = Linear;
export type LensCase = { pat: ArmPat; body: Lens; mut?: boolean; focus?: Focus };

export type LinearOps = { loc: Loc; end?: Loc } & (
    | { type: 'index'; index: Term }
    | { type: 'apply'; args: Term[] }
    // `Name.{...}`
    | { type: 'braced'; value: Linear }
    // `r.x` lexes as `r`, `.`, `x`; handleSuffixes pairs a dot with the name after it.
    | { type: 'dot' }
    /** `..to`, or `..` alone where the end of the range follows a gap. */
    | { type: 'range'; to?: Linear }
    | { type: 'name'; text: string }
);

export type LensOp = { loc: Loc; end?: Loc } & (
    | { type: 'index'; index: Term }
    | { type: 'dot' }
    | { type: 'name'; text: string }
);

export type Op = { type: 'op'; text: string; loc: Loc };
/** `mut` makes the parameter exclusive and lensable; otherwise it is plain. */
/**
 * `shared` is set by the binding-mode desugar on a plain parameter, whose value is shared and
 * immutable. A `mut` parameter is never shared.
 */
export type FnArg = {
    pat: Pat;
    typ?: Type;
    mut?: boolean;
    /** `own ~x`, as written: the function receives the lens and its restore obligation. */
    own?: boolean;
    shared?: boolean;
    /**
     * What a lens parameter may do, as the binding-mode desugar decides from how it was written:
     * `~x` is `'read'`, `own ~x` is `'own'`, and `mut ~x` has none and is a writable borrow. The
     * same words as the serialized `lensMode`.
     */
    lensMode?: 'read' | 'own';
};
export type LinearInterp = { value: Linear; tail: string };

/**
 * `receiver.name(args)` written with a dot, which may turn out to be a method call. The callee
 * stays the field it was written as: a structural receiver, or one whose type is not known,
 * keeps the field-call behavior. `resolved` is the member's full name in the scope that
 * rewrote it, for the dependency graph; the written `name` stays the receiver's member.
 */
export type MethodCandidate = {
    name: string;
    loc: Loc;
    resolved?: string;
    /**
     * The original place when the binding-mode desugar copied a shared receiver into a temporary:
     * a method that takes its receiver as a lens borrows this place instead of the copy.
     */
    lensPlace?: Lens;
};

/**
 * Whether `n` is the normalized index lens `[](index, ~vector)` that `normalizeVectors` makes
 * from `v[i]` in lens position.
 */
export function isVectorIndexLens(n: unknown): boolean {
    const node = n as { type?: string; fn?: { type?: string; text?: string }; args?: unknown[] };
    return (
        node?.type === 'apply' &&
        node.fn?.type === 'id' &&
        node.fn.text === '[]' &&
        Array.isArray(node.args) &&
        node.args.length === 2 &&
        (node.args[1] as { type?: string } | undefined)?.type === 'lens'
    );
}

/** Whether `n` is a place a lens-first method receiver may name. */
function isReceiverPlace(n: unknown): boolean {
    const node = n as { type?: string; target?: unknown; args?: unknown[] } | undefined;
    if (!node || typeof node !== 'object') return false;
    if (node.type === 'id') return true;
    if (node.type === 'field') return isReceiverPlace(node.target);
    if (isVectorIndexLens(node)) {
        const lens = (node.args![1] as { type: 'lens'; lens: unknown }).lens;
        return isReceiverPlace(lens);
    }
    return false;
}

/**
 * The place that the receiver of a dot call names, as the lens a method with a lens receiver
 * takes: a variable, a field path or an index place, or what the binding-mode desugar copied
 * from a shared one.
 */
export function receiverPlace(n: (Linear | Lens) & { type: 'apply' }): Lens | undefined {
    if (!n.method || n.fn.type !== 'field') return undefined;
    const place = n.method.lensPlace ?? n.fn.target;
    return isReceiverPlace(place) ? (place as Lens) : undefined;
}

export type Linear =
    | Id
    | Op
    /**
     * `drops` marks a `place = value`, which drops what was there; `:=` returns it. It is what
     * starts a message about one that fails, naming the two as they were written.
     */
    | { type: 'assign'; lens: Lens; value: Linear; loc: Loc; drops?: string }
    /**
     * A number literal. `int` is the digits, with any sign, of one written without a point: it
     * is an `Int` or a `Float` as its surroundings decide, and `value` is only approximate.
     */
    | { type: 'number'; value: number; int?: string; loc: Loc }
    | { type: 'bool'; value: boolean; loc: Loc }
    /** A `Char` literal; `value` is its one code point. */
    | { type: 'char'; value: string; loc: Loc }
    | {
          type: 'string';
          head: string;
          interp: { value: Linear; tail: string }[];
          loc: Loc;
      }
    // unlens???
    /** `borrowedOwner`: generated by `normalizeBorrowed` to name the lens a match borrows. */
    | {
          type: 'let';
          pat: Pat;
          value: Term;
          body: Linear;
          loc: Loc;
          borrowedOwner?: boolean;
          mut?: boolean;
          /**
           * Set by `desugarAsync` on a name for what it evaluates apart. Unlike a plain binding it
           * is moved by its one use, and is shared there only if its value is.
           */
          evaluated?: true;
          /**
           * Set by `normalizeAssignments` on the value of an assignment that it evaluates ahead:
           * the place that will hold it, whose type is what the value is expected to be.
           */
          assigns?: AssignedPlace;
          /**
           * Set by the binding-mode desugar on the copy it makes of a shared dot-call receiver.
           * A lens-receiver method borrows the original place, so lowering skips this copy.
           */
          receiverCopy?: true;
      }
    | {
          type: 'fn';
          name?: string | null;
          sourceName?: WrittenName;
          args: FnArg[];
          ann?: Type | null;
          body: Term;
          loc: Loc;
          /** A constant, checked as a function of no arguments that gives its value. */
          constant?: true;
          /** The `compare` that `derive ord` wrote for the type it is a member of. */
          derivedOrd?: true;
          /** What a task runs, made by `desugarAsync`. */
          task?: true;
          /** Force at least a once closure, even without captures. */
          once?: true;
          /** Compiler-authorized bodyless platform operation. */
          hosted?: true;
      }
    | { type: 'index'; target: Linear; index: Term; loc: Loc }
    /** Move field `name` out of a variable's record: `r.x`, `r.a.b`. */
    | { type: 'field'; target: Linear; name: string; loc: Loc; sourceName?: WrittenName }
    | {
          type: 'apply';
          fn: Linear;
          args: Term[];
          isLens?: boolean;
          share?: boolean;
          /** `dup(~x)`, which moves `x` instead unless its value is shared: see `evaluated`. */
          taken?: true;
          loc: Loc;
          /** A use of the constant of this full name, which is a call of its function. */
          constant?: string;
          /** The member after the dot of a direct `receiver.member(args)` call. */
          method?: MethodCandidate;
      }
    | { type: 'tuple'; items: Linear[]; loc: Loc }
    | { type: 'vector'; items: Linear[]; loc: Loc }
    | { type: 'record'; fields: { name: string; value: Linear; loc: Loc }[]; loc: Loc }
    /** `#name`: the entry `name` of what the enclosing function needs. */
    | { type: 'need'; name: string; ownedArgs?: true; loc: Loc }
    /** `inject name = value`: `body` runs with that entry added or replaced. */
    | { type: 'inject'; name: string; value: Linear; body: Linear; loc: Loc }
    /** A record built from spreads and field operations, applied left to right. */
    | { type: 'update'; items: RecordItem[]; loc: Loc }
    /**
     * `spread` marks the list written `[a, ...rest]`. `openRange` marks a `start..end` with no
     * parentheses or braces around it, whose bounds an operator beside it still joins. One that
     * is a `start..` has no `end` field yet, and never leaves the parser.
     */
    | {
          type: 'constructor';
          name: string;
          of?: Id;
          wrapper?: true;
          args: Linear[];
          loc: Loc;
          spread?: true;
          openRange?: true;
      }
    | { type: 'case'; value: Term; matchType?: Id; cases: LinearCase[]; loc: Loc }
    /**
     * `for pat in source { body }`, with the binding of a parameter: `mut` and a `lens` pattern
     * mean what they do there. The pattern is a lens exactly when the source is. In
     * `for key, pat`, `key` binds the index or map key, which is a shared value.
     */
    | { type: 'for'; key?: Pat; pat: Pat; mut?: true; source: Term; body: Linear; loc: Loc }
    /** `throw e`: leaves with the structural union `e`, caught by a `try` or by a caller. */
    | { type: 'throw'; value: Linear; loc: Loc }
    /**
     * `try body catch {...}`: the arms match what `body` throws. The rest is thrown on.
     * `short` marks the synthetic node that short `try e` builds, and `task` that of an `async`
     * call. The errors of a task are left open, so that it can be in a list with tasks that throw
     * others.
     */
    | { type: 'try'; body: Linear; cases: LinearCase[]; loc: Loc; short?: true; task?: true };

export type RecordOp = 'extend' | 'update' | 'remove' | 'replace';
export type RecordItem =
    | { kind: 'spread'; value: Linear; loc: Loc }
    /** `remove` is the only operation without a value. */
    | { kind: 'field'; op: RecordOp; name: string; value?: Linear; loc: Loc };
export const itemValues = (items: readonly RecordItem[]): Linear[] =>
    items.flatMap((i) => (i.value ? [i.value] : []));

/** The names `pat` binds. Alternatives are to bind the same ones, so each is listed once. */
export const names = (pat: ArmPat): string[] => {
    switch (pat.type) {
        case 'id':
            return [pat.text];
        case 'number':
        case 'drop':
        case 'char':
        case 'bool':
        case 'string':
            return [];
        // case 'list':
        //     return pat.items.flatMap(names).concat(pat.tail ? names(pat.tail) : []);
        case 'tuple':
            return pat.items.flatMap(names);
        case 'constructor':
            return pat.args.flatMap(names);
        case 'record':
            return pat.fields.flatMap((f) => names(f.pat)).concat(pat.rest ? names(pat.rest) : []);
        case 'lens':
        case 'others':
            return names(pat.inner);
        case 'or':
            return [...new Set(pat.alternatives.flatMap(names))];
    }
};

/** The names a `for` header binds for its body: those of the key, then those of the element. */
export const loopNames = ({ key, pat }: { key?: Pat; pat: Pat }): string[] =>
    key ? names(key).concat(names(pat)) : names(pat);

export const free = (expr: Term | Lens): string[] => {
    switch (expr.type) {
        case 'aslens': {
            const one = free(expr.value);
            const bound = names(expr.pat);
            const two = free(expr.body);
            return one.concat(two.filter((t) => !one.includes(t) && !bound.includes(t)));
        }
        case 'string': {
            let res: string[] = [];
            expr.interp.forEach((item) => {
                free(item.value).forEach((name) => {
                    if (!res.includes(name)) res.push(name);
                });
            });
            return res;
        }
        case 'id':
        case 'op':
            return [expr.text];
        case 'char':
        case 'bool':
        case 'number':
            return [];
        case 'let': {
            const one = free(expr.value);
            const bound = names(expr.pat);
            const two = free(expr.body);
            return one.concat(two.filter((t) => !one.includes(t) && !bound.includes(t)));
        }
        case 'for': {
            const bound = loopNames(expr);
            return free(expr.source).concat(free(expr.body).filter((t) => !bound.includes(t)));
        }
        case 'case': {
            const res = free(expr.value);
            expr.cases.forEach((kase) => {
                const bound = names(kase.pat);
                free(kase.body)
                    .filter((t) => !bound.includes(t))
                    .forEach((name) => {
                        if (!res.includes(name)) res.push(name);
                    });
            });
            return res;
        }
        case 'async':
            return free(expr.call);
        // case "additive_product":
        //     throw new Error("not uet");
        case 'vector':
        case 'tuple':
            return expr.items.flatMap(free);
        // case "ifs":
        //     throw new Error("nop");
        case 'fn': {
            const bound = expr.args.flatMap((arg) => names(arg.pat));
            return free(expr.body).filter((t) => !bound.includes(t));
        }
        case 'apply': {
            // A method candidate is not a free value: it may name a member of the receiver.
            return free(expr.fn).concat(expr.args.flatMap(free));
        }
        case 'index':
            return free(expr.target).concat(free(expr.index));
        case 'field':
            return free(expr.target);
        case 'lens':
            return free(expr.lens);
        case 'constructor': {
            return expr.args.flatMap(free);
        }
        case 'record':
            return expr.fields.flatMap((f) => free(f.value));
        case 'update':
            return itemValues(expr.items).flatMap(free);
        case 'need':
            return [];
        case 'inject':
            return free(expr.value).concat(free(expr.body));
        case 'throw':
            return free(expr.value);
        case 'try':
            return free(expr.body).concat(
                expr.cases.flatMap((c) => {
                    const bound = names(c.pat);
                    return free(c.body).filter((t) => !bound.includes(t));
                }),
            );
        case 'assign': {
            return free(expr.value).concat(free(expr.lens));
        }
    }
};

export const getFree = (
    bound: Set<string>,
    expr: Term | Lens,
    ref: Set<string>,
    deref: Set<string>,
) => {
    switch (expr.type) {
        case 'aslens': {
            getFree(bound, expr.value, ref, deref);
            const lbound = names(expr.pat);
            getFree(bound.union(new Set(lbound)), expr.body, ref, deref);
            return;
        }
        case 'string': {
            expr.interp.forEach((item) => {
                getFree(bound, item.value, ref, deref);
            });
            return;
        }
        case 'id':
        case 'op':
            if (!bound.has(expr.text)) ref.add(expr.text);
            return;
        case 'char':
        case 'bool':
        case 'number':
            return;
        case 'let': {
            getFree(bound, expr.value, ref, deref);
            const lbound = names(expr.pat);
            getFree(bound.union(new Set(lbound)), expr.body, ref, deref);
            return;
        }
        case 'for':
            getFree(bound, expr.source, ref, deref);
            getFree(bound.union(new Set(loopNames(expr))), expr.body, ref, deref);
            return;
        case 'case': {
            getFree(bound, expr.value, ref, deref);
            expr.cases.forEach((kase) => {
                const lbound = names(kase.pat);
                getFree(bound.union(new Set(lbound)), kase.body, ref, deref);
            });
            return;
        }
        case 'async':
            getFree(bound, expr.call, ref, deref);
            return;
        // case "additive_product":
        //     throw new Error("not uet");
        case 'vector':
        case 'tuple':
            expr.items.forEach((item) => getFree(bound, item, ref, deref));
            return;
        case 'index':
            getFree(bound, expr.target, ref, deref);
            getFree(bound, expr.index, ref, deref);
            return;
        case 'field':
            getFree(bound, expr.target, ref, deref);
            return;
        // case "ifs":
        //     throw new Error("nop");
        case 'fn': {
            const lbound = expr.args.flatMap((arg) => names(arg.pat));
            getFree(bound.union(new Set(lbound)), expr.body, ref, deref);
            return;
        }
        case 'apply': {
            getFree(bound, expr.fn, ref, deref);
            expr.args.forEach((item) => getFree(bound, item, ref, deref));
            return;
        }
        case 'lens': {
            const ign = new Set<string>();
            getFree(bound, expr.lens, deref, ign);
            if (ign.size) {
                // console.log(deref, ign);
                console.warn('lens has derefs?');
            }
            return;
        }
        case 'constructor': {
            expr.args.forEach((item) => getFree(bound, item, ref, deref));
            return;
        }
        case 'record':
            expr.fields.forEach((f) => getFree(bound, f.value, ref, deref));
            return;
        case 'update':
            itemValues(expr.items).forEach((v) => getFree(bound, v, ref, deref));
            return;
        case 'need':
            return;
        case 'throw':
            getFree(bound, expr.value, ref, deref);
            return;
        case 'try':
            getFree(bound, expr.body, ref, deref);
            expr.cases.forEach((c) =>
                getFree(bound.union(new Set(names(c.pat))), c.body, ref, deref),
            );
            return;
        case 'inject':
            getFree(bound, expr.value, ref, deref);
            getFree(bound, expr.body, ref, deref);
            return;
        case 'assign': {
            getFree(bound, expr.value, ref, deref);
            getFree(bound, expr.lens, deref, new Set());
            return;
        }
    }
};

export type TypeEntry = { name: string; type: Type; loc: Loc; default?: Linear };
export type PatEntry = { name: string; pat: Pat; loc: Loc };
/** A part of a union type while parsing: a case, or the `...rest` that ends it. */
export type UnionPart = { name: string; args: Type[]; loc: Loc } | { rest: Id; loc: Loc };
/** A part of a record type or pattern while parsing: a field, or the `...rest` that ends it. */
export type TypeField = TypeEntry | { rest: Id; loc: Loc };
export type PatField = PatEntry | { rest: Pat; loc: Loc };
export type RecordExtend = { kind: 'field'; op: 'extend'; name: string; value: Linear; loc: Loc };
export type RecordField = RecordExtend;
export type SoleRecordItem = RecordItem;

/** A name after a dot, in the middle of a dotted type name. */
export type PathPart = Id;
/** A token of a dotted type such as `G.R(a)/G.S`, after its first two names. */
export type TypePart = { loc: Loc; end?: Loc } & (
    | { kind: 'segment' | 'word'; name: Id }
    /** `/` or `/=`. */
    | { kind: 'over'; fixed: boolean }
    /** `~` or `=`. */
    | { kind: 'borrow'; fixed: boolean }
    | { kind: 'args'; args: Type[] }
    | { kind: 'type'; type: Type }
    /** `!X` or `![...]`; `bare` is the first, which a dotted name may continue. */
    | { kind: 'effects'; effects: EffectTerm[]; bare?: true }
);
/** A segment of a dotted effect name after `!`. */
export type TypeSegment = TypePart;
/** The pieces of an effectful flat type, read right to left. */
export type EffectfulRun = TypePart[];
export type EffectfulName = TypePart;
export type EffectfulSegmentName = TypePart;
export type EffectfulAfterName = TypePart[];
export type EffectfulAfterDotted = TypePart[];
export type EffectfulContinuation = TypePart[];
/** The wrapper types that a tight type list can hold. */
export type TypeTuple = Type;
export type TypeUnion = Type;
export type TypeRecord = Type;
/** A token of a dotted pattern such as `G.R.A(x)`, after its first two names. */
export type PatPart = { loc: Loc; end?: Loc } & (
    | { kind: 'name'; name: Id }
    /** `.(...)` or `.{...}`: what the type wraps. */
    | { kind: 'wraps'; args: Pat[] }
    | { kind: 'args'; args: Pat[] }
);
/** A token of a dotted lens such as `G.R.first(~c)`, after its first two names. */
export type LensPart = { loc: Loc; end?: Loc } & (
    | { kind: 'name'; name: Id }
    | { kind: 'call'; name: Id; args: Term[] }
    | { kind: 'wraps'; args: Lens[] }
    | { kind: 'args'; args: Lens[] }
);

/** A token of an `if` or a `for` after its `in`, or of an infix run: keywords, operators and operands. */
export type IfPart = { loc: Loc; end?: Loc } & (
    | { kind: 'else' | 'not' | 'if' }
    | { kind: 'op'; op: Op }
    /** `braced` is written as a `{...}`, which an `if` or a `for` takes as a block. */
    | { kind: 'value'; value: Linear; braced?: boolean }
);

/** The value of an argument that is a whole number, written out: see `ruledOutError`. */
export function literalOperand(n: Term): { literal?: bigint } {
    if (n.type === 'tuple' && n.items.length === 1) return literalOperand(n.items[0]!);
    return n.type === 'number' && n.int !== undefined ? { literal: BigInt(n.int) } : {};
}
