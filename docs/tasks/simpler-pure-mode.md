
Currently we have 'pure mode' and 'dual mode'.
In reality, 'pure mode' is a toy language, for the purpose of learning and understanding the semantic model, while 'dual mode' is the actual usable language.

Currently, from implementation logs so far, I get the sense that the 'pure vs dual' distinction shows up throughout the compiler as a flag, and I'd love to simplify things if possible.

My basic idea is, what if we could just have pure mode be a simplistic syntax that (a) lowers to the linear IR as a way for humans to better understand the semantics of lenses, and (b) transpiles to dual mode (essentially every var gets a 'mut') for all other uses. That way the type system and the backends wouldn't have to think about 'pure mode' at all.

I'd also want to get rid of the `//lamniar:dual` or `//laminar:pure` file-level annotation.
Pure mode would be a single-file affair, triggered via a cli arg (maybe --target pure).
I'd probably also want to be able to use pure mode in the web UI, but it would be triggered via a checkbox or button group, not something in-source.


Plan: [docs/plans/simpler-pure-mode-plan.md](../plans/simpler-pure-mode-plan.md)
