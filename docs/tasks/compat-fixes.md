Some fixes to issues discovered by the compatabitiy exploration:
- wasm needs to support 'once' and 'linear' function kinds
- spawn & channels for C and Wasm
- hot reload & live repl for TS, C, Go, Wasm
- thikning about the reasoning for "stop at first failing toplevel expression" in compiled modes was "we don't have a way to recover after a trap failure", but isn't the whole point of checked exceptions that we don't ever trap?
- Option(T) as hosted signature needs a look into. Why can't it use the same setup that normal enums are using?


