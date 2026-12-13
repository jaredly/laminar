// What is wrong with an item that the grammar does not match.
//
// The lexer has already built a tree of the source, so a mistake can be narrowed down to one
// part of it before it is explained: the part that no rule would take, though it took
// everything else around it. The explanation then looks at what that part is shaped like.
import type { SourceFragment } from '../../parser-generator/layout.ts';
import type { Node } from '../../parser-generator/lexer.ts';
import {
    MatchLimit,
    type Failure,
    type Trace,
    type MatchLimits,
} from '../../parser-generator/grammar-lexer.ts';
import type { Diagnostic, Span } from '../diagnostics.ts';
import { grammar } from './laminar-parser.ts';

const inside = (node: Node): Node[] =>
    node.type === 'list'
        ? node.children
        : node.type === 'wrapper' && node.child
          ? [node.child]
          : [];

/** The parts from `root` down to the smallest one at fault, taking the first in the source. */
function culpritPath(root: Node, trace: Trace): Node[] {
    // A part with the right shape is wrong all the same if an action refused what it held.
    const right = (node: Node) =>
        trace.matched.has(node) || (trace.shaped.has(node) && !trace.rejected.has(node));
    const within = (node: Node): Node[] | undefined => {
        for (const child of inside(node)) {
            // Whatever a rule took is right, as far as the grammar can say.
            if (inside(child).length === 0 || right(child)) continue;
            const found = within(child);
            if (found) return [node, ...found];
            if (trace.refused.has(child)) return [node, child];
        }
        return undefined;
    };
    return within(root) ?? [root];
}

type Explanation = { message: string; at: Span; label?: string; help?: string[] };

const span = (node: { loc: number; end?: number }): Span => ({
    start: node.loc,
    end: node.end ?? node.loc + 1,
});
/** The words of a part that is written with spaces between them. */
const words = (node: Node): Node[] =>
    node.type === 'list' && node.kind === ' ' ? node.children : [node];
const text = (node: Node | undefined): string | undefined =>
    node && (node.type === 'id' || node.type === 'op') ? node.text : undefined;
/** The word a part starts with, however tightly the first thing in it binds. */
const firstWord = (node: Node | undefined): string | undefined =>
    node?.type === 'list' && node.kind !== '"' ? firstWord(node.children[0]) : text(node);

/** The token a part starts with. */
const firstToken = (node: Node): Node =>
    node.type === 'list' && node.kind !== '"' && node.children[0]
        ? firstToken(node.children[0])
        : node;

/** The first operator written `op` anywhere in a part. */
function operator(node: Node, op: string): Node | undefined {
    if (node.type === 'op' && node.text === op) return node;
    for (const child of inside(node)) {
        const found = operator(child, op);
        if (found) return found;
    }
    return undefined;
}

/** Words from other languages, and what to write here instead. */
const foreign: Record<string, string> = {
    var: 'write `let name = value`, or `let mut name = value` to change it later',
    function: 'write `fn name(a, b) { ... }`',
    func: 'write `fn name(a, b) { ... }`',
    def: 'write `fn name(a, b) { ... }`',
    return: 'leave out `return`: a block has the value of its last expression',
    pub: 'every member is public, so leave out `pub`',
    while: 'there are no loops: write a function that calls itself',
    for: 'there are no loops: write a function that calls itself',
};

/** Whether the parts around the one at fault make it an arm of a `match` or a `catch`. */
function isArm(path: Node[]): boolean {
    for (let i = path.length - 2; i >= 0; i--) {
        const parts = words(path[i]!);
        // The arms are a block that follows the word, and perhaps the value matched.
        const block = path[i + 1]!;
        if (block.type !== 'wrapper' || block.kind !== '{') continue;
        const at = parts.indexOf(block);
        if (at < 0) return false;
        return parts.slice(0, at).some((p) => ['match', 'catch'].includes(text(p) ?? ''));
    }
    return false;
}

/** The words that an item may start with, where an expression does not. */
const itemWords = ['fn', 'const', 'impl', 'type', 'test', 'rejects'];

/**
 * Whether the part at fault is an item of an `impl` or of a `rejects` block: either the whole
 * of what is in its braces, or one of what is separated there. Returns the keyword of the
 * block, with the separator.
 */
function itemOfBlock(path: Node[]): { of: 'impl' | 'rejects'; separator?: string } | undefined {
    let at = path.length - 2;
    const list = path[at];
    const separator =
        list?.type === 'list' && ['\n', ';', ','].includes(list.kind) ? list.kind : undefined;
    if (separator !== undefined) at--;
    const block = path[at],
        item = path[at - 1];
    if (block?.type !== 'wrapper' || block.kind !== '{' || !item) return undefined;
    const keyword = text(words(item)[0]);
    return keyword === 'impl' || keyword === 'rejects' ? { of: keyword, separator } : undefined;
}

/** An `impl` whose name or block is not as it has to be. */
function implHeader(parts: Node[]): Explanation | undefined {
    const [keyword, name, block, extra] = parts;
    // Anything else that starts with this word is an expression, which may use it as a name.
    if (text(keyword) !== 'impl' || !name || name.type === 'op') return undefined;
    const isBlock = (node: Node | undefined) => node?.type === 'wrapper' && node.kind === '{';
    if (name.type === 'id' && isBlock(block) && !extra) return undefined;
    // `S(a)` is lexed as the name with its parentheses right after it.
    const [first, parameters] = name.type === 'list' && name.kind === '' ? name.children : [];
    if (text(first) && parameters?.type === 'wrapper' && parameters.kind === '(')
        return {
            message: 'an `impl` names its type without parameters',
            at: span(name),
            help: [`write \`impl ${text(first)}\`, and name the parameters in each signature`],
        };
    return {
        message: 'an `impl` is the name of one type, followed by its members in `{ }`',
        at: span(name),
        help: ['write `impl Name { ... }`'],
    };
}

/** A `;` between two items, which are separated by line breaks alone. */
function semicolon(part: Node): Explanation | undefined {
    if (part.type !== 'list' || part.kind !== ';') return undefined;
    if (!part.children.some((c) => itemWords.includes(firstWord(c) ?? ''))) return undefined;
    const after = part.children[0]!.end;
    if (after === undefined) return undefined;
    return {
        message: 'items go on lines of their own, with no `;`',
        at: { start: after, end: after + 1 },
        help: ['leave out the `;`, and start the next item on a new line'],
    };
}

/** The type of a constant written beside its name, which a signature is for. */
function typedConstant(path: Node[]): Explanation | undefined {
    const part = path.at(-1)!;
    // `name: Type` is what is at fault, or the whole item is, with its `::`.
    const parent = path.at(-2),
        around = parent && words(parent);
    const beside =
        part.type === 'list' && part.kind === ':' && text(around?.[0]) === 'const'
            ? around![1] === part
                ? part
                : undefined
            : text(words(part)[0]) === 'const' && text(words(part)[2]) === '::'
              ? words(part)[1]
              : undefined;
    if (!beside) return undefined;
    return {
        message: 'the type of a constant is written as a signature on the line before',
        at: span(beside),
        help: ['write `name :: Type`, then `const name = value` on the next line'],
    };
}

/** What is wrong with a part that is written as an item of the file or of a block. */
function item(path: Node[]): Explanation | undefined {
    const part = path.at(-1)!,
        parts = words(part),
        keyword = text(parts[0]),
        around = itemOfBlock(path);
    if (path.length > 1 && !around) return undefined;
    const joined = semicolon(part);
    if (joined) return joined;
    if (around?.of === 'impl' && around.separator === ',')
        return {
            message: 'the members of an `impl` go on lines of their own, with no `,`',
            at: span(firstToken(part)),
            help: ['leave out the `,` between them'],
        };
    if (part.type !== 'list' || part.kind !== ' ') return undefined;
    if ((keyword === 'test' || keyword === 'rejects') && around)
        return {
            message: `\`${keyword}\` only works at the top of a file`,
            at: span(parts[0]!),
            help: [`move the \`${keyword}\` block out of the \`${around.of}\``],
        };
    if (keyword === 'let' && around?.of === 'impl' && !binding(parts, keyword))
        return {
            message: 'an `impl` cannot hold a `let`',
            at: span(parts[0]!),
            help: ['for a value that belongs to the type, write `const name = value`'],
        };
    return keyword === 'impl' ? implHeader(parts) : undefined;
}

/** A `let` or an `inject` that lacks one of its pieces. */
function binding(parts: Node[], keyword: string): Explanation | undefined {
    const start = text(parts[1]) === 'mut' ? 2 : 1,
        equals = parts.findIndex((p) => text(p) === '=');
    const named = keyword === 'let' ? 'pattern' : 'name';
    const first = parts[start];
    if (!first || equals === start) {
        const at = first ?? parts.at(-1)!;
        return { message: `expected a ${named} after \`${text(parts[start - 1])}\``, at: span(at) };
    }
    if (equals < 0) {
        const next = parts[start + 1];
        const after = first.end ?? first.loc + 1;
        return {
            message: `expected \`=\` after the ${named} of this \`${keyword}\``,
            at: next ? span(next) : { start: after, end: after + 1 },
            label: 'expected `=`',
        };
    }
    if (equals === parts.length - 1)
        return { message: 'expected a value after `=`', at: span(parts[equals]!) };
    return undefined;
}

/** The fault to explain: an unknown operator says the most, then whatever is furthest in. */
function chooseFault(faults: Failure[], part: Node): Failure | undefined {
    const { start, end } = span(part);
    const within = faults.filter((f) => f.loc >= start && f.loc < end);
    return (
        within.find((f) => f.reason.endsWith('is not an operator')) ??
        within.reduce<Failure | undefined>((a, b) => (!a || b.loc > a.loc ? b : a), undefined)
    );
}

/** What a part was meant to be, going by the rules that were tried on it. */
function intended(rules: ReadonlySet<string> | undefined): string {
    const tried = (...names: string[]) => names.some((n) => rules?.has(n));
    if (tried('TopItem')) return 'top-level item';
    if (tried('LinearCase', 'LensCase')) return '`match` arm';
    if (tried('Linear', 'Term', 'Lens')) return 'expression';
    if (tried('Pat', 'FnArg', 'PatField')) return 'pattern';
    if (tried('Type', 'TypeField', 'UnionPart', 'NeedsItem')) return 'type';
    return 'piece of syntax';
}

function explain(path: Node[], trace: Trace): Explanation {
    const part = path.at(-1)!,
        parts = words(part),
        head = firstWord(part),
        isItem = path.length === 1,
        fault = chooseFault(trace.faults, part);

    const imported = path.find((node) => firstWord(node) === 'import');
    if (imported)
        return {
            message:
                path.indexOf(imported) > 0
                    ? '`import` only works at file top level, before other items'
                    : 'expected an import path, with an optional alias and exposing list',
            at: span(firstToken(imported)),
            help: [
                'write `import collections/Stack as S exposing [push, empty]` at the start of the file; paths are unquoted and the exposing list uses brackets',
            ],
        };

    const misplaced = typedConstant(path) ?? item(path);
    if (misplaced) return misplaced;

    if (head && Object.hasOwn(foreign, head) && part.type === 'list')
        return {
            message: `Laminar has no \`${head}\``,
            at: span(firstToken(part)),
            help: [foreign[head]!],
        };

    const fat = operator(part, '=>');
    if (fat && isArm(path))
        return {
            message: 'a `match` arm uses `->`',
            at: span(fat),
            label: 'write `->`',
        };
    const thin = operator(part, '->');
    if (thin && (operator(part, '::') || head === 'type'))
        return {
            message: 'function types use `=>`',
            at: span(thin),
            label: 'write `=>`',
        };

    if (head === 'let' || head === 'inject') {
        const missing = binding(parts, head);
        if (missing) return missing;
        if (isItem)
            return {
                message: `\`${head}\` only works inside a block`,
                at: span(parts[0]!),
                help: ['put it between the `{ }` of a function or a test'],
            };
    }
    if (head === 'const' && text(parts[0]) === 'const') {
        const missing = binding(parts, head);
        if (missing) return missing;
        // All of it is right, apart from where it is.
        if (
            !isItem &&
            (trace.fragments?.get(part)
                ? grammar.parseFragment('FileItem', trace.fragments.get(part)!)
                : grammar.parse('FileItem', part)
            ).type === 'success'
        )
            return {
                message: '`const` only works at the top of a file or in an `impl`',
                at: span(parts[0]!),
                help: ['in a block, write `let name = value`'],
            };
    }
    if (isArm(path) && !operator(part, '->'))
        return {
            message: 'expected `->` after the pattern of this arm',
            at: parts[1] ? span(parts[1]) : span(part),
            label: 'expected `->`',
        };
    if (head === 'match' && !parts.some((p) => p.type === 'wrapper' && p.kind === '{'))
        return {
            message: 'the arms of a `match` go in `{ }`',
            at: span(part),
            help: ['write `match value { pattern -> result }`'],
        };
    if (head === 'fn' && parts.length < 3)
        return {
            message: 'this `fn` is incomplete: it needs parameters and a body',
            at: span(part),
            help: ['write `fn name(a, b) { ... }`'],
        };
    if (head === 'type') {
        if (text(parts[1]) === 'opaque' && text(parts[2]) === 'linear')
            return {
                message: 'type modifiers are written in the order `linear opaque`',
                at: span(parts[2]!),
                help: ['write `type linear opaque Name := Backing`'],
            };
        const body = parts.find((p) => p.type === 'wrapper' && p.kind === '{');
        // The cases written in braces after the name, with nothing between them.
        if (body && !parts.some((p) => text(p) === '=' || text(p) === ':='))
            return {
                message: 'a type is declared with `:=` and what it wraps',
                at: span(body),
                help: ['write `type Name := [A, B(Int)]`, or `type Name := Int`'],
            };
        const block = parts.find((p) => p.type === 'wrapper' && p.kind === '[');
        const lower =
            block &&
            inside(block)
                .flatMap((c) =>
                    c.type === 'list' && (c.kind === '\n' || c.kind === ',') ? c.children : [c],
                )
                .find((c) => /^[a-z_]/.test(firstWord(c) ?? ''));
        if (lower)
            return {
                message: 'the name of a constructor starts with a capital letter',
                at: span(lower),
            };
    }

    if (fault) {
        const at = span(fault);
        const operatorAt = () => `\`${written(part, at)}\``;
        if (fault.reason === '`=` is not an operator')
            return {
                message: '`=` is not an operator',
                at,
                help: ['to compare two values, write `==`'],
            };
        if (fault.reason === '`=>` is not an operator')
            return {
                message: '`=>` writes a function type, and is not an operator',
                at,
                help: ['to write a function, use `fn (x) body`'],
            };
        if (fault.reason === 'Expected an operator')
            return {
                message: 'expected `,` or an operator before this',
                at,
                label: 'nothing joins this to what is before it',
            };
        if (fault.reason === 'Expected an operand after an operator')
            return { message: `an operand is missing after ${operatorAt()}`, at };
        if (fault.reason === 'Expected an operand before an operator')
            return { message: `an operand is missing before ${operatorAt()}`, at };
        const help = fault.reason.startsWith('`if`')
            ? ['add `else`, or write the branch as a block: `if condition { ... }`']
            : [];
        return { message: fault.reason, at, help };
    }

    return {
        message: `this is not a complete ${intended(trace.refused.get(part))}`,
        at: span(part),
    };
}

/** What is written at `at`, which is somewhere in `part`. */
function written(part: Node, at: Span): string {
    if (part.loc === at.start && (part.type === 'id' || part.type === 'op')) return part.text;
    for (const child of inside(part)) {
        const found = written(child, at);
        if (found) return found;
    }
    return '';
}

/** What is wrong with `item`, a top-level part of the source that the grammar does not match. */
export function syntaxDiagnostic(
    item: Node,
    limits?: MatchLimits,
    fragment?: SourceFragment,
): Diagnostic {
    const trace = fragment
        ? grammar.traceFragment('TopItem', fragment, limits)
        : grammar.trace('TopItem', item, limits);
    item = trace.root ?? item;
    const { message, at, label, help = [] } = explain(culpritPath(item, trace), trace);
    return {
        stage: 'parse',
        code: 'syntax',
        message,
        primary: { span: at, ...(label ? { label } : {}) },
        related: [],
        help,
    };
}

/** Diagnose explicitly separated arms only after the enclosing strict parse has failed. */
export function syntaxDiagnostics(
    item: Node,
    limit = 20,
    limits?: MatchLimits,
    fragment?: SourceFragment,
): Diagnostic[] {
    const originalTrace = fragment ? grammar.traceFragment('TopItem', fragment, limits) : undefined;
    item = originalTrace?.root ?? item;
    const found: Diagnostic[] = [];
    let steps = 0;
    const visit = (node: Node, parents: Node[]) => {
        if (++steps > 10_000) throw new MatchLimit();
        if (found.length >= limit + 1) return;
        const parts = words(node);
        for (let i = 0; i < parts.length; i++) {
            if (!['match', 'catch'].includes(text(parts[i]) ?? '')) continue;
            const block = parts.slice(i + 1).find((p) => p.type === 'wrapper' && p.kind === '{');
            if (!block || block.type !== 'wrapper' || !block.child) continue;
            const children =
                block.child.type === 'list' && ['\n', ';'].includes(block.child.kind)
                    ? block.child.children
                    : [block.child];
            for (const child of children) {
                if (found.length >= limit + 1) break;
                const childFragment = originalTrace?.fragments?.get(child);
                if (
                    (childFragment
                        ? grammar.parseFragment('LinearCase', childFragment, limits)
                        : grammar.parse('LinearCase', child, limits)
                    ).type === 'success'
                )
                    continue;
                const trace = childFragment
                    ? grammar.traceFragment('LinearCase', childFragment, limits)
                    : grammar.trace('LinearCase', child, limits);
                const path = [...parents, node, block, ...culpritPath(trace.root ?? child, trace)];
                const { message, at, label, help = [] } = explain(path, trace);
                found.push({
                    stage: 'parse',
                    code: 'syntax',
                    message,
                    primary: { span: at, label },
                    related: [],
                    help,
                });
            }
        }
        for (const child of inside(node)) visit(child, [...parents, node]);
    };
    visit(item, []);
    return found.length ? found : [syntaxDiagnostic(item, limits, fragment)];
}
