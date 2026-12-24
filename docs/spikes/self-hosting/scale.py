"""Write N-module programs, each module a copy of hm.lm, to measure how compile time scales.

python3 docs/spikes/self-hosting/scale.py <new directory inside the repository> 1 2 4 8
bun run laminar emit <directory>/mod4/main.lm --target native --no-cache -o <output>
"""
import os
import sys

here = os.path.dirname(os.path.abspath(__file__))
platform = os.path.join(here, '../../../examples/platforms/demo-io')
body = open(os.path.join(here, 'hm.lm')).read().split('\n', 2)[2]
body = body[: body.index('fn digits')]
for n in map(int, sys.argv[2:]):
    directory = os.path.join(sys.argv[1], f'mod{n}')
    os.makedirs(directory)
    for i in range(n):
        with open(f'{directory}/M{i}.lm', 'w') as f:
            f.write(f'type M{i} := []\nimpl M{i} {{\n{body}\n}}\n')
    calls = ' + '.join(f'M{i}.repeat(1, 0)' for i in range(n))
    imports = ''.join(f'import M{i}\n' for i in range(n))
    with open(f'{directory}/main.lm', 'w') as f:
        f.write(f'app {{ pf: platform "{os.path.relpath(platform, directory)}" }}\n')
        f.write(f'import pf.Console\n{imports}\n')
        f.write(f'fn main() {{ Console.print("${{try {{ {calls} }} catch {{ _ -> -1 }}}}") }}\n')
