#!/usr/bin/env bun
// Generate a tree-sitter grammar from a .cst grammar and its editor metadata.
//
//   bun run tree-sitter -- --out <dir> [--grammar <file.cst>] [--metadata <file.ts>] [--check]
//
// Writes grammar.js, src/scanner.c, src/ops.h and package.json into <dir>, then runs
// `tree-sitter generate` there, which writes src/parser.c and its companions. The defaults are the
// Laminar grammar and its metadata (src/frontend/laminar-editor.ts).
//
//   --check      writes nothing. It compares the four files above with <dir>, and it runs
//                `tree-sitter generate` on the fresh output in a temporary directory, so that an
//                undeclared conflict also fails the check. It exits 1, naming the stale files.
//   --print-conflicts
//                maintains the metadata's conflict list. It generates in a scratch directory,
//                declaring each conflict tree-sitter reports in turn (tree-sitter reports one per
//                run), and prints the complete list as a TypeScript array, plus the sets the
//                metadata declares that are no longer needed. It changes no file: paste the output
//                into the metadata after reviewing it. Prefer removing a conflict from the grammar
//                (see the Ambiguity section of docs/plans/tree-sitter-generation-plan.md).
//   --print-nodes
//                prints the named nodes that the labels of the grammar give, one per line, with
//                their fields and what each field can hold. The queries are written against these.
//   --zed-out    is refused. Queries (.scm files) are generated in phase 8 of the plan; until then
//                the command has nothing to write there.
//
// Generation fails, and prints the conflict, when tree-sitter reports a conflict that the metadata
// does not declare. Nothing is added to the metadata automatically.
//
// The command never commits or pushes. The output directory is the caller's.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findDeepest, showDeepest, showFailure } from '../../debugFailures.ts';
import { resolveLayoutMetadata, type File } from '../../grammar-lexer.ts';
import { grammar as self } from '../../self-lexer.ts';
import { defaultConfig, grammarConfig, locLines, readSourceLayout } from '../../lexer.ts';
import type { SyntaxDescription } from '../../highlight-metadata.ts';
import { buildTokenTable } from '../tokens.ts';
import {
    emitTreeSitter,
    type EditorMetadata,
    type EmitOptions,
    type EmittedGrammar,
} from './emit.ts';
import { lowerGrammar } from './lower.ts';

const here = import.meta.dir;
export const repoRoot = resolve(here, '..', '..', '..');
export const treeSitterBin = join(repoRoot, 'node_modules', '.bin', 'tree-sitter');
const scannerTemplate = join(here, 'scanner.c');
const defaultGrammar = join(repoRoot, 'src', 'frontend', 'laminar.cst');
const defaultMetadata = join(repoRoot, 'src', 'frontend', 'laminar-editor.ts');

/** The rules and layouts of a .cst grammar, as the lowering reads them. */
export function syntaxFromCst(text: string): SyntaxDescription {
    const { root } = readSourceLayout(text, grammarConfig);
    const parsed = self.parseSource<File>('File', root);
    if (parsed.type === 'failure') {
        const pos = locLines(text.split('\n'));
        const locToPos = (loc: number) => {
            const { line, char } = pos(loc);
            return `${line + 1}:${char}`;
        };
        let message = `Failed to parse the grammar at ${showFailure(parsed.failure, locToPos)}`;
        const deepest = findDeepest(parsed.failure);
        if (deepest) message += '\n' + showDeepest(deepest, self, text, locToPos);
        throw new Error(message);
    }
    const file = parsed.value;
    const metadata = resolveLayoutMetadata(file);
    const rules: SyntaxDescription['rules'] = {};
    const labels: NonNullable<SyntaxDescription['labels']> = {};
    for (const item of file) {
        if (item.type !== 'rule') continue;
        const name = item.rule.name.name.text;
        rules[name] = item.rule.options.map((option) => option.pat);
        if (item.rule.options.some((option) => option.label !== undefined))
            labels[name] = item.rule.options.map((option) => option.label?.text ?? null);
    }
    return {
        rules,
        labels,
        layouts: metadata.layouts,
        defaultLayout: metadata.defaultLayout,
        ruleLayouts: metadata.ruleLayouts,
        // The generator reads neither: keywords and reserved words are for the queries.
        reserved: [],
        keywords: [],
        captures: [],
    };
}

/** Check the metadata's shape: it is data from a file, so it is not trusted by type alone. */
export function checkMetadata(value: unknown, path: string): EditorMetadata {
    const bad = (why: string): never => {
        throw new Error(`${path}: ${why}`);
    };
    if (!value || typeof value !== 'object') bad('no metadata object as the default export');
    const m = value as Record<string, unknown>;
    if (typeof m.name !== 'string') bad('name must be a string');
    if (typeof m.entry !== 'string') bad('entry must be a rule name');
    if (m.docComment !== null) {
        const doc = m.docComment as Record<string, unknown> | undefined;
        if (typeof doc?.prefix !== 'string' || typeof doc?.notFollowedBy !== 'string')
            bad('docComment must be null or { prefix, notFollowedBy }');
    }
    if (!Array.isArray(m.conflicts)) bad('conflicts must be an array of rule-name arrays');
    if (m.priorities !== undefined && (typeof m.priorities !== 'object' || m.priorities === null))
        bad('priorities must be an object from Rule#label or Rule#rank to a number');
    if (m.kinds !== undefined && (typeof m.kinds !== 'object' || m.kinds === null))
        bad('kinds must be an object from a name to an array of rules');
    return m as EditorMetadata;
}

export async function loadMetadata(path: string): Promise<EditorMetadata> {
    const mod = await import(pathToFileURL(resolve(path)).href);
    return checkMetadata(mod.default, path);
}

/** Lower a grammar and emit it, with the nodes that its labels give. */
export function emitCst(
    cstText: string,
    meta: EditorMetadata,
    options: EmitOptions = {},
): EmittedGrammar {
    const syntax = syntaxFromCst(cstText);
    const table = buildTokenTable(defaultConfig, syntax, { docComment: meta.docComment });
    return emitTreeSitter(lowerGrammar(syntax, table, { entry: meta.entry }), table, meta, options);
}

/** The four files the generator owns, by path inside the output directory. */
export function generatedFiles(
    cstText: string,
    meta: EditorMetadata,
    options: EmitOptions = {},
): Record<string, string> {
    const { grammarJs, opsH, packageJson } = emitCst(cstText, meta, options);
    return {
        'grammar.js': grammarJs,
        'src/scanner.c': readFileSync(scannerTemplate, 'utf8'),
        'src/ops.h': opsH,
        'package.json': packageJson,
    };
}

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

export type GenerateResult =
    | { ok: true; output: string }
    | { ok: false; kind: 'conflict'; rules: string[]; message: string }
    | { ok: false; kind: 'error'; message: string };

/** Run `tree-sitter generate` in a directory whose grammar.js and src/ are already written. */
export function treeSitterGenerate(dir: string, metadataPath: string): GenerateResult {
    const result = spawnSync(treeSitterBin, ['generate'], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, NO_COLOR: '1' },
    });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    if (result.status === 0) return { ok: true, output };
    const plain = output.replace(ANSI, '');
    const match = /Add a conflict for these rules: (.*)/.exec(plain);
    if (match) {
        const rules = [...match[1].matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/^_/, ''));
        const quoted = JSON.stringify(rules);
        return {
            ok: false,
            kind: 'conflict',
            rules,
            message:
                `Undeclared conflict between ${rules.map((r) => `\`${r}\``).join(' and ')}.\n` +
                `Nothing was declared for you. Either change the grammar, or add ${quoted} to the conflicts in ${metadataPath}.\n` +
                `tree-sitter reports one conflict per run, so more may follow once this one is declared.`,
        };
    }
    return { ok: false, kind: 'error', message: `tree-sitter generate failed:\n${plain.trim()}` };
}

/** A set of conflicting rule ids, sorted and without duplicates, as the metadata lists them. */
const conflictKey = (set: readonly string[]) => [...new Set(set)].sort().join(' ');

export type ConflictReport = {
    /** Every conflict the grammar needs, in the order tree-sitter reported them. */
    needed: string[][];
    /** Sets the metadata declares that tree-sitter did not need (given all the others). */
    unneeded: string[][];
    /** The error that stopped the search, if it was not a conflict. */
    error?: string;
};

/**
 * Find the conflicts a grammar needs by declaring each one tree-sitter reports and generating
 * again, starting from an empty list, so that stale declarations drop out. Nothing is written but
 * a scratch directory. `meta.conflicts` is only used to report the declarations that are not needed.
 */
export function discoverConflicts(
    cstText: string,
    meta: EditorMetadata,
    options: EmitOptions = {},
): ConflictReport {
    const scratch = mkdtempSync(join(tmpdir(), 'laminar-tree-sitter-conflicts-'));
    const needed: string[][] = [];
    const seen = new Set<string>();
    try {
        for (;;) {
            const files = generatedFiles(cstText, { ...meta, conflicts: needed }, options);
            for (const [path, text] of Object.entries(files)) {
                mkdirSync(dirname(join(scratch, path)), { recursive: true });
                writeFileSync(join(scratch, path), text);
            }
            const result = treeSitterGenerate(scratch, '(scratch)');
            if (result.ok) break;
            if (result.kind !== 'conflict') return { needed, unneeded: [], error: result.message };
            const key = conflictKey(result.rules);
            if (seen.has(key))
                return {
                    needed,
                    unneeded: [],
                    error: `tree-sitter reported ${key} again after it was declared`,
                };
            seen.add(key);
            needed.push([...new Set(result.rules)].sort());
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
    const unneeded = meta.conflicts.filter((set) => !seen.has(conflictKey(set))).map((s) => [...s]);
    return { needed, unneeded };
}

type Args = {
    grammar: string;
    metadata: string;
    out?: string;
    check: boolean;
    printConflicts: boolean;
    printNodes: boolean;
    zedOut?: string;
};

export function parseArgs(argv: string[]): Args | { error: string } {
    const args: Args = {
        grammar: defaultGrammar,
        metadata: defaultMetadata,
        check: false,
        printConflicts: false,
        printNodes: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const flag = argv[i];
        const value = () => {
            const next = argv[++i];
            if (next === undefined || next.startsWith('--'))
                throw new Error(`${flag} needs a value`);
            return next;
        };
        switch (flag) {
            case '--grammar':
                args.grammar = resolve(value());
                break;
            case '--metadata':
                args.metadata = resolve(value());
                break;
            case '--out':
                args.out = resolve(value());
                break;
            case '--zed-out':
                args.zedOut = resolve(value());
                break;
            case '--check':
                args.check = true;
                break;
            case '--print-nodes':
                args.printNodes = true;
                break;
            case '--print-conflicts':
                args.printConflicts = true;
                break;
            case '--':
                break;
            default:
                return { error: `unknown argument ${flag}` };
        }
    }
    return args;
}

const usage = `usage: bun run tree-sitter -- --out <dir> [--grammar <file.cst>] [--metadata <file.ts>] [--check]\n       bun run tree-sitter -- --print-conflicts [--grammar <file.cst>] [--metadata <file.ts>]\n       bun run tree-sitter -- --print-nodes [--grammar <file.cst>] [--metadata <file.ts>]`;

export async function main(argv: string[]): Promise<number> {
    const parsed = parseArgs(argv);
    if ('error' in parsed) {
        console.error(`${parsed.error}\n${usage}`);
        return 2;
    }
    if (parsed.zedOut !== undefined) {
        console.error(
            '--zed-out is not implemented yet. Queries (highlights.scm and the other .scm files) are generated in phase 8 of docs/plans/tree-sitter-generation-plan.md. Nothing was written.',
        );
        return 2;
    }
    if (parsed.printNodes) {
        const meta = await loadMetadata(parsed.metadata);
        for (const { label, from, fields } of emitCst(readFileSync(parsed.grammar, 'utf8'), meta)
            .nodes) {
            console.log(`${label}  (${from.join(', ')})`);
            for (const [name, holds] of Object.entries(fields))
                console.log(`    ${name}: ${holds.join(' | ')}`);
        }
        return 0;
    }
    if (parsed.printConflicts) {
        const meta = await loadMetadata(parsed.metadata);
        const report = discoverConflicts(readFileSync(parsed.grammar, 'utf8'), meta);
        console.log(
            `// ${report.needed.length} conflicts needed, in the order tree-sitter reported them`,
        );
        console.log('conflicts: [');
        for (const set of report.needed) console.log(`    ${JSON.stringify(set)},`);
        console.log('],');
        const declared = new Set(meta.conflicts.map(conflictKey));
        const added = report.needed.filter((set) => !declared.has(conflictKey(set)));
        console.error(
            `declared in ${parsed.metadata}: ${meta.conflicts.length}; not yet declared: ${added.length}; declared but not needed: ${report.unneeded.length}`,
        );
        for (const set of report.unneeded) console.error(`  not needed: ${JSON.stringify(set)}`);
        if (report.error) {
            console.error(report.error);
            return 1;
        }
        return added.length || report.unneeded.length ? 1 : 0;
    }
    if (parsed.out === undefined) {
        console.error(`--out is required\n${usage}`);
        return 2;
    }
    const out = parsed.out;
    const meta = await loadMetadata(parsed.metadata);
    const files = generatedFiles(readFileSync(parsed.grammar, 'utf8'), meta);

    if (parsed.check) return check(files, out, parsed.metadata);

    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(out, path)), { recursive: true });
        writeFileSync(join(out, path), text);
    }
    const generated = treeSitterGenerate(out, parsed.metadata);
    if (!generated.ok) {
        console.error(generated.message);
        return 1;
    }
    console.log(`wrote ${Object.keys(files).length} files and ran tree-sitter generate in ${out}`);
    return 0;
}

function check(files: Record<string, string>, out: string, metadataPath: string): number {
    const stale = Object.entries(files)
        .filter(
            ([path, text]) =>
                !existsSync(join(out, path)) || readFileSync(join(out, path), 'utf8') !== text,
        )
        .map(([path]) => path);
    // The fresh output is generated in a scratch directory, so that a conflict fails the check too.
    const scratch = mkdtempSync(join(tmpdir(), 'laminar-tree-sitter-check-'));
    try {
        for (const [path, text] of Object.entries(files)) {
            mkdirSync(dirname(join(scratch, path)), { recursive: true });
            writeFileSync(join(scratch, path), text);
        }
        const generated = treeSitterGenerate(scratch, metadataPath);
        if (!generated.ok) {
            console.error(generated.message);
            return 1;
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
    if (stale.length) {
        console.error(
            `stale output in ${out}: ${stale.join(', ')}\nRun bun run tree-sitter -- --out ${out}`,
        );
        return 1;
    }
    console.log(`up to date: ${out}`);
    return 0;
}

if (import.meta.main) {
    try {
        process.exitCode = await main(process.argv.slice(2));
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
