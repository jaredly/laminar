// Small grammars for testing lowering against the strict matcher. A fixture is written in the
// grammar's own notation, read by the self grammar, and gives both the action-free syntax that
// `lowerGrammar` reads and the strict `Grammar` that it must agree with.

import { grammar as self } from '../../self-lexer.ts';
import { Grammar, resolveLayoutMetadata, type File, type RawRule } from '../../grammar-lexer.ts';
import type { SyntaxDescription } from '../../highlight-metadata.ts';
import {
    defaultConfig,
    grammarConfig,
    readFile,
    readSourceLayout,
    type Node,
} from '../../lexer.ts';
import { buildTokenTable, type TokenTable } from '../tokens.ts';
import { lowerGrammar, type LoweredGrammar } from './lower.ts';
import { Interpreter, flatten, render, sample, seeded, type Event } from './form-interpreter.ts';

export const layouts = `@layout statement = "\\n" < " " < ":"
@layout value = "\\n" < ":" < " "
@config {defaultLayout: statement}`;

/** Grammar text from rules written as `name: [pattern, ...]`. Every alternative gets an action. */
export function cst(rules: Record<string, string[]>, header = layouts): string {
    const body = Object.entries(rules)
        .map(([name, alts]) => `${name} {\n${alts.map((alt) => `    ${alt} -> 0`).join('\n')}\n}`)
        .join('\n');
    return `${header}\n${body}\n`;
}

export type Fixture = {
    syntax: SyntaxDescription;
    strict: Grammar;
    table: TokenTable;
    lower(entry: string): LoweredGrammar;
};

/** Read grammar text into a fixture. */
export function fixture(text: string): Fixture {
    const parsed = self.parse<File>('File', readFile(text, grammarConfig).node);
    if (parsed.type !== 'success')
        throw new Error(`fixture grammar did not parse: ${JSON.stringify(parsed.failure)}`);
    const file = parsed.value;
    const metadata = resolveLayoutMetadata(file);
    const strict = new Grammar({ defaultLayout: metadata.defaultLayout }, metadata.layouts);
    const rules: Record<string, SyntaxDescription['rules'][string]> = {};
    const labels: NonNullable<SyntaxDescription['labels']> = {};
    for (const item of file) {
        if (item.type !== 'rule') continue;
        const rule: RawRule = item.rule;
        const name = rule.name.name.text;
        strict.addRaw(name, rule.options, rule.layout ? { layout: rule.layout.text } : {});
        rules[name] = rule.options.map((option) => option.pat);
        if (rule.options.some((option) => option.label))
            labels[name] = rule.options.map((option) => option.label?.text ?? null);
    }
    const syntax: SyntaxDescription = {
        rules,
        labels,
        layouts: metadata.layouts,
        defaultLayout: metadata.defaultLayout,
        ruleLayouts: metadata.ruleLayouts,
        reserved: [],
        keywords: [],
        captures: [],
    };
    const table = buildTokenTable(defaultConfig, syntax, { docComment: null });
    return { syntax, strict, table, lower: (entry) => lowerGrammar(syntax, table, { entry }) };
}

export const read = (text: string): Node | undefined => {
    try {
        return readSourceLayout(text).root;
    } catch {
        return undefined;
    }
};

/** Whether the strict matcher accepts the text as a whole `rule`. */
export const strictAccepts = (f: Fixture, rule: string, text: string): boolean => {
    const root = read(text);
    return !!root && f.strict.parseSource(rule, root).type === 'success';
};

/** Whether the lowered grammar accepts the text as a whole entry. */
export const loweredAccepts = (lowered: LoweredGrammar | Interpreter, text: string): boolean => {
    const root = read(text);
    const interpreter = lowered instanceof Interpreter ? lowered : new Interpreter(lowered);
    return !!root && interpreter.accepts(flatten(root));
};

export type Comparison = {
    /** Texts tried, read back as sampled or as mutated. */
    tried: number;
    /** Texts the strict matcher accepts. */
    strictAccepted: number;
    /** Texts the lowered grammar accepts. */
    loweredAccepted: number;
    /** Strict accepts and lowered does not: a bug in lowering. */
    missed: string[];
    /** Lowered accepts and strict does not: allowed, and a sign of how exact the form is. */
    extra: string[];
};

const gapChoices = [' ', ':', ',', ';', '\n', ''] as const;

/**
 * Compare the two matchers on texts sampled from the lowered grammar and on mutations of them
 * (another class for one gap, or one event left out).
 */
export function compare(
    f: Fixture,
    entry: string,
    options: { seed?: number; samples?: number } = {},
): Comparison {
    const lowered = f.lower(entry);
    const interpreter = new Interpreter(lowered);
    const random = seeded(options.seed ?? 1);
    const result: Comparison = {
        tried: 0,
        strictAccepted: 0,
        loweredAccepted: 0,
        missed: [],
        extra: [],
    };
    const seen = new Set<string>();
    const check = (text: string) => {
        if (seen.has(text)) return;
        seen.add(text);
        const root = read(text);
        if (!root) return;
        result.tried++;
        const strict = f.strict.parseSource(entry, root).type === 'success';
        const ours = interpreter.accepts(flatten(root));
        if (strict) result.strictAccepted++;
        if (ours) result.loweredAccepted++;
        if (strict && !ours) result.missed.push(text);
        if (ours && !strict) result.extra.push(text);
    };
    for (let i = 0; i < (options.samples ?? 150); i++) {
        const events = sample(lowered, random, { depth: 4 });
        if (events.length > 60) continue;
        // Only texts that read back as the events that were sampled count as samples.
        const text = render(events);
        const root = read(text);
        if (!root || JSON.stringify(flatten(root)) !== JSON.stringify(events)) continue;
        check(text);
        for (let m = 0; m < 6; m++) {
            const mutant: Event[] = events.slice();
            const at = Math.floor(random() * mutant.length);
            const event = mutant[at];
            if (event.k === 'gap' && random() < 0.7)
                mutant[at] = {
                    k: 'gap',
                    cls: gapChoices[Math.floor(random() * gapChoices.length)],
                };
            else mutant.splice(at, 1);
            check(render(mutant));
        }
    }
    return result;
}
