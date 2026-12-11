**Status: landed** (2026-12-10; see [the plan](../done/allow-toplevel-errors.md)).

The current stance is 'no uncaught errors', but that's too strict for normal development.
Given that we allow you to run a file with type errors in it, we should also allow toplevel items with uncaught errors.
If you run in `strict` mode (which disallows type errors), we should also disallow uncaught errors.
