import {
    canonicalKind,
    layoutLevel,
    ProjectionSession,
    sourceFragment,
    emptyFragmentFailure,
    type SourceFragment,
    type Projection,
    compileLayout,
    defaultLayout as fallbackLayout,
    type CompiledLayout,
    type LayoutLevel,
} from './layout.ts';
import { JSONValue } from './json.ts';
import {
    Id,
    Op,
    Node,
    stringify,
    ListKind,
    WrapperKind,
    listLevels,
    type SourceContents,
} from './lexer.ts';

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
const act = (action: Function, bindings: Record<string, unknown>, node: Node): any => {
    const value = action(bindings);
    if (typeof value?.loc === 'number' && value.end === undefined) value.end = node.end;
    return value;
};

const faulted = (error: unknown, node: Node): Failure => {
    if (!(error instanceof ActionFault)) throw error;
    const at = error.at ?? node;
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

export type MatchLimits = { maxSteps?: number; maxDepth?: number };
export class MatchLimit extends Error {
    constructor() {
        super('syntax matching stopped at its work limit');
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
    /** Node compatibility: without declarations preserve the supplied grouping verbatim.
     * Declaring layouts opts Node callers into the logical-boundary adapter. Source
     * entry points always project, including the fixed built-in default.
     */
    parsePat(pat: Pat, node: Node): PatResult {
        const ctx = this.context();
        if (!Object.keys(this.layouts).length) return parsePat(pat, node, ctx);
        const frame = ctx.projections!.project(ctx.projections!.fragment(node), this.defaultLayout);
        if (!frame.node) return emptyFragmentFailure(frame);
        return parsePat(pat, frame.node, ctx, 0, frame);
    }
    /** Uses the same explicit Node compatibility policy as parsePat. */
    parse<T>(rule: string, node: Node, limits?: MatchLimits): ParseResult<T> {
        const ctx = this.context(limits);
        const fragment = Object.keys(this.layouts).length
            ? ctx.projections!.fragment(node)
            : undefined;
        return parse<T>(
            rule,
            node,
            ctx,
            0,
            fragment ? ctx.projections!.project(fragment, this.layoutForRule(rule)) : undefined,
        );
    }
    /** Original source is required to reinterpret distinctions erased by an aliased view. */
    /** Project complete original input with the entry rule's declared layout. */
    projectSource(rule: string, contents: SourceContents, limits?: MatchLimits): Projection {
        return this.context(limits).projections!.project(
            sourceFragment(contents),
            this.layoutForRule(rule),
        );
    }
    parseSource<T>(rule: string, contents: SourceContents, limits?: MatchLimits): ParseResult<T> {
        return this.parseFragment<T>(rule, sourceFragment(contents), limits);
    }
    parseFragment<T>(rule: string, fragment: SourceFragment, limits?: MatchLimits): ParseResult<T> {
        const ctx = this.context(limits);
        const frame = ctx.projections!.project(fragment, this.layoutForRule(rule));
        if (!frame.node) return emptyFragmentFailure(frame);
        return parse<T>(rule, frame.node, ctx, 0, frame);
    }
    parsePatSource(pat: Pat, contents: SourceContents, limits?: MatchLimits): PatResult {
        const ctx = this.context(limits);
        const frame = ctx.projections!.project(sourceFragment(contents), this.defaultLayout);
        if (!frame.node)
            return {
                type: 'failure',
                failure: { loc: contents.loc, reason: 'source fragment is empty' },
            };
        return parsePat(pat, frame.node, ctx, 0, frame);
    }
    /** Parse again, noting what the rules made of each part. */
    trace(rule: string, node: Node, limits?: MatchLimits): Trace {
        const trace: Trace = {
            matched: new Set(),
            shaped: new Set(),
            rejected: new Set(),
            refused: new Map(),
            faults: [],
            fragments: new Map(),
        };
        const ctx = this.context(limits);
        ctx.trace = trace;
        const frame = Object.keys(this.layouts).length
            ? ctx.projections!.project(ctx.projections!.fragment(node), this.layoutForRule(rule))
            : undefined;
        trace.root = frame?.node ?? node;
        parse(rule, trace.root, ctx, 0, frame);
        return trace;
    }
    traceSource(rule: string, contents: SourceContents, limits?: MatchLimits): Trace {
        return this.traceFragment(rule, sourceFragment(contents), limits);
    }
    traceFragment(rule: string, fragment: SourceFragment, limits?: MatchLimits): Trace {
        const trace: Trace = {
            matched: new Set(),
            shaped: new Set(),
            rejected: new Set(),
            refused: new Map(),
            faults: [],
            fragments: new Map(),
        };
        const ctx = this.context(limits);
        ctx.trace = trace;
        const frame = ctx.projections!.project(fragment, this.layoutForRule(rule));
        trace.root = frame.node;
        const retain = (view: Projection) => {
            if (view.node) trace.fragments!.set(view.node, view.fragment);
            view.children.forEach(retain);
        };
        retain(frame);
        if (frame.node) parse(rule, frame.node, ctx, 0, frame);
        return trace;
    }
    private context(limits?: MatchLimits): Context {
        const ctx: Context = {
            rules: this.rules,
            config: this.config,
            remaining: limits?.maxSteps,
            maxDepth: limits?.maxDepth,
            layout: this.defaultLayout,
            layoutForRule: (name) => this.layoutForRule(name),
        };
        ctx.projections = new ProjectionSession((depth) => {
            if (
                (ctx.remaining !== undefined && --ctx.remaining < 0) ||
                depth > (ctx.maxDepth ?? 512)
            )
                throw new MatchLimit();
        });
        return ctx;
    }
}

type Rules = Record<string, Option[]>;

/** What one `parse` of one tree knows. */
type Context = {
    layout?: CompiledLayout;
    layoutForRule?: (name: string) => CompiledLayout;
    projections?: ProjectionSession;
    active?: WeakMap<Node, Set<string>>;
    remaining?: number;
    maxDepth?: number;
    rules: Rules;
    config: GrammarConfig;
    /**
     * The rules already known not to match a node. Alternatives of a rule often start alike, so
     * without this a mistake deep in a tree is looked for again by every alternative above it,
     * which takes time exponential in the depth. Only failures are kept: each success runs its
     * action afresh.
     */
    failures?: WeakMap<Node, Map<string, ParseResult<never>>>;
    /** The nodes made up while matching, so that each part of the tree is made up once. */
    views?: WeakMap<object, Map<string, Node>>;
    trace?: Trace;
};

/** The node made up from `source` that `key` names, which `make` builds the first time. */
const view = (ctx: Context, source: object, key: string, make: () => Node): Node => {
    ctx.views ??= new WeakMap();
    let known = ctx.views.get(source);
    if (!known) ctx.views.set(source, (known = new Map()));
    let found = known.get(key);
    if (!found) known.set(key, (found = make()));
    return found;
};

export const parsePat = (
    pat: Pat,
    node: Node,
    ctx: Context,
    depth = 0,
    frame?: Projection,
): PatResult => {
    if (frame) ctx.trace?.fragments?.set(node, frame.fragment);
    const result = matchPat(pat, node, ctx, depth, frame);
    if (result.type === 'success' && pat.type === 'list') ctx.trace?.shaped.add(node);
    return result;
};

const matchPat = (
    pat: Pat,
    node: Node,
    ctx: Context,
    depth: number,
    frame?: Projection,
): PatResult => {
    if (
        (ctx.remaining !== undefined && --ctx.remaining < 0) ||
        (ctx.maxDepth !== undefined && depth > ctx.maxDepth)
    )
        throw new MatchLimit();
    if (depth > 1000) throw new Error('The grammar recursed too deeply');
    switch (pat.type) {
        case 'regexp': {
            if (node.type === 'id' || node.type === 'op') {
                if (node.text.match(pat.regexp)) {
                    return { type: 'success', value: node };
                } else {
                    return {
                        type: 'failure',
                        failure: {
                            reason: `regexp mismatch, found ${JSON.stringify(node.text)}, expected ${pat.regexp}`,
                            loc: node.loc,
                        },
                    };
                }
            } else {
                return {
                    type: 'failure',
                    failure: {
                        reason: 'not an id/op: ' + brief(node),
                        loc: node.loc,
                    },
                };
            }
        }
        case 'literal':
            if (node.type === 'id' || node.type === 'op') {
                if (node.text === pat.text.text) {
                    return { type: 'success', value: node };
                } else {
                    return {
                        type: 'failure',
                        failure: {
                            reason: `literal mismatch, found ${JSON.stringify(node.text)}, expected ${JSON.stringify(pat.text.text)}`,
                            loc: node.loc,
                        },
                    };
                }
            } else {
                return {
                    type: 'failure',
                    failure: {
                        reason: 'not an id/op: ' + brief(node),
                        loc: node.loc,
                    },
                };
            }
        case 'rule': {
            if (pat.rule.type === 'regex') {
                if (node.type === 'id') {
                    if (node.text.match(pat.rule.rx)) {
                        return { type: 'success', bindings: { [pat.name.text]: node } };
                    } else {
                        return {
                            type: 'failure',
                            failure: {
                                loc: node.loc,
                                reason: `regex failed to match ${pat.rule.rx} vs ${node.text}`,
                            },
                        };
                    }
                }
                return {
                    type: 'failure',
                    failure: {
                        reason: `not an id, found a ${brief(node)}`,
                        loc: node.loc,
                    },
                };
            }
            const name = pat.rule.text;
            if (name === 'id') {
                if (node.type === 'id') {
                    if (ctx.config.reserved?.includes(node.text)) {
                        return {
                            type: 'failure',
                            failure: {
                                loc: node.loc,
                                reason: node.text + ' is a reserved word',
                            },
                        };
                    }
                    return {
                        type: 'success',
                        bindings: { [pat.name.text]: node },
                    };
                }
                return {
                    type: 'failure',
                    failure: {
                        reason: `not an id, found a ${brief(node)}`,
                        loc: node.loc,
                    },
                };
            } else if (name === 'chars') {
                // The text of a string, where a reserved word is only its letters.
                if (node.type === 'id') {
                    return { type: 'success', bindings: { [pat.name.text]: node } };
                }
                return {
                    type: 'failure',
                    failure: {
                        reason: `not string text, found a ${brief(node)}`,
                        loc: node.loc,
                    },
                };
            } else if (name === 'op') {
                if (node.type === 'op') {
                    return {
                        type: 'success',
                        bindings: { [pat.name.text]: node },
                    };
                }
                return {
                    type: 'failure',
                    failure: {
                        reason: `not an op, found a ${brief(node)}`,
                        loc: node.loc,
                    },
                };
            } else if (name === '*') {
                return { type: 'success', value: node };
            } else {
                const inner = parse(name, node, ctx, depth + 1, frame);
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
            if (node.type !== 'wrapper') {
                return {
                    type: 'failure',
                    failure: {
                        reason: 'not a wrapper, found a ' + brief(node),
                        loc: node.loc,
                    },
                };
            }
            if (node.kind !== pat.kind.text) {
                return {
                    type: 'failure',
                    failure: {
                        reason: `expected ${JSON.stringify(pat.kind.text)} wrapper, found ${JSON.stringify(node.kind)}`,
                        loc: node.loc,
                    },
                };
            }
            if (!node.child) {
                if (!pat.child) return { type: 'success' };
                if (pat.child.type === 'list') {
                    const kind = frame
                        ? canonicalKind(ctx.layout!, pat.child.kind.text as ListKind)
                        : (pat.child.kind.text as ListKind);
                    const empty = view(ctx, node, 'empty ' + kind, () => ({
                        type: 'list',
                        kind,
                        children: [],
                        loc: node.loc,
                        end: node.end,
                    }));
                    return parsePat(
                        pat.child,
                        empty,
                        ctx,
                        depth + 1,
                        frame ? { ...frame.children[0], node: empty, children: [] } : undefined,
                    );
                }
                return {
                    type: 'failure',
                    failure: {
                        reason: `wrapper has no contents`,
                        loc: node.loc,
                    },
                };
            }
            if (!pat.child) {
                return {
                    type: 'failure',
                    failure: {
                        reason: `wrapper has contents, expected empty`,

                        loc: node.loc,
                    },
                };
            }
            if (
                pat.child.type === 'list' &&
                pat.child.items.length === 1 &&
                isSpread(pat.child.items[0])
            ) {
                const levels = listLevels;
                const patLevel = frame
                    ? layoutLevel(ctx.layout!, pat.child.kind.text as ListKind)
                    : levels.indexOf(pat.child.kind.text as '');
                const childLevel =
                    node.child.type === 'list'
                        ? frame
                            ? layoutLevel(ctx.layout!, node.child.kind)
                            : levels.indexOf(node.child.kind)
                        : null;
                // don't ignore strings
                if (
                    patLevel !== -1 &&
                    Number.isFinite(patLevel) &&
                    (childLevel == null || childLevel === -1 || childLevel > patLevel)
                ) {
                    const kind = frame
                            ? canonicalKind(ctx.layout!, pat.child.kind.text as ListKind)
                            : (pat.child.kind.text as ListKind),
                        only = node.child;
                    const alone = view(ctx, only, 'alone ' + kind, () => ({
                        type: 'list',
                        children: [only],
                        kind,
                        loc: only.loc,
                        end: only.end,
                    }));
                    return parsePat(
                        pat.child,
                        alone,
                        ctx,
                        depth + 1,
                        frame
                            ? { ...frame.children[0], node: alone, children: [frame.children[0]] }
                            : undefined,
                    );
                }
            }
            return parsePat(pat.child, node.child, ctx, depth + 1, frame?.children[0]);
        }
        case 'list': {
            if (node.type !== 'list') {
                return {
                    type: 'failure',
                    failure: {
                        reason: 'not a list, found a ' + brief(node),
                        loc: node.loc,
                    },
                };
            }
            if (
                (frame && node.type === 'list'
                    ? canonicalKind(ctx.layout!, node.kind)
                    : node.kind) !==
                (frame && node.type === 'list'
                    ? canonicalKind(ctx.layout!, pat.kind.text as ListKind)
                    : pat.kind.text)
            ) {
                return {
                    type: 'failure',
                    failure: {
                        reason: `expected ${JSON.stringify(pat.kind.text)} list, found ${JSON.stringify(node.kind)}`,
                        loc: node.loc,
                    },
                };
            }
            const hasSpread = pat.items.some(isSpread);
            const minCount = pat.items.filter(
                (n) => !isSpread(n) || (n.type === 'rest' && !n.multi),
            );
            if (hasSpread) {
                if (minCount.length > node.children.length) {
                    return {
                        type: 'failure',
                        failure: {
                            reason: `not enough items ${node.kind}. ${node.children.length} total items; ${minCount} required pattern items`,
                            loc: node.loc,
                        },
                    };
                }
            } else if (pat.items.length !== node.children.length) {
                return {
                    type: 'failure',
                    failure: {
                        reason: `wrong number of items while processing ${node.kind}. ${node.children.length} total items; ${pat.items.length} pattern items. ${pat.items.map((i) => i.type)}`,
                        loc: node.loc,
                    },
                };
            }
            const bindings: Record<string, any> = {};
            let i = 0;
            let n = -1;
            for (let item of pat.items) {
                n++;
                // console.log(`LIST ITEM ${i}`, item);
                if (i >= node.children.length && !isSpread(item)) {
                    return {
                        type: 'failure',
                        failure: {
                            reason: `ran out of items while processing ${node.kind}. ${node.children.length} total items; ${pat.items.length} pattern items. ${pat.items.map((i) => i.type)}`,
                            loc: node.loc,
                        },
                    };
                }
                switch (item.type) {
                    case 'rest': {
                        if (item.multi) {
                            const got: any[] = [];
                            const options = ctx.rules[item.rule.text];
                            if (!options) throw new Error(`Unknown rule ${item.rule.text}`);

                            while (i < node.children.length) {
                                if (frame) {
                                    let chosen: ParseResult<any> | undefined;
                                    let count = 0;
                                    for (let option = 0; option < options.length; option++) {
                                        if (options[option].pat.type !== 'list') continue;
                                        for (let end = i + 1; end <= node.children.length; end++) {
                                            // ** consumes a list-shaped chunk of the caller's
                                            // items. Its outer list is a matching boundary, even
                                            // for a single child already shaped as a list. Each
                                            // operand still owns its original source fragment.
                                            const projected = ctx.projections!.project(
                                                end === i + 1
                                                    ? ctx.projections!.listSlice(
                                                          frame,
                                                          i,
                                                          end,
                                                          (
                                                              options[option].pat as Extract<
                                                                  Pat,
                                                                  { type: 'list' }
                                                              >
                                                          ).kind.text as ListKind,
                                                      )
                                                    : ctx.projections!.slice(frame, i, end),
                                                ctx.layoutForRule!(item.rule.text),
                                            );
                                            const result = parse(
                                                item.rule.text,
                                                projected.node!,
                                                ctx,
                                                depth + 1,
                                                projected,
                                                option,
                                            );
                                            if (result.type === 'success') {
                                                chosen = result;
                                                count = end - i;
                                                break;
                                            }
                                        }
                                        if (chosen) break;
                                    }
                                    if (!chosen || chosen.type === 'failure')
                                        return {
                                            type: 'failure',
                                            failure: {
                                                loc: node.children[i].loc,
                                                reason: `No option consumed children in **${item.rule.text}`,
                                            },
                                        };
                                    got.push(chosen.value);
                                    i += count;
                                    continue;
                                }
                                let failures: Failure[] = [];
                                let advanced = i;
                                for (let option of options) {
                                    if (option.pat.type !== 'list') {
                                        failures.push({
                                            loc: node.children[i].loc,
                                            reason: `option not a list`,
                                        });
                                        continue;
                                    }
                                    let io = i;

                                    let failed = false;
                                    const inner: Record<string, any> = {};
                                    for (const child of option.pat.items) {
                                        if (i >= node.children.length) {
                                            failed = true;
                                            break;
                                        }
                                        const result = parsePat(
                                            child,
                                            node.children[i],
                                            ctx,
                                            depth + 1,
                                        );
                                        if (result.type === 'failure') {
                                            failed = true;
                                            failures.push(result.failure);
                                            break;
                                        }
                                        Object.assign(inner, result.bindings);
                                        i++;
                                    }
                                    if (failed) {
                                        i = io; // reset i
                                        continue;
                                    }
                                    if (!option.res) {
                                        got.push(inner);
                                        break;
                                    }
                                    const matched: Node = {
                                        ...node,
                                        children: node.children.slice(io, i),
                                        loc: node.children[io].loc,
                                        end: node.children[i - 1].end,
                                    };
                                    try {
                                        got.push(
                                            act(option.res, { ...inner, node: matched }, matched),
                                        );
                                    } catch (error) {
                                        const failure = faulted(error, matched);
                                        ctx.trace?.faults.push(failure);
                                        failures.push(failure);
                                        i = io;
                                        continue;
                                    }
                                    break;
                                }
                                if (advanced === i) {
                                    return {
                                        type: 'failure',
                                        failure: {
                                            loc: node.loc,
                                            reason: `No option consumed children in **${item.rule.text}`,
                                            children: failures.map((f, option) => ({
                                                ...f,
                                                rule: {
                                                    name: item.rule.text,
                                                    option,
                                                    node: {
                                                        ...node,
                                                        children: node.children.slice(i),
                                                        loc: node.children[i].loc,
                                                    },
                                                },
                                            })),
                                        },
                                    };
                                }
                            }
                            bindings[item.name.text] = got;
                            return { type: 'success', bindings };
                        }

                        const from = i;
                        const tail = view(ctx, node.children, `${node.kind} ${from}`, () => ({
                            ...node,
                            loc: node.children[from]?.loc ?? node.end ?? node.loc,
                            end: node.children.at(-1)?.end ?? node.end,
                            children: node.children.slice(from),
                        }));
                        const parsed = parse(
                            item.rule.text,
                            tail,
                            ctx,
                            depth + 1,
                            frame
                                ? ctx.projections!.project(
                                      ctx.projections!.slice(frame, from),
                                      ctx.layout!,
                                  )
                                : undefined,
                        );
                        if (parsed.type === 'failure') return parsed;
                        bindings[item.name.text] = parsed.value;
                        return { type: 'success', bindings };
                    }
                    case 'many': {
                        const got: any[] = [];
                        for (; i < node.children.length; i++) {
                            const parsed = parse(
                                item.rule.text,
                                node.children[i],
                                ctx,
                                depth + 1,
                                frame?.children[i],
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
                        if (i >= node.children.length) {
                            return { type: 'success', bindings };
                        }
                        continue;
                    }
                    case 'many-items': {
                        if (!item.items.length && i < node.children.length)
                            return {
                                type: 'failure',
                                failure: { loc: node.loc, reason: 'empty repeated pattern' },
                            };
                        const got: Record<string, any>[] = [];
                        while (i < node.children.length) {
                            const inner: Record<string, any> = {};
                            for (const child of item.items) {
                                if (i >= node.children.length) {
                                    return {
                                        type: 'failure',
                                        failure: {
                                            reason: `ran out of items`,
                                            loc: node.loc,
                                        },
                                    };
                                }
                                const result = parsePat(
                                    child,
                                    node.children[i],
                                    ctx,
                                    depth + 1,
                                    frame?.children[i],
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
                        const parsed = parsePat(
                            item,
                            node.children[i],
                            ctx,
                            depth + 1,
                            frame?.children[i],
                        );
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
            if (i < node.children.length) {
                return {
                    type: 'failure',
                    failure: {
                        reason: `Didn't parse all children ${i}`,
                        loc: node.children[i].loc,
                    },
                };
            }
            if (Object.keys(bindings).length === 0) {
                return { type: 'success', value: node };
            }
            return { type: 'success', bindings };
        }
        case 'rest':
        case 'many':
        case 'many-items':
            return {
                type: 'failure',
                failure: {
                    reason: `Cant have a ${pat.type} outside of a list`,
                    loc: node.loc,
                },
            };
        // throw new Error(`Invalid rule; cant have ${pat.type} outside of a list literal`);
    }
};

export const parse = <T>(
    rule: string,
    node: Node,
    ctx: Context,
    depth = 0,
    frame?: Projection,
    selectedOption?: number,
): ParseResult<T> => {
    const previous = ctx.layout;
    if (frame && !['id', 'chars', 'op', 'any', '*'].includes(rule)) {
        ctx.layout = ctx.layoutForRule?.(rule) ?? fallbackLayout;
        frame = ctx.projections!.project(frame.fragment, ctx.layout);
        if (!frame.node) {
            ctx.layout = previous;
            return emptyFragmentFailure(frame);
        }
        node = frame.node;
    }
    if (frame) ctx.trace?.fragments?.set(node, frame.fragment);
    try {
        return parseRule<T>(rule, node, ctx, depth, frame, selectedOption);
    } finally {
        ctx.layout = previous;
    }
};
const parseRule = <T>(
    rule: string,
    node: Node,
    ctx: Context,
    depth: number,
    frame?: Projection,
    selectedOption?: number,
): ParseResult<T> => {
    if (rule === 'id') {
        if (node.type === 'id') {
            return { type: 'success', value: node as T };
        } else {
            return {
                type: 'failure',
                failure: {
                    reason: 'not an id, found ' + node.type,
                    loc: node.loc,
                },
            };
        }
    }
    if (rule === 'any') {
        return { type: 'success', value: node as T };
    }
    if (!ctx.rules[rule]) {
        console.log(ctx.rules);
        throw new ParseError(node, 'Unknown rule: ' + rule);
    }
    // A single token is cheap to try again.
    const keeps = node.type === 'list' || node.type === 'wrapper';
    const cacheKey = selectedOption === undefined ? rule : `${rule}#${selectedOption}`;
    const known = keeps ? ctx.failures?.get(node)?.get(cacheKey) : undefined;
    if (known) return known;
    ctx.active ??= new WeakMap();
    let active = ctx.active.get(node);
    if (!active) ctx.active.set(node, (active = new Set()));
    if (active.has(cacheKey))
        return {
            type: 'failure',
            failure: {
                loc: node.loc,
                end: node.end,
                reason: `recursive rule ${rule} made no progress`,
            },
        };
    active.add(cacheKey);
    try {
        const failures = [];
        for (const { pat, res } of selectedOption === undefined
            ? ctx.rules[rule]
            : [ctx.rules[rule][selectedOption]]) {
            const result = parsePat(pat, node, ctx, depth + 1, frame);
            if (result.type === 'success') {
                if (!res) {
                    ctx.trace?.matched.add(node);
                    return { type: 'success', value: result.value };
                }
                const bindings = Object.keys(result.bindings ?? {}).length
                    ? { ...result.bindings, node }
                    : { node };
                try {
                    const value = act(res, bindings, node);
                    ctx.trace?.matched.add(node);
                    return { type: 'success', value };
                } catch (error) {
                    const failure = faulted(error, node);
                    ctx.trace?.faults.push(failure);
                    ctx.trace?.rejected.add(node);
                    failures.push({ type: 'failure' as const, failure });
                    continue;
                }
            }
            failures.push(result);
        }
        if (ctx.trace) {
            let rules = ctx.trace.refused.get(node);
            if (!rules) ctx.trace.refused.set(node, (rules = new Set()));
            rules.add(rule);
        }
        const failed: ParseResult<never> = {
            type: 'failure',
            failure: {
                reason: `no option of rule ${rule} matched.`,
                loc: node.loc,
                // rule: { name: rule, option: 0, node },
                children: failures.map((f, option): Failure => ({
                    ...f.failure,
                    rule: { name: rule, option, node: f.failure.rule?.node ?? node },
                })),
            },
        };
        if (keeps) {
            ctx.failures ??= new WeakMap();
            let at = ctx.failures.get(node);
            if (!at) ctx.failures.set(node, (at = new Map()));
            at.set(cacheKey, failed);
        }
        return failed;
    } finally {
        active.delete(cacheKey);
    }
};
const isSpread = (s: Pat) => s.type === 'rest' || s.type === 'many' || s.type === 'many-items';

const brief = (node: Node) => {
    if (node.type === 'list') return `list(${JSON.stringify(node.kind)})`;
    if (node.type === 'wrapper') return `wrapper(${JSON.stringify(node.kind)})`;
    return node.type + ':' + node.text;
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
