import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { collectPlaygroundFiles } from '../scripts/bundle-playground-platforms.ts';
import { bundledPlaygroundFiles } from '../web/bundled-platform-files.ts';
import {
    bundledPlatformName,
    bundledPlatformProject,
    playgroundSourcePath,
    prepareBundledPlatform,
    selectedBundledPlatform,
} from '../web/bundled-platforms.ts';

it('embeds the current platform compiler inputs without host assets', () => {
    // Run `bun run web:platforms` after editing a bundled input.
    expect(bundledPlaygroundFiles).toEqual(collectPlaygroundFiles());
    expect(bundledPlaygroundFiles['/playground/platforms/demo-io/entry.lm']).toBeDefined();
    expect(
        bundledPlaygroundFiles['/playground/platforms/sqlite/platform/platform.json'],
    ).toBeDefined();
    expect(
        bundledPlaygroundFiles['/playground/platforms/restricted/platform/host/c/main.c'],
    ).toBeUndefined();
    expect(bundledPlaygroundFiles['/playground/bench/algorithms/validation.json']).toBeUndefined();
});

it('resolves local platform headers relative to their normalized virtual document paths', () => {
    const example = playgroundSourcePath('examples/platforms/restricted/cross/./restricted.lm');
    expect(example).toBe('/playground/platforms/restricted/cross/restricted.lm');
    expect(bundledPlatformName('../platform/', example)).toBe('restricted/platform');
    expect(bundledPlatformName('../../author-walkthrough/step2', example)).toBe(
        'author-walkthrough/step2',
    );
    expect(bundledPlatformName('../Platform', example)).toBeUndefined();
    expect(bundledPlatformName('../missing', example)).toBeUndefined();
    expect(bundledPlatformName('/playground/platforms/demo-io')).toBeUndefined();
    expect(playgroundSourcePath()).toBe('/playground/main.lm');
    expect(playgroundSourcePath('hello')).toBe('/playground/main.lm');
    expect(bundledPlatformName('./platforms/../platforms/demo-io')).toBe('demo-io');
});

it('finds benchmark platform inputs via the benchmark document path', () => {
    const path = playgroundSourcePath('benchmarks/mergesort.lm');
    expect(path).toBe('/playground/bench/algorithms/laminar/mergesort.lm');
    const name = selectedBundledPlatform('app { pf: platform "../platform" }', path);
    expect(name).toBe('bench/algorithms/platform');
    const project = bundledPlatformProject(name!);
    expect(project.config.path).toBe('/playground/bench/algorithms/platform/platform.json');
    expect(project.contract.path).toBe('/playground/bench/algorithms/platform/platform.lm');
});

it('checks a platform example with a sibling module outside the platform package', () => {
    const example = 'platforms/retained-values/apps/ledger/main.lm';
    const text = readFileSync(new URL(`../examples/${example}`, import.meta.url), 'utf8');
    const path = playgroundSourcePath(`examples/${example}`);
    const name = selectedBundledPlatform(text, path);
    expect(name).toBe('retained-values/platform');
    const { checked } = prepareBundledPlatform({ id: path, path, text }, name!);
    const sibling = '/playground/platforms/retained-values/apps/ledger/State.lm';
    expect(checked.graph.units.get(sibling)?.source).toEqual({
        id: sibling,
        path: sibling,
        text: bundledPlaygroundFiles[sibling],
    });
    expect(checked.diagnostics).toEqual([]);
});

it('keeps pathless worker selection restricted to existing in-process hosts', () => {
    const demo = 'app { pf: platform "./platforms/demo-io" }';
    const server = 'app { pf: platform "./platforms/demo-net" }';
    expect(selectedBundledPlatform(demo)).toBe('demo-io');
    expect(selectedBundledPlatform(server)).toBeUndefined();
    expect(selectedBundledPlatform(server, playgroundSourcePath('examples/server.lm'))).toBe(
        'demo-net',
    );
});
