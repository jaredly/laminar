**Status: Part 1 and Part 2 Stage A landed.** Explicit-platform applications can use
implicit `main`. Standalone scripts already have that entry shape on the reference host and
keep their existing behavior. The bundled default platform is still open.
See [the plan](../plans/implicit-main.md).

Original request:

There's currently a divergence between files that have a platform declared, and ones that don't. Laminar files without a platform can have toplevel expressions, which are evaluated, and the last one is printed to stdout. Files that do have a platform are not allowed to have toplevel expressions; they declare a `main` function or similar.

I want to unify these two modes with the concept of an "implicit main" and a "default platform".

If a file's platform expects a `main` function, and the file itself doesn't include a main() definition, and it has toplevel expressions, those expressions are put inside main().
- this only works if the main function is expected to not take any args
- the last expression in the file is the return expression for the main function, and the type needs to match the main expected return type.

This will allow a script-feeling file format, which I like. The default platform will probably be demo-io or something like that.
