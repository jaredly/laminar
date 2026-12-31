// Phase 5 of docs/done/2d-game-platform.md: the local:game-2d platform's headless scripted
// mode and contract diagnostics. The C host (`--headless --script <file>`) skips SDL entirely,
// logs normalized Draw entries per frame and drives Input from a one-line-per-frame script.
// Execution is skipped per missing toolchain (clang, pkg-config, SDL2) as a visible UNAVAILABLE
// warning; the toolchain-free contract diagnostics always run.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { HotSlots, HotVersion } from '@/src/backend/hot.ts';
import { disagreements } from '@/src/hot/compiled/agreement.ts';
import {
    buildArtifact,
    contractCheckTarget,
    emitProject,
    prepareProject,
} from '@/src/platform-project.ts';
import { runArtifact } from '@/src/boundary/index.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { CompileError } from '@/src/frontend.ts';
import { asteroidsTouchScenario, scenarioScript } from './game-2d-touch-scenarios.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const gameRoot = join(repoRoot, 'examples/platforms/game-2d');
const platformDir = join(gameRoot, 'platform');
const appsDir = join(gameRoot, 'apps');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function tmp(prefix: string): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
}

function which(command: string): string | undefined {
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
        if (!dir) continue;
        const candidates = [join(dir, command)];
        if (process.platform === 'win32' && !/\.[a-z]+$/i.test(command))
            candidates.push(join(dir, `${command}.exe`), join(dir, `${command}.bat`));
        for (const candidate of candidates) {
            try {
                accessSync(candidate, constants.X_OK);
                return candidate;
            } catch {
                /* keep searching */
            }
        }
    }
    return undefined;
}

const missing: string[] = [];
if (!which('clang')) missing.push('clang');
if (!which('pkg-config')) missing.push('pkg-config');
else if (spawnSync('pkg-config', ['--modversion', 'sdl2']).status !== 0) missing.push('sdl2');
const available = missing.length === 0;
if (!available)
    console.warn(
        `[game-2d] UNAVAILABLE tools: missing ${missing.join(', ')}. The build/run cases did not run.`,
    );
const suite = available ? describe : describe.skip;
const suiteName = available
    ? 'game-2d headless host execution'
    : `game-2d headless host execution [UNAVAILABLE: missing ${missing.join(', ')}]`;

// ---------------------------------------------------------------------------------------------
// Workspaces and builds: a private copy of the platform plus applications.
// ---------------------------------------------------------------------------------------------

type Workspace = { root: string; platform: string; app: (name: string, text: string) => string };

function workspace(): Workspace {
    const root = tmp('laminar-game-2d-ws-');
    const platform = join(root, 'platform');
    cpSync(platformDir, platform, { recursive: true });
    mkdirSync(join(root, 'apps'));
    return {
        root,
        platform,
        app: (name, text) => {
            const file = join(root, 'apps', `${name}.lm`);
            writeFileSync(file, text);
            // An app split into modules keeps them in a directory beside it, as asteroids does.
            const modules = join(appsDir, name.replace(/-.*/, ''));
            if (existsSync(modules))
                cpSync(modules, join(root, 'apps', basename(modules)), { recursive: true });
            return file;
        },
    };
}

const buildRoot = tmp('laminar-game-2d-build-');
let buildCounter = 0;

function build(
    file: string,
    text: string,
    options: { typeErrors?: 'strict' | 'defer' } = {},
): ReturnType<typeof buildArtifact> {
    const project = prepareProject({
        file,
        text,
        sourceId: file,
        target: 'native',
        typeErrors: options.typeErrors ?? 'strict',
        resolveTarget: () => detectTarget('native'),
    });
    return buildArtifact(project, {
        destination: join(buildRoot, String(buildCounter++)),
        cache: { mode: 'disabled' },
    });
}

function buildApp(
    name: string,
    text: string,
    options: { typeErrors?: 'strict' | 'defer' } = {},
): ReturnType<typeof buildArtifact> {
    const w = workspace();
    return build(w.app(name, text), text, options);
}

const scriptRoot = tmp('laminar-game-2d-scripts-');
let scriptCounter = 0;

/** The test environment with the FPS overlay variable removed, or set to "1" when `debug` is true. */
function gameEnvironment(debug: boolean): NodeJS.ProcessEnv {
    const environment: NodeJS.ProcessEnv = { ...process.env };
    delete environment.LAMINAR_GAME2D_DEBUG;
    if (debug) environment.LAMINAR_GAME2D_DEBUG = '1';
    return environment;
}

function parseGameLog(lines: string[]): string[][] {
    return lines.map((line, index) => {
        const match = /^frame (\d+) done=[01] \| ?(.*)$/.exec(line);
        if (!match) throw new Error(`unexpected headless frame line: ${line}`);
        if (Number(match[1]) !== index) {
            throw new Error(`expected frame ${index}, got ${match[1]}`);
        }
        return match[2] === '' ? [] : match[2].split('; ');
    });
}

const WHITE_SHIP_LINE = /^line (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) 2\.000 #ffffff$/;

/** Ship heading from the white ship lines in a headless draw log entry list. */
function logHeading(entries: string[]): number | null {
    const lines = entries.flatMap((entry) => {
        const match = WHITE_SHIP_LINE.exec(entry);
        return match
            ? [
                  {
                      x1: Number(match[1]),
                      y1: Number(match[2]),
                      x2: Number(match[3]),
                      y2: Number(match[4]),
                  },
              ]
            : [];
    });
    if (lines.length < 3) return null;
    const nose = lines[0]!;
    const base = lines[2]!;
    const baseX = (base.x1 + base.x2) / 2;
    const baseY = (base.y1 + base.y2) / 2;
    return Math.atan2(nose.y1 - baseY, nose.x1 - baseX);
}

const logHasThrustLine = (entries: string[]) =>
    entries.some((entry) => entry.startsWith('line ') && entry.endsWith(' 3.000 #ff9628'));
const logBulletCount = (entries: string[]) =>
    entries.filter((entry) => /^rect -?[\d.]+ -?[\d.]+ 3\.000 3\.000 1 #ffff00$/.test(entry))
        .length;
const logHasRect = (entries: string[], hex: string) =>
    entries.some((entry) => entry.startsWith('rect ') && entry.endsWith(` #${hex}`));
const logTexts = (entries: string[]) =>
    entries.flatMap((entry) => {
        if (!entry.startsWith('text ')) return [];
        const match = /"([^"]*)"$/.exec(entry);
        return match ? [match[1]!] : [];
    });
function logHeadings(frames: string[][], range: { start: number; end: number }) {
    const headings: number[] = [];
    for (let frame = range.start; frame <= range.end; frame++) {
        const heading = logHeading(frames[frame]!);
        if (heading !== null) headings.push(heading);
    }
    return headings;
}
function expectLogStopped(headings: number[]) {
    expect(headings.length).toBeGreaterThanOrEqual(1);
    // The log rounds coordinates to 0.001, so an angle read from a moving ship wobbles by about 4e-5.
    for (const heading of headings) expect(heading).toBeCloseTo(headings[0]!, 4);
}

function runHeadless(
    artifact: ReturnType<typeof buildArtifact>,
    script: string,
    options: { debug?: boolean } = {},
) {
    const scriptPath = join(scriptRoot, `script-${scriptCounter++}.txt`);
    writeFileSync(scriptPath, script);
    const result = runArtifact(artifact, {
        args: ['--headless', '--script', scriptPath],
        stdin: '',
        environment: gameEnvironment(options.debug ?? false),
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    const stdout = (result.stdout ?? '').replace(/\r\n/g, '\n');
    return {
        status: result.status,
        stdout,
        lines: stdout === '' ? [] : stdout.replace(/\n$/, '').split('\n'),
        stderr: result.stderr ?? '',
    };
}

// ---------------------------------------------------------------------------------------------
// Contract diagnostics (toolchain-free).
// ---------------------------------------------------------------------------------------------

const emptyText = readFileSync(join(appsDir, 'empty.lm'), 'utf8').replace(/\r\n/g, '\n');

function diagnostic(name: string, text: string): string {
    const w = workspace();
    const file = w.app(name, text);
    try {
        prepareProject({
            file,
            text,
            sourceId: file,
            target: 'native',
            typeErrors: 'strict',
            resolveTarget: () => detectTarget('native'),
        });
    } catch (error) {
        if (error instanceof CompileError) return error.render(file);
        throw error;
    }
    throw Error(`expected ${name} to fail the contract`);
}

describe('game-2d check without a standalone host', () => {
    it('checks the example apps without the wasm-direct-browser host', () => {
        for (const app of ['pong', 'empty', 'asteroids']) {
            const file = join(appsDir, `${app}.lm`);
            const result = spawnSync(
                process.execPath,
                [join(repoRoot, 'cli/laminar.ts'), 'check', file],
                { encoding: 'utf8' },
            );
            expect({ app, status: result.status, stderr: result.stderr }).toEqual({
                app,
                status: 0,
                stderr: '',
            });
        }
    }, 120_000);
});

describe('game-2d platform contract diagnostics', () => {
    it('rejects an app without done', () => {
        const text = emptyText.replace(/^fn done\(.*$/m, '');
        expect(diagnostic('no-done', text)).toContain('done');
    });

    it('rejects a draw with the wrong arity or type', () => {
        const text = emptyText.replace(
            'fn draw(~state: ~State) {',
            'fn draw(~state: ~State, extra: Int) {',
        );
        const rendered = diagnostic('bad-draw', text);
        expect(rendered).toContain('draw');
        expect(rendered).toMatch(/arity|argument|expected|type/i);
    });

    it('rejects a draw that takes the state as a value', () => {
        const text = emptyText.replace('fn draw(~state: ~State) {', 'fn draw(state: State) {');
        expect(diagnostic('value-draw', text)).toContain('draw');
    });

    it('rejects a step without a state lens parameter', () => {
        const text = emptyText.replace(
            'fn step(mut ~state: mut ~State, _input: Input) {\n    state.ticks = state.ticks + 1\n    ()\n}',
            'fn step(state: State, _input: Input) { () }',
        );
        expect(diagnostic('no-lens-step', text)).toContain('step');
    });

    it('rejects an unannotated width requirement', () => {
        const text = emptyText.replace('width :: U32\n', '');
        const rendered = diagnostic('no-width-type', text);
        expect(rendered).toContain('width');
        expect(rendered).toContain('U32');
    });

    it('rejects a missing title requirement', () => {
        const text = emptyText
            .replace('title :: String\n', '')
            .replace('const title = "empty"\n', '');
        expect(diagnostic('no-title', text)).toContain('title');
    });

    it('rejects a missing touch requirement', () => {
        const text = emptyText
            .replace('touch :: Input.TouchMode\n', '')
            .replace('const touch = Input.TouchMode.Off\n', '');
        expect(diagnostic('no-touch', text)).toContain('touch');
    });

    it('rejects a wrongly typed touch requirement', () => {
        const text = emptyText.replace(
            'touch :: Input.TouchMode\nconst touch = Input.TouchMode.Off',
            'touch :: String\nconst touch = "off"',
        );
        const rendered = diagnostic('bad-touch', text);
        expect(rendered).toContain('touch');
        expect(rendered).toMatch(/TouchMode|type/i);
    });

    it('takes edits under hot reload that leave the state as it is', () => {
        const text = readFileSync(join(appsDir, 'pong.lm'), 'utf8');
        const w = workspace();
        const file = w.app('pong', text);
        const slots = new HotSlots();
        const version = (source: string, module: boolean) => {
            const project = prepareProject({
                file,
                text: source,
                sourceId: file,
                target: 'native',
                typeErrors: 'strict',
                writeGeneratedSources: false,
                resolveTarget: contractCheckTarget,
            });
            const hot = new HotVersion(slots, module);
            return { project, version: hot, emitted: emitProject(project, { hot }) };
        };
        const edited = (from: string, to: string) => {
            expect(text).toContain(from);
            return disagreements(first, version(text.replaceAll(from, to), true));
        };
        const first = version(text, false);
        expect(edited('240.0', '480.0')).toEqual([]);
        const grown = text
            .replace('rightScore: Int,', 'rightScore: Int, wins: Int,')
            .replace('rightScore: 0,', 'rightScore: 0, wins: 0,');
        expect(disagreements(first, version(grown, true))).toMatchObject([
            { kind: 'type', name: 'State' },
        ]);
    });

    it('exposes Draw.text and Draw.textWidth to apps', () => {
        const w = workspace();
        const text = emptyText.replace(
            'Draw.clear(Draw.rgb(0, 0, 0))',
            'Draw.clear(Draw.rgb(0, 0, 0))\n    Draw.text(0.0, 0.0, 2.0, "score", Draw.white())\n    Draw.rect(Draw.textWidth("score", 2.0), 0.0, 1.0, 1.0, true, Draw.white())',
        );
        const file = w.app('text-contract', text);
        expect(() =>
            prepareProject({
                file,
                text,
                sourceId: file,
                target: 'native',
                typeErrors: 'strict',
                resolveTarget: () => detectTarget('native'),
            }),
        ).not.toThrow();
    });

    it('exposes Touch lists and lookup helpers to apps', () => {
        const w = workspace();
        const text = emptyText.replace(
            'fn step(mut ~state: mut ~State, _input: Input) {\n    state.ticks = state.ticks + 1\n    ()\n}',
            `fn step(mut ~state: mut ~State, input: Input) {
    let foundDown = Input.touchDown(input, 1)
    let foundPressed = Input.touchPressed(input, 2)
    let foundReleased = Input.touchReleased(input, 3)
    let foundAny = Input.findTouch(input.touchesDown, 4)
    state.ticks = state.ticks + optionId(foundDown) + optionId(foundPressed) + optionId(foundReleased) + optionId(foundAny) + countTouches(input.touchesDown, 0)
    ()
}
fn optionId(found: Option(Input.Touch)): Int {
    match found {
        Option.Some(touch) -> touch.id
        Option.None -> 0
    }
}
fn countTouches(touches: List(Input.Touch), total: Int): Int {
    match touches {
        [] -> total
        [_, ...rest] -> countTouches(rest, total + 1)
    }
}`,
        );
        const file = w.app('touch-contract', text);
        expect(() =>
            prepareProject({
                file,
                text,
                sourceId: file,
                target: 'native',
                typeErrors: 'strict',
                resolveTarget: () => detectTarget('native'),
            }),
        ).not.toThrow();
    });
});

// ---------------------------------------------------------------------------------------------
// Headless execution.
// ---------------------------------------------------------------------------------------------

const INPUT_STEP = `fn step(mut ~state: mut ~State, input: Input) {
    let advance = if input.quit { 3 } else if input.dt > 0.0 { 1 } else { 0 }
    state.ticks = state.ticks + advance
    ()
}`;
const inputApp = (step: string) => emptyText.replace(/^fn step\(.*?^}/ms, () => step);

const TRACE_APP = `app { pf: platform "../platform" }

type State = {
    heldA: Bool,
    pressedA: Bool,
    releasedA: Bool,
    presses: Int,
    mouseDown: Bool,
    mousePressed: Bool,
    mouseReleased: Bool,
    wheel: Float,
    dt: Float,
    time: Float,
    width: U32,
    height: U32,
    mouseX: Float,
    mouseY: Float,
    quit: Bool,
    ticks: Int,
}

width :: U32
const width = 320
height :: U32
const height = 240
title :: String
const title = "trace"
fps :: U32
const fps = 20
touch :: Input.TouchMode
const touch = Input.TouchMode.Off

fn boolF(b: Bool): Float { if b { 1.0 } else { 0.0 } }
fn u32F(n: U32): Float { Float.fromInt(Int.fromInteger(n)) }

fn init(): State {
    State.{
        heldA: false,
        pressedA: false,
        releasedA: false,
        presses: 0,
        mouseDown: false,
        mousePressed: false,
        mouseReleased: false,
        wheel: 0.0,
        dt: 0.0,
        time: 0.0,
        width: 0,
        height: 0,
        mouseX: 0.0,
        mouseY: 0.0,
        quit: false,
        ticks: 0,
    }
}

fn step(mut ~state: mut ~State, input: Input) {
    let {wheel, dt, time, width, height, mouseX, mouseY, quit} = input
    state.heldA = Input.held(input, "a")
    state.pressedA = Input.pressed(input, "a")
    state.releasedA = Input.released(input, "a")
    if Input.pressed(input, "a") {
        state.presses = dup(~state.presses) + 1
        ()
    } else {
        ()
    }
    state.mouseDown = Input.mouseHeld(input, "left")
    state.mousePressed = Input.buttonPressed(input, "left")
    state.mouseReleased = Input.buttonReleased(input, "left")
    state.wheel = dup(wheel)
    state.dt = dup(dt)
    state.time = dup(time)
    state.width = dup(width)
    state.height = dup(height)
    state.mouseX = dup(mouseX)
    state.mouseY = dup(mouseY)
    state.quit = dup(quit)
    state.ticks = dup(~state.ticks) + 1
    ()
}

fn draw(~state: ~State) {
    Draw.clear(Draw.black())
    Draw.rect(boolF(dup(~state.heldA)), boolF(dup(~state.pressedA)), boolF(dup(~state.releasedA)), Float.fromInt(dup(~state.presses)), true, Draw.white())
    Draw.rect(boolF(dup(~state.mouseDown)), boolF(dup(~state.mousePressed)), boolF(dup(~state.mouseReleased)), dup(~state.wheel), true, Draw.white())
    Draw.rect(dup(~state.dt), dup(~state.time), u32F(dup(~state.width)), u32F(dup(~state.height)), true, Draw.white())
    Draw.line(dup(~state.mouseX), dup(~state.mouseY), boolF(dup(~state.quit)), 0.0, 1.0, Draw.white())
}

fn done(~state: ~State): Bool { dup(~state.ticks) >= 100 }
`;

const TOUCH_TRACE_APP = `app { pf: platform "../platform" }

type State = {
    downCount: Int,
    downX: Float,
    downY: Float,
    downId: Float,
    pressedCount: Int,
    pressedX: Float,
    pressedY: Float,
    pressedId: Float,
    releasedCount: Int,
    releasedX: Float,
    releasedY: Float,
    releasedId: Float,
    lookup: Float,
    ticks: Int,
}

width :: U32
const width = 320
height :: U32
const height = 240
title :: String
const title = "touch-trace"
fps :: U32
const fps = 20
touch :: Input.TouchMode
const touch = Input.TouchMode.Native

fn totals(touches: List(Input.Touch)): (Int, Float, Float, Float) {
    match touches {
        [] -> (0, 0.0, 0.0, 0.0)
        [touch, ...rest] -> {
            let tx = touch.x
            let ty = touch.y
            let tid = Float.fromInt(touch.id)
            let (count, x, y, id) = totals(rest)
            (count + 1, x + tx, y + ty, id + tid)
        }
    }
}

fn optionId(found: Option(Input.Touch)): Float {
    match found {
        Option.Some(touch) -> Float.fromInt(touch.id)
        Option.None -> 0.0
    }
}

fn init(): State {
    State.{
        downCount: 0,
        downX: 0.0,
        downY: 0.0,
        downId: 0.0,
        pressedCount: 0,
        pressedX: 0.0,
        pressedY: 0.0,
        pressedId: 0.0,
        releasedCount: 0,
        releasedX: 0.0,
        releasedY: 0.0,
        releasedId: 0.0,
        lookup: 0.0,
        ticks: 0,
    }
}

fn step(mut ~state: mut ~State, input: Input) {
    let (downCount, downX, downY, downId) = totals(input.touchesDown)
    let (pressedCount, pressedX, pressedY, pressedId) = totals(input.touchesPressed)
    let (releasedCount, releasedX, releasedY, releasedId) = totals(input.touchesReleased)
    let lookDown = optionId(Input.touchDown(input, 2))
    let lookPressed = optionId(Input.touchPressed(input, 2))
    let lookReleased = optionId(Input.touchReleased(input, 2))
    let lookTap = optionId(Input.touchReleased(input, 3))
    state.downCount = downCount
    state.downX = downX
    state.downY = downY
    state.downId = downId
    state.pressedCount = pressedCount
    state.pressedX = pressedX
    state.pressedY = pressedY
    state.pressedId = pressedId
    state.releasedCount = releasedCount
    state.releasedX = releasedX
    state.releasedY = releasedY
    state.releasedId = releasedId
    state.lookup = lookDown + lookPressed * 10.0 + lookReleased * 100.0 + lookTap * 1000.0
    state.ticks = state.ticks + 1
    ()
}

fn draw(~state: ~State) {
    Draw.clear(Draw.black())
    Draw.rect(Float.fromInt(state.downCount), state.downX, state.downY, state.downId, true, Draw.white())
    Draw.rect(Float.fromInt(state.pressedCount), state.pressedX, state.pressedY, state.pressedId, true, Draw.white())
    Draw.rect(Float.fromInt(state.releasedCount), state.releasedX, state.releasedY, state.releasedId, true, Draw.white())
    Draw.line(state.lookup, 0.0, 0.0, 1.0, 1.0, Draw.white())
}

fn done(~state: ~State): Bool { state.ticks >= 4 }
`;

const CONTROL_TRACE_APP = (touch: string) => `app { pf: platform "../platform" }

type State = {
    upHeld: Bool,
    upPressed: Bool,
    upReleased: Bool,
    downHeld: Bool,
    downPressed: Bool,
    downReleased: Bool,
    heldCount: Int,
    pressedCount: Int,
    releasedCount: Int,
    touchDownCount: Int,
    touchPressedCount: Int,
    touchReleasedCount: Int,
    ticks: Int,
}

width :: U32
const width = 320
height :: U32
const height = 240
title :: String
const title = "control-trace"
fps :: U32
const fps = 20
touch :: Input.TouchMode
const touch = ${touch}

fn boolF(value: Bool): Float { if value { 1.0 } else { 0.0 } }

fn countStrings(items: List(String)): Int {
    match items {
        [] -> 0
        [_, ...rest] -> 1 + countStrings(rest)
    }
}

fn countTouches(items: List(Input.Touch)): Int {
    match items {
        [] -> 0
        [_, ...rest] -> 1 + countTouches(rest)
    }
}

fn init(): State {
    State.{
        upHeld: false,
        upPressed: false,
        upReleased: false,
        downHeld: false,
        downPressed: false,
        downReleased: false,
        heldCount: 0,
        pressedCount: 0,
        releasedCount: 0,
        touchDownCount: 0,
        touchPressedCount: 0,
        touchReleasedCount: 0,
        ticks: 0,
    }
}

fn flag(value: Float, color: Draw.Color) {
    Draw.rect(value, 0.0, 1.0, 1.0, true, color)
}

fn step(mut ~state: mut ~State, input: Input) {
    state.upHeld = Input.held(input, "ArrowUp")
    state.upPressed = Input.pressed(input, "ArrowUp")
    state.upReleased = Input.released(input, "ArrowUp")
    state.downHeld = Input.held(input, "ArrowDown")
    state.downPressed = Input.pressed(input, "ArrowDown")
    state.downReleased = Input.released(input, "ArrowDown")
    state.heldCount = countStrings(input.keysDown)
    state.pressedCount = countStrings(input.keysPressed)
    state.releasedCount = countStrings(input.keysReleased)
    state.touchDownCount = countTouches(input.touchesDown)
    state.touchPressedCount = countTouches(input.touchesPressed)
    state.touchReleasedCount = countTouches(input.touchesReleased)
    state.ticks = dup(~state.ticks) + 1
    ()
}

fn draw(~state: ~State) {
    Draw.clear(Draw.black())
    flag(boolF(dup(~state.upHeld)), Draw.rgb(255, 0, 0))
    flag(boolF(dup(~state.upPressed)), Draw.rgb(0, 255, 0))
    flag(boolF(dup(~state.upReleased)), Draw.rgb(0, 0, 255))
    flag(boolF(dup(~state.downHeld)), Draw.rgb(255, 255, 0))
    flag(boolF(dup(~state.downPressed)), Draw.rgb(255, 0, 255))
    flag(boolF(dup(~state.downReleased)), Draw.rgb(0, 255, 255))
    flag(Float.fromInt(dup(~state.heldCount)), Draw.rgb(255, 128, 0))
    flag(Float.fromInt(dup(~state.pressedCount)), Draw.rgb(128, 0, 255))
    flag(Float.fromInt(dup(~state.releasedCount)), Draw.rgb(0, 128, 255))
    flag(Float.fromInt(dup(~state.touchDownCount)), Draw.rgb(128, 255, 0))
    flag(Float.fromInt(dup(~state.touchPressedCount)), Draw.rgb(255, 0, 128))
    flag(Float.fromInt(dup(~state.touchReleasedCount)), Draw.rgb(128, 128, 128))
}

fn done(~state: ~State): Bool { dup(~state.ticks) >= 20 }
`;

const DRAWLOG_APP = `app { pf: platform "../platform" }

type State = {ticks: Int}

width :: U32
const width = 320
height :: U32
const height = 240
title :: String
const title = "drawlog"
fps :: U32
const fps = 60
touch :: Input.TouchMode
const touch = Input.TouchMode.Off

fn init(): State { State.{ticks: 0} }

fn pow2(n: Int): Float { if n == 0 { 1.0 } else { pow2(n - 1) * 2.0 } }

fn step(mut ~state: mut ~State, _input: Input) {
    state.ticks := dup(~state.ticks) + 1
    ()
}

fn draw(~_state: ~State) {
    Draw.clear(Draw.rgb(1, 2, 3))
    Draw.rect(10.0, 20.0, 30.0, 40.0, true, Draw.rgba(255, 0, 0, 128))
    Draw.rect(10.0, 20.0, 0.0, 40.0, true, Draw.white())
    Draw.circle(5.0, 6.0, 7.0, false, Draw.green())
    Draw.circle(5.0, 6.0, -1.0, true, Draw.green())
    Draw.line(1.0, 2.0, 3.0, 4.0, 2.5, Draw.blue())
    Draw.line(1.0, 2.0, 3.0, 4.0, 0.0, Draw.blue())
    Draw.triangle(1.0, 2.0, 3.0, 4.0, 5.0, 6.0, true, Draw.yellow())
    Draw.triangle(1.0, 2.0, 3.0, 4.0, 5.0, 6.0, false, Draw.yellow())
    Draw.rect(pow2(1100), 0.0, 10.0, 10.0, true, Draw.white())
    Draw.circle(0.0, 0.0, pow2(1100), true, Draw.white())
    Draw.text(10.0, 20.0, 2.0, "Hi", Draw.white())
    Draw.text(10.0, 20.0, 1.5, "A", Draw.white())
    Draw.text(10.0, 20.0, 0.5, "A", Draw.white())
    Draw.text(10.0, 20.0, 0.0, "Hi", Draw.white())
    Draw.text(10.0, 20.0, -1.0, "Hi", Draw.white())
    Draw.text(10.0, 20.0, 2.0, "", Draw.white())
    Draw.text(pow2(1100), 0.0, 2.0, "Hi", Draw.white())
    Draw.text(10.0, 20.0, pow2(1100), "Hi", Draw.white())
    Draw.text(1.0, 2.0, 1.0, "a\\n\\"b\\"\\\\\\t\\x01", Draw.rgb(1, 2, 3))
    Draw.text(3.0, 4.0, 1.0, "hé", Draw.white())
}

fn done(~state: ~State): Bool { dup(~state.ticks) >= 1 }
`;

const TEXT_METRICS_APP = `app { pf: platform "../platform" }

type State = {ticks: Int}

width :: U32
const width = 320
height :: U32
const height = 240
title :: String
const title = "text-metrics"
fps :: U32
const fps = 60
touch :: Input.TouchMode
const touch = Input.TouchMode.Off

fn init(): State { State.{ticks: 0} }

fn pow2(n: Int): Float { if n == 0 { 1.0 } else { pow2(n - 1) * 2.0 } }

fn step(mut ~state: mut ~State, _input: Input) {
    state.ticks = dup(~state.ticks) + 1
    ()
}

fn draw(~_state: ~State) {
    Draw.clear(Draw.black())
    Draw.rect(0.0, 0.0, Draw.textWidth("abc", 2.0), 1.0, true, Draw.white())
    Draw.rect(0.0, 0.0, Draw.textWidth("abc", 1.5), 1.0, true, Draw.white())
    Draw.rect(0.0, 0.0, Draw.textWidth("abc", 0.5), 1.0, true, Draw.white())
    Draw.rect(0.0, 0.0, Draw.textWidth("abc", 3.9), 1.0, true, Draw.white())
    Draw.rect(0.0, 0.0, Draw.textWidth("", 2.0), 1.0, true, Draw.white())
    Draw.rect(0.0, 0.0, Draw.textWidth("abc", 0.0), 1.0, true, Draw.white())
    Draw.rect(0.0, 0.0, Draw.textWidth("abc", -2.0), 1.0, true, Draw.white())
    Draw.rect(0.0, 0.0, Draw.textWidth("héllo", 2.0), 1.0, true, Draw.white())
    Draw.rect(0.0, 0.0, Draw.textWidth("a😀b", 2.0), 1.0, true, Draw.white())
    Draw.rect(0.0, 0.0, Draw.textWidth("abc", pow2(1100)), 1.0, true, Draw.white())
    Draw.rect(0.0, 0.0, Draw.textWidth("abc", 5000.0), 1.0, true, Draw.white())
}

fn done(~state: ~State): Bool { dup(~state.ticks) >= 1 }
`;

const TRAP_APP = `app { pf: platform "../platform" }

type State = {ticks: Int}

width :: U32
const width = 320
height :: U32
const height = 240
title :: String
const title = "trap"
fps :: U32
const fps = 20
touch :: Input.TouchMode
const touch = Input.TouchMode.Off

fn init(): State { State.{ticks: 0} }

fn step(mut ~state: mut ~State, _input: Input) {
    let bad = dup(~state.ticks) + "oops"
    state.ticks = dup(~state.ticks) + 1
    ()
}

fn draw(~_state: ~State) {
    Draw.clear(Draw.black())
}

fn done(~state: ~State): Bool { dup(~state.ticks) >= 3 }
`;

const CONTROL_COLORS = {
    upHeld: 'ff0000',
    upPressed: '00ff00',
    upReleased: '0000ff',
    downHeld: 'ffff00',
    downPressed: 'ff00ff',
    downReleased: '00ffff',
    heldCount: 'ff8000',
    pressedCount: '8000ff',
    releasedCount: '0080ff',
    touchDownCount: '80ff00',
    touchPressedCount: 'ff0080',
    touchReleasedCount: '808080',
} as const;

type ControlValues = {
    [K in keyof typeof CONTROL_COLORS]: K extends
        | 'heldCount'
        | 'pressedCount'
        | 'releasedCount'
        | 'touchDownCount'
        | 'touchPressedCount'
        | 'touchReleasedCount'
        ? number
        : boolean;
};

function controlValues(entries: string[]): ControlValues {
    const read = (hex: string): number => {
        const entry = entries.find(
            (item) => /^(?:skip )?rect /.test(item) && item.endsWith(` 1 #${hex}`),
        );
        if (!entry) throw new Error(`missing control flag #${hex}: ${entries.join('; ')}`);
        const match = /^(?:skip )?rect (\S+) /.exec(entry);
        return Number(match![1]);
    };
    const bool = (hex: string) => read(hex) !== 0;
    return {
        upHeld: bool(CONTROL_COLORS.upHeld),
        upPressed: bool(CONTROL_COLORS.upPressed),
        upReleased: bool(CONTROL_COLORS.upReleased),
        downHeld: bool(CONTROL_COLORS.downHeld),
        downPressed: bool(CONTROL_COLORS.downPressed),
        downReleased: bool(CONTROL_COLORS.downReleased),
        heldCount: read(CONTROL_COLORS.heldCount),
        pressedCount: read(CONTROL_COLORS.pressedCount),
        releasedCount: read(CONTROL_COLORS.releasedCount),
        touchDownCount: read(CONTROL_COLORS.touchDownCount),
        touchPressedCount: read(CONTROL_COLORS.touchPressedCount),
        touchReleasedCount: read(CONTROL_COLORS.touchReleasedCount),
    };
}

function parseControlLog(lines: string[]): ControlValues[] {
    return parseGameLog(lines).map(controlValues);
}

suite(suiteName, () => {
    it('projects host-provided Input fields without constructing or matching Input', () => {
        const projected = buildApp('input-projected', inputApp(INPUT_STEP));
        const destructured = buildApp(
            'input-destructured',
            inputApp(
                INPUT_STEP.replace('    let advance', '    let {quit, dt} = input\n    let advance')
                    .replace('input.quit', 'quit')
                    .replace('input.dt', 'dt'),
            ),
        );
        for (const [script, frames] of [
            ['\n\n\n', 4],
            ['quit\n', 2],
        ] as const) {
            const result = runHeadless(projected, script);
            expect(result).toEqual(runHeadless(destructured, script));
            expect(result.status).toBe(0);
            expect(result.lines).toHaveLength(frames);
            expect(result.lines.at(-1)).toBe(`frame ${frames - 1} done=1 | clear #000000`);
        }
    });

    it('mutates a field through a lens into a copy of host-provided Input', () => {
        const step = INPUT_STEP.replace(
            '    let advance',
            `    let mut frame = dup(input)
    markQuit(~frame)
    let advance`,
        )
            .replace('input.quit', 'dup(~frame.quit)')
            .replace('input.dt', 'dup(~frame.dt)');
        const text = inputApp(`fn markQuit(mut ~frame: mut ~Input) {
    frame.quit := true
    ()
}
${step}`);
        const result = runHeadless(buildApp('input-lens', text), '\n');
        expect(result.status).toBe(0);
        expect(result.lines).toEqual([
            'frame 0 done=0 | clear #000000',
            'frame 1 done=1 | clear #000000',
        ]);
    });
    it('CLI runs Pong without an output directory and cleans up after both exit statuses', () => {
        const w = workspace();
        const file = w.app('pong', readFileSync(join(appsDir, 'pong.lm'), 'utf8'));
        const temp = join(w.root, 'tmp');
        mkdirSync(temp);
        const script = join(w.root, 'quit.txt');
        writeFileSync(script, 'quit\n');
        const run = (...args: string[]) =>
            spawnSync(
                process.execPath,
                [
                    join(repoRoot, 'cli/laminar.ts'),
                    'run',
                    file,
                    '--target',
                    'native',
                    '--',
                    ...args,
                ],
                {
                    encoding: 'utf8',
                    env: {
                        ...process.env,
                        TMPDIR: temp,
                        TMP: temp,
                        TEMP: temp,
                        LAMINAR_BUILD_CACHE: '0',
                    },
                },
            );

        const finished = run('--headless', '--script', script);
        expect(finished.stderr).toBe('');
        expect(finished.status).toBe(0);
        expect(finished.stdout).toContain('frame 1 done=0 |');
        expect(readdirSync(temp)).toEqual([]);

        const failed = run('--invalid');
        expect(failed.stderr).toContain(join(temp, 'laminar-run-'));
        expect(failed.status).toBe(1);
        expect(readdirSync(temp)).toEqual([]);
    });

    it('drives held, pressed, released, mouse, wheel, dt/time and quit input', () => {
        const artifact = buildApp('trace', TRACE_APP);
        const result = runHeadless(
            artifact,
            'mouse:120,80 keydown:a wheel:1.5\n' +
                'keydown:a\n' +
                'keyup:a mousedown:left mouse:70,30 wheel:-0.5\n' +
                'mouseup:left\n' +
                '\n' +
                'quit\n',
        );
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.lines).toEqual([
            'frame 0 done=0 | clear #000000; skip rect 0.000 0.000 0.000 0.000 1 #ffffff; skip rect 0.000 0.000 0.000 0.000 1 #ffffff; skip rect 0.000 0.000 0.000 0.000 1 #ffffff; line 0.000 0.000 0.000 0.000 1.000 #ffffff',
            'frame 1 done=0 | clear #000000; skip rect 1.000 1.000 0.000 1.000 1 #ffffff; skip rect 0.000 0.000 0.000 1.500 1 #ffffff; rect 0.050 0.050 320.000 240.000 1 #ffffff; line 120.000 80.000 0.000 0.000 1.000 #ffffff',
            'frame 2 done=0 | clear #000000; skip rect 1.000 1.000 0.000 2.000 1 #ffffff; skip rect 0.000 0.000 0.000 0.000 1 #ffffff; rect 0.050 0.100 320.000 240.000 1 #ffffff; line 120.000 80.000 0.000 0.000 1.000 #ffffff',
            'frame 3 done=0 | clear #000000; rect 0.000 0.000 1.000 2.000 1 #ffffff; skip rect 1.000 1.000 0.000 -0.500 1 #ffffff; rect 0.050 0.150 320.000 240.000 1 #ffffff; line 70.000 30.000 0.000 0.000 1.000 #ffffff',
            'frame 4 done=0 | clear #000000; skip rect 0.000 0.000 0.000 2.000 1 #ffffff; skip rect 0.000 0.000 1.000 0.000 1 #ffffff; rect 0.050 0.200 320.000 240.000 1 #ffffff; line 70.000 30.000 0.000 0.000 1.000 #ffffff',
            'frame 5 done=0 | clear #000000; skip rect 0.000 0.000 0.000 2.000 1 #ffffff; skip rect 0.000 0.000 0.000 0.000 1 #ffffff; rect 0.050 0.250 320.000 240.000 1 #ffffff; line 70.000 30.000 0.000 0.000 1.000 #ffffff',
            'frame 6 done=0 | clear #000000; skip rect 0.000 0.000 0.000 2.000 1 #ffffff; skip rect 0.000 0.000 0.000 0.000 1 #ffffff; rect 0.050 0.300 320.000 240.000 1 #ffffff; line 70.000 30.000 1.000 0.000 1.000 #ffffff',
        ]);
    });

    it('drives touch down, move, up and cancel tokens through Input', () => {
        const artifact = buildApp('touch-trace', TOUCH_TRACE_APP);
        const result = runHeadless(
            artifact,
            'touchdown:1,10,20 touchdown:2,30,40\n' +
                'touchmove:1,15,25 touchup:2\n' +
                'touchcancel:1 touchdown:3,50,60 touchup:3\n' +
                '\n',
        );
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const rect = (x: string, y: string, w: string, h: string) =>
            `rect ${x} ${y} ${w} ${h} 1 #ffffff`;
        const skip = 'skip rect 0.000 0.000 0.000 0.000 1 #ffffff';
        const line = (x: string) => `line ${x} 0.000 0.000 1.000 1.000 #ffffff`;
        const frame = (
            index: number,
            done: number,
            down: string,
            pressed: string,
            released: string,
            x: string,
        ) =>
            `frame ${index} done=${done} | clear #000000; ${down}; ${pressed}; ${released}; ${line(x)}`;
        expect(result.lines).toEqual([
            frame(0, 0, skip, skip, skip, '0.000'),
            frame(
                1,
                0,
                rect('2.000', '40.000', '60.000', '3.000'),
                rect('2.000', '40.000', '60.000', '3.000'),
                skip,
                '22.000',
            ),
            frame(
                2,
                0,
                rect('1.000', '15.000', '25.000', '1.000'),
                skip,
                rect('1.000', '30.000', '40.000', '2.000'),
                '200.000',
            ),
            frame(
                3,
                0,
                skip,
                rect('1.000', '50.000', '60.000', '3.000'),
                rect('2.000', '65.000', '85.000', '4.000'),
                '3000.000',
            ),
            frame(4, 1, skip, skip, skip, '0.000'),
        ]);
    });

    it('rejects malformed touch tokens and unknown touch ids', () => {
        const artifact = buildApp('touch-trace-invalid', TOUCH_TRACE_APP);
        const frame0 =
            'frame 0 done=0 | clear #000000; skip rect 0.000 0.000 0.000 0.000 1 #ffffff; ' +
            'skip rect 0.000 0.000 0.000 0.000 1 #ffffff; ' +
            'skip rect 0.000 0.000 0.000 0.000 1 #ffffff; ' +
            'line 0.000 0.000 0.000 1.000 1.000 #ffffff';
        for (const script of [
            'touchdown:1,10,20 touchdown:1,30,40\n',
            'touchmove:7,1,2\n',
            'touchup:7\n',
            'touchcancel:7\n',
            'touchdown:1,10\n',
            'touchdown:one,1,2\n',
        ]) {
            const result = runHeadless(artifact, script);
            expect(result.status).toBe(1);
            expect(result.lines).toEqual([frame0]);
            expect(result.stderr).toContain('script error: invalid token');
        }
    });

    it('ignores finger events and virtual keys in TouchMode.Off', () => {
        const artifact = buildApp('control-off', CONTROL_TRACE_APP('Input.TouchMode.Off'));
        const result = runHeadless(
            artifact,
            'pointerdown:1,40,220 pointermove:1,50,230 pointerup:1 vkeydown:2,ArrowUp vkeyup:2 keydown:ArrowUp\n' +
                'keyup:ArrowUp\n',
        );
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const frames = parseControlLog(result.lines);
        expect(frames[1]).toMatchObject({
            upHeld: true,
            upPressed: true,
            upReleased: false,
            heldCount: 1,
            pressedCount: 1,
            releasedCount: 0,
            touchDownCount: 0,
            touchPressedCount: 0,
            touchReleasedCount: 0,
        });
        expect(frames[2]).toMatchObject({
            upHeld: false,
            upPressed: false,
            upReleased: true,
            heldCount: 0,
            pressedCount: 0,
            releasedCount: 1,
            touchDownCount: 0,
            touchPressedCount: 0,
            touchReleasedCount: 0,
        });
    });

    it('routes host pointer events to raw touches in TouchMode.Native', () => {
        const artifact = buildApp('control-native', CONTROL_TRACE_APP('Input.TouchMode.Native'));
        const result = runHeadless(
            artifact,
            'pointerdown:4,10,20 vkeydown:2,ArrowUp\n' +
                'pointermove:4,30,40 pointerdown:5,50,60\n' +
                'pointerup:4 pointerup:5\n' +
                'pointerdown:6,70,80 pointerup:6\n' +
                'pointerdown:8,1,2 pointercancel:8\n' +
                '\n',
        );
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const frames = parseControlLog(result.lines);
        expect(frames[1]).toMatchObject({
            upHeld: false,
            heldCount: 0,
            pressedCount: 0,
            releasedCount: 0,
            touchDownCount: 1,
            touchPressedCount: 1,
            touchReleasedCount: 0,
        });
        expect(frames[2]).toMatchObject({
            touchDownCount: 2,
            touchPressedCount: 1,
            touchReleasedCount: 0,
        });
        expect(frames[3]).toMatchObject({
            touchDownCount: 0,
            touchPressedCount: 0,
            touchReleasedCount: 2,
        });
        expect(frames[4]).toMatchObject({
            touchDownCount: 0,
            touchPressedCount: 1,
            touchReleasedCount: 1,
        });
        expect(frames[5]).toMatchObject({
            touchDownCount: 0,
            touchPressedCount: 1,
            touchReleasedCount: 1,
        });
        expect(frames[6]).toMatchObject({
            touchDownCount: 0,
            touchPressedCount: 0,
            touchReleasedCount: 0,
        });
    });

    it('maps Keys-mode bar pointers to unioned virtual and physical keys', () => {
        const artifact = buildApp(
            'control-keys',
            CONTROL_TRACE_APP('Input.TouchMode.Keys(["ArrowUp", "ArrowDown"])'),
        );
        const result = runHeadless(
            artifact,
            'pointerdown:9,20,220 pointerup:9\n' +
                'pointerdown:1,20,220\n' +
                'pointerdown:2,30,220 pointermove:1,300,10\n' +
                'keydown:ArrowUp\n' +
                'keyup:ArrowUp\n' +
                'pointerup:2\n' +
                'pointerup:1\n' +
                'keydown:ArrowDown pointerdown:3,200,220\n' +
                'pointerup:3\n' +
                'keyup:ArrowDown\n' +
                'pointerdown:4,200,220\n' +
                'pointercancel:4\n' +
                'pointercancel:4 pointerup:4\n' +
                '\n',
        );
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const frames = parseControlLog(result.lines);
        // The first touch only reveals the hidden bar on a keyboard-only session.
        expect(frames[1]).toMatchObject({
            upHeld: false,
            heldCount: 0,
            pressedCount: 0,
            releasedCount: 0,
            touchDownCount: 0,
        });
        expect(frames[2]).toMatchObject({
            upHeld: true,
            upPressed: true,
            upReleased: false,
            heldCount: 1,
            pressedCount: 1,
            releasedCount: 0,
            touchDownCount: 0,
        });
        // A second pointer on the same key and a captured move outside the bar hold the key.
        expect(frames[3]).toMatchObject({
            upHeld: true,
            upPressed: false,
            upReleased: false,
            heldCount: 1,
            pressedCount: 0,
            releasedCount: 0,
            touchDownCount: 0,
        });
        // A physical press joins the virtual hold without another press edge.
        expect(frames[4]).toMatchObject({
            upHeld: true,
            upPressed: false,
            upReleased: false,
            heldCount: 1,
            pressedCount: 0,
            releasedCount: 0,
        });
        // Releasing the physical source leaves the virtual hold.
        expect(frames[5]).toMatchObject({
            upHeld: true,
            upPressed: false,
            upReleased: false,
            heldCount: 1,
            pressedCount: 0,
            releasedCount: 0,
        });
        // Releasing one of two pointers keeps the key held.
        expect(frames[6]).toMatchObject({
            upHeld: true,
            upPressed: false,
            upReleased: false,
            heldCount: 1,
            pressedCount: 0,
            releasedCount: 0,
        });
        expect(frames[7]).toMatchObject({
            upHeld: false,
            upPressed: false,
            upReleased: true,
            heldCount: 0,
            pressedCount: 0,
            releasedCount: 1,
        });
        // Physical first, virtual second: the union only releases after both are released.
        expect(frames[8]).toMatchObject({
            downHeld: true,
            downPressed: true,
            downReleased: false,
            heldCount: 1,
            pressedCount: 1,
            releasedCount: 0,
        });
        expect(frames[9]).toMatchObject({
            downHeld: true,
            downPressed: false,
            downReleased: false,
            heldCount: 1,
            pressedCount: 0,
            releasedCount: 0,
        });
        expect(frames[10]).toMatchObject({
            downHeld: false,
            downPressed: false,
            downReleased: true,
            heldCount: 0,
            pressedCount: 0,
            releasedCount: 1,
        });
        // A cancelled pointer releases once; stale cancels and pointer-ups do nothing.
        expect(frames[11]).toMatchObject({
            downHeld: true,
            downPressed: true,
            downReleased: false,
            heldCount: 1,
            pressedCount: 1,
            releasedCount: 0,
        });
        expect(frames[12]).toMatchObject({
            downHeld: false,
            downPressed: false,
            downReleased: true,
            heldCount: 0,
            pressedCount: 0,
            releasedCount: 1,
        });
        expect(frames[13]).toMatchObject({
            downHeld: false,
            downPressed: false,
            downReleased: false,
            heldCount: 0,
            pressedCount: 0,
            releasedCount: 0,
        });
        expect(frames[14]).toMatchObject({ heldCount: 0, releasedCount: 0 });
    });

    it('shows the Keys-mode bar immediately on touch-capable devices', () => {
        const artifact = buildApp(
            'control-keys-capable',
            CONTROL_TRACE_APP('Input.TouchMode.Keys(["ArrowUp", "ArrowDown"])'),
        );
        const result = runHeadless(
            artifact,
            'touchcapable pointerdown:1,20,220\n' + 'pointerup:1\n',
        );
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const frames = parseControlLog(result.lines);
        expect(frames[1]).toMatchObject({
            upHeld: true,
            upPressed: true,
            upReleased: false,
            heldCount: 1,
            pressedCount: 1,
        });
        expect(frames[2]).toMatchObject({
            upHeld: false,
            upPressed: false,
            upReleased: true,
            heldCount: 0,
            releasedCount: 1,
        });
    });

    it('clears held keys, virtual keys and touches on blur, pause and cancellation', () => {
        const keysArtifact = buildApp(
            'control-keys-clear',
            CONTROL_TRACE_APP('Input.TouchMode.Keys(["ArrowUp", "ArrowDown"])'),
        );
        const keys = runHeadless(
            keysArtifact,
            'touchcapable pointerdown:1,20,220 keydown:ArrowDown\n' +
                'blur\n' +
                'keyup:ArrowUp pointerup:1\n' +
                '\n',
        );
        expect(keys.status).toBe(0);
        expect(keys.stderr).toBe('');
        const keyFrames = parseControlLog(keys.lines);
        expect(keyFrames[1]).toMatchObject({
            upHeld: true,
            downHeld: true,
            heldCount: 2,
        });
        expect(keyFrames[2]).toMatchObject({
            upHeld: false,
            upReleased: true,
            downHeld: false,
            downReleased: true,
            heldCount: 0,
            pressedCount: 0,
            releasedCount: 2,
        });
        expect(keyFrames[3]).toMatchObject({
            upReleased: false,
            downReleased: false,
            heldCount: 0,
            releasedCount: 0,
        });

        const nativeArtifact = buildApp(
            'control-native-clear',
            CONTROL_TRACE_APP('Input.TouchMode.Native'),
        );
        const native = runHeadless(nativeArtifact, 'pointerdown:7,10,20\n' + 'pause\n' + '\n');
        expect(native.status).toBe(0);
        expect(native.stderr).toBe('');
        const nativeFrames = parseControlLog(native.lines);
        expect(nativeFrames[1]).toMatchObject({
            touchDownCount: 1,
            touchPressedCount: 1,
            touchReleasedCount: 0,
        });
        expect(nativeFrames[2]).toMatchObject({
            touchDownCount: 0,
            touchPressedCount: 0,
            touchReleasedCount: 1,
        });
        expect(nativeFrames[3]).toMatchObject({
            touchDownCount: 0,
            touchPressedCount: 0,
            touchReleasedCount: 0,
        });
    });

    it('pong state mutations persist across frames for key and mouse input', () => {
        const pongText = readFileSync(join(appsDir, 'pong.lm'), 'utf8');
        const artifact = buildApp('pong', pongText);
        const result = runHeadless(
            artifact,
            'mouse:300,100 keydown:d\n' +
                '\n' +
                'keyup:d mouse:300,400\n' +
                'keydown:ArrowUp keydown:a\n' +
                'quit\n',
        );
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.lines.length).toBe(6);
        // Pong moves the left paddle at 360 px/s, or 3 px per headless frame at 120 fps.
        const paddles = [
            { left: '258.000', right: '258.000' },
            { left: '261.000', right: '58.000' },
            { left: '264.000', right: '58.000' },
            { left: '264.000', right: '358.000' },
            { left: '261.000', right: '358.000' },
            { left: '258.000', right: '358.000' },
        ];
        result.lines.forEach((line, index) => {
            expect(line).toStartWith(
                `frame ${index} done=0 | clear #0c0c18; rect 399.000 0.000 2.000 600.000 1 #3c3c50;`,
            );
            expect(line).toContain('circle ');
            expect(line).toContain(`rect 24.000 ${paddles[index]!.left} 12.000 84.000 1 #ffffff`);
            expect(line).toContain(`rect 764.000 ${paddles[index]!.right} 12.000 84.000 1 #0000ff`);
            expect(line).toContain('text 288.000 32.000 4.000 #ffffff "0"');
            expect(line).toContain('text 480.000 32.000 4.000 #0000ff "0"');
        });
    });

    it('logs draw calls in order and marks skipped calls', () => {
        const artifact = buildApp('drawlog', DRAWLOG_APP);
        const result = runHeadless(artifact, '\n');
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const entries =
            'clear #010203; ' +
            'rect 10.000 20.000 30.000 40.000 1 #ff0000; ' +
            'skip rect 10.000 20.000 0.000 40.000 1 #ffffff; ' +
            'circle 5.000 6.000 7.000 0 #00ff00; ' +
            'skip circle 5.000 6.000 -1.000 1 #00ff00; ' +
            'line 1.000 2.000 3.000 4.000 2.500 #0000ff; ' +
            'skip line 1.000 2.000 3.000 4.000 0.000 #0000ff; ' +
            'triangle 1.000 2.000 3.000 4.000 5.000 6.000 1 #ffff00; ' +
            'triangle 1.000 2.000 3.000 4.000 5.000 6.000 0 #ffff00; ' +
            'skip rect inf 0.000 10.000 10.000 1 #ffffff; ' +
            'skip circle 0.000 0.000 inf 1 #ffffff; ' +
            'text 10.000 20.000 2.000 #ffffff "Hi"; ' +
            'text 10.000 20.000 1.500 #ffffff "A"; ' +
            'text 10.000 20.000 0.500 #ffffff "A"; ' +
            'skip text 10.000 20.000 0.000 #ffffff "Hi"; ' +
            'skip text 10.000 20.000 -1.000 #ffffff "Hi"; ' +
            'skip text 10.000 20.000 2.000 #ffffff ""; ' +
            'skip text inf 0.000 2.000 #ffffff "Hi"; ' +
            'skip text 10.000 20.000 inf #ffffff "Hi"; ' +
            'text 1.000 2.000 1.000 #010203 "a\\n\\"b\\"\\\\\\t\\x01"; ' +
            'text 3.000 4.000 1.000 #ffffff "hé"';
        expect(result.lines).toEqual([
            `frame 0 done=0 | ${entries}`,
            `frame 1 done=1 | ${entries}`,
        ]);
    });

    it('headless draw log is identical with LAMINAR_GAME2D_DEBUG set', () => {
        const artifact = buildApp('drawlog-debug', DRAWLOG_APP);
        const plain = runHeadless(artifact, '\n');
        const debug = runHeadless(artifact, '\n', { debug: true });
        expect(plain.status).toBe(0);
        expect(debug.status).toBe(0);
        expect(debug.stderr).toBe('');
        expect(debug.stdout).toBe(plain.stdout);
    });

    it('computes textWidth with the host text metrics', () => {
        const artifact = buildApp('text-metrics', TEXT_METRICS_APP);
        const result = runHeadless(artifact, '\n');
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const entries =
            'clear #000000; ' +
            'rect 0.000 0.000 48.000 1.000 1 #ffffff; ' +
            'rect 0.000 0.000 24.000 1.000 1 #ffffff; ' +
            'rect 0.000 0.000 24.000 1.000 1 #ffffff; ' +
            'rect 0.000 0.000 72.000 1.000 1 #ffffff; ' +
            'skip rect 0.000 0.000 0.000 1.000 1 #ffffff; ' +
            'skip rect 0.000 0.000 0.000 1.000 1 #ffffff; ' +
            'skip rect 0.000 0.000 0.000 1.000 1 #ffffff; ' +
            'rect 0.000 0.000 80.000 1.000 1 #ffffff; ' +
            'rect 0.000 0.000 48.000 1.000 1 #ffffff; ' +
            'skip rect 0.000 0.000 0.000 1.000 1 #ffffff; ' +
            'rect 0.000 0.000 98304.000 1.000 1 #ffffff';
        expect(result.lines).toEqual([
            `frame 0 done=0 | ${entries}`,
            `frame 1 done=1 | ${entries}`,
        ]);
    });

    it('stops on done after rendering the frame, and on scripted quit', () => {
        const text = readFileSync(join(appsDir, 'empty.lm'), 'utf8');
        const artifact = buildApp('empty-done', text);
        const done = runHeadless(artifact, '\n\n\n');
        expect(done.status).toBe(0);
        expect(done.stderr).toBe('');
        expect(done.lines.length).toBe(4);
        expect(done.lines[0]).toBe('frame 0 done=0 | clear #000000');
        expect(done.lines[3]).toBe('frame 3 done=1 | clear #000000');

        const quit = runHeadless(artifact, 'quit\n');
        expect(quit.status).toBe(0);
        expect(quit.stderr).toBe('');
        expect(quit.lines).toEqual([
            'frame 0 done=0 | clear #000000',
            'frame 1 done=0 | clear #000000',
        ]);
    });

    it('asteroids plays both modes, and thousands of asteroids do not overflow the stack', () => {
        const artifact = buildApp('asteroids', readFileSync(join(appsDir, 'asteroids.lm'), 'utf8'));

        // Classic: hold fire and turn until rocks break up and their boids appear.
        const played = runHeadless(artifact, `mousedown:left keydown:d\n${'\n'.repeat(300)}quit\n`);
        expect(played.status).toBe(0);
        const last = played.lines.at(-1)!;
        expect(last).toContain('triangle ');
        expect(last).not.toContain('"SCORE 0"');
        expect(played.stdout).not.toContain('ERROR');

        // Stress, doubled twice. A loop over entities that stops compiling to a loop crashes here.
        const stressed = runHeadless(artifact, 'keydown:2\nkeydown:=\nkeydown:=\n\nquit\n');
        expect(stressed.status).toBe(0);
        expect(stressed.lines.at(-1)).toContain('8000 ASTEROIDS');
        expect(stressed.stdout).not.toContain('ERROR');
    });

    it('asteroids touch controls drag, hold thruster and fire, slide, cancel and tap restart', () => {
        const artifact = buildApp(
            'asteroids-touch',
            readFileSync(join(appsDir, 'asteroids.lm'), 'utf8'),
        );
        const scenario = asteroidsTouchScenario(1 / 60);
        const result = runHeadless(artifact, `${scenarioScript(scenario.frames)}quit\n`);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        expect(result.lines.at(-1)).toContain(`frame ${scenario.frames.length + 1} done=0 |`);
        const frames = parseGameLog(result.lines);
        const m = scenario.marks;

        expect(logHasRect(frames[0]!, '3c64be')).toBe(false);
        expect(logTexts(frames[0]!)).toContain('LIVES 3  WAVE 1  BOIDS 0  [2] STRESS');

        const overCommands = frames[m.restartTap - 1]!;
        const overTexts = logTexts(overCommands);
        expect(overTexts).toContain('GAME OVER - TAP TO RESTART');
        expect(overTexts.join('\n')).not.toContain('PRESS ENTER');
        expect(overTexts.some((text) => text.includes('[2] STRESS'))).toBe(false);
        expect(logHasRect(overCommands, '3c64be')).toBe(true);
        expect(logHasRect(overCommands, 'ffaf3c')).toBe(true);
        expect(logHasRect(overCommands, '8c3232')).toBe(true);

        const restartCommands = frames[m.restartTap]!;
        const restartTexts = logTexts(restartCommands);
        expect(restartTexts).toContain('SCORE 0');
        expect(restartTexts).toContain('LIVES 3  WAVE 1  BOIDS 0');
        expect(restartTexts.join('\n')).not.toContain('GAME OVER');
        expect(restartTexts.join('\n')).not.toContain('[2] STRESS');
        expect(logHasRect(restartCommands, '3c64be')).toBe(true);
        expect(logHasRect(restartCommands, '8c5f1e')).toBe(true);
        expect(logHasRect(restartCommands, 'ffaf3c')).toBe(false);

        // Steering drags up (counter-clockwise, negative) and down (clockwise, positive), then stops.
        const baseline = logHeadings(frames, m.steerBaseline);
        expect(baseline.length).toBeGreaterThan(0);
        const base = baseline.at(-1)!;
        const up = logHeadings(frames, m.steerUp);
        expect(up.length).toBeGreaterThan(0);
        expect(up.at(-1)!).toBeLessThan(base - 0.15);
        const upStop = logHeadings(frames, m.steerUpRelease);
        expectLogStopped(upStop);
        const down = logHeadings(frames, m.steerDown);
        expect(down.length).toBeGreaterThan(0);
        expect(down.at(-1)!).toBeGreaterThan(upStop.at(-1)! + 0.15);
        expectLogStopped(logHeadings(frames, m.steerDownRelease));

        // Steering, thrust and fire held together with three contacts.
        let holdCommands: string[] | undefined;
        for (let frame = m.holdAll.start; frame <= m.holdAll.end; frame++) {
            const entries = frames[frame]!;
            if (
                logHeading(entries) !== null &&
                logHasThrustLine(entries) &&
                logBulletCount(entries) > 0
            ) {
                holdCommands = entries;
                break;
            }
        }
        expect(holdCommands).toBeDefined();
        expect(logHeading(holdCommands!)!).toBeGreaterThan(-Math.PI / 2 + 0.1);
        expect(logHasThrustLine(holdCommands!)).toBe(true);
        expect(logBulletCount(holdCommands!)).toBeGreaterThanOrEqual(1);
        expect(logHasRect(holdCommands!, 'ffaf3c')).toBe(true);
        expect(logHasRect(holdCommands!, 'ff5a5a')).toBe(true);
        expect(logHasRect(holdCommands!, 'dcebff')).toBe(true);
        expect(logHasRect(holdCommands!, '8c5f1e')).toBe(false);

        // Cancelling every contact clears all three actions.
        const cancelCommands = frames[m.cancelAll]!;
        expect(logHasRect(cancelCommands, '8c5f1e')).toBe(true);
        expect(logHasRect(cancelCommands, '8c3232')).toBe(true);
        expect(logHasRect(cancelCommands, '8caaf0')).toBe(true);
        expect(logHasRect(cancelCommands, 'ffaf3c')).toBe(false);
        expect(logHasRect(cancelCommands, 'ff5a5a')).toBe(false);
        expect(logHasRect(cancelCommands, 'dcebff')).toBe(false);
        let previousBullets = logBulletCount(cancelCommands);
        for (let frame = m.afterCancel.start; frame <= m.afterCancel.end; frame++) {
            const entries = frames[frame]!;
            expect(logHasRect(entries, '8c5f1e')).toBe(true);
            expect(logHasRect(entries, '8c3232')).toBe(true);
            expect(logHasRect(entries, '8caaf0')).toBe(true);
            expect(logHasRect(entries, 'ffaf3c')).toBe(false);
            expect(logHasRect(entries, 'ff5a5a')).toBe(false);
            expect(logHasRect(entries, 'dcebff')).toBe(false);
            const bullets = logBulletCount(entries);
            expect(bullets).toBeLessThanOrEqual(previousBullets);
            previousBullets = bullets;
            if (logHeading(entries) !== null) expect(logHasThrustLine(entries)).toBe(false);
        }
        expectLogStopped(logHeadings(frames, m.afterCancel));

        // Moving owned contacts outside their zones keeps steering and thrust, and never fires.
        const slideBefore = logHeadings(frames, m.slideBefore);
        expect(slideBefore.length).toBeGreaterThan(0);
        const slideOutside = logHeadings(frames, m.slideOutside);
        expect(slideOutside.length).toBeGreaterThan(0);
        expect(slideOutside.at(-1)!).toBeGreaterThan(slideBefore.at(-1)! + 0.15);
        for (let frame = m.slideOutside.start; frame <= m.slideOutside.end; frame++) {
            const entries = frames[frame]!;
            expect(logBulletCount(entries)).toBe(0);
            expect(logHasRect(entries, 'ffaf3c')).toBe(true);
            expect(logHasRect(entries, 'dcebff')).toBe(true);
            expect(logHasRect(entries, '8c3232')).toBe(true);
            expect(logHasRect(entries, 'ff5a5a')).toBe(false);
            if (logHeading(entries) !== null) expect(logHasThrustLine(entries)).toBe(true);
        }
        const slideReleaseCommands = frames[m.slideRelease]!;
        expect(logHasRect(slideReleaseCommands, '8c5f1e')).toBe(true);
        expect(logHasRect(slideReleaseCommands, '8caaf0')).toBe(true);
        expect(logHasRect(slideReleaseCommands, 'ffaf3c')).toBe(false);
        expect(logHasRect(slideReleaseCommands, 'dcebff')).toBe(false);

        // A fire tap pressed and released between frames still fires once.
        const tapCommands = frames[m.fireTap]!;
        expect(logBulletCount(tapCommands)).toBe(1);
        expect(logHasRect(tapCommands, '8c3232')).toBe(true);
        expect(logHasRect(tapCommands, 'ff5a5a')).toBe(false);
        for (let frame = m.afterFireTap.start; frame <= m.afterFireTap.end; frame++) {
            const entries = frames[frame]!;
            expect(logBulletCount(entries)).toBeLessThanOrEqual(1);
            expect(logHasRect(entries, 'ff5a5a')).toBe(false);
        }
    });

    it('exits 70 with a fatal status on a trap, after printing frame 0', () => {
        const artifact = buildApp('trap', TRAP_APP, { typeErrors: 'defer' });
        const result = runHeadless(artifact, '\n\n');
        expect(result.status).toBe(70);
        expect(result.lines[0]).toBe('frame 0 done=0 | clear #000000');
        expect(result.stderr).toContain('fatal: deferred-type-error');
        expect(result.stderr).toContain('String');
    });

    const hasDisplay =
        process.platform === 'darwin' || !!process.env.DISPLAY || !!process.env.WAYLAND_DISPLAY;
    if (!hasDisplay)
        console.warn('[game-2d] UNAVAILABLE display: the window-mode smoke case did not run.');
    const windowIt = hasDisplay ? it : it.skip;

    windowIt('window mode opens and runs the direct Input projection app to done', () => {
        const artifact = buildApp('input-projected-window', inputApp(INPUT_STEP));
        const result = runArtifact(artifact, {
            args: [],
            stdin: '',
            environment: { ...process.env },
        });
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        expect(result.status).toBe(0);
    });

    windowIt('window mode runs the empty app to done with LAMINAR_GAME2D_DEBUG=1', () => {
        const artifact = buildApp('empty-debug-window', emptyText);
        const result = runArtifact(artifact, {
            args: [],
            stdin: '',
            environment: gameEnvironment(true),
        });
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        expect(result.status).toBe(0);
    });
});
