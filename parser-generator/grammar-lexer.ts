import {
    canonicalKind,
    layoutLevel,
    sourceFromNode,
    compileLayout,
    defaultLayout as fallbackLayout,
    type SourceFragment,
    type Projection,
    type CompiledLayout,
    type LayoutLevel,
} from './layout.ts';
import {
    LayoutSession,
    atomAt,
    atomCount,
    bounded,
    inputOf,
    itemsRange,
    rangeSpan,
    nodeSpan,
    sequenceRange,
    type ItemsRange,
    type MatchInput,
    type Partition,
    type SequenceRange,
} from './layout-cursor.ts';
import {
    fragmentOfInput,
    inputOfFragment,
    projectContents,
    projectEvidence,
    traceProjections,
    type Evidence,
} from './trace-projection.ts';
import { JSONValue } from './json.ts';
import { Id, Op, Node, stringify, ListKind, WrapperKind } from './lexer.ts';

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

export type Option = { pat: Pat; res?: Function };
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
    return items;
}
export function malformedLayout(node: Node): never {
    throw new LayoutDeclarationError('malformed layout declaration or alias group', node);
}
export type RawOption = { pat: Pat; res?: Node };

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

export const list = (kind: ListKind, ...items: Pat[]): Pat => ({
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

/** Run an action, noting on what it builds with a position where the matched source ends. */
const act = (action: Function, bindings: Record<string, unknown>, end: number | undefined): any => {
    const value = action(bindings);
    if (typeof value?.loc === 'number' && value.end === undefined) value.end = end;
    return value;
};

const faulted = (error: unknown, span: Span): Failure => {
    if (!(error instanceof ActionFault)) throw error;
    const at = error.at ?? span;
    return { reason: error.message, loc: at.loc, end: at.end, fault: true };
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

/** What the rules made of each part of a tree they were tried on, for explaining a failure. */
export type Trace = {
    root?: Node;
    /** The parts some rule matched. */
    matched: Set<Node>;
    /** The parts with the shape that a pattern inside a rule wanted. */
    shaped: Set<Node>;
    /** The parts an action refused what it was given from. */
    rejected: Set<Node>;
    /** The rules that refused each part. */
    refused: Map<Node, Set<string>>;
    /** What actions found wrong, wherever they were tried. */
    faults: Failure[];
    /** Direct provenance for interpreted views, including refused alternatives. */
    fragments?: Map<Node, SourceFragment>;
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
    constructor() {
        super('syntax matching stopped at its work limit');
        this.name = 'MatchLimit';
    }
}

const newTrace = (): Trace => ({
    matched: new Set(),
    shaped: new Set(),
    rejected: new Set(),
    refused: new Map(),
    faults: [],
    fragments: new Map(),
});

/**
 * Ordinary grouped nodes are external input: they are adapted once, at the entry, to sequence
 * boundaries (the documented legacy-input adapter) and matched like source. An explicitly empty
 * list stays an empty list of its kind.
 */
const adaptNode = (node: Node, work?: (depth: number) => void): MatchInput => {
    if (node.type === 'list' && node.kind !== '"' && node.kind !== ',' && node.kind !== ';') {
        // An explicit grouping with no boundary of its own to keep (nothing, or one entry) is a
        // synthetic singleton boundary: it stays a list of that kind, as the caller built it.
        if (node.children.length === 0) return itemsRange(node.kind, [], 0, 0, node.loc, node.end);
        if (node.children.length === 1)
            return itemsRange(
                node.kind,
                [inputOf(sourceFromNode(node.children[0], work)) as Node | SequenceRange],
                0,
                1,
                node.loc,
                node.end,
            );
    }
    if (node.type === 'list' && !node.children.length)
        return itemsRange(node.kind, [], 0, 0, node.loc, node.end);
    return inputOf(sourceFromNode(node, work));
};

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
            if (!option.res) return { pat: option.pat };
            const bindings: Record<string, string> = {};
            collectBindings(option.pat, bindings, {});
            const body = stringify(option.res);
            // console.log(bindings, body);
            try {
                const res = new Function(
                    `{${Object.keys(bindings).join(',')}}`,
                    body.trim().startsWith('{') ? body : 'return ' + body,
                );
                return { pat: option.pat, res };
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
     * layout, whether or not layouts are declared; see `adaptNode`.
     */
    parsePat(pat: Pat, node: Node): PatResult {
        const ctx = this.context();
        return this.matchEntry(pat, adaptNode(node, ctx.work), ctx);
    }
    /** Match a grouped Node through the legacy-input adapter. */
    parse<T>(rule: string, node: Node, limits?: MatchLimits): ParseResult<T> {
        const ctx = this.context(limits);
        return parseInput<T>(rule, adaptNode(node, ctx.work), ctx);
    }
    /**
     * Project complete original input with the entry rule's declared layout. This is a consumer
     * facing view for item partitioning (src/parse.ts, fixtures); matching never uses it.
     */
    projectSource(rule: string, contents: Node, limits?: MatchLimits): Projection {
        const ctx = this.context(limits);
        return projectContents(contents, this.layoutForRule(rule), ctx.work);
    }
    parseSource<T>(rule: string, contents: Node, limits?: MatchLimits): ParseResult<T> {
        return parseInput<T>(rule, inputOf(contents), this.context(limits));
    }
    parseFragment<T>(rule: string, fragment: SourceFragment, limits?: MatchLimits): ParseResult<T> {
        return parseInput<T>(rule, inputOfFragment(fragment), this.context(limits));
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
        if (!hasMatchable(ctx, input)) return emptyFailure(ctx, input);
        return parsePatInput(pat, input, ctx);
    }
    /** Parse again, noting what the rules made of each part. */
    trace(rule: string, node: Node, limits?: MatchLimits): Trace {
        return this.traceInput(rule, adaptNode(node, this.context(limits).work), limits, node);
    }
    traceSource(rule: string, contents: Node, limits?: MatchLimits): Trace {
        return this.traceInput(rule, inputOf(contents), limits);
    }
    traceFragment(rule: string, fragment: SourceFragment, limits?: MatchLimits): Trace {
        return this.traceInput(rule, inputOfFragment(fragment), limits);
    }
    /**
     * The matcher records which input each rule accepted, shaped, refused or rejected; the
     * projected nodes the diagnostic consumers still identify parts by are looked up afterwards
     * (trace-projection.ts), so none exists while matching.
     */
    private traceInput(rule: string, input: MatchInput, limits?: MatchLimits, fallback?: Node) {
        const trace = newTrace();
        const ctx = this.context(limits);
        ctx.trace = { faults: trace.faults, evidence: [] };
        const fragment = fragmentOfInput(input);
        const projections = traceProjections(ctx.work);
        const frame = fragment
            ? projections.project(fragment, this.layoutForRule(rule))
            : undefined;
        trace.root = frame?.node ?? fallback;
        const retain = (view: Projection) => {
            if (view.node) trace.fragments!.set(view.node, view.fragment);
            view.children.forEach(retain);
        };
        if (frame) retain(frame);
        if (!frame || frame.node) parseInput(rule, input, ctx);
        projectEvidence(trace, projections, ctx.trace.evidence);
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
            if (spend(ctx, 1) || depth > (ctx.maxDepth ?? 512)) throw new MatchLimit();
        },
    };
    const charge = (units: number) => {
        if (spend(ctx, units)) throw new MatchLimit();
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
    return parseInput<T>(rule, adaptNode(node, ctx.work), ctx);
};
/** Match a grouped Node against a pattern of a caller-supplied rule set. */
export const parsePat = (pat: Pat, node: Node, set: RuleSet): PatResult => {
    const ctx = ruleSetContext(set);
    const input = adaptNode(node, ctx.work);
    return hasMatchable(ctx, input) ? parsePatInput(pat, input, ctx) : emptyFailure(ctx, input);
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
    trace?: { faults: Failure[]; evidence: Evidence[] };
};

/** Charge `units` of work; true when the budget is exhausted. */
const spend = (ctx: Context, units: number) =>
    ctx.remaining !== undefined && (ctx.remaining -= units) < 0;

const slotOf = (ctx: Context, input: MatchInput): Slot => {
    let owner: object;
    let key: number | string;
    if ('owner' in input) {
        owner = input.owner;
        key =
            input.boundary === undefined
                ? input.start * (atomCount(input.owner) + 1) + input.end
                : `${input.boundary}:${input.start}:${input.end}`;
    } else if (input.type === 'items') {
        owner = input.children;
        key = `${input.kind}/${input.from}:${input.to}`;
    } else {
        owner = input;
        key = 0;
    }
    ctx.slots ??= new WeakMap();
    let layouts = ctx.slots.get(owner);
    if (!layouts) ctx.slots.set(owner, (layouts = new Map()));
    let keys = layouts.get(ctx.layout);
    if (!keys) layouts.set(ctx.layout, (keys = new Map()));
    let slot = keys.get(key);
    if (!slot) keys.set(key, (slot = {}));
    return slot;
};

/** A made-up list of `kind` over `children` that is the same object each time it is asked for. */
const memoItems = (
    ctx: Context,
    owner: object,
    key: string,
    make: () => ItemsRange,
): ItemsRange => {
    ctx.views ??= new WeakMap();
    let known = ctx.views.get(owner);
    if (!known) ctx.views.set(owner, (known = new Map()));
    let found = known.get(key);
    if (!found) known.set(key, (found = make()));
    return found;
};

// ---------------------------------------------------------------------------------------------
// What an input looks like under the current layout. Nothing below builds a node for the
// grouping of a range: a list view is a partition (or a window of the owner's entries) read
// through the shared session.
// ---------------------------------------------------------------------------------------------

/** A list as seen under a layout: its kind and children, read in place. */
type ListView = {
    readonly kind: ListKind;
    readonly count: number;
    /** The input that is the list, after singleton fixed lists collapse onto their child. */
    readonly input: MatchInput;
    readonly part?: Partition;
    readonly children?: readonly (Node | SequenceRange)[];
    readonly from: number;
};
type Shape =
    | { t: 'none' }
    | { t: 'leaf'; node: Id | Op }
    | { t: 'wrapper'; node: Extract<Node, { type: 'wrapper' }> }
    | { t: 'list'; list: ListView };

const NONE: Shape = { t: 'none' };

const shapeOf = (ctx: Context, input: MatchInput): Shape => {
    if ('owner' in input) {
        if (input.boundary === undefined) {
            const size = input.end - input.start;
            if (size === 0) return NONE;
            if (size === 1) return shapeOfNode(ctx, atomAt(input.owner, input.start));
        }
        const part = ctx.session.partition(input, ctx.layout);
        return { t: 'list', list: { kind: part.kind!, count: part.count, input, part, from: 0 } };
    }
    if (input.type === 'items')
        return {
            t: 'list',
            list: {
                kind: canonicalKind(ctx.layout, input.kind),
                count: input.to - input.from,
                input,
                children: input.children,
                from: input.from,
            },
        };
    return shapeOfNode(ctx, input);
};

const shapeOfNode = (ctx: Context, node: Node): Shape => {
    switch (node.type) {
        case 'id':
        case 'op':
            return { t: 'leaf', node: node as Id | Op };
        case 'wrapper':
            return { t: 'wrapper', node };
        case 'sequence':
            return shapeOf(ctx, sequenceRange(node));
        case 'empty':
            return NONE;
        case 'list': {
            if (node.kind !== '"') {
                // An empty fixed list is no node; a singleton collapses onto its entry.
                if (node.children.length === 0) return NONE;
                if (node.children.length === 1) return shapeOf(ctx, inputOf(node.children[0]));
            }
            return {
                t: 'list',
                list: {
                    kind: canonicalKind(ctx.layout, node.kind),
                    count: node.children.length,
                    input: node,
                    children: node.children,
                    from: 0,
                },
            };
        }
    }
};

/** Entry `index` of a list view, as an input of its own. */
const entryOf = (view: ListView, index: number): MatchInput =>
    view.part ? view.part.child(index) : inputOf(view.children![view.from + index]);

/**
 * Entries `from..to-1` as one input: consecutive source ranges merge into one range, and a
 * single entry is just itself. Entries of a fixed list or string become a window over them.
 */
const entriesOf = (view: ListView, from: number, to: number): MatchInput => {
    if (view.part)
        return sequenceRange(view.part.range.owner, view.part.bounds[from], view.part.bounds[to]);
    const children = view.children!;
    const first = children[view.from + from];
    // A fixed list that is an entry stays a one-item list: it is not a bare entry.
    if (to - from === 1 && !('owner' in first) && first.type === 'list' && first.kind !== '"')
        return itemsRange(view.kind, children, view.from + from, view.from + to);
    if (to - from === 1) return inputOf(first);
    return itemsRange(view.kind, children, view.from + from, view.from + to);
};
const nodeSpanOf = (entry: Node | SequenceRange): { loc: number; end: number | undefined } =>
    'owner' in entry ? rangeSpan(entry) : nodeSpan(entry);

/** A single entry matched as a list of exactly one item of the kind a pattern asked for. */
const aloneOf = (view: ListView, index: number, kind: ListKind): MatchInput =>
    view.part
        ? bounded(view.part.child(index), kind)
        : itemsRange(kind, view.children!, view.from + index, view.from + index + 1);

/** Where an input starts: the cheap half of `spanOf`, which failures need on every attempt. */
const nodeLoc = (node: Node): number =>
    node.type === 'sequence'
        ? nodeLoc(node.head)
        : node.type === 'list' && node.kind !== '"' && node.children.length
          ? nodeLoc(node.children[0])
          : node.loc;
const locOf = (input: MatchInput): number => {
    if ('owner' in input)
        return input.start < input.end
            ? nodeLoc(atomAt(input.owner, input.start))
            : rangeSpan(input).loc;
    if (input.type === 'items')
        return input.from < input.to
            ? 'owner' in input.children[input.from]
                ? locOf(input.children[input.from] as SequenceRange)
                : nodeLoc(input.children[input.from] as Node)
            : input.loc;
    return input.type === 'empty' ? input.gap.loc : nodeLoc(input);
};

/** The span a matched input covers: of its atoms, never of the trivia around them. */
const spanOf = (input: MatchInput): { loc: number; end: number | undefined } => {
    const span = spanOfRaw(input);
    return span.loc < 0 ? { loc: span.loc, end: undefined } : span;
};
const spanOfRaw = (input: MatchInput): { loc: number; end: number } => {
    if ('owner' in input) return rangeSpan(input);
    if (input.type === 'items') {
        if (input.from < input.to)
            return {
                loc: nodeSpanOf(input.children[input.from]).loc,
                end: nodeSpanOf(input.children[input.to - 1]).end ?? -1,
            };
        return { loc: input.loc, end: input.end ?? input.loc };
    }
    if (input.type === 'empty') return { loc: input.gap.loc, end: input.gap.end };
    return nodeSpan(input);
};

/** Fixed lists report the span of their entries; this is that, on a shallow copy made once. */
const spanned = new WeakMap<Node, Node>();
const withEntrySpan = (node: Node): Node => {
    if (node.type !== 'list' || node.kind === '"') return node;
    const span = nodeSpan(node);
    if (span.loc === node.loc && span.end === node.end) return node;
    let known = spanned.get(node);
    if (!known) spanned.set(node, (known = { ...node, loc: span.loc, end: span.end }));
    return known;
};

/** The source node an input stands for: a token, wrapper or list as written, else a shallow slice. */
const nodeOfShape = (ctx: Context, shape: Shape): Node | undefined => {
    switch (shape.t) {
        case 'none':
            return undefined;
        case 'leaf':
        case 'wrapper':
            return shape.node;
        case 'list': {
            const input = shape.list.input;
            if ('owner' in input) return ctx.session.slice(input);
            if (input.type === 'items') {
                const nodes: Node[] = [];
                for (let i = input.from; i < input.to; i++) {
                    const found = nodeOfShape(ctx, shapeOf(ctx, inputOf(input.children[i])));
                    if (found) nodes.push(found);
                }
                const span = spanOf(input);
                return {
                    type: 'list',
                    kind: shape.list.kind,
                    children: nodes,
                    loc: span.loc,
                    end: span.end,
                };
            }
            return withEntrySpan(input);
        }
    }
};
const nodeOfInput = (ctx: Context, input: MatchInput) => nodeOfShape(ctx, shapeOf(ctx, input));

/** Whether there is anything to match: an empty range or an empty fixed list has no node. */
const hasMatchable = (ctx: Context, input: MatchInput) => shapeOf(ctx, input).t !== 'none';

const emptyFailure = (ctx: Context, input: MatchInput): { type: 'failure'; failure: Failure } => {
    let loc: number, end: number;
    if ('owner' in input) ({ loc, end } = rangeSpan(input));
    else if (input.type === 'empty') ({ loc, end } = { loc: input.gap.loc, end: input.gap.end });
    else loc = end = input.loc;
    return { type: 'failure', failure: { loc, end, reason: 'source fragment is empty' } };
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

const fail = (input: MatchInput, reason: string, at?: { loc: number }): PatResult => ({
    type: 'failure',
    failure: { reason, loc: at ? at.loc : locOf(input) },
});

const record = (ctx: Context, kind: Evidence['kind'], input: MatchInput, rule?: string) => {
    ctx.trace?.evidence.push({ kind, input, layout: ctx.layout, rule });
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
    if (
        (ctx.remaining !== undefined && --ctx.remaining < 0) ||
        (ctx.maxDepth !== undefined && depth > ctx.maxDepth)
    )
        throw new MatchLimit();
    if (depth > 1000) throw new Error('The grammar recursed too deeply');
    switch (pat.type) {
        case 'regexp': {
            if (shape.t === 'leaf') {
                if (shape.node.text.match(pat.regexp)) {
                    return { type: 'success', value: shape.node };
                } else {
                    return fail(
                        input,
                        `regexp mismatch, found ${quote(shape.node.text)}, expected ${pat.regexp}`,
                    );
                }
            } else {
                return fail(input, 'not an id/op: ' + brief(shape));
            }
        }
        case 'literal':
            if (shape.t === 'leaf') {
                if (shape.node.text === pat.text.text) {
                    return { type: 'success', value: shape.node };
                } else {
                    return fail(
                        input,
                        `literal mismatch, found ${quote(shape.node.text)}, expected ${quote(pat.text.text)}`,
                    );
                }
            } else {
                return fail(input, 'not an id/op: ' + brief(shape));
            }
        case 'rule': {
            const node = shape.t === 'leaf' ? shape.node : undefined;
            if (pat.rule.type === 'regex') {
                if (node?.type === 'id') {
                    if (node.text.match(pat.rule.rx)) {
                        return { type: 'success', bindings: { [pat.name.text]: node } };
                    } else {
                        return fail(input, `regex failed to match ${pat.rule.rx} vs ${node.text}`);
                    }
                }
                return fail(input, `not an id, found a ${brief(shape)}`);
            }
            const name = pat.rule.text;
            if (name === 'id') {
                if (node?.type === 'id') {
                    if (ctx.config.reserved?.includes(node.text)) {
                        return fail(input, node.text + ' is a reserved word');
                    }
                    return {
                        type: 'success',
                        bindings: { [pat.name.text]: node },
                    };
                }
                return fail(input, `not an id, found a ${brief(shape)}`);
            } else if (name === 'chars') {
                // The text of a string, where a reserved word is only its letters.
                if (node?.type === 'id') {
                    return { type: 'success', bindings: { [pat.name.text]: node } };
                }
                return fail(input, `not string text, found a ${brief(shape)}`);
            } else if (name === 'op') {
                if (node?.type === 'op') {
                    return {
                        type: 'success',
                        bindings: { [pat.name.text]: node },
                    };
                }
                return fail(input, `not an op, found a ${brief(shape)}`);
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
            if (shape.t !== 'wrapper') return fail(input, 'not a wrapper, found a ' + brief(shape));
            const wrapped = shape.node;
            if (wrapped.kind !== pat.kind.text) {
                return fail(
                    input,
                    `expected ${quote(pat.kind.text)} wrapper, found ${quote(wrapped.kind)}`,
                );
            }
            const contents =
                wrapped.child && wrapped.child.type !== 'empty'
                    ? inputOf(wrapped.child)
                    : undefined;
            const inside = contents ? shapeOf(ctx, contents) : NONE;
            if (!contents || inside.t === 'none') {
                if (!pat.child) return { type: 'success' };
                if (pat.child.type === 'list') {
                    const kind = canonicalKind(ctx.layout, pat.child.kind.text as ListKind);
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
                const patLevel = layoutLevel(ctx.layout, pat.child.kind.text as ListKind);
                const childLevel =
                    inside.t === 'list' ? layoutLevel(ctx.layout, inside.list.kind) : null;
                // don't ignore strings
                if (
                    patLevel !== -1 &&
                    Number.isFinite(patLevel) &&
                    (childLevel == null || childLevel === -1 || childLevel > patLevel)
                ) {
                    const kind = canonicalKind(ctx.layout, pat.child.kind.text as ListKind);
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
            if (shape.t !== 'list') return fail(input, 'not a list, found a ' + brief(shape));
            const view = shape.list;
            if (view.kind !== canonicalKind(ctx.layout, pat.kind.text as ListKind)) {
                return fail(
                    input,
                    `expected ${quote(pat.kind.text)} list, found ${quote(view.kind)}`,
                );
            }
            const count = view.count;
            const { hasSpread, minCount } = listInfo(pat);
            if (hasSpread) {
                if (minCount.length > count) {
                    return fail(
                        input,
                        `not enough items ${view.kind}. ${count} total items; ${minCount} required pattern items`,
                    );
                }
            } else if (pat.items.length !== count) {
                return fail(
                    input,
                    `wrong number of items while processing ${view.kind}. ${count} total items; ${pat.items.length} pattern items. ${pat.items.map((i) => i.type)}`,
                );
            }
            const bindings: Record<string, any> = {};
            let i = 0;
            let n = -1;
            const entryLoc = (index: number) => locOf(entryOf(view, index));
            for (let item of pat.items) {
                n++;
                if (i >= count && !isSpread(item)) {
                    return fail(
                        input,
                        `ran out of items while processing ${view.kind}. ${count} total items; ${pat.items.length} pattern items. ${pat.items.map((i) => i.type)}`,
                    );
                }
                switch (item.type) {
                    case 'rest': {
                        if (item.multi) {
                            const got: any[] = [];
                            const options = ctx.rules[item.rule.text];
                            if (!options) throw new Error(`Unknown rule ${item.rule.text}`);

                            while (i < count) {
                                let chosen: ParseResult<any> | undefined;
                                let used = 0;
                                for (let option = 0; option < options.length; option++) {
                                    const optionPat = options[option].pat;
                                    if (optionPat.type !== 'list') continue;
                                    for (let end = i + 1; end <= count; end++) {
                                        // ** consumes a list-shaped chunk of the caller's
                                        // entries. Its outer list is a matching boundary, even
                                        // for a single entry already shaped as a list. Each
                                        // operand still owns its original source.
                                        const chunk =
                                            end === i + 1
                                                ? aloneOf(view, i, optionPat.kind.text as ListKind)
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
                                        failure: {
                                            loc: entryLoc(i),
                                            reason: `No option consumed children in **${item.rule.text}`,
                                        },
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
                        const got: Record<string, any>[] = [];
                        while (i < count) {
                            const inner: Record<string, any> = {};
                            for (const child of item.items) {
                                if (i >= count) return fail(input, `ran out of items`);
                                const result = parsePatInput(
                                    child,
                                    entryOf(view, i),
                                    ctx,
                                    depth + 1,
                                );
                                if (result.type === 'failure') return result;
                                Object.assign(inner, result.bindings);
                                i++;
                            }
                            got.push(inner);
                        }
                        bindings[item.name.text] = got;
                        return { type: 'success', bindings };
                    }
                    default: {
                        const parsed = parsePatInput(item, entryOf(view, i), ctx, depth + 1);
                        if (parsed.type === 'failure') {
                            return {
                                ...parsed,
                                failure: {
                                    ...parsed.failure,
                                    reason: `list item ${n}: ` + parsed.failure.reason,
                                },
                            };
                        }
                        Object.assign(bindings, parsed.bindings);
                        i++;
                        continue;
                    }
                }
            }
            if (i < count)
                return fail(input, `Didn't parse all children ${i}`, { loc: entryLoc(i) });
            if (Object.keys(bindings).length === 0) {
                return { type: 'success', value: nodeOfShape(ctx, shape) };
            }
            return { type: 'success', bindings };
        }
        case 'rest':
        case 'many':
        case 'many-items':
            return fail(input, `Cant have a ${pat.type} outside of a list`);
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
            return {
                type: 'failure',
                failure: {
                    reason: 'not an id, found ' + (shape.t === 'leaf' ? shape.node.type : shape.t),
                    loc: locOf(input),
                },
            };
        }
    }
    if (rule === 'any') {
        return { type: 'success', value: nodeOfShape(ctx, shape) as T };
    }
    if (!ctx.rules[rule]) {
        console.log(ctx.rules);
        throw new ParseError(nodeOfShape(ctx, shape)!, 'Unknown rule: ' + rule);
    }
    if (shape.t === 'none') return emptyFailure(ctx, input);
    // A single token is cheap to try again.
    const keeps = shape.t === 'list' || shape.t === 'wrapper';
    const cacheKey = selectedOption === undefined ? rule : `${rule}#${selectedOption}`;
    const slot = slotOf(ctx, input);
    const known = keeps ? slot.failures?.get(cacheKey) : undefined;
    if (known) return known;
    const active = (slot.active ??= []);
    if (active.includes(cacheKey)) {
        const span = spanOf(input);
        return {
            type: 'failure',
            failure: {
                loc: span.loc,
                end: span.end,
                reason: `recursive rule ${rule} made no progress`,
            },
        };
    }
    active.push(cacheKey);
    try {
        const failures = [];
        for (const { pat, res } of selectedOption === undefined
            ? ctx.rules[rule]
            : [ctx.rules[rule][selectedOption]]) {
            const result = parsePatInput(pat, input, ctx, depth + 1, shape);
            if (result.type === 'success') {
                if (!res) {
                    record(ctx, 'matched', input);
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
        record(ctx, 'refused', input, rule);
        const node = nodeOfShape(ctx, shape)!;
        const failed: ParseResult<never> = {
            type: 'failure',
            failure: {
                reason: `no option of rule ${rule} matched.`,
                loc: locOf(input),
                children: failures.map((f, option): Failure => ({
                    ...f.failure,
                    rule: { name: rule, option, node: f.failure.rule?.node ?? node },
                })),
            },
        };
        if (keeps) (slot.failures ??= new Map()).set(cacheKey, failed);
        return failed;
    } finally {
        active.pop();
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
                kind: pat.kind.text as ListKind,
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
