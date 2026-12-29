import {
    canonicalKind,
    layoutLevel,
    compileLayout,
    defaultLayout as fallbackLayout,
    type CompiledLayout,
    type LayoutLevel,
    type PatternKind,
} from './layout.ts';
import { adaptInput } from './legacy-input.ts';
import {
    LayoutSession,
    inputOf,
    itemsRange,
    rangeSpan,
    type ItemsRange,
    type MatchInput,
    type SequenceRange,
} from './layout-cursor.ts';
import {
    aloneOf,
    entriesOf,
    entryOf,
    hasMatchable,
    identityOf,
    locOf,
    memoItems,
    nodeOfShape,
    NONE,
    PrefixKinds,
    shapeOf,
    spanOf,
    type ListView,
    type Shape,
} from './layout-shape.ts';
import { TraceEvidence, type EvidenceKind } from './trace-evidence.ts';
import { JSONValue } from './json.ts';
import { Id, Op, Node, stringify, WrapperKind } from './lexer.ts';

export type { Id, Op, Node };

export type File = FileItem[];
export type FileItem =
    | { type: 'layout'; declaration: LayoutDeclaration }
    | { type: 'rule'; rule: RawRule }
    | { type: 'function'; rest: Node }
    | { type: 'import'; rest: Node }
    | { type: 'config'; values: Record<string, ConfigValue>; loc?: number; end?: number }
    | { type: 'const'; rest: Node };

export type ConfigItem = [string, ConfigValue];
export type ConfigValue = JSONValue;

const id = (text: string): Id => ({ type: 'id', text, loc: -1 });
export type Pat =
    | { type: 'literal'; text: Id }
    | { type: 'regexp'; regexp: RegExp }
    | { type: 'rule'; name: Id; rule: Id | { type: 'regex'; rx: RegExp } }
    | { type: 'wrapper'; kind: Id; child?: Pat | null }
    // kind could be a set of kinds though ...
    | { type: 'list'; kind: Id; items: Pat[] }
    | { type: 'rest'; name: Id; rule: Id; multi: boolean }
    | { type: 'many'; name: Id; rule: Id }
    | { type: 'many-items'; name: Id; items: Pat[] };

/** `label` names the alternative for the generated syntax; the strict parser never reads it. */
export type Option = { pat: Pat; res?: Function; label?: string };
export type RawRule = { name: { name: Id; ann?: Node }; options: RawOption[]; layout?: Id };
export type RawLayoutLevel = { kinds: Id[]; alias: boolean; loc: number; end?: number };
export type LayoutDeclaration = { name: Id; levels: RawLayoutLevel[]; loc: number; end?: number };
export type RuleOptions = { layout?: string; loc?: number; end?: number };
export type LayoutMetadata = {
    layouts?: Record<string, readonly LayoutLevel[]>;
    defaultLayout?: string;
    ruleLayouts?: Record<string, string>;
};

/** Resolve the complete file, allowing declarations after their users. */
export function resolveLayoutMetadata(items: File): LayoutMetadata {
    const layouts: Record<string, readonly LayoutLevel[]> = Object.create(null);
    const ruleLayouts: Record<string, string> = Object.create(null);
    let selected: string | undefined;
    let selectedAt: { loc: number; end?: number } = { loc: -1 };
    const fail = (message: string, at: { loc: number; end?: number }): never => {
        throw new LayoutDeclarationError(message, at);
    };
    for (const item of items) {
        if (item.type === 'layout') {
            const declaration = item.declaration;
            const name = declaration.name.text;
            if (Object.hasOwn(layouts, name)) fail(`duplicate layout name: ${name}`, declaration);
            const levels = declaration.levels.map((level) => {
                const kinds = level.kinds.map((kind) => kind.text);
                return (level.alias ? kinds : kinds[0]) as LayoutLevel;
            });
            try {
                compileLayout(levels);
            } catch (error) {
                fail(`layout ${name}: ${(error as Error).message}`, declaration);
            }
            layouts[name] = levels;
        }
        if (item.type === 'config' && Object.hasOwn(item.values, 'defaultLayout')) {
            const value = item.values.defaultLayout;
            if (typeof value !== 'string')
                fail('defaultLayout must name a declared layout', {
                    loc: item.loc ?? -1,
                    end: item.end,
                });
            selected = value as string;
            selectedAt = { loc: item.loc ?? -1, end: item.end };
        }
        if (item.type === 'rule' && item.rule.layout)
            ruleLayouts[item.rule.name.name.text] = item.rule.layout.text;
    }
    if (selected !== undefined && !Object.hasOwn(layouts, selected))
        fail(`unknown default layout: ${selected}`, selectedAt);
    for (const item of items)
        if (
            item.type === 'rule' &&
            item.rule.layout &&
            !Object.hasOwn(layouts, item.rule.layout.text)
        )
            fail(`unknown layout: ${item.rule.layout.text}`, item.rule.layout);
    return { layouts, defaultLayout: selected, ruleLayouts };
}

export class LayoutDeclarationError extends Error {
    readonly loc: number;
    readonly end?: number;
    constructor(message: string, at: { loc: number; end?: number }) {
        super(`${message} at ${at.loc}${at.end === undefined ? '' : `..${at.end}`}`);
        this.name = 'LayoutDeclarationError';
        this.loc = at.loc;
        this.end = at.end;
    }
}
export function validateGrammarFile(items: File): File {
    resolveLayoutMetadata(items);
    validateLabels(items);
    return items;
}
export function malformedLayout(node: Node): never {
    throw new LayoutDeclarationError('malformed layout declaration or alias group', node);
}

/**
 * Labels are lowercase identifiers, so that they are usable as node names. `layout` is refused: a
 * rule's `@layout(...)` annotation follows the rule name, and a label is written before its
 * alternative, but a bare `@layout` alternative would read as either.
 */
const labelSpelling = /^[a-z][a-z0-9_]*$/;
const reservedLabels = ['layout'];
export function validateLabels(items: File): void {
    for (const item of items) {
        if (item.type !== 'rule') continue;
        for (const option of item.rule.options) {
            const label = option.label;
            if (!label) continue;
            if (!labelSpelling.test(label.text))
                throw new LabelError(
                    `invalid label ${label.text}: a label is a lowercase identifier starting with a letter`,
                    label,
                );
            if (reservedLabels.includes(label.text))
                throw new LabelError(
                    `label ${label.text} is reserved for the @layout rule annotation`,
                    label,
                );
        }
    }
}
export class LabelError extends Error {
    readonly loc: number;
    readonly end?: number;
    constructor(message: string, at: { loc: number; end?: number }) {
        super(`${message} at ${at.loc}${at.end === undefined ? '' : `..${at.end}`}`);
        this.name = 'LabelError';
        this.loc = at.loc;
        this.end = at.end;
    }
}
export type RawOption = { pat: Pat; res?: Node; label?: Id };

export const collectBindings = (
    pat: Pat,
    bindings: Record<string, string>,
    builtinMap: Record<string, string>,
) => {
    switch (pat.type) {
        case 'literal':
            return;
        case 'rule':
            return (bindings[pat.name.text] =
                pat.rule.type === 'regex' ? 'Id' : (builtinMap[pat.rule.text] ?? pat.rule.text));
        case 'wrapper':
            if (pat.child) {
                collectBindings(pat.child, bindings, builtinMap);
            }
            return;
        case 'list':
            return pat.items.forEach((item) => collectBindings(item, bindings, builtinMap));
        case 'rest':
            return (bindings[pat.name.text] =
                (builtinMap[pat.rule.text] ?? pat.rule.text) + (pat.multi ? '[]' : ''));
        case 'many':
            return (bindings[pat.name.text] = (builtinMap[pat.rule.text] ?? pat.rule.text) + '[]');
        case 'many-items': {
            const inner: Record<string, string> = {};
            pat.items.forEach((child) => collectBindings(child, inner, builtinMap));
            return (bindings[pat.name.text] = `{${Object.entries(inner)
                .map(([key, value]) => `${key}: ${value}`)
                .join(', ')}}[]`);
        }
    }
};

export const list = (kind: PatternKind, ...items: Pat[]): Pat => ({
    type: 'list',
    kind: id(kind),
    items,
});
export const wrapper = (kind: WrapperKind, child?: Pat | null): Pat => ({
    type: 'wrapper',
    kind: id(kind),
    child,
});
export const lit = (text: string): Pat => ({ type: 'literal', text: id(text) });
export const re = (regexp: RegExp): Pat => ({ type: 'regexp', regexp });
export const spaced = (...x: Pat[]) => list(' ', ...x);
export const squish = (...x: Pat[]) => list('', ...x);
export const string = (...x: Pat[]) => list('"', ...x);
export const comma = (...x: Pat[]) => list(',', ...x);
export const newline = (...x: Pat[]) => list('\n', ...x);
export const semi = (...x: Pat[]) => list(';', ...x);
export const strlit = (text: string): Pat => string(lit(text));
export const colon = (...x: Pat[]) => list(':', ...x);
export const curly = (x: Pat) => wrapper('{', x);
export const round = (x: Pat) => wrapper('(', x);
export const square = (x: Pat) => wrapper('[', x);
export const curlyc = (...x: Pat[]) => wrapper('{', comma(...x));
export const curlyn = (...x: Pat[]) => wrapper('{', newline(...x));
export const roundc = (...x: Pat[]) => wrapper('(', comma(...x));
export const rounds = (...x: Pat[]) => wrapper('(', spaced(...x));
export const squarec = (...x: Pat[]) => wrapper('[', comma(...x));
export const squares = (...x: Pat[]) => wrapper('[', spaced(...x));

export const rest = (name: string, rule: string, multi = false): Pat => ({
    type: 'rest',
    name: id(name),
    rule: id(rule),
    multi,
});
export const mrest = (name: string, rule: string): Pat => ({
    type: 'rest',
    name: id(name),
    rule: id(rule),
    multi: true,
});
export const many = (name: string, rule: string): Pat => ({
    type: 'many',
    name: id(name),
    rule: id(rule),
});
export const manyItems = (name: string, items: Pat[]): Pat => ({
    type: 'many-items',
    name: id(name),
    items,
});
export const option = (pat: Pat, res?: Function): Option => ({ pat, res });
export const b = (name: string, rule: string | RegExp): Pat => ({
    type: 'rule',
    name: id(name),
    rule: typeof rule === 'string' ? id(rule) : { type: 'regex', rx: rule },
});

/**
 * Thrown by an action when what it matched means nothing. The matcher takes that as the
 * alternative failing, so another may still match; if none does, this is what was wrong.
 */
export class ActionFault extends Error {
    constructor(
        message: string,
        /** The part at fault, when it is less than everything that was matched. */
        readonly at?: { loc: number; end?: number },
    ) {
        super(message);
        this.name = 'ActionFault';
    }
}

export class ParseError extends Error {
    node: Node;
    constructor(node: Node, msg: string) {
        super(msg);
        this.node = node;
    }
}

export type Failure = {
    reason: string;
    rule?: { name: string; option: number; node: Node };
    loc: number;
    end?: number;
    /** An action said what was wrong, in words meant for the author of the source. */
    fault?: boolean;
    children?: Failure[];
};

/**
 * A refusal: a failure whose words, per-option children and source node are made only when
 * somebody reads them, and which is its own match result (`type` and `failure`). Most failures
 * are speculative (an alternative that did not apply) and are never looked at, so matching
 * records where and what was refused, without building text or a second object.
 */
type Rarely = { fault?: boolean; rule?: Failure['rule'] };
export class Refusal implements Failure {
    readonly type = 'failure' as const;
    protected at: number | MatchInput;
    private message: string | ((a: any, b: any) => string);
    private a: unknown;
    private b: unknown;
    protected rarely: Rarely | undefined;
    /**
     * `message` is the words, or a function of `a` and `b` that makes them when first read; `at`
     * is the position, or the input whose position is looked up when first asked.
     */
    constructor(
        message: string | ((a: any, b: any) => string),
        at: number | MatchInput,
        readonly end?: number,
        a?: unknown,
        b?: unknown,
    ) {
        this.message = message;
        this.at = at;
        this.a = a;
        this.b = b;
    }
    get failure(): Failure {
        return this;
    }
    get loc(): number {
        return typeof this.at === 'number' ? this.at : (this.at = locOf(this.at));
    }
    get reason(): string {
        if (typeof this.message !== 'string') {
            this.message = this.message(this.a, this.b);
            this.a = this.b = undefined;
        }
        return this.message;
    }
    get fault(): boolean | undefined {
        return this.rarely?.fault;
    }
    get rule(): Failure['rule'] {
        return this.rarely?.rule;
    }
    get children(): Failure[] | undefined {
        return undefined;
    }
    /** An action said what was wrong. */
    static fault(message: string, loc: number, end: number | undefined) {
        const refusal = new Refusal(message, loc, end);
        refusal.rarely = { fault: true };
        return refusal;
    }
    protected copy(): Refusal {
        const copy = new Refusal(this.message, this.at, this.end, this.a, this.b);
        if (this.rarely) copy.rarely = { ...this.rarely };
        return copy;
    }
    /** The same failure with different words. */
    reworded(message: (a: any, b: any) => string, a?: unknown, b?: unknown): Refusal {
        const copy = this.copy();
        copy.message = message;
        copy.a = a;
        copy.b = b;
        return copy;
    }
    withRule(rule: NonNullable<Failure['rule']>): Refusal {
        const copy = this.copy();
        (copy.rarely ??= {}).rule = rule;
        return copy;
    }
}
/** The failure of a rule that tried each of its options on one input and refused all of them. */
class RuleRefusal extends Refusal {
    private derived: Failure[] | undefined;
    constructor(
        private readonly name: string,
        input: MatchInput,
        private readonly failures: { failure: Failure }[],
        private readonly ctx: Context,
        private readonly layout: CompiledLayout,
        private readonly shape: Shape,
    ) {
        super(why.noOption, input, undefined, name);
    }
    get children(): Failure[] | undefined {
        if (!this.derived) {
            // The node each option was about is made now, uncharged, as the matcher saw it.
            let shared: Node | undefined;
            const node = () =>
                (shared ??= nodeOfShape(
                    {
                        layout: this.layout,
                        session: this.ctx.session.forOperation(),
                        views: this.ctx.views,
                    },
                    this.shape,
                )!);
            this.derived = this.failures.map(({ failure }, option) =>
                tagged(failure, {
                    name: this.name,
                    option,
                    node: failure.rule?.node ?? node(),
                }),
            );
        }
        return this.derived;
    }
    protected copy(): Refusal {
        const copy = new RuleRefusal(
            this.name,
            this.at as MatchInput,
            this.failures,
            this.ctx,
            this.layout,
            this.shape,
        );
        if (this.rarely) copy.rarely = { ...this.rarely };
        return copy;
    }
}
const tagged = (failure: Failure, rule: NonNullable<Failure['rule']>): Failure =>
    failure instanceof Refusal ? failure.withRule(rule) : { ...failure, rule };

/** Run an action, noting on what it builds with a position where the matched source ends. */
const act = (action: Function, bindings: Record<string, unknown>, end: number | undefined): any => {
    const value = action(bindings);
    if (typeof value?.loc === 'number' && value.end === undefined) value.end = end;
    return value;
};

const faulted = (error: unknown, span: Span): Failure => {
    if (!(error instanceof ActionFault)) throw error;
    const at = error.at ?? span;
    return Refusal.fault(error.message, at.loc, at.end);
};

export type ParseResult<T> =
    | {
          type: 'success';
          value: T;
      }
    | {
          type: 'failure';
          failure: Failure;
      };

export type PatResult =
    | {
          type: 'success';
          bindings?: Record<string, any>;
          value?: any;
      }
    | {
          type: 'failure';
          failure: Failure;
      };

export type GrammarConfig = {
    reserved?: string[];
    defaultLayout?: string;
};

/**
 * The alternative that each rule took in a successful parse, as a tree: the rule, the index of the
 * option in the rule, the source range it read and the choices made inside it. Alternatives that
 * matched and were later abandoned, because something after them failed, are not in it.
 */
export type Choice = {
    rule: string;
    option: number;
    loc: number;
    end: number;
    children: Choice[];
};

/**
 * What the rules made of each part of the source they were tried on, for explaining a failure.
 * Parts are bounded source ranges (or fixed lists) under the layout they were read with; ask
 * `evidence` about the ones a diagnostic walk reaches. No projected tree exists.
 */
export type Trace = {
    /** What was traced, as the matcher read it. */
    root: MatchInput;
    /** The layout of the traced rule: the one under which `evidence` is asked about parts. */
    layout: CompiledLayout;
    /** What actions found wrong, wherever they were tried. */
    faults: Failure[];
    /** Which parts some rule matched, which had a wanted shape, which an action rejected. */
    evidence: TraceEvidence;
};

export type MatchLimits = {
    maxSteps?: number;
    maxDepth?: number;
    /**
     * Document-local structure (boundary partitions, shallow slices) to reuse across operations.
     * It holds no match results: each operation keeps its own budget, failures, actions and trace.
     */
    session?: LayoutSession;
};
export class MatchLimit extends Error {
    constructor(limit: 'work' | 'nesting' = 'work') {
        super(
            limit === 'nesting'
                ? 'syntax matching stopped at its nesting limit'
                : 'syntax matching stopped at its work limit',
        );
        this.name = 'MatchLimit';
    }
}

export class Grammar {
    static validateFile = validateGrammarFile;
    static malformedLayout = malformedLayout;
    rules: Record<string, Option[]> = {};
    fns: Record<string, Pat[]> = {};
    config: GrammarConfig;
    readonly layouts: Record<string, CompiledLayout> = Object.create(null);
    readonly layoutDefinitions: Record<string, readonly LayoutLevel[]>;
    readonly ruleOptions: Record<string, RuleOptions> = Object.create(null);
    readonly defaultLayout: CompiledLayout;
    constructor(
        grammarConfig: GrammarConfig = {},
        layouts: Record<string, readonly LayoutLevel[]> = {},
    ) {
        this.config = grammarConfig;
        this.layoutDefinitions = structuredClone(layouts);
        for (const [name, levels] of Object.entries(layouts))
            this.layouts[name] = compileLayout(levels);
        if (
            grammarConfig.defaultLayout !== undefined &&
            !Object.hasOwn(this.layouts, grammarConfig.defaultLayout)
        )
            throw new LayoutDeclarationError(
                `unknown default layout: ${grammarConfig.defaultLayout}`,
                { loc: -1 },
            );
        this.defaultLayout =
            grammarConfig.defaultLayout === undefined
                ? fallbackLayout
                : this.layouts[grammarConfig.defaultLayout];
    }
    layoutForRule(name: string): CompiledLayout {
        const selected = this.ruleOptions[name]?.layout;
        return selected === undefined ? this.defaultLayout : this.layouts[selected];
    }
    private setRuleOptions(name: string, options: RuleOptions) {
        if (options.layout !== undefined && !Object.hasOwn(this.layouts, options.layout))
            throw new LayoutDeclarationError(`unknown layout: ${options.layout}`, {
                loc: options.loc ?? -1,
                end: options.end,
            });
        this.ruleOptions[name] = { ...options };
    }
    add(name: string, rule: Option[], options: RuleOptions = {}) {
        if (!name) throw new Error(`no name given`);
        this.setRuleOptions(name, options);
        this.rules[name] = rule;
    }
    addRaw(name: string, rule: RawOption[], options: RuleOptions = {}) {
        this.setRuleOptions(name, options);
        if (!name) throw new Error(`no name given`);
        this.rules[name] = rule.map((option: RawOption): Option => {
            const labelled = option.label === undefined ? {} : { label: option.label.text };
            if (!option.res) return { pat: option.pat, ...labelled };
            const bindings: Record<string, string> = {};
            collectBindings(option.pat, bindings, {});
            const body = stringify(option.res);
            // console.log(bindings, body);
            try {
                const res = new Function(
                    `{${Object.keys(bindings).join(',')}}`,
                    body.trim().startsWith('{') ? body : 'return ' + body,
                );
                return { pat: option.pat, res, ...labelled };
            } catch (err) {
                console.log(bindings, body);
                throw err;
            }
        });
    }
    addFn(name: string, pats: Pat[]) {
        this.fns[name] = pats;
    }
    /**
     * Ordinary grouped nodes are adapted to sequence boundaries and matched under the default
     * layout, whether or not layouts are declared; see `adaptInput`.
     */
    parsePat(pat: Pat, node: Node): PatResult {
        const ctx = this.context();
        return this.matchEntry(pat, adaptInput(node, ctx.work), ctx);
    }
    /** Match a grouped Node through the legacy-input adapter. */
    parse<T>(rule: string, node: Node, limits?: MatchLimits): ParseResult<T> {
        const ctx = this.context(limits);
        return parseInput<T>(rule, adaptInput(node, ctx.work), ctx);
    }
    parseSource<T>(rule: string, contents: Node, limits?: MatchLimits): ParseResult<T> {
        return parseInput<T>(rule, inputOf(contents), this.context(limits));
    }
    parsePatSource(pat: Pat, contents: Node, limits?: MatchLimits): PatResult {
        const ctx = this.context(limits);
        const input = inputOf(contents);
        if (!hasMatchable(ctx, input))
            return {
                type: 'failure',
                failure: { loc: contents.loc, reason: 'source fragment is empty' },
            };
        return parsePatInput(pat, input, ctx);
    }
    private matchEntry(pat: Pat, input: MatchInput, ctx: Context): PatResult {
        if (!hasMatchable(ctx, input)) return emptyFailure(input);
        return parsePatInput(pat, input, ctx);
    }
    /** Match a range or fixed list the matcher reads directly (diagnostic walks hold these). */
    parseInput<T>(rule: string, input: MatchInput, limits?: MatchLimits): ParseResult<T> {
        return parseInput<T>(rule, input, this.context(limits));
    }
    /** Parse again, noting what the rules made of each part. */
    trace(rule: string, node: Node, limits?: MatchLimits): Trace {
        return this.traceInput(rule, adaptInput(node, this.context(limits).work), limits);
    }
    /**
     * The alternatives that a parse of `contents` took, or undefined if it does not parse. This is
     * for tools that compare another parser with the matcher's ordered choice, not for the compiler.
     */
    choicesSource(rule: string, contents: Node, limits?: MatchLimits): Choice | undefined {
        const ctx = this.context(limits);
        const choices: Choice[] = [];
        ctx.trace = { faults: [], evidence: new TraceEvidence(), choices };
        const result = parseInput(rule, inputOf(contents), ctx);
        return result.type === 'success' ? choices.at(-1) : undefined;
    }
    traceSource(rule: string, contents: Node, limits?: MatchLimits): Trace {
        return this.traceInput(rule, inputOf(contents), limits);
    }
    /**
     * The matcher records which input each rule accepted, shaped, refused or rejected, under the
     * layout it read it with. Consumers query that evidence by source range while they walk it.
     */
    traceInput(rule: string, input: MatchInput, limits?: MatchLimits): Trace {
        const ctx = this.context(limits);
        const trace: Trace = {
            root: input,
            layout: this.layoutForRule(rule),
            faults: [],
            evidence: new TraceEvidence(),
        };
        ctx.trace = { faults: trace.faults, evidence: trace.evidence };
        parseInput(rule, input, ctx);
        return trace;
    }
    private context(limits?: MatchLimits): Context {
        return makeContext(
            this.rules,
            this.config,
            this.defaultLayout,
            (name) => this.layoutForRule(name),
            limits,
        );
    }
}

function makeContext(
    rules: Rules,
    config: GrammarConfig,
    layout: CompiledLayout,
    layoutForRule: (name: string) => CompiledLayout,
    limits?: MatchLimits,
): Context {
    const ctx: Context = {
        rules,
        config,
        remaining: limits?.maxSteps,
        maxDepth: limits?.maxDepth,
        layout,
        layoutForRule,
        session: undefined as unknown as LayoutSession,
        work: (depth) => {
            if (spend(ctx, 1)) throw new MatchLimit('work');
            if (depth > (ctx.maxDepth ?? 512)) throw new MatchLimit('nesting');
        },
    };
    const charge = (units: number) => {
        if (spend(ctx, units)) throw new MatchLimit('work');
    };
    ctx.session = limits?.session ? limits.session.forOperation(charge) : new LayoutSession(charge);
    return ctx;
}

/**
 * Rules a caller supplies directly, outside any `Grammar` (the IR fixtures do this), matched
 * under the fixed default layout.
 */
export type RuleSet = { rules: Rules; config: GrammarConfig } & MatchLimits;
const ruleSetContext = (set: RuleSet) =>
    makeContext(set.rules, set.config, fallbackLayout, () => fallbackLayout, set);
/** Match a grouped Node against `rule` of a caller-supplied rule set (legacy-input adapter). */
export const parse = <T>(rule: string, node: Node, set: RuleSet): ParseResult<T> => {
    const ctx = ruleSetContext(set);
    return parseInput<T>(rule, adaptInput(node, ctx.work), ctx);
};
/** Match a grouped Node against a pattern of a caller-supplied rule set. */
export const parsePat = (pat: Pat, node: Node, set: RuleSet): PatResult => {
    const ctx = ruleSetContext(set);
    const input = adaptInput(node, ctx.work);
    return hasMatchable(ctx, input) ? parsePatInput(pat, input, ctx) : emptyFailure(input);
};

type Rules = Record<string, Option[]>;
type Span = { loc: number; end?: number };

/** The rules already known not to match one input, and the rules being matched against it. */
type Slot = { failures?: Map<string, ParseResult<never>>; active?: string[] };

/** What one operation (one `parse` of one input) knows. Nothing here outlives it. */
type Context = {
    /** The layout of the rule being matched: anonymous patterns use their owning rule's. */
    layout: CompiledLayout;
    layoutForRule: (name: string) => CompiledLayout;
    /** Boundary structure shared with the document; charges scans to this operation. */
    session: LayoutSession;
    /** Charged by the entry adapter. */
    work: (depth: number) => void;
    remaining?: number;
    maxDepth?: number;
    rules: Rules;
    config: GrammarConfig;
    /**
     * Failures and recursion, keyed by owner, range or boundary, layout, rule and selected
     * alternative. Alternatives of a rule often start alike, so without remembering the
     * failures a mistake deep in the input is looked for again by every alternative above it,
     * which takes time exponential in the depth. Only failures are kept: each success runs its
     * action afresh.
     */
    slots?: WeakMap<object, Map<CompiledLayout, Map<number | string, Slot>>>;
    /** Stable one-item and empty lists made up while matching, so that each is made up once. */
    views?: WeakMap<object, Map<string, ItemsRange>>;
    trace?: { faults: Failure[]; evidence: TraceEvidence; choices?: Choice[] };
    lastSlot?: { owner: object; key: number | string; layout: CompiledLayout; slot: Slot };
    /** (token, rule, layout) triples of the rules being matched against a single token. */
    tokens?: unknown[];
};

/** Charge `units` of work; true when the budget is exhausted. */
const spend = (ctx: Context, units: number) =>
    ctx.remaining !== undefined && (ctx.remaining -= units) < 0;

const slotOf = (ctx: Context, input: MatchInput): Slot => {
    const { owner, key } = identityOf(input);
    // Alternatives and callees ask about the same input one after another: remember the last.
    const last = ctx.lastSlot;
    if (last && last.owner === owner && last.key === key && last.layout === ctx.layout)
        return last.slot;
    ctx.slots ??= new WeakMap();
    let layouts = ctx.slots.get(owner);
    if (!layouts) ctx.slots.set(owner, (layouts = new Map()));
    let keys = layouts.get(ctx.layout);
    if (!keys) layouts.set(ctx.layout, (keys = new Map()));
    let slot = keys.get(key);
    if (!slot) keys.set(key, (slot = {}));
    ctx.lastSlot = { owner, key, layout: ctx.layout, slot };
    return slot;
};

const emptyFailure = (input: MatchInput): Refusal => {
    let loc: number, end: number;
    if ('owner' in input) ({ loc, end } = rangeSpan(input));
    else if (input.type === 'empty') ({ loc, end } = { loc: input.gap.loc, end: input.gap.end });
    else loc = end = input.loc;
    return new Refusal('source fragment is empty', loc, end);
};

/** Quote text for a failure message; plain text needs no escaping, so skip the JSON round trip. */
const quote = (text: string) =>
    /^[ -!#-\[\]-~]*$/.test(text) ? '"' + text + '"' : JSON.stringify(text);

const brief = (shape: Shape) => {
    switch (shape.t) {
        case 'none':
            return 'empty';
        case 'leaf':
            return shape.node.type + ':' + shape.node.text;
        case 'wrapper':
            return `wrapper(${quote(shape.node.kind)})`;
        case 'list':
            return `list(${quote(shape.list.kind)})`;
    }
};

const fail = (
    input: MatchInput,
    reason: string | ((a: any, b: any) => string),
    a?: unknown,
    b?: unknown,
    at?: { loc: number },
): Refusal => new Refusal(reason, at ? at.loc : input, undefined, a, b);

/** Whether an entry can be what a literal or wrapper pattern asks for: what it checks first. */
const entryIs = (pat: Pat & { type: 'literal' | 'wrapper' }, shape: Shape) =>
    pat.type === 'literal'
        ? shape.t === 'leaf' && shape.node.text === pat.text.text
        : shape.t === 'wrapper' && shape.node.kind === pat.kind.text;

/** Whether `text` matches; a plain regular expression needs no match array. */
const matches = (rx: RegExp, text: string) =>
    rx.global || rx.sticky ? text.match(rx) !== null : rx.test(text);

/** The failure-cache key of one option of a rule, made once. */
const optionKeys = new Map<string, string[]>();
const optionKey = (rule: string, option: number): string => {
    let keys = optionKeys.get(rule);
    if (!keys) optionKeys.set(rule, (keys = []));
    return (keys[option] ??= `${rule}#${option}`);
};

/** What each refusal says, made only when somebody reads it (see `Refusal`). */
const why = {
    regexp: (text: string, regexp: RegExp) =>
        `regexp mismatch, found ${quote(text)}, expected ${regexp}`,
    literal: (text: string, expected: string) =>
        `literal mismatch, found ${quote(text)}, expected ${quote(expected)}`,
    notToken: (shape: Shape) => 'not an id/op: ' + brief(shape),
    regex: (rx: RegExp, text: string) => `regex failed to match ${rx} vs ${text}`,
    notId: (shape: Shape) => `not an id, found a ${brief(shape)}`,
    reserved: (text: string) => text + ' is a reserved word',
    notText: (shape: Shape) => `not string text, found a ${brief(shape)}`,
    notOp: (shape: Shape) => `not an op, found a ${brief(shape)}`,
    notWrapper: (shape: Shape) => 'not a wrapper, found a ' + brief(shape),
    wrapperKind: (expected: string, found: string) =>
        `expected ${quote(expected)} wrapper, found ${quote(found)}`,
    notList: (shape: Shape) => 'not a list, found a ' + brief(shape),
    listKind: (expected: string, found: string) =>
        `expected ${quote(expected)} list, found ${quote(found)}`,
    notEnough: (view: ListView, minCount: Pat[]) =>
        `not enough items ${view.kind}. ${view.count} total items; ${minCount} required pattern items`,
    wrongCount: (view: ListView, pat: Pat & { type: 'list' }) =>
        `wrong number of items while processing ${view.kind}. ${view.count} total items; ${pat.items.length} pattern items. ${pat.items.map((i) => i.type)}`,
    ranOut: (view: ListView, pat: Pat & { type: 'list' }) =>
        `ran out of items while processing ${view.kind}. ${view.count} total items; ${pat.items.length} pattern items. ${pat.items.map((i) => i.type)}`,
    leftOver: (index: number) => `Didn't parse all children ${index}`,
    noOption: (rule: string) => `no option of rule ${rule} matched.`,
    misplaced: (type: string) => `Cant have a ${type} outside of a list`,
    listItem: (n: number, inner: Refusal) => `list item ${n}: ` + inner.reason,
    noId: (shape: Shape) => 'not an id, found ' + (shape.t === 'leaf' ? shape.node.type : shape.t),
};

const record = (ctx: Context, kind: EvidenceKind, input: MatchInput, rule?: string) => {
    ctx.trace?.evidence.record(kind, input, ctx.layout, rule);
};

const parsePatInput = (
    pat: Pat,
    input: MatchInput,
    ctx: Context,
    depth = 0,
    shape = shapeOf(ctx, input),
): PatResult => {
    const result = matchPat(pat, input, shape, ctx, depth);
    if (result.type === 'success' && pat.type === 'list') record(ctx, 'shaped', input);
    return result;
};

const matchPat = (
    pat: Pat,
    input: MatchInput,
    shape: Shape,
    ctx: Context,
    depth: number,
): PatResult => {
    if (ctx.remaining !== undefined && --ctx.remaining < 0) throw new MatchLimit('work');
    if ((ctx.maxDepth !== undefined && depth > ctx.maxDepth) || depth > 1000)
        throw new MatchLimit('nesting');
    switch (pat.type) {
        case 'regexp': {
            if (shape.t === 'leaf') {
                if (matches(pat.regexp, shape.node.text)) {
                    return { type: 'success', value: shape.node };
                } else {
                    return fail(input, why.regexp, shape.node.text, pat.regexp);
                }
            } else {
                return fail(input, why.notToken, shape);
            }
        }
        case 'literal':
            if (shape.t === 'leaf') {
                if (shape.node.text === pat.text.text) {
                    return { type: 'success', value: shape.node };
                } else {
                    return fail(input, why.literal, shape.node.text, pat.text.text);
                }
            } else {
                return fail(input, why.notToken, shape);
            }
        case 'rule': {
            const node = shape.t === 'leaf' ? shape.node : undefined;
            if (pat.rule.type === 'regex') {
                if (node?.type === 'id') {
                    const rx = pat.rule.rx;
                    if (matches(rx, node.text)) {
                        return { type: 'success', bindings: { [pat.name.text]: node } };
                    } else {
                        return fail(input, why.regex, rx, node.text);
                    }
                }
                return fail(input, why.notId, shape);
            }
            const name = pat.rule.text;
            if (name === 'id') {
                if (node?.type === 'id') {
                    if (ctx.config.reserved?.includes(node.text)) {
                        return fail(input, why.reserved, node.text);
                    }
                    return {
                        type: 'success',
                        bindings: { [pat.name.text]: node },
                    };
                }
                return fail(input, why.notId, shape);
            } else if (name === 'chars') {
                // The text of a string, where a reserved word is only its letters.
                if (node?.type === 'id') {
                    return { type: 'success', bindings: { [pat.name.text]: node } };
                }
                return fail(input, why.notText, shape);
            } else if (name === 'op') {
                if (node?.type === 'op') {
                    return {
                        type: 'success',
                        bindings: { [pat.name.text]: node },
                    };
                }
                return fail(input, why.notOp, shape);
            } else if (name === '*') {
                return { type: 'success', value: nodeOfShape(ctx, shape) };
            } else {
                const inner = parseInput(name, input, ctx, depth + 1);
                if (inner.type === 'failure') {
                    return inner;
                }
                return {
                    type: 'success',
                    bindings: { [pat.name.text]: inner.value },
                };
            }
        }
        case 'wrapper': {
            if (shape.t !== 'wrapper') return fail(input, why.notWrapper, shape);
            const wrapped = shape.node;
            if (wrapped.kind !== pat.kind.text) {
                return fail(input, why.wrapperKind, pat.kind.text, wrapped.kind);
            }
            const contents =
                wrapped.child && wrapped.child.type !== 'empty'
                    ? inputOf(wrapped.child)
                    : undefined;
            const inside = contents ? shapeOf(ctx, contents) : NONE;
            if (!contents || inside.t === 'none') {
                if (!pat.child) return { type: 'success' };
                if (pat.child.type === 'list') {
                    const kind = canonicalKind(ctx.layout, pat.child.kind.text as PatternKind);
                    const empty = memoItems(ctx, wrapped, 'empty ' + kind, () =>
                        itemsRange(kind, [], 0, 0, wrapped.loc, wrapped.end),
                    );
                    return parsePatInput(pat.child, empty, ctx, depth + 1);
                }
                return fail(input, `wrapper has no contents`);
            }
            if (!pat.child) return fail(input, `wrapper has contents, expected empty`);
            if (
                pat.child.type === 'list' &&
                pat.child.items.length === 1 &&
                isSpread(pat.child.items[0])
            ) {
                const patLevel = layoutLevel(ctx.layout, pat.child.kind.text as PatternKind);
                const childLevel =
                    inside.t === 'list' ? layoutLevel(ctx.layout, inside.list.kind) : null;
                // don't ignore strings
                if (
                    patLevel !== -1 &&
                    Number.isFinite(patLevel) &&
                    (childLevel == null || childLevel === -1 || childLevel > patLevel)
                ) {
                    const kind = canonicalKind(ctx.layout, pat.child.kind.text as PatternKind);
                    const alone = memoItems(ctx, wrapped, 'alone ' + kind, () =>
                        itemsRange(
                            kind,
                            [contents as Node | SequenceRange],
                            0,
                            1,
                            spanOf(contents).loc,
                            spanOf(contents).end,
                        ),
                    );
                    return parsePatInput(pat.child, alone, ctx, depth + 1);
                }
            }
            return parsePatInput(pat.child, contents, ctx, depth + 1, inside);
        }
        case 'list': {
            if (shape.t !== 'list') return fail(input, why.notList, shape);
            const view = shape.list;
            if (view.kind !== canonicalKind(ctx.layout, pat.kind.text as PatternKind)) {
                return fail(input, why.listKind, pat.kind.text, view.kind);
            }
            const count = view.count;
            const { hasSpread, minCount } = listInfo(pat);
            if (hasSpread) {
                if (minCount.length > count) {
                    return fail(input, why.notEnough, view, minCount);
                }
            } else if (pat.items.length !== count) {
                return fail(input, why.wrongCount, view, pat);
            }
            const bindings: Record<string, any> = {};
            let i = 0;
            let n = -1;
            const entryLoc = (index: number) => locOf(entryOf(view, index));
            for (let item of pat.items) {
                n++;
                if (i >= count && !isSpread(item)) {
                    return fail(input, why.ranOut, view, pat);
                }
                switch (item.type) {
                    case 'rest': {
                        if (item.multi) {
                            const got: any[] = [];
                            const options = ctx.rules[item.rule.text];
                            if (!options) throw new Error(`Unknown rule ${item.rule.text}`);

                            const callee = ctx.layoutForRule(item.rule.text) ?? fallbackLayout;
                            while (i < count) {
                                let chosen: ParseResult<any> | undefined;
                                let used = 0;
                                for (let option = 0; option < options.length; option++) {
                                    const optionPat = options[option].pat;
                                    if (optionPat.type !== 'list') continue;
                                    // A longer prefix reads under the callee's layout as the weakest
                                    // class of the gaps inside it; an option for another kind
                                    // cannot match it, so it is not tried (see `PrefixKinds`).
                                    let kinds: PrefixKinds | undefined;
                                    for (let end = i + 1; end <= count; end++) {
                                        const judged =
                                            end === i + 1
                                                ? 'try'
                                                : (kinds ??= new PrefixKinds(
                                                      view,
                                                      i,
                                                      callee,
                                                      optionPat.kind.text as PatternKind,
                                                  )).step(end, ctx.session);
                                        if (judged === 'stop') break;
                                        if (judged === 'skip') continue;
                                        // A chunk with a count of items the option's list
                                        // pattern cannot take is refused at once, so it is not
                                        // tried. A single entry is always a one-item boundary;
                                        // a longer prefix has as many items as entries only
                                        // when the callee reads it as the caller did.
                                        const size = end - i;
                                        if (size === 1 || callee === ctx.layout) {
                                            const arity = listInfo(optionPat);
                                            const fits = arity.hasSpread
                                                ? arity.minCount.length <= size
                                                : optionPat.items.length === size;
                                            if (!fits) {
                                                if (
                                                    !arity.hasSpread &&
                                                    size >= optionPat.items.length
                                                )
                                                    break;
                                                continue;
                                            }
                                        }
                                        // A one-entry chunk whose only item wants a given token
                                        // or wrapper is refused at once when the entry is not one.
                                        if (
                                            size === 1 &&
                                            view.part &&
                                            optionPat.items.length === 1
                                        ) {
                                            const only = optionPat.items[0];
                                            if (
                                                (only.type === 'literal' ||
                                                    only.type === 'wrapper') &&
                                                !entryIs(only, shapeOf(ctx, entryOf(view, i)))
                                            )
                                                continue;
                                        }
                                        // ** consumes a list-shaped chunk of the caller's
                                        // entries. Its outer list is a matching boundary, even
                                        // for a single entry already shaped as a list. Each
                                        // operand still owns its original source.
                                        const chunk =
                                            end === i + 1
                                                ? aloneOf(
                                                      view,
                                                      i,
                                                      optionPat.kind.text as PatternKind,
                                                  )
                                                : entriesOf(view, i, end);
                                        ctx.session.note('prefixAttempts');
                                        ctx.session.spend(1);
                                        const result = parseInput(
                                            item.rule.text,
                                            chunk,
                                            ctx,
                                            depth + 1,
                                            option,
                                        );
                                        if (result.type === 'success') {
                                            chosen = result;
                                            used = end - i;
                                            break;
                                        }
                                    }
                                    if (chosen) break;
                                }
                                if (!chosen || chosen.type === 'failure')
                                    return {
                                        type: 'failure',
                                        failure: new Refusal(
                                            `No option consumed children in **${item.rule.text}`,
                                            entryLoc(i),
                                        ),
                                    };
                                got.push(chosen.value);
                                i += used;
                            }
                            bindings[item.name.text] = got;
                            return { type: 'success', bindings };
                        }

                        // What is left of the entries, as the original range (or, when entries
                        // of a fixed list are all that remain, a window over them).
                        const tail =
                            i < count
                                ? entriesOf(view, i, count)
                                : itemsRange(
                                      view.kind,
                                      [],
                                      0,
                                      0,
                                      spanOf(input).loc,
                                      spanOf(input).end,
                                  );
                        const parsed = parseInput(item.rule.text, tail, ctx, depth + 1);
                        if (parsed.type === 'failure') return parsed;
                        bindings[item.name.text] = parsed.value;
                        return { type: 'success', bindings };
                    }
                    case 'many': {
                        const got: any[] = [];
                        for (; i < count; i++) {
                            const parsed = parseInput(
                                item.rule.text,
                                entryOf(view, i),
                                ctx,
                                depth + 1,
                            );
                            if (parsed.type === 'failure') {
                                // Nothing left to consume the rest of this list
                                if (n === pat.items.length - 1) {
                                    return parsed;
                                } else {
                                    break;
                                }
                            }
                            got.push(parsed.value);
                        }
                        bindings[item.name.text] = got;
                        if (i >= count) {
                            return { type: 'success', bindings };
                        }
                        continue;
                    }
                    case 'many-items': {
                        if (!item.items.length && i < count)
                            return fail(input, 'empty repeated pattern');
                        // A group with items after it repeats until its first item does not
                        // match; a last one has to take every entry that is left.
                        const last = n === pat.items.length - 1;
                        const got: Record<string, any>[] = [];
                        repeating: while (i < count) {
                            const inner: Record<string, any> = {};
                            for (const [at, child] of item.items.entries()) {
                                if (i >= count) return fail(input, `ran out of items`);
                                const result = parsePatInput(
                                    child,
                                    entryOf(view, i),
                                    ctx,
                                    depth + 1,
                                );
                                if (result.type === 'failure') {
                                    if (at === 0 && !last) break repeating;
                                    return result;
                                }
                                Object.assign(inner, result.bindings);
                                i++;
                            }
                            got.push(inner);
                        }
                        bindings[item.name.text] = got;
                        if (last) return { type: 'success', bindings };
                        continue;
                    }
                    default: {
                        const parsed = parsePatInput(item, entryOf(view, i), ctx, depth + 1);
                        if (parsed.type === 'failure') {
                            const at = n;
                            const inner = parsed.failure;
                            return inner instanceof Refusal
                                ? inner.reworded(why.listItem, at, inner)
                                : {
                                      type: 'failure',
                                      failure: {
                                          ...inner,
                                          reason: `list item ${at}: ` + inner.reason,
                                      },
                                  };
                        }
                        Object.assign(bindings, parsed.bindings);
                        i++;
                        continue;
                    }
                }
            }
            if (i < count) return fail(input, why.leftOver, i, undefined, { loc: entryLoc(i) });
            if (Object.keys(bindings).length === 0) {
                return { type: 'success', value: nodeOfShape(ctx, shape) };
            }
            return { type: 'success', bindings };
        }
        case 'rest':
        case 'many':
        case 'many-items':
            return fail(input, why.misplaced, pat.type);
        // throw new Error(`Invalid rule; cant have ${pat.type} outside of a list literal`);
    }
};

const builtinRules = ['id', 'chars', 'op', 'any', '*'];

const parseInput = <T>(
    rule: string,
    input: MatchInput,
    ctx: Context,
    depth = 0,
    selectedOption?: number,
): ParseResult<T> => {
    const previous = ctx.layout;
    // Named callees choose their own layout; the same original input is read under it.
    if (!builtinRules.includes(rule)) ctx.layout = ctx.layoutForRule(rule) ?? fallbackLayout;
    try {
        return parseRule<T>(rule, input, ctx, depth, selectedOption);
    } finally {
        ctx.layout = previous;
    }
};
/** Record that `rule` took its `option`, around the choices made since `mark`. */
const choose = (
    choices: Choice[],
    mark: number,
    rule: string,
    option: number,
    input: MatchInput,
) => {
    const { loc, end } = spanOf(input);
    const children = choices.splice(mark);
    choices.push({ rule, option, loc, end: end ?? loc, children });
};
const parseRule = <T>(
    rule: string,
    input: MatchInput,
    ctx: Context,
    depth: number,
    selectedOption?: number,
): ParseResult<T> => {
    const shape = shapeOf(ctx, input);
    if (rule === 'id') {
        if (shape.t === 'leaf' && shape.node.type === 'id') {
            return { type: 'success', value: shape.node as T };
        } else {
            return new Refusal(why.noId, input, undefined, shape);
        }
    }
    if (rule === 'any') {
        return { type: 'success', value: nodeOfShape(ctx, shape) as T };
    }
    if (!ctx.rules[rule]) {
        console.log(ctx.rules);
        throw new ParseError(nodeOfShape(ctx, shape)!, 'Unknown rule: ' + rule);
    }
    if (shape.t === 'none') return emptyFailure(input);
    // A single token is cheap to try again.
    const keeps = shape.t === 'list' || shape.t === 'wrapper';
    const cacheKey = selectedOption === undefined ? rule : optionKey(rule, selectedOption);
    // Rules being matched against this input, to refuse a rule that would only call itself. A
    // token has no slot: the few rules active on one are kept on a stack of (token, rule, layout).
    const slot = keeps ? slotOf(ctx, input) : undefined;
    const known = slot?.failures?.get(cacheKey);
    if (known) return known;
    const active = slot ? (slot.active ??= []) : undefined;
    const token = keeps ? undefined : (shape as { node: Node }).node;
    const tokens = token ? (ctx.tokens ??= []) : undefined;
    let recursive = active ? active.includes(cacheKey) : false;
    if (tokens)
        for (let k = 0; k < tokens.length && !recursive; k += 3)
            recursive =
                tokens[k] === token && tokens[k + 1] === cacheKey && tokens[k + 2] === ctx.layout;
    if (recursive) {
        const span = spanOf(input);
        return new Refusal(`recursive rule ${rule} made no progress`, span.loc, span.end);
    }
    if (active) active.push(cacheKey);
    else tokens!.push(token, cacheKey, ctx.layout);
    try {
        const failures = [];
        // Choices recorded since here belong to this rule's attempts; an attempt that fails
        // takes its own back, and a rule that succeeds wraps what its option recorded.
        const choices = ctx.trace?.choices;
        const mark = choices ? choices.length : 0;
        const options = ctx.rules[rule];
        const last = selectedOption ?? options.length - 1;
        for (let at = selectedOption ?? 0; at <= last; at++) {
            const { pat, res } = options[at];
            if (choices) choices.length = mark;
            const result = parsePatInput(pat, input, ctx, depth + 1, shape);
            if (result.type === 'success') {
                if (!res) {
                    record(ctx, 'matched', input);
                    if (choices) choose(choices, mark, rule, at, input);
                    return { type: 'success', value: result.value };
                }
                const node = nodeOfShape(ctx, shape);
                const bindings = Object.keys(result.bindings ?? {}).length
                    ? { ...result.bindings, node }
                    : { node };
                const span = spanOf(input);
                try {
                    const value = act(res, bindings, span.end);
                    record(ctx, 'matched', input);
                    if (choices) choose(choices, mark, rule, at, input);
                    return { type: 'success', value };
                } catch (error) {
                    const failure = faulted(error, span);
                    ctx.trace?.faults.push(failure);
                    record(ctx, 'rejected', input);
                    failures.push({ type: 'failure' as const, failure });
                    continue;
                }
            }
            failures.push(result);
        }
        if (choices) choices.length = mark;
        record(ctx, 'refused', input, rule);
        // Words, per-option children and the node they are about are made when asked for.
        const failed = new RuleRefusal(rule, input, failures, ctx, ctx.layout, shape);
        if (slot) (slot.failures ??= new Map()).set(cacheKey, failed);
        return failed;
    } finally {
        if (active) active.pop();
        else tokens!.length -= 3;
    }
};

const isSpread = (s: Pat) => s.type === 'rest' || s.type === 'many' || s.type === 'many-items';
const infos = new WeakMap<Pat, { hasSpread: boolean; minCount: Pat[] }>();
/** What a list pattern requires of the entries it is given; derived from the grammar only. */
const listInfo = (pat: Pat & { type: 'list' }) => {
    let known = infos.get(pat);
    if (!known)
        infos.set(
            pat,
            (known = {
                hasSpread: pat.items.some(isSpread),
                minCount: pat.items.filter((n) => !isSpread(n) || (n.type === 'rest' && !n.multi)),
            }),
        );
    return known;
};

export const unParse = (
    pat: Pat,
    named: Record<string, Node | Node[] | Record<string, Node>>,
): Node | Node[] => {
    switch (pat.type) {
        case 'literal':
            return pat.text;
        case 'regexp':
            return { type: 'id', text: 'RE', loc: -1 };
        case 'rule':
            return named[pat.name.text] as Node;
        case 'wrapper':
            return {
                type: 'wrapper',
                kind: pat.kind.text as WrapperKind,
                loc: -1,
                child: pat.child ? (unParse(pat.child, named) as Node) : undefined,
            };
        case 'list':
            return {
                type: 'list',
                kind: pat.kind.text as PatternKind,
                loc: -1,
                children: pat.items.flatMap((item) => unParse(item, named)),
            };
        case 'rest':
            return named[pat.name.text] as Node[];
        case 'many':
            return named[pat.name.text] as Node[];
        case 'many-items':
            return named[pat.name.text] as Node[];
    }
};
