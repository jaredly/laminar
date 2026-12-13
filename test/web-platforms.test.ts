import { expect, it } from 'bun:test';
import { hostedPlatforms, packageFiles } from '../scripts/bundle-playground-platforms.ts';
import { bundledPlatformFiles } from '../web/bundled-platforms.ts';
import '../web/bundled-platform-files.ts';

it('embeds the current platform packages the playground hosts', () => {
    // Run `bun run web:platforms` after editing a hosted platform package.
    for (const name of hostedPlatforms)
        expect(bundledPlatformFiles(name)).toEqual(packageFiles(name));
});
