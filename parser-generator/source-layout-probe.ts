import { readFileSync } from 'node:fs';
import { compact, grammarConfig, readFile, readSourceLayout, type Node } from './lexer.ts';
import { LayoutInterpreter, sourceContents } from './source-layout.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';

// Run from the repository root: bun parser-generator/source-layout-probe.ts
// These deliberately fixed contexts are migration probes, not a frontend replacement.
const paths = Bun.spawnSync(['git', 'ls-files', '-z', '--', '*.lm', '*.ir', '*.cst'])
    .stdout.toString()
    .split('\0')
    .filter(Boolean);
const stats: Record<string, number> = {};
const count = (name: string) => (stats[name] = (stats[name] ?? 0) + 1);
const different: Record<string, string[]> = {};
for (const path of paths) {
    const text = readFileSync(path, 'utf8');
    const config = path.endsWith('.cst') ? grammarConfig : undefined;
    const kind = path.endsWith('.cst') ? 'cst' : path.endsWith('.ir') ? 'ir' : 'lm';
    count(`${kind}:files`);
    let legacy: Node;
    try {
        legacy = readFile(text, config).node;
    } catch {
        count(`${kind}:legacy-rejected`);
        continue;
    }
    const source = readSourceLayout(text, config); // Any new lexical rejection fails the probe.
    count(`${kind}:neutral-accepted`);
    for (const sequence of sourceContents(source.root)) {
        const rebuilt =
            sequence.type === 'list'
                ? sequence.raw
                : sequence.type === 'empty'
                  ? sequence.gap.text
                  : sequence.leading.text +
                    text.slice(sequence.head.loc, sequence.head.end) +
                    sequence.tail
                        .map(({ gap, atom }) => gap.text + text.slice(atom.loc, atom.end))
                        .join('') +
                    sequence.trailing.text;
        if (rebuilt !== text.slice(sequence.loc, sequence.end))
            throw new Error(`coverage: ${path}:${sequence.loc}`);
    }
    const modes = kind === 'cst' ? (['statement'] as const) : (['statement', 'record'] as const);
    const accepted = kind === 'lm' && grammar.parse('File', legacy).type === 'success';
    if (accepted) count('lm:legacy-parser-accepted');
    for (const mode of modes) {
        const interpreter = new LayoutInterpreter(source, (node) =>
            kind === 'cst' ? 'statement' : node.kind === '{' ? mode : 'value',
        );
        const projected = interpreter.project()!;
        // readFile always supplies a root newline list, including singleton files.
        const root =
            projected.type === 'list' && projected.kind === '\n'
                ? projected
                : {
                      type: 'list' as const,
                      kind: '\n' as const,
                      children: [projected],
                      loc: 0,
                      end: text.length,
                  };
        if (JSON.stringify(compact(root)) === JSON.stringify(compact(legacy)))
            count(`${kind}:${mode}:same-tree`);
        else (different[`${kind}:${mode}`] ??= []).push(path);
        if (accepted && grammar.parse('File', root).type === 'success')
            count(`lm:${mode}:retained-parser-acceptance`);
    }
}
console.log(JSON.stringify({ stats, different }, null, 2));
