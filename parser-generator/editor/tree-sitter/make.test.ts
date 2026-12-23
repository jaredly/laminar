// The command, run as a process: `bun run tree-sitter -- --out <dir>` and its --check and refusal
// paths. Each run builds with the real tree-sitter CLI into a temporary directory.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { layouts } from './lower-fixtures.ts';

const here = import.meta.dir;
const repo = join(here, '..', '..', '..');
const makePath = join(here, 'make.ts');
const jsonCst = join(repo, 'parser-generator', 'json.cst');

// Made when the module loads, because the metadata files below are written at load time too.
const scratch = mkdtempSync(join(tmpdir(), 'laminar-tree-sitter-make-'));
afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
});

const run = (args: string[]) => {
    const result = spawnSync(process.execPath, [makePath, ...args], {
        cwd: repo,
        encoding: 'utf8',
        env: { ...process.env, NO_COLOR: '1' },
    });
    return { status: result.status, out: result.stdout, err: result.stderr };
};

const writeMeta = (name: string, body: string) => {
    const path = join(scratch, `${name}.ts`);
    writeFileSync(path, `export default ${body};\n`);
    return path;
};

const jsonMeta = writeMeta(
    'json',
    `{ name: 'json', entry: 'JSONValue', docComment: null, conflicts: [] }`,
);

// Two rules that both read `a: b` as the items of a space list, one of them also with a `+`
// alternative. Tree-sitter reports the pair as a conflict that nothing declares.
const conflictCst = join(scratch, 'conflict.cst');
writeFileSync(
    conflictCst,
    `${layouts}\nTop {\n    [" " ...xs:Pair] -> 0\n    [" " ...ys:Item] -> 0\n}\n` +
        `Pair {\n    [":" a:id b:id] -> 0\n}\nItem {\n    [":" a:id b:id] -> 0\n    [":" a:id "+" b:id] -> 0\n}\n`,
);
const conflictMetaUndeclared = writeMeta(
    'conflict-undeclared',
    `{ name: 'conflict', entry: 'Top', docComment: null, conflicts: [] }`,
);

const listFiles = (dir: string): string[] => {
    const out: string[] = [];
    const walk = (d: string, prefix: string) => {
        for (const entry of readdirSync(d, { withFileTypes: true })) {
            const path = join(d, entry.name);
            if (entry.isDirectory()) walk(path, `${prefix}${entry.name}/`);
            else out.push(`${prefix}${entry.name}`);
        }
    };
    walk(dir, '');
    return out.sort();
};

describe('bun run tree-sitter', () => {
    test('--zed-out is refused with a message, and nothing is written', () => {
        const out = join(scratch, 'refused');
        const zed = join(scratch, 'zed');
        const result = run([
            '--metadata',
            jsonMeta,
            '--grammar',
            jsonCst,
            '--out',
            out,
            '--zed-out',
            zed,
        ]);
        expect(result.status).toBe(2);
        expect(result.err).toContain('--zed-out is not implemented');
        expect(result.err).toContain('phase 8');
        expect(existsSync(out)).toBe(false);
        expect(existsSync(zed)).toBe(false);
    });

    test('an undeclared conflict fails with the rules named and the declaration to make', () => {
        const out = join(scratch, 'conflict-undeclared');
        const result = run([
            '--metadata',
            conflictMetaUndeclared,
            '--grammar',
            conflictCst,
            '--out',
            out,
        ]);
        expect(result.status).toBe(1);
        expect(result.err).toContain('Undeclared conflict between');
        expect(result.err).toContain('Nothing was declared for you');
        const declared = /add (\[.*?\]) to the conflicts/.exec(result.err)?.[1];
        expect(declared).toBeDefined();
        const names: string[] = JSON.parse(declared!);
        expect(names.length).toBeGreaterThan(0);
        expect(names.every((name) => /^(Item|Pair)__/.test(name))).toBe(true);
    });

    test('the same grammar builds once the conflict is declared in the metadata', () => {
        const first = run([
            '--metadata',
            conflictMetaUndeclared,
            '--grammar',
            conflictCst,
            '--out',
            join(scratch, 'conflict-probe'),
        ]);
        const names = /add (\[.*?\]) to the conflicts/.exec(first.err)![1];
        const declared = writeMeta(
            'conflict-declared',
            `{ name: 'conflict', entry: 'Top', docComment: null, conflicts: [${names}] }`,
        );
        const out = join(scratch, 'conflict-declared-out');
        const result = run(['--metadata', declared, '--grammar', conflictCst, '--out', out]);
        expect(result.err).toBe('');
        expect(result.status).toBe(0);
        expect(existsSync(join(out, 'src', 'parser.c'))).toBe(true);
    }, 60000);

    test('the output is deterministic across runs', () => {
        const a = join(scratch, 'det-a');
        const b = join(scratch, 'det-b');
        expect(run(['--metadata', jsonMeta, '--grammar', jsonCst, '--out', a]).status).toBe(0);
        expect(run(['--metadata', jsonMeta, '--grammar', jsonCst, '--out', b]).status).toBe(0);
        for (const file of ['grammar.js', 'package.json', 'src/ops.h', 'src/scanner.c']) {
            expect(readFileSync(join(b, file), 'utf8')).toBe(readFileSync(join(a, file), 'utf8'));
        }
    }, 60000);

    test('--check passes on fresh output and names the stale file, writing nothing', () => {
        const out = join(scratch, 'check');
        expect(run(['--metadata', jsonMeta, '--grammar', jsonCst, '--out', out]).status).toBe(0);

        const fresh = run(['--metadata', jsonMeta, '--grammar', jsonCst, '--out', out, '--check']);
        expect(fresh.status).toBe(0);
        expect(fresh.out).toContain('up to date');

        const before = listFiles(out);
        const grammarPath = join(out, 'grammar.js');
        const edited = readFileSync(grammarPath, 'utf8') + '\n// hand edit\n';
        writeFileSync(grammarPath, edited);

        const stale = run(['--metadata', jsonMeta, '--grammar', jsonCst, '--out', out, '--check']);
        expect(stale.status).toBe(1);
        expect(stale.err).toContain('stale output');
        expect(stale.err).toContain('grammar.js');
        expect(stale.err).not.toContain('src/ops.h');
        // Nothing was written: the hand edit survives and no file appeared.
        expect(readFileSync(grammarPath, 'utf8')).toBe(edited);
        expect(listFiles(out)).toEqual(before);
    }, 60000);

    test('--check names a missing file', () => {
        const out = join(scratch, 'check-missing');
        expect(run(['--metadata', jsonMeta, '--grammar', jsonCst, '--out', out]).status).toBe(0);
        rmSync(join(out, 'src', 'ops.h'));
        const result = run(['--metadata', jsonMeta, '--grammar', jsonCst, '--out', out, '--check']);
        expect(result.status).toBe(1);
        expect(result.err).toContain('src/ops.h');
        expect(existsSync(join(out, 'src', 'ops.h'))).toBe(false);
    }, 60000);

    test('--check also fails on an undeclared conflict, and writes nothing', () => {
        const out = join(scratch, 'check-conflict');
        const result = run([
            '--metadata',
            conflictMetaUndeclared,
            '--grammar',
            conflictCst,
            '--out',
            out,
            '--check',
        ]);
        expect(result.status).toBe(1);
        expect(result.err).toContain('Undeclared conflict between');
        expect(existsSync(out)).toBe(false);
    }, 60000);

    test('--print-conflicts prints the whole list, and says what the metadata has wrong', () => {
        const probe = run([
            '--print-conflicts',
            '--metadata',
            conflictMetaUndeclared,
            '--grammar',
            conflictCst,
        ]);
        expect(probe.status).toBe(1);
        expect(probe.err).toContain('not yet declared: 1');
        const list = /conflicts: (\[[\s\S]*\]),/.exec(probe.out)![1].replace(/,(\s*\])/g, '$1');
        const names: string[][] = JSON.parse(list);
        expect(names).toHaveLength(1);
        const meta = (name: string, conflicts: string[][]) =>
            writeMeta(
                name,
                `{ name: 'conflict', entry: 'Top', docComment: null, conflicts: ${JSON.stringify(conflicts)} }`,
            );
        const exact = run([
            '--print-conflicts',
            '--metadata',
            meta('conflict-exact', names),
            '--grammar',
            conflictCst,
        ]);
        expect(exact.status).toBe(0);
        const extra = [names[0][0]];
        const stale = run([
            '--print-conflicts',
            '--metadata',
            meta('conflict-stale', [...names, extra]),
            '--grammar',
            conflictCst,
        ]);
        expect(stale.status).toBe(1);
        expect(stale.err).toContain(`not needed: ${JSON.stringify(extra)}`);
    }, 60000);

    test('--out is required', () => {
        const result = run(['--metadata', jsonMeta]);
        expect(result.status).toBe(2);
        expect(result.err).toContain('--out is required');
    });
});
