import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = import.meta.dir;
const root = join(source, '..', '..');
const output = join(root, 'dist', 'zed');
const extension = join(output, 'extension');
const grammar = join(output, 'tree-sitter-laminar');

function git(...args: string[]): string {
    const result = Bun.spawnSync(['git', '-C', grammar, ...args], { stderr: 'inherit' });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed`);
    return result.stdout.toString().trim();
}

const generated = Bun.spawnSync(
    [
        process.execPath,
        'run',
        'tree-sitter',
        '--',
        '--out',
        grammar,
        '--zed-out',
        join(extension, 'languages', 'laminar'),
    ],
    { cwd: root, stdout: 'inherit', stderr: 'inherit' },
);
if (generated.exitCode !== 0) process.exit(generated.exitCode ?? 1);

// Zed compiles the grammar from a Git revision. Snapshot the generated files locally.
git('init', '--quiet');
git('-c', 'core.autocrlf=false', 'add', '--all');
if (git('diff', '--cached', '--name-only')) {
    git(
        '-c',
        'user.name=Laminar grammar generator',
        '-c',
        'user.email=laminar@localhost',
        'commit',
        '--quiet',
        '--no-gpg-sign',
        '-m',
        'Generate Laminar grammar',
    );
}
const rev = git('rev-parse', 'HEAD');

mkdirSync(extension, { recursive: true });
for (const entry of ['Cargo.toml', 'src', 'languages']) {
    cpSync(join(source, entry), join(extension, entry), { recursive: true });
}
const manifest = readFileSync(join(source, 'extension.toml'), 'utf8').trimEnd();
writeFileSync(
    join(extension, 'extension.toml'),
    `${manifest}\n\n[grammars.laminar]\nrepository = "${pathToFileURL(grammar).href}"\nrev = "${rev}"\n`,
);
console.log(`Install as a Zed dev extension: ${extension}`);
