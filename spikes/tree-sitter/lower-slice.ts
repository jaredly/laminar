// Phase 0 spike: lower a slice of src/frontend/laminar.cst to a tree-sitter grammar.
//
// This is a throwaway version of the plan's "contexts and pattern lowering" (phase 3). It reads
// the action-free patterns from laminar-syntax.ts, specializes every rule by the set of gap
// classes that can occur in its input, and prints grammar.js plus the ops.h the scanner includes.
// Alternatives that mention a rule outside the slice are dropped.
//
//   bun spikes/tree-sitter/lower-slice.ts <out-dir> [--no-infix] [--consuming]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pat } from '../../parser-generator/grammar-lexer.ts';
import { syntax } from '../../src/frontend/laminar-syntax.ts';

// Gap classes: newline, `;`, `,`, space, colon, tight.
type Cls = 'n' | 'x' | 'm' | 's' | 'c' | 't';
const classOf: Record<string, Cls> = { '\n': 'n', ';': 'x', ',': 'm', ' ': 's', ':': 'c', '': 't' };
const gapToken: Record<Cls, string> = {
    n: '$._newline',
    x: '$._semi',
    m: '$._comma',
    s: '$._sp',
    c: '$._colon',
    t: '$._tight',
};
const all: Cls[] = ['n', 'x', 'm', 's', 'c', 't'];

/** Loosest first. Newline, `;` and `,` come first whatever the layout says about the rest. */
const orderOf = (layout: string): Cls[] => {
    const rest = syntax.layouts![layout].flatMap((level) =>
        (Array.isArray(level) ? [level[0]] : [level]).map((k) => classOf[k as string]),
    );
    const order: Cls[] = ['n', 'x', 'm', ...rest.filter((c) => c !== 'n')];
    if (!order.includes('t')) order.push('t');
    return order;
};
const layoutOfRule = (rule: string) => syntax.ruleLayouts?.[rule] ?? syntax.defaultLayout!;

// --- options ---------------------------------------------------------------------------------
const args = process.argv.slice(2);
const outDir = args.find((a) => !a.startsWith('--'))!;
const noInfix = args.includes('--no-infix');
const consuming = args.includes('--consuming');
const everything = args.includes('--all');
const sliceRules = new Set(
    everything
        ? Object.keys(syntax.rules)
        : (
              'File TopItem FileItem TypeParams TypeArgs TypeDecl Pat PatField RecordField RecordItem ' +
              'SoleRecordItem TypeField UnionPart Type Term Lens LensOp Linear BraceBlock LinearOps ' +
              'FnArg LinearCase LensCase LinearInterp'
          ).split(' '),
);

// --- IR --------------------------------------------------------------------------------------
type IR =
    | { k: 'seq' | 'choice'; xs: IR[] }
    | { k: 'opt' | 'rep' | 'rep1'; x: IR }
    | { k: 'prec'; n: number; x: IR }
    | { k: 'ref'; key: string }
    | { k: 'raw'; js: string };
const seq = (...xs: IR[]): IR => ({ k: 'seq', xs });
const raw = (js: string): IR => ({ k: 'raw', js });
const ref = (key: string): IR => ({ k: 'ref', key });

type Ctx = { order: Cls[]; G: Set<Cls> };
const tighter = (ctx: Ctx, k: Cls) => ctx.order.slice(ctx.order.indexOf(k) + 1);
const inclusive = (ctx: Ctx, k: Cls) => ctx.order.slice(ctx.order.indexOf(k));
const restrict = (ctx: Ctx, keep: Cls[]): Cls[] => keep.filter((c) => ctx.G.has(c));

// --- terminals -------------------------------------------------------------------------------
const opChars = '-+/~=*!@:#$%^&<>?.|';
const opLiterals: string[] = [];
const wordLiterals = new Set<string>();
const literal = (text: string): IR => {
    if ([...text].every((c) => opChars.includes(c))) {
        let at = opLiterals.indexOf(text);
        if (at < 0) at = opLiterals.push(text) - 1;
        return raw(`alias($._op_${at}, ${JSON.stringify(text)})`);
    }
    wordLiterals.add(text);
    return raw(JSON.stringify(text));
};
const regexToken = (source: string): IR => {
    switch (source) {
        case '^[0-9]+$':
            return raw('$.int');
        case '^0x[0-9a-fA-F]+$':
            return raw('$.hex');
        case '^[A-Z]':
            return raw('$.upper');
        case '^[a-z_]':
            return raw('$.lower');
        case "^'":
            return raw('$.char');
        case 'true|false':
            return raw("choice('true', 'false')");
    }
    throw new Error(`unsupported regex ${source}`);
};
const builtin = (name: string): IR | undefined =>
    name === 'id'
        ? raw('$._id')
        : name === 'chars'
          ? raw('optional($._chars)')
          : name === 'op'
            ? raw('$._op')
            : undefined;

// --- lowering --------------------------------------------------------------------------------
const rules = new Map<string, IR[]>();
const pending: [string, string, Set<Cls>][] = [];
const keyOf = (rule: string, G: Set<Cls>) => `${rule}_${all.filter((c) => G.has(c)).join('')}`;

/** A terminal for a builtin rule, else the specialized rule. */
const ruleIR = (name: string, G: Set<Cls>): IR | null => builtin(name) ?? lowerRule(name, G);

/** The specialized rule for `rule` applied to input whose gaps are in `G`. */
const lowerRule = (rule: string, G: Set<Cls>): IR | null => {
    if (!sliceRules.has(rule)) return null;
    const key = keyOf(rule, G);
    if (!rules.has(key)) {
        rules.set(key, []);
        pending.push([key, rule, G]);
    }
    return ref(key);
};

const sepOf = (k: Cls): IR => raw(gapToken[k]);

const joinGaps = (k: Cls, xs: IR[]): IR => {
    const out: IR[] = [];
    xs.forEach((x, i) => {
        if (i) out.push(sepOf(k));
        out.push(x);
    });
    return seq(...out);
};

const wrapperTokens: Record<string, [string, string]> = {
    '(': ["'('", "')'"],
    '[': ["'['", "']'"],
    '{': ["'{'", "'}'"],
    '<': ['$._lt_open', '$._gt_close'],
};

/** Lower one pattern that must match a whole fragment whose gaps are in ctx.G. */
function lowerPat(pat: Pat, ctx: Ctx, rule: string): IR | null {
    switch (pat.type) {
        case 'literal':
            return literal(pat.text.text);
        case 'regexp':
            return regexToken(pat.regexp.source);
        case 'rule': {
            if (pat.rule.type === 'regex') return regexToken(pat.rule.rx.source);
            const b = builtin(pat.rule.text);
            if (b) return b;
            return lowerRule(pat.rule.text, ctx.G);
        }
        case 'wrapper':
            return lowerWrapper(pat, ctx, rule);
        case 'list':
            return lowerList(pat, ctx, rule);
        default:
            throw new Error(`${pat.type} outside a list`);
    }
}

/** A fixed set for the contents of a wrapper: anything can occur inside. */
const contentsCtx = (ctx: Ctx): Ctx => ({ order: ctx.order, G: new Set(all) });

function lowerWrapper(pat: Pat & { type: 'wrapper' }, ctx: Ctx, rule: string): IR | null {
    const kind = pat.kind.text;
    const [open, close] = wrapperTokens[kind] ?? [];
    if (!open) return null; // `[:` and the like are unused by the grammar
    const child = pat.child;
    const inner = contentsCtx(ctx);
    if (!child) return seq(raw(open), raw(close));
    // A lone spread list takes zero, one or many items (the coercion in `matchPat`).
    if (child.type === 'list' && ['\n', ';', ','].includes(child.kind.text)) {
        const k = classOf[child.kind.text];
        const only =
            child.items.length === 1 && child.items[0].type === 'many' ? child.items[0] : undefined;
        if (only) {
            const R = only.rule.text;
            const itemCtx = new Set(tighter(inner, k));
            const one = ruleIR(R, inner.G);
            const item = ruleIR(R, itemCtx);
            const alts: IR[] = [];
            if (one) alts.push(one);
            if (item) alts.push(seq(item, { k: 'rep1', x: seq(sepOf(k), item) }));
            if (!alts.length) return null;
            return seq(raw(open), { k: 'opt', x: { k: 'choice', xs: alts } }, raw(close));
        }
    }
    const body = lowerPat(child, inner, rule);
    return body && seq(raw(open), body, raw(close));
}

function stringPart(pat: Pat, ctx: Ctx): IR | null {
    // `["\"" text:chars]` and `["\"" head:chars ...interp:**LinearInterp]`
    const parts: IR[] = [raw("'\"'"), raw('optional($._chars)')];
    for (const item of (pat as Pat & { type: 'list' }).items) {
        if (item.type === 'rest' && item.multi) {
            const alt = syntax.rules[item.rule.text]?.[0];
            if (!alt || alt.type !== 'list') return null;
            const value = alt.items.find(
                (i) => i.type === 'rule' && i.rule.type === 'id' && !builtin(i.rule.text),
            );
            const R =
                value && value.type === 'rule' && value.rule.type === 'id' ? value.rule.text : '';
            const inside = lowerRule(R, contentsCtx(ctx).G);
            if (!inside) return null;
            parts.push({
                k: 'rep1',
                x: seq(raw("'${'"), inside, raw("'}'"), raw('optional($._chars)')),
            });
        }
    }
    parts.push(raw("'\"'"));
    return seq(...parts);
}

function lowerList(pat: Pat & { type: 'list' }, ctx: Ctx, rule: string): IR | null {
    if (pat.kind.text === '"') return stringPart(pat, ctx);
    const k = classOf[pat.kind.text];
    if (!k || !ctx.G.has(k)) return null;
    // A list of one rule is the one-item tail of a `*R`: R already covers a single item.
    if (pat.items.length === 1 && pat.items[0].type === 'rule') return null;
    const itemCtx: Ctx = { order: ctx.order, G: new Set(restrict(ctx, tighter(ctx, k))) };
    const tailCtx: Ctx = { order: ctx.order, G: new Set(restrict(ctx, inclusive(ctx, k))) };
    const parts: IR[] = []; // items already joined: seq of item, sep, item
    let fixed = 0;
    const push = (x: IR) => {
        if (parts.length) parts.push(sepOf(k));
        parts.push(x);
    };
    for (const item of pat.items) {
        if (item.type === 'many') {
            const r = ruleIR(item.rule.text, itemCtx.G);
            if (!r) return null;
            if (fixed === 0) {
                push(r);
                parts.push({ k: 'rep1', x: seq(sepOf(k), r) });
            } else if (fixed === 1) parts.push({ k: 'rep1', x: seq(sepOf(k), r) });
            else parts.push({ k: 'rep', x: seq(sepOf(k), r) });
            fixed = 2;
        } else if (item.type === 'rest' && !item.multi) {
            const r = ruleIR(item.rule.text, tailCtx.G);
            if (!r) return null;
            push(r);
            fixed++;
        } else if (item.type === 'rest') {
            const bodies: IR[] = [];
            for (const alt of syntax.rules[item.rule.text] ?? []) {
                if (alt.type !== 'list' || classOf[alt.kind.text] !== k) continue;
                const items = alt.items.map((i) => lowerPat(i, itemCtx, item.rule.text));
                if (items.some((i) => !i)) continue;
                bodies.push(joinGaps(k, items as IR[]));
            }
            if (!bodies.length) return null;
            parts.push({ k: 'rep1', x: seq(sepOf(k), { k: 'choice', xs: bodies }) });
            fixed = 2;
        } else if (item.type === 'many-items') {
            const items = item.items.map((i) => lowerPat(i, itemCtx, rule));
            if (items.some((i) => !i)) return null;
            parts.push({ k: 'rep1', x: seq(sepOf(k), joinGaps(k, items as IR[])) });
            fixed = 2;
        } else {
            const x = lowerPat(item, itemCtx, rule);
            if (!x) return null;
            push(x);
            fixed++;
        }
    }
    if (fixed < 2) return null;
    return seq(...parts);
}

/** Print an IR as grammar.js source; `name` maps a specialized rule to its final name. */
const printWith = (ir: IR, name: (key: string) => string): string => {
    const p = (x: IR) => printWith(x, name);
    switch (ir.k) {
        case 'raw':
            return ir.js;
        case 'ref':
            return `$.${name(ir.key)}`;
        case 'seq':
        case 'choice':
            return ir.xs.length === 1 ? p(ir.xs[0]) : `${ir.k}(${ir.xs.map(p).join(', ')})`;
        case 'opt':
            return `optional(${p(ir.x)})`;
        case 'rep':
            return `repeat(${p(ir.x)})`;
        case 'rep1':
            return `repeat1(${p(ir.x)})`;
        case 'prec':
            return `prec.dynamic(${ir.n}, ${p(ir.x)})`;
    }
};
const print = (ir: IR) => printWith(ir, (key) => key);

// A rule that has no alternative left (or only refs to such rules) is removed, and so is
// every alternative that mentions it.
const prune = () => {
    const alive = (ir: IR): IR | null => {
        switch (ir.k) {
            case 'raw':
                return ir;
            case 'ref':
                return rules.get(ir.key)?.length ? ir : null;
            case 'seq': {
                const xs = ir.xs.map(alive);
                return xs.every(Boolean) ? { k: 'seq', xs: xs as IR[] } : null;
            }
            case 'choice': {
                const xs = ir.xs.map(alive).filter(Boolean) as IR[];
                return xs.length ? { k: 'choice', xs } : null;
            }
            case 'opt': {
                const x = alive(ir.x);
                return x ? { k: 'opt', x } : raw('seq()');
            }
            case 'prec': {
                const x = alive(ir.x);
                return x ? { k: 'prec', n: ir.n, x } : null;
            }
            default: {
                const x = alive(ir.x);
                return x ? { k: ir.k, x } : null;
            }
        }
    };
    for (let changed = true; changed;) {
        changed = false;
        for (const [key, alts] of rules) {
            const next = alts.map(alive).filter(Boolean) as IR[];
            if (next.length !== alts.length) {
                rules.set(key, next);
                changed = true;
            }
        }
    }
};

// --- main ------------------------------------------------------------------------------------
const start = lowerRule('File', new Set(all))!;
const stats = { alternatives: 0, dropped: 0 };
while (pending.length) {
    const [key, rule, G] = pending.shift()!;
    const order = orderOf(layoutOfRule(rule));
    const ctx: Ctx = { order, G };
    const alts: IR[] = [];
    const seen = new Set<string>();
    syntax.rules[rule].forEach((alt, i) => {
        stats.alternatives++;
        // Infix operators are flat runs in the plan; they are left out when asked.
        if (
            noInfix &&
            rule === 'Linear' &&
            alt.type === 'list' &&
            alt.items.some((x) => x.type === 'many-items')
        ) {
            stats.dropped++;
            return;
        }
        const ir = lowerPat(alt, ctx, rule);
        if (!ir) {
            stats.dropped++;
            return;
        }
        // Earlier alternatives win in the strict matcher.
        const shape = print(ir);
        if (seen.has(shape)) return;
        seen.add(shape);
        // Earlier alternatives win in the strict matcher, so they rank higher.
        const len = syntax.rules[rule].length;
        const rank = Math.max(1, Math.round((100 * (len - i)) / len));
        // Atoms and plain delegations carry no rank, or the operands would outweigh the structure.
        alts.push(ir.k === 'seq' && ir.xs.length > 1 ? { k: 'prec', n: rank, x: ir } : ir);
    });
    rules.set(key, alts);
}
prune();

// Merge rules whose definitions print identically once references are canonical.
const canonical = new Map<string, string>();
const resolve = (key: string): string => (canonical.has(key) ? resolve(canonical.get(key)!) : key);
for (let round = 0; round < 12; round++) {
    const byText = new Map<string, string>();
    let merged = false;
    for (const [key, alts] of rules) {
        if (!alts.length || canonical.has(key)) continue;
        const text =
            alts
                .map((a) => printWith(a, resolve))
                .sort()
                .join(' | ') +
            '@' +
            key.split('_')[0];
        const prior = byText.get(text);
        if (prior) {
            canonical.set(key, prior);
            merged = true;
        } else byText.set(text, key);
    }
    if (!merged) break;
}

const names = [...rules.keys()].filter((k) => rules.get(k)!.length && !canonical.has(k));
const printResolved = (ir: IR) => printWith(ir, resolve);

const out: string[] = [];
for (const key of names) {
    const alts = rules.get(key)!.map(printResolved);
    out.push(
        `        ${key}: ($) => ${alts.length === 1 ? alts[0] : `choice(${alts.join(',\n            ')})`},`,
    );
}

const opNames = opLiterals.map((_, i) => `$._op_${i}`);
const grammar = `// Generated by spikes/tree-sitter/lower-slice.ts. Do not edit.
module.exports = grammar({
    name: 'laminar',
    word: ($) => $.lower,
    externals: ($) => [
        $._tight,
        $._colon,
        $._sp,
        $._comma,
        $._semi,
        $._newline,
        $._lt_open,
        $._gt_close,
        $._op,
        $._error_sentinel,
${opNames.map((n) => `        ${n},`).join('\n')}
    ],
    extras: ($) => [/\\s/, $.comment, $.punct],
    conflicts: ($) => [
CONFLICTS
    ],
    rules: {
        source_file: ($) => $.${resolve(start.k === 'ref' ? start.key : '')},
${out.join('\n')}
        _id: ($) => choice($.lower, $.upper),
        _chars: ($) => repeat1(choice($.string_content, $.escape)),
        lower: ($) => /[a-z_][0-9a-zA-Z_']*/,
        upper: ($) => /[A-Z][0-9a-zA-Z_']*/,
        int: ($) => /[0-9]+/,
        hex: ($) => /0x[0-9a-fA-F]+/,
        char: ($) => /'([^'\\\\\\n]|\\\\.)'/,
        string_content: ($) => choice(token.immediate(prec(1, /[^"\\\\$]+/)), token.immediate('$')),
        escape: ($) => token.immediate(/\\\\(u\\{[0-9a-fA-F]+\\}|.)/),
        punct: ($) => token(choice(',', ';', ':')),
        comment: ($) => token(choice(/\\/\\/[^\\n]*/, /\\/\\*([^*]|\\*[^/])*\\*\\//)),
    },
});
`;
mkdirSync(join(outDir, 'src'), { recursive: true });
writeFileSync(join(outDir, 'grammar.js.template'), grammar);
writeFileSync(
    join(outDir, 'src', 'ops.h'),
    `${consuming ? '#define GAP_CONSUMES 1\n' : ''}#define ANGLE_PREFIX_CHARS "~"\nstatic const char *const OP_LITERALS[] = {${opLiterals.map((o) => JSON.stringify(o)).join(', ')}};\n#define OP_LITERAL_COUNT ${opLiterals.length}\n`,
);
console.log(
    JSON.stringify({
        specializedRules: names.length,
        beforeMerge: rules.size,
        alternatives: names.reduce((n, k) => n + rules.get(k)!.length, 0),
        opLiterals,
        stats,
    }),
);
