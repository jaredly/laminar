// Format handwritten native sources without touching generated examples or vendored SQLite.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const [mode, ...rest] = process.argv.slice(2);
if ((mode !== undefined && mode !== '--check') || rest.length)
    throw new Error('Usage: bun scripts/format-native.ts [--check]');
const check = mode === '--check';
const cwd = join(import.meta.dir, '..');
const git = Bun.spawnSync(
    [
        'git',
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z',
        '--',
        '*.c',
        '*.h',
        '*.go',
        ':!examples/emitted/*.lm.c',
        ':!examples/emitted/*.lm.go/**',
        ':!**/vendor/**',
    ],
    { cwd, stderr: 'inherit' },
);
if (git.exitCode !== 0) process.exit(git.exitCode);
const paths = [...new Set(git.stdout.toString().split('\0'))]
    .filter((path) => path && existsSync(join(cwd, path)))
    .map((path) => `./${path}`);
const go = paths.filter((path) => path.endsWith('.go'));
const c = paths.filter((path) => !path.endsWith('.go'));
const clangFormat =
    Bun.which('clang-format') ??
    (process.platform === 'darwin' && Bun.which('xcrun') ? 'xcrun' : null);
if (!clangFormat || !Bun.which('gofmt')) {
    throw new Error('Native formatting requires clang-format (or Xcode on macOS) and gofmt.');
}

function format(command: string[]) {
    const result = Bun.spawnSync(command, { cwd, stderr: 'inherit' });
    return { ok: result.exitCode === 0, stdout: result.stdout.toString() };
}

const cResult = c.length
    ? format([
          clangFormat,
          ...(clangFormat === 'xcrun' ? ['clang-format'] : []),
          ...(check ? ['--dry-run', '--Werror'] : ['-i']),
          ...c,
      ])
    : { ok: true };
const goResult = go.length
    ? format(['gofmt', check ? '-l' : '-w', ...go])
    : { ok: true, stdout: '' };
if (goResult.stdout) console.log(goResult.stdout.trimEnd());
if (!cResult.ok || !goResult.ok || (check && goResult.stdout)) process.exitCode = 1;
