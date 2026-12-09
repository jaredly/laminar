/* The vendored SQLite amalgamation (host/c/vendor/sqlite3.c, see vendor/Readme.md) compiled as one
 * translation unit with fixed compile-time options. The platform build accepts no raw compiler
 * flags, so the options live here as macros, before the include.
 *
 * - SQLITE_THREADSAFE=0: the platform is single-threaded (one entry at a time), and this keeps
 *   the link line at the toolchain's `-lm` (no pthread).
 * - SQLITE_OMIT_LOAD_EXTENSION: no `dlopen`, so no `-ldl`, and no loadable code.
 * - SQLITE_DQS=0: a double-quoted string is an identifier only, as in Node's `node:sqlite`.
 * - SQLITE_USE_URI=0: a database name is a file path, never a `file:` URI.
 *
 * The amalgamation is third-party code that is not written to this project's `-Wall -Wextra
 * -Werror -pedantic` policy, so diagnostics are silenced for this file only; host/c/main.c is
 * compiled under the full policy.
 */
#if defined(__clang__)
#pragma clang diagnostic ignored "-Weverything"
#elif defined(__GNUC__)
#pragma GCC diagnostic ignored "-Wpedantic"
#pragma GCC diagnostic ignored "-Wextra"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#pragma GCC diagnostic ignored "-Wunused-function"
#pragma GCC diagnostic ignored "-Wunused-variable"
#pragma GCC diagnostic ignored "-Wunused-but-set-variable"
#pragma GCC diagnostic ignored "-Wsign-compare"
#pragma GCC diagnostic ignored "-Wimplicit-fallthrough"
#pragma GCC diagnostic ignored "-Wmissing-field-initializers"
#pragma GCC diagnostic ignored "-Wcast-function-type"
#pragma GCC diagnostic ignored "-Woverlength-strings"
#pragma GCC diagnostic ignored "-Wstringop-overflow"
#pragma GCC diagnostic ignored "-Wmaybe-uninitialized"
#endif

#define SQLITE_THREADSAFE 0
#define SQLITE_OMIT_LOAD_EXTENSION 1
#define SQLITE_DQS 0
#define SQLITE_USE_URI 0
#define SQLITE_DEFAULT_MEMSTATUS 0
#define SQLITE_OMIT_DEPRECATED 1
#define SQLITE_OMIT_SHARED_CACHE 1

#include "sqlite3.c"
