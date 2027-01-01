# Vendored SQLite

`sqlite3.c` and `sqlite3.h` are the SQLite 3.53.3 amalgamation (source id
`2026-06-26 20:14:12 d4c0e51e4aeb96955b99185ab9cde75c339e2c29c3f3f12428d364a10d782c62`), compiled
into the C adapter so that no test or build depends on a system `libsqlite3`. SQLite is in the
public domain.

## Provenance, honestly

The network available when this was vendored could not reach sqlite.org, so the files were not
fetched from the SQLite project's download page and were **not** compared with its published
checksums. They come from the `deps/sqlite3/` directory of the `better-sqlite3@13.0.1` npm
package (registry tarball shasum `7e537f7ec14f0bb419b6cd666b666d6bc00bbc1e`), which bundles an
amalgamation built from SQLite's source with `make sqlite3.c` and applies one small patch
(`1208.patch`, constant folding of two date-conversion constants). Two independent copies of that
package (a local package cache and a fresh registry download) have identical bytes:

| File (original) | sha256                                                             |
| --------------- | ------------------------------------------------------------------ |
| `sqlite3.c`     | `05740b9b59faec55fa8fff99c4a5e4b166c96ff15700afac814d248babf477ce` |
| `sqlite3.h`     | `4ff81af4849acabc76fc8349abb926814395072617ca18e08800abf734ab7612` |

Replace these files with the official amalgamation zip when the network allows; the platform does
not depend on the patch.

## What was changed

The platform assembler scans every file under an include root and accepts only literal
`#include <x>` or `#include "x"` lines, with no trailing text, whose quoted headers resolve inside
the declared roots. The stock amalgamation breaks those rules in branches this platform never
compiles. `../../../../tools/vendor-sqlite.ts` rewrites exactly those lines and nothing else:

- a trailing `/* comment */` after an `#include <...>` is dropped;
- `#include "x"` of a header that is not shipped (`mingw.h`, `_mingw.h`, `sqlite_cfg.h`,
  `windows.h`, `tclsqlite.h`, `sqlite3rtree.h`) becomes `#include <x>`;
- the one non-literal include (`SQLITE_CUSTOM_INCLUDE`) becomes an `#error`.

| File (vendored) | sha256                                                             |
| --------------- | ------------------------------------------------------------------ |
| `sqlite3.c`     | `4bb7380ff2eb07f74011438f97835c5fe2e5c5e04a6b76b91b497049f8a3a42e` |
| `sqlite3.h`     | `97fff2067aae5e439455b6037cb4f6542086f5b7a6c1716d4e202c4f651744e1` |

The test suite pins these hashes and, given the original files in `LAMINAR_SQLITE_ORIGINAL`,
re-derives the vendored files byte for byte.

## Compile-time options

Set in `../sqlite_amalgamation.c` (the platform build accepts no raw compiler flags):
`SQLITE_THREADSAFE=0`, `SQLITE_OMIT_LOAD_EXTENSION`, `SQLITE_DQS=0`, `SQLITE_USE_URI=0`,
`SQLITE_DEFAULT_MEMSTATUS=0`, `SQLITE_OMIT_DEPRECATED`, `SQLITE_OMIT_SHARED_CACHE`. The ts-node
adapter uses the SQLite that ships inside Node (3.51.2 in Node 24.13), so the two adapters run
different SQLite versions and the conformance corpus compares only behavior both guarantee.
