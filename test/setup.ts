import { setDefaultTimeout } from 'bun:test';

// Also inherited by compiler subprocesses launched by the test suite.
process.env.LAMINAR_VERIFY_IR = '1';

// Bun's default of 5 s is too short for tests that compile programs or start a toolchain on a busy
// CI runner. A file or a test that sets its own timeout keeps it.
setDefaultTimeout(60_000);
