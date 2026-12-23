// Phase 0 spike driver: lower the slice, declare every conflict tree-sitter reports (the plan's
// "generated list of conflicts"), generate the parser and print the measurements.
//
//   bun spikes/tree-sitter/slice.ts [--no-infix] [--consuming] [--max-conflicts N]
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..', '..');
const consuming = process.argv.includes('--consuming');
const everything = process.argv.includes('--all');
const dir = join(
    root,
    'node_modules',
    '.cache',
    'laminar-tree-sitter',
    everything ? 'slice-all' : consuming ? 'slice-consuming' : 'slice',
);
const bin = join(root, 'node_modules', '.bin', 'tree-sitter');
const flags = process.argv.slice(2);
const at = flags.indexOf('--max-conflicts');
const max = at < 0 ? 3000 : Number(flags[at + 1]);

mkdirSync(join(dir, 'src'), { recursive: true });
writeFileSync(join(dir, 'package.json'), '{"type": "commonjs"}\n');
const lowered = Bun.spawnSync(
    [
        'bun',
        join(import.meta.dir, 'lower-slice.ts'),
        dir,
        ...flags.filter((f) => f === '--no-infix' || f === '--consuming' || f === '--all'),
    ],
    { stdout: 'pipe', stderr: 'inherit' },
);
console.log('lowered:', lowered.stdout.toString().trim());
copyFileSync(
    join(root, 'parser-generator/editor/tree-sitter/scanner.c'),
    join(dir, 'src', 'scanner.c'),
);
const template = readFileSync(join(dir, 'grammar.js.template'), 'utf8');

const conflicts: string[][] = [];
const known = new Set<string>();
const generate = () => {
    writeFileSync(
        join(dir, 'grammar.js'),
        template.replace(
            'CONFLICTS',
            conflicts.map((c) => `        [${c.map((r) => `$.${r}`).join(', ')}],`).join('\n'),
        ),
    );
    const started = performance.now();
    const result = Bun.spawnSync([bin, 'generate'], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
    return {
        ok: result.exitCode === 0,
        ms: performance.now() - started,
        out: result.stdout.toString() + result.stderr.toString(),
    };
};

let last = generate();
const first = last.out;
while (!last.ok && conflicts.length < max) {
    const match = /Add a conflict for these rules: (.*)/.exec(last.out);
    if (!match) break;
    const names = [...match[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort();
    const key = names.join(',');
    if (known.has(key)) break;
    known.add(key);
    conflicts.push(names);
    last = generate();
}
if (!last.ok) {
    console.log('FAILED after', conflicts.length, 'conflicts');
    console.log(last.out.slice(0, 3000));
    process.exit(1);
}
const parser = readFileSync(join(dir, 'src', 'parser.c'), 'utf8');
const define = (name: string) => Number(new RegExp(`#define ${name} (\\d+)`).exec(parser)?.[1]);
// A clean run of the final grammar, timed on its own.
const timed = Array.from({ length: 3 }, () => generate().ms).sort((a, b) => a - b)[1];
console.log(
    JSON.stringify(
        {
            conflictSets: conflicts.length,
            conflictRuleMentions: conflicts.reduce((n, c) => n + c.length, 0),
            largestConflict: Math.max(0, ...conflicts.map((c) => c.length)),
            generateMsMedian: Math.round(timed),
            parserCBytes: statSync(join(dir, 'src', 'parser.c')).size,
            states: define('STATE_COUNT'),
            largeStates: define('LARGE_STATE_COUNT'),
            symbols: define('SYMBOL_COUNT'),
            externalTokens: define('EXTERNAL_TOKEN_COUNT'),
            grammarJsBytes: statSync(join(dir, 'grammar.js')).size,
        },
        null,
        1,
    ),
);
writeFileSync(join(dir, 'conflicts.json'), JSON.stringify(conflicts, null, 1));
void existsSync;
void first;
