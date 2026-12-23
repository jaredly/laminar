import { createHash } from 'node:crypto';
import {
    existsSync,
    mkdirSync,
    readFileSync,
    statSync,
    writeFileSync,
    copyFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Language, Parser } from 'web-tree-sitter';

/**
 * Builds a tree-sitter grammar to wasm with the pinned `tree-sitter-cli` and loads it with
 * `web-tree-sitter`. Prerequisite: `bun install`. The first `tree-sitter build --wasm` has the CLI
 * download wasi-sdk and binaryen into ~/.cache/tree-sitter (no emscripten or docker needed).
 * Builds are cached under node_modules/.cache and reused while the inputs are unchanged.
 */
const root = join(import.meta.dir, '..', '..', '..');
export const treeSitterBin = join(root, 'node_modules', '.bin', 'tree-sitter');
const cacheRoot = join(root, 'node_modules', '.cache', 'laminar-tree-sitter');

export type GrammarInputs = {
    /** Cache directory name. */
    name: string;
    /** Absolute path of grammar.js. */
    grammar: string;
    /** Files copied into the build's `src/`, such as scanner.c and ops.h; `as` renames one. */
    sources: (string | { from: string; as: string })[];
};

export type BuildReport = {
    dir: string;
    wasm: string;
    cached: boolean;
    generateMs: number;
    generateOutput: string;
    parserBytes: number;
    wasmBytes: number;
};

const from = (source: GrammarInputs['sources'][number]) =>
    typeof source === 'string' ? source : source.from;

const run = (args: string[], cwd: string) => {
    const started = performance.now();
    const result = Bun.spawnSync([treeSitterBin, ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
    return {
        ok: result.exitCode === 0,
        ms: performance.now() - started,
        output: result.stdout.toString() + result.stderr.toString(),
    };
};

/** Generate and build; returns where everything is. Throws with the CLI output on failure. */
export function buildGrammar(inputs: GrammarInputs): BuildReport {
    const dir = join(cacheRoot, inputs.name);
    const src = join(dir, 'src');
    const wasm = join(dir, 'parser.wasm');
    const hash = createHash('sha256');
    hash.update(run(['--version'], root).output);
    for (const file of [inputs.grammar, ...inputs.sources.map(from)])
        hash.update(readFileSync(file));
    const key = hash.digest('hex');
    const stamp = join(dir, 'inputs.sha256');
    const report = (cached: boolean, generateMs = 0, generateOutput = ''): BuildReport => ({
        dir,
        wasm,
        cached,
        generateMs,
        generateOutput,
        parserBytes: statSync(join(src, 'parser.c')).size,
        wasmBytes: statSync(wasm).size,
    });
    if (existsSync(stamp) && existsSync(wasm) && readFileSync(stamp, 'utf8') === key)
        return report(true);
    mkdirSync(src, { recursive: true });
    copyFileSync(inputs.grammar, join(dir, 'grammar.js'));
    // The repo is `"type": "module"`; the grammar DSL file is CommonJS.
    writeFileSync(join(dir, 'package.json'), '{"type": "commonjs"}\n');
    for (const source of inputs.sources)
        copyFileSync(
            from(source),
            join(src, typeof source === 'string' ? source.split('/').at(-1)! : source.as),
        );
    const generated = run(['generate'], dir);
    if (!generated.ok) throw new Error(`tree-sitter generate failed:\n${generated.output}`);
    const built = run(['build', '--wasm', '-o', wasm], dir);
    if (!built.ok) throw new Error(`tree-sitter build --wasm failed:\n${built.output}`);
    writeFileSync(stamp, key);
    return report(false, generated.ms, generated.output);
}

let initialized: Promise<void> | undefined;

/** A parser for the built grammar. */
export async function loadParser(inputs: GrammarInputs) {
    initialized ??= Parser.init();
    await initialized;
    const report = buildGrammar(inputs);
    const language = await Language.load(report.wasm);
    const parser = new Parser();
    parser.setLanguage(language);
    return { parser, language, report };
}
