#!/usr/bin/env bun
// Generate a tree-sitter grammar from a .cst grammar and its editor metadata.
//
//   bun run tree-sitter -- [--out <dir>] [--zed-out <dir>] [--grammar <file.cst>]
//                          [--metadata <file.ts>] [--check]
//
//   --out        writes grammar.js, src/scanner.c, src/ops.h and queries/*.scm into <dir>, then runs
//                `tree-sitter generate` there, which writes src/parser.c and its companions.
//                package.json is written only when <dir> has none, or has one that the generator
//                wrote (it carries the generatedBy key). Any other package.json belongs to the user
//                and is left alone, but the command fails before writing anything if its "type" is
//                "module", because grammar.js must load as CommonJS.
//   --zed-out    writes the same query files directly into <dir>, which is the directory of the
//                language in a Zed extension. The other files there are written by hand.
//
// At least one of the two is needed. The defaults are the Laminar grammar and its metadata
// (src/frontend/laminar-editor.ts).
//
//   --check      writes nothing. It compares the files above with <dir>, and for --out it runs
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
    generatedMarker,
    type EditorMetadata,
    type EmitOptions,
    type EmittedGrammar,
} from './emit.ts';
import { lowerGrammar } from './lower.ts';
import { generateQueries } from './queries.ts';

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
        // The lowering reads none of these. Keywords and captures come with the metadata.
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
    if (
        m.refused !== undefined &&
        !(Array.isArray(m.refused) && m.refused.every((key) => typeof key === 'string'))
    )
        bad('refused must be an array of Rule#label');
    if (m.kinds !== undefined && (typeof m.kinds !== 'object' || m.kinds === null))
        bad('kinds must be an object from a name to an array of rules');
    if (m.highlight !== undefined) {
        const highlight = m.highlight as Record<string, unknown> | null;
        if (!Array.isArray(highlight?.keywords) || !Array.isArray(highlight?.captures))
            bad('highlight must be { keywords, captures }, both arrays');
    }
    return m as EditorMetadata;
}

export async function loadMetadata(path: string): Promise<EditorMetadata> {
    const mod = await import(pathToFileURL(resolve(path)).href);
    return checkMetadata(mod.default, path);
}

const emitSyntax = (
    syntax: SyntaxDescription,
    meta: EditorMetadata,
    options?: EmitOptions,
): EmittedGrammar => {
    const table = buildTokenTable(defaultConfig, syntax, { docComment: meta.docComment });
    return emitTreeSitter(lowerGrammar(syntax, table, meta), table, meta, options);
};

/** Lower a grammar and emit it, with the nodes that its labels give. */
export const emitCst = (
    cstText: string,
    meta: EditorMetadata,
    options: EmitOptions = {},
): EmittedGrammar => emitSyntax(syntaxFromCst(cstText), meta, options);

/** The four files that a parser is built from, by path inside the output directory. */
export const generatedFiles = (
    cstText: string,
    meta: EditorMetadata,
    options: EmitOptions = {},
): Record<string, string> => parserFiles(emitCst(cstText, meta, options));

/** The query files of a grammar, by name. */
export const generatedQueries = (cstText: string, meta: EditorMetadata): Record<string, string> =>
    generateAll(cstText, meta).queries;

function generateAll(cstText: string, meta: EditorMetadata) {
    const syntax = syntaxFromCst(cstText);
    const emitted = emitSyntax(syntax, meta);
    const table = buildTokenTable(defaultConfig, syntax, { docComment: meta.docComment });
    const queries = generateQueries({
        rules: syntax.rules,
        labels: syntax.labels ?? {},
        emitted,
        keywords: meta.highlight?.keywords ?? [],
        captures: meta.highlight?.captures ?? [],
        table,
        queries: meta.queries ?? {},
    });
    return { parser: parserFiles(emitted), queries };
}

function parserFiles({ grammarJs, opsH, packageJson }: EmittedGrammar): Record<string, string> {
    return {
        'grammar.js': grammarJs,
        'src/scanner.c': readFileSync(scannerTemplate, 'utf8'),
        'src/ops.h': opsH,
        'package.json': packageJson,
    };
}

/** What an output directory holds at package.json. */
export type PackageJsonState =
    | { kind: 'absent' }
    /** Written by the generator: it may be overwritten. */
    | { kind: 'generated' }
    /** Written by someone else: it is left alone. */
    | { kind: 'other' };

/**
 * Read the package.json of an output directory, and refuse one that stops grammar.js from loading.
 * Throws before anything is written, so a failure leaves the directory as it was.
 */
export function readPackageJson(dir: string): PackageJsonState {
    const path = join(dir, 'package.json');
    if (!existsSync(path)) return { kind: 'absent' };
    const text = readFileSync(path, 'utf8');
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new Error(
            `${path} is not valid JSON, so the generator cannot tell whether grammar.js will load.\n` +
                `Fix it, or move it aside so that the generator writes its own.`,
        );
    }
    const fields =
        value && typeof value === 'object' && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : {};
    if (fields.type === 'module')
        throw new Error(
            `${path} has "type": "module", but tree-sitter reads grammar.js as CommonJS, so it will not load.\n` +
                `The generator leaves a package.json that it did not write. Remove the "type" field from it, ` +
                `or set it to "commonjs".`,
        );
    return generatedMarker in fields ? { kind: 'generated' } : { kind: 'other' };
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

const usage = `usage: bun run tree-sitter -- [--out <dir>] [--zed-out <dir>] [--grammar <file.cst>] [--metadata <file.ts>] [--check]\n       bun run tree-sitter -- --print-conflicts [--grammar <file.cst>] [--metadata <file.ts>]\n       bun run tree-sitter -- --print-nodes [--grammar <file.cst>] [--metadata <file.ts>]`;

export async function main(argv: string[]): Promise<number> {
    const parsed = parseArgs(argv);
    if ('error' in parsed) {
        console.error(`${parsed.error}\n${usage}`);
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
    const { out, zedOut } = parsed;
    if (out === undefined && zedOut === undefined) {
        console.error(`--out or --zed-out is required\n${usage}`);
        return 2;
    }
    const meta = await loadMetadata(parsed.metadata);
    const { parser, queries } = generateAll(readFileSync(parsed.grammar, 'utf8'), meta);
    const targets: Target[] = [];
    if (out !== undefined) {
        const inQueries = Object.fromEntries(
            Object.entries(queries).map(([name, text]) => [`queries/${name}`, text]),
        );
        const everything = { ...parser, ...inQueries };
        // A package.json the generator did not write stays as it is, so it is not listed.
        const { 'package.json': _generatedPackage, ...withoutPackage } = everything;
        const owned = readPackageJson(out).kind === 'other' ? withoutPackage : everything;
        targets.push({
            dir: out,
            flag: '--out',
            files: owned,
            scratch: everything,
            generate: true,
        });
    }
    if (zedOut !== undefined)
        targets.push({ dir: zedOut, flag: '--zed-out', files: queries, generate: false });

    if (parsed.check) return check(targets, parsed.metadata);

    for (const { dir, files, generate } of targets) {
        writeFiles(dir, files);
        const count = Object.keys(files).length;
        const wrote = `wrote ${count} file${count === 1 ? '' : 's'}`;
        if (!generate) {
            console.log(`${wrote} in ${dir}`);
            continue;
        }
        const generated = treeSitterGenerate(dir, parsed.metadata);
        if (!generated.ok) {
            console.error(generated.message);
            return 1;
        }
        console.log(`${wrote} and ran tree-sitter generate in ${dir}`);
    }
    return 0;
}

/**
 * A directory that the command writes, and the files that it owns there. `scratch`, when given, is
 * the full set that a conflict check builds from, which can include a package.json that `files`
 * leaves out.
 */
type Target = {
    dir: string;
    flag: string;
    files: Record<string, string>;
    generate: boolean;
    scratch?: Record<string, string>;
};

function writeFiles(dir: string, files: Record<string, string>): void {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
    }
}

function check(targets: readonly Target[], metadataPath: string): number {
    let failed = false;
    for (const { dir, flag, files, generate, scratch: full } of targets) {
        if (generate) {
            // The fresh output is generated in a scratch directory, so that a conflict fails the
            // check too.
            const scratch = mkdtempSync(join(tmpdir(), 'laminar-tree-sitter-check-'));
            try {
                writeFiles(scratch, full ?? files);
                const generated = treeSitterGenerate(scratch, metadataPath);
                if (!generated.ok) {
                    console.error(generated.message);
                    return 1;
                }
            } finally {
                rmSync(scratch, { recursive: true, force: true });
            }
        }
        const stale = Object.entries(files)
            .filter(
                ([path, text]) =>
                    !existsSync(join(dir, path)) || readFileSync(join(dir, path), 'utf8') !== text,
            )
            .map(([path]) => path);
        if (!stale.length) {
            console.log(`up to date: ${dir}`);
            continue;
        }
        failed = true;
        console.error(
            `stale output in ${dir}: ${stale.join(', ')}\nRun bun run tree-sitter -- ${flag} ${dir}`,
        );
    }
    return failed ? 1 : 0;
}

if (import.meta.main) {
    try {
        process.exitCode = await main(process.argv.slice(2));
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
