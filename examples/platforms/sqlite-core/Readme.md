# `sqlite-core`

`local:sqlite-core` owns the `Sql`, `Db`, `Stmt`, `Value`, and `Query` modules and their
ts-node ABI 2 operations. `host/ts/host.ts` exports the database operations and lifecycle helpers
used by [`sqlite`](../sqlite/Readme.md) and [`sqlite-repl`](../sqlite-repl/Readme.md) through
`reuseOperations`.

The standalone entry runs once with a host-owned database. Its contract gives the application's
`main` a mutable database borrow and allows `!Sql.Read`, `!Sql.Write`, `!Sql.Open`, and checked
`Db.Error`. The driver accepts a database path and defaults to `:memory:`. Run the headless smoke
app with Node 24 or newer:

```sh
bun run laminar run examples/platforms/sqlite-core/apps/smoke.lm --target ts --type-errors strict
```

A composite chooses its own contract and driver. It imports helpers such as `openDatabase`,
`lend`, `unlend`, `entryEnd`, and `destroy` from the generated `operations/<alias>.js` module.
The driver calls `entryEnd` after an entry that ran, passes the failure flag when the entry
fails, and calls `destroy` during shutdown.
