# Self-hosting programs

Small compiler-shaped programs behind the measurements in [self-hosting.md](../self-hosting.md). Use them
to see whether a compiler change closes the gap with TypeScript or removes one of the blockers.

Run everything from the repository root. It takes one to two minutes and needs Bun, clang and Go:

```sh
python3 docs/spikes/self-hosting/measure.py
```

| File | What it does |
| --- | --- |
| `lex.lm`, `lex.ts` | Byte lexer with identifier interning, over `input.txt` in the working directory |
| `hm.lm`, `hm.ts` | Builds an AST and infers its types by unification |
| `map.lm` | A generic hash map using a `where` clause; prints `2` |
| `list.lm` | Builds and sums a 200,000-element list |
| `scale.py` | Writes programs of N modules, each a copy of `hm.lm`, to measure how compile time grows |
| `measure.py` | Builds and runs all of the above, and checks that the versions agree |

`lex` and `hm` repeat their work a given number of times. The `.lm` versions read the count from stdin and the
`.ts` versions take it as an argument. To run one by hand:

```sh
bun run laminar build docs/spikes/self-hosting/hm.lm --target native --optimize --type-errors strict -o /tmp/hm
echo 45 | /tmp/hm/bin/program
bun docs/spikes/self-hosting/hm.ts 45
```

`measure.py` makes `input.txt` from every tracked `.lm` file, five times over (2.2 MB), so its size and digest
change with the repository. Compare times within one run, not with the figures in the document.

`lex.lm` and `list.lm` both crashed in C at the default 8 MB stack limit when they were written. Neither does now,
when built with `--optimize`, as the script builds them: `list.lm` needs the optimizer to hand over the parameters it
keeps, and without `--optimize` it still crashes. The script reports whether each runs.
