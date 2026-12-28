// A reference interpreter for the lowered form, used to test lowering (and later phases) against
// the strict matcher. It reads the same input as the strict matcher does, the atoms and gaps of
// `readSourceLayout`, flattened into a stream of events, and tells whether a lowered rule accepts
// the whole stream. It is deliberately simple and slow: forms are matched by set of end positions,
// with the results of each rule at each position kept until nothing grows, which also handles
// rules that start with themselves.
//
// It also goes the other way. `sample` makes a random event stream that the lowered grammar
// accepts, and `render` prints events as source text, so a test can ask whether the strict matcher
// accepts the same text.

import type { Node } from '../../lexer.ts';
import { gapContinues } from '../../line-continuation.ts';
import type { GapClass } from './contexts.ts';
import type { Form, LoweredGrammar, LoweredRule, Token } from './lower.ts';

export type Event =
    | { k: 'atom'; text: string; op: boolean }
    | { k: 'gap'; cls: GapClass }
    | { k: 'open'; wrapper: string }
    | { k: 'close'; wrapper: string }
    | { k: 'quote' }
    | { k: 'text'; text: string }
    | { k: 'interp-open' }
    | { k: 'interp-close' };

/**
 * The events of a node as the reader made it. A gap appears between two entries of a sequence or
 * of a `,` or `;` list, never inside a wrapper's edge. An empty string text produces no event.
 */
export function flatten(node: Node): Event[] {
    const out: Event[] = [];
    const walk = (n: Node): void => {
        switch (n.type) {
            case 'id':
                out.push({ k: 'atom', text: n.text, op: false });
                return;
            case 'op':
                out.push({ k: 'atom', text: n.text, op: true });
                return;
            case 'empty':
                return;
            case 'wrapper':
                out.push({ k: 'open', wrapper: n.kind });
                if (n.child) walk(n.child);
                out.push({ k: 'close', wrapper: n.kind });
                return;
            case 'sequence': {
                let previous = n.head;
                walk(n.head);
                for (const { gap, atom } of n.tail) {
                    // A newline next to a binary operator is layout space (see layout-cursor
                    // gapRank), as the scanner reads it.
                    out.push({ k: 'gap', cls: gapContinues(previous, atom, gap) ? ' ' : gap.kind });
                    walk(atom);
                    previous = atom;
                }
                return;
            }
            case 'list':
                if (n.kind === '"') {
                    out.push({ k: 'quote' });
                    n.children.forEach((child, i) => {
                        if (i % 2 === 0) {
                            if (child.type === 'id' && child.text)
                                out.push({ k: 'text', text: child.text });
                        } else {
                            out.push({ k: 'interp-open' });
                            walk(child);
                            out.push({ k: 'interp-close' });
                        }
                    });
                    out.push({ k: 'quote' });
                    return;
                }
                n.children.forEach((child, i) => {
                    if (i) out.push({ k: 'gap', cls: n.kind as GapClass });
                    walk(child);
                });
                return;
        }
    };
    walk(node);
    return out;
}

const tokenMatches = (token: Token, event: Event | undefined): boolean => {
    if (!event) return false;
    switch (token.t) {
        case 'literal':
            return event.k === 'atom' && event.text === token.text;
        case 'class':
            return event.k === 'atom' && !event.op && new RegExp(token.source).test(event.text);
        case 'name':
            return event.k === 'atom' && !event.op;
        case 'operator':
            return event.k === 'atom' && event.op;
        case 'text':
            return event.k === 'text';
        case 'open':
            return event.k === 'open' && event.wrapper === token.wrapper;
        case 'close':
            return event.k === 'close' && event.wrapper === token.wrapper;
        case 'quote':
            return event.k === 'quote';
        case 'interpolation-open':
            return event.k === 'interp-open';
        case 'interpolation-close':
            return event.k === 'interp-close';
    }
};

export class Interpreter {
    private readonly rules = new Map<string, LoweredRule>();
    private table = new Map<string, Set<number>>();
    private done = new Set<string>();
    private grew = false;
    private events: readonly Event[] = [];

    constructor(readonly grammar: LoweredGrammar) {
        for (const rule of grammar.rules) this.rules.set(rule.id, rule);
    }

    /** Whether `rule` (the entry by default) matches all of `events`. */
    accepts(events: readonly Event[], rule = this.grammar.entry): boolean {
        this.events = events;
        this.table = new Map();
        const key = `${rule}@0`;
        do {
            this.grew = false;
            this.done = new Set();
            this.ends(rule, 0);
        } while (this.grew);
        return this.table.get(key)?.has(events.length) ?? false;
    }

    private ends(rule: string, start: number): Set<number> {
        const key = `${rule}@${start}`;
        let known = this.table.get(key);
        if (!known) this.table.set(key, (known = new Set()));
        if (this.done.has(key)) return known;
        this.done.add(key);
        for (const alt of this.rules.get(rule)!.alternatives)
            for (const end of this.match(alt.form, start))
                if (!known.has(end)) {
                    known.add(end);
                    this.grew = true;
                }
        return known;
    }

    private match(form: Form, at: number): Set<number> {
        switch (form.k) {
            case 'token':
                return tokenMatches(form.token, this.events[at]) ? new Set([at + 1]) : new Set();
            case 'separator': {
                const event = this.events[at];
                return event?.k === 'gap' && event.cls === form.cls ? new Set([at + 1]) : new Set();
            }
            case 'seq': {
                let current = new Set([at]);
                for (const item of form.items) {
                    const next = new Set<number>();
                    for (const pos of current)
                        for (const end of this.match(item, pos)) next.add(end);
                    current = next;
                    if (!current.size) break;
                }
                return current;
            }
            case 'choice': {
                const out = new Set<number>();
                for (const alt of form.alternatives)
                    for (const end of this.match(alt, at)) out.add(end);
                return out;
            }
            case 'optional':
                return new Set([at, ...this.match(form.item, at)]);
            case 'repeat': {
                const out = new Set<number>(form.min === 0 ? [at] : []);
                let frontier = new Set([at]);
                const seen = new Set<number>();
                while (frontier.size) {
                    const next = new Set<number>();
                    for (const pos of frontier)
                        for (const end of this.match(form.item, pos)) {
                            if (!out.has(end)) out.add(end);
                            if (end > pos && !seen.has(end)) {
                                seen.add(end);
                                next.add(end);
                            }
                        }
                    frontier = next;
                }
                return out;
            }
            case 'ref':
                return new Set(this.ends(form.rule, at));
            case 'field':
            case 'node':
                return this.match(form.item, at);
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Sampling and printing
// ---------------------------------------------------------------------------------------------

/** A small deterministic generator, so that failures can be reproduced from a seed. */
export const seeded = (seed: number) => {
    let state = seed >>> 0 || 1;
    return () => {
        state ^= state << 13;
        state >>>= 0;
        state ^= state >>> 17;
        state ^= state << 5;
        state >>>= 0;
        return state / 0x100000000;
    };
};

/** Source text for a token, or what stands for the class. */
const sampleToken = (token: Token): Event[] => {
    switch (token.t) {
        case 'literal':
            return [{ k: 'atom', text: token.text, op: token.lexeme === 'operator' }];
        case 'class': {
            const text =
                token.class === 'upper'
                    ? 'A'
                    : token.class === 'lower'
                      ? 'x'
                      : token.class === 'decimal'
                        ? '1'
                        : token.class === 'hex'
                          ? '0x1'
                          : token.class === 'char'
                            ? "'c'"
                            : token.source.split('|')[0].replace(/^\^|\$$/g, '');
            return [{ k: 'atom', text, op: false }];
        }
        case 'name':
            return [{ k: 'atom', text: 'x', op: false }];
        case 'operator':
            return [{ k: 'atom', text: '+', op: true }];
        case 'text':
            return [{ k: 'text', text: 'abc' }];
        case 'open':
            return [{ k: 'open', wrapper: token.wrapper }];
        case 'close':
            return [{ k: 'close', wrapper: token.wrapper }];
        case 'quote':
            return [{ k: 'quote' }];
        case 'interpolation-open':
            return [{ k: 'interp-open' }];
        case 'interpolation-close':
            return [{ k: 'interp-close' }];
    }
};

/** Random events that `grammar` accepts, from `rule` (the entry by default). */
export function sample(
    grammar: LoweredGrammar,
    random: () => number,
    options: { depth?: number; rule?: string } = {},
): Event[] {
    const limit = options.depth ?? 6;
    const rules = new Map(grammar.rules.map((rule) => [rule.id, rule]));
    // The fewest events each rule can take, to finish a derivation when it gets deep.
    const smallest = new Map<string, number>();
    const size = (form: Form): number => {
        switch (form.k) {
            case 'token':
            case 'separator':
                return 1;
            case 'seq':
                return form.items.reduce((n, item) => n + size(item), 0);
            case 'choice':
                return Math.min(...form.alternatives.map(size));
            case 'optional':
                return 0;
            case 'repeat':
                return form.min ? size(form.item) : 0;
            case 'ref':
                return smallest.get(form.rule) ?? Infinity;
            case 'field':
            case 'node':
                return size(form.item);
        }
    };
    for (let changed = true; changed;) {
        changed = false;
        for (const rule of grammar.rules) {
            const best = Math.min(...rule.alternatives.map((alt) => size(alt.form)));
            if (best < (smallest.get(rule.id) ?? Infinity)) {
                smallest.set(rule.id, best);
                changed = true;
            }
        }
    }
    const out: Event[] = [];
    const go = (form: Form, depth: number): void => {
        const deep = depth > limit;
        switch (form.k) {
            case 'token':
                out.push(...sampleToken(form.token));
                return;
            case 'separator':
                out.push({ k: 'gap', cls: form.cls });
                return;
            case 'seq':
                for (const item of form.items) go(item, depth);
                return;
            case 'choice': {
                const pick = deep
                    ? form.alternatives.reduce((a, b) => (size(b) < size(a) ? b : a))
                    : form.alternatives[Math.floor(random() * form.alternatives.length)];
                go(pick, depth);
                return;
            }
            case 'optional':
                if (!deep && random() < 0.6) go(form.item, depth);
                return;
            case 'repeat': {
                const extra = deep ? 0 : Math.floor(random() * 3);
                const count = Math.max(form.min, extra);
                for (let i = 0; i < count; i++) go(form.item, depth);
                return;
            }
            case 'ref': {
                const alternatives = rules.get(form.rule)!.alternatives;
                const pick = deep
                    ? alternatives.reduce((a, b) => (size(b.form) < size(a.form) ? b : a))
                    : alternatives[Math.floor(random() * alternatives.length)];
                go(pick.form, depth + 1);
                return;
            }
            case 'field':
            case 'node':
                go(form.item, depth);
                return;
        }
    };
    go({ k: 'ref', rule: options.rule ?? grammar.entry }, 0);
    return out;
}

const gapText: Record<GapClass, string> = {
    '\n': '\n',
    ';': '; ',
    ',': ', ',
    ' ': ' ',
    ':': ': ',
    '': '',
};
const closers: Record<string, string> = {
    '(': ')',
    '[': ']',
    '{': '}',
    '<': '>',
    '[:': ':]',
    '{:': ':}',
    '(:': ':)',
};

/** Source text for events. Reading it back may give other events; callers check. */
export function render(events: readonly Event[]): string {
    return events
        .map((event) => {
            switch (event.k) {
                case 'atom':
                    return event.text;
                case 'gap':
                    return gapText[event.cls];
                case 'open':
                    return event.wrapper;
                case 'close':
                    return closers[event.wrapper] ?? ')';
                case 'quote':
                    return '"';
                case 'text':
                    return event.text;
                case 'interp-open':
                    return '${';
                case 'interp-close':
                    return '}';
            }
        })
        .join('');
}
