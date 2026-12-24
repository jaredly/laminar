# Self-hosting probes

Small compiler-shaped programs behind the measurements in
[docs/spikes/self-hosting.md](../../docs/spikes/self-hosting.md).

| File | What it does |
| --- | --- |
| `lex.lm`, `lex.ts` | Byte lexer with identifier interning, over `input.txt` in the working directory |
| `hm.lm`, `hm.ts` | Builds an AST and infers types by unification |
| `map.lm` | A generic hash map using a `where` clause; prints `2` |
| `list.lm` | Builds and sums a 200,000-element list; overflowed the C stack when written |
| `scale.py` | Writes N-module programs, to measure how compile time scales |

The `.lm` programs read an iteration count from stdin (`list` and `map` take none). The `.ts`
versions take it as an argument. Both print the same digest.

```sh
bun run laminar build spikes/self-hosting/hm.lm --target native --optimize --type-errors strict -o /tmp/hm
echo 45 | /tmp/hm/bin/program
bun spikes/self-hosting/hm.ts 45
```

`input.txt` is not checked in. It was every `.lm` file in the repository concatenated, five times
over (2.1 MB). On that input the C build of `lex.lm` needs `ulimit -s unlimited`.
