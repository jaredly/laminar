"""Measure the self-hosting programs. Takes one to two minutes; needs Bun, clang and Go.

python3 docs/spikes/self-hosting/measure.py

Prints the time per iteration of each program, whether the two that overflowed the C stack still
do, and how the time to emit C grows with program size. Fails if two versions disagree.
"""
import os
import resource
import statistics
import subprocess
import sys
import tempfile
import time

here = os.path.dirname(os.path.abspath(__file__))
root = os.path.abspath(os.path.join(here, '../../..'))
cli = ['bun', 'cli/laminar.ts']
strict = ['--type-errors', 'strict']


def unlimited_stack():
    resource.setrlimit(resource.RLIMIT_STACK, (resource.RLIM_INFINITY,) * 2)


def seconds(command, cwd=root, **options):
    start = time.perf_counter()
    result = subprocess.run(command, cwd=cwd, capture_output=True, **options)
    return time.perf_counter() - start, result


def build(name, target, out):
    path = os.path.join(out, f'{name}-{target}')
    program = os.path.join(path, 'bin/program')
    if os.path.exists(program):
        return program
    source = os.path.join(here, f'{name}.lm')
    subprocess.run(
        [*cli, 'build', source, '--target', target, '--optimize', *strict, '-o', path],
        cwd=root, check=True, capture_output=True,
    )
    return program


def per_iteration(run, low, high):
    """Milliseconds per iteration without startup, from medians of 7 runs, and the digest."""
    medians = []
    for n in (low, high):
        runs = [run(n) for _ in range(7)]
        for _, result in runs:
            if result.returncode != 0:
                sys.exit(f'failed: {result.args}\n{result.stderr.decode()}')
        medians.append(statistics.median(t for t, _ in runs))
        digest = runs[0][1].stdout.decode().strip()
    return 1000 * (medians[1] - medians[0]) / (high - low), digest


with tempfile.TemporaryDirectory() as out:
    files = subprocess.check_output(['git', 'ls-files', '-z', '*.lm'], cwd=root).decode()
    text = b''.join(open(os.path.join(root, f), 'rb').read() for f in files.split('\0') if f)
    with open(os.path.join(out, 'input.txt'), 'wb') as f:
        f.write(text * 5)
    print(f'input.txt: {len(text) * 5 / 1e6:.1f} MB\n')

    print('Milliseconds per iteration')
    for name, low, high in (('lex', 1, 11), ('hm', 5, 45)):
        source = os.path.join(here, f'{name}.ts')
        versions = {'TypeScript on Bun': lambda n: seconds(['bun', source, str(n)], out)}
        for target in ('native', 'go'):
            program = build(name, target, out)
            versions[f'Laminar, {target}'] = lambda n, program=program: seconds(
                [program], out, input=f'{n}\n'.encode(), preexec_fn=unlimited_stack
            )
        digests = set()
        for label, run in versions.items():
            time_each, digest = per_iteration(run, low, high)
            digests.add(digest)
            print(f'  {name:4} {label:18} {time_each:7.1f}')
        if len(digests) != 1:
            sys.exit(f'{name}: versions disagree: {digests}')

    print('\nC build at the default stack limit')
    program = build('map', 'native', out)
    print(f"  map  prints {seconds([program])[1].stdout.decode().strip()} (expected 2)")
    for name in ('lex', 'list'):
        program = build(name, 'native', out)
        status = seconds([program], out, input=b'1\n')[1].returncode
        print(f"  {name:4} {'ok' if status == 0 else f'fails with status {status}'}")

    print('\nSeconds to emit C, uncached')
    with tempfile.TemporaryDirectory(dir=root, prefix='.self-hosting-') as programs:
        scale = os.path.join(here, 'scale.py')
        subprocess.run([sys.executable, scale, programs, '1', '4', '16'], check=True)
        for n in (1, 4, 16):
            directory = os.path.join(programs, f'mod{n}')
            lines = sum(
                len(open(os.path.join(directory, f)).readlines()) for f in os.listdir(directory)
            )
            main = os.path.join(directory, 'main.lm')
            emit = [*cli, 'emit', main, '--target', 'native', '--no-cache', *strict]
            elapsed, result = seconds([*emit, '-o', os.path.join(out, f'emit{n}')])
            if result.returncode != 0:
                sys.exit(result.stderr.decode())
            print(f'  {lines:5} lines {elapsed:6.1f}')
