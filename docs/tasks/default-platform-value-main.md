Investigate making `laminar:default` return a value instead of printing.

Idea: the default platform accepts a `main` that returns any value, and the host displays that value
(in the web REPL log as `value : type`; in the CLI the way `--no-default-platform --target reference`
does today). The default platform would not provide a `Console` module, so there is no `print` or
`write`. Anything that needs console I/O selects `demo-io`.

Why it is attractive: the web playground's default-platform documents would need no console pane, stdout
would exist only for platforms that provide it, and Direct Wasm's existing single-value entry would
serve the default platform directly.

Why it was deferred: it is a compiler and CLI change, not a playground one. Today
`src/default-platform.ts` defines `Console` (`print`/`write`), a driver that maps `IoError` to exit
code 74, and `runtime.print`/`runtime.write` services with per-target adapters and host sources. About
16 test files and ~24 example/doc/bench files, plus the web starters, print through it.

A sketch of how to approach it (from an earlier draft of `docs/plans/repl-improvements.md`, since
reverted; see git history, commit 3d2f206 on `worktree-repl-improvements-plan`):

1. Read-only spike. Can `platform.lm` express `requires { main :: () ={}> a }` for any return type,
   and what does the boundary validator do with it? What do C, Go and native Wasm do with `main`'s
   value today (discard it, or generate a display routine)? Enumerate every consumer of default-platform
   `Console.print`/`write` and sort them into migrate / already `demo-io` / tests of the platform itself.
2. Rewrite `default-platform.ts` without `Console`, the `IoError` driver and the print services; link
   `main` directly and return its value. Update the language guide, cheatsheet and wasm docs.
3. Migrate tests (batches of at most four files, targeted `bun test` only).
4. Migrate examples, docs, goldens and web starters (Hello returns `greet("world")`).

A playground-only fallback exists (keep `Console` in the CLI, link the no-platform value mode in the
playground) but makes the playground diverge from `check`/`run`, so it is not recommended.
