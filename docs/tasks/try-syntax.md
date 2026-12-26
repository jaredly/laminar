I think I want to add a 'short try' syntax, that reveals the underlying `Result` type that we use.
So: `try exp()` is roughly `Result<ReturnType<exp>, FailureTypes<exp>>`
conceptually it's shorthand for
```
try { Ok(exp()) } catch { e -> Err(e) }
```
but in fact we'd just be unpealing the automatic exception propagation we do.
Basically, laminar's exception handling would be the dual of rust's. For rust, the plain syntax gives you a `Result`, and the special syntax (?) does 'error fallthrough'. In laminar, the default is fallthrough, and the special syntax `try` gives you the `Result`.

Does that make sense? Is my intuition that we could implement it without extra wrapping of errors correct? (because we already wrap)

Plan: [`docs/plans/try-syntax-plan.md`](../plans/try-syntax-plan.md).
