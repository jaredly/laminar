import { expect, test } from 'bun:test';
import { goTarget } from '../src/backend/target.ts';
import { goExecutablePath } from '../src/backends/go/boundary.ts';

test('the Go program is named for the platform that builds and runs it', () => {
    const named = (host: string) => goExecutablePath(goTarget(`go version go1.26.0 ${host}`));
    expect(named('windows/amd64')).toBe('bin/program.exe');
    expect(named('linux/amd64')).toBe('bin/program');
    expect(named('darwin/arm64')).toBe('bin/program');
});
