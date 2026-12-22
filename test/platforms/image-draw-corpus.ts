// The single conformance corpus for the imageDraw platform (docs/done/platforms-plan-phase5.md,
// stage 6). Every adapter (C, Go and ts-browser) consumes this one table: valid
// configurations with their expected pixels, invalid inputs with their expected codes and paths,
// and the bounds case. Native hosts take a command line and write a PNG; browser hosts take a POJO
// and draw into a 32x24 RGBA surface. The platform's canvas is that fixed size on every adapter.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { MAIN, MODE, SETTINGS } from './image-draw-fixtures.ts';

export { MAIN, MODE, SETTINGS };

export const CANVAS_WIDTH = 32;
export const CANVAS_HEIGHT = 24;

const BG = { r: 16, g: 32, b: 48, a: 255 };
const FG = { r: 200, g: 180, b: 160, a: 255 };
export const BACKGROUND = ['--background', '16,32,48,255'];
export const FOREGROUND = ['--foreground', '200,180,160,255'];
export const BLOCKS = [...BACKGROUND, ...FOREGROUND, '--mode', 'Blocks'];
export const baseConfig = {
    background: BG,
    foreground: FG,
    accent: { tag: 'None' },
    mode: 'Blocks',
};

export type Pojo = Record<string, unknown>;

export type ValidCase = {
    name: string;
    /** Browser configuration. */
    config: Pojo;
    /** Equivalent native command line. */
    args: string[];
    /** SHA-256 of the deterministic PNG both native hosts write (C and Go agree byte for byte). */
    pngHash: string;
    /** SHA-256 of the 32x24 RGBA surface the browser hosts draw (and the decoded native PNG). */
    pixelHash: string;
};

export const validCases: ValidCase[] = [
    {
        name: 'defaults',
        config: baseConfig,
        args: BLOCKS,
        pngHash: '1fc05414aca42b178fe4c4229e806fa04fc2dc8a8c9b62c4257bd5f224eb7842',
        pixelHash: '1dccea0068f9d04c89427d0264cdd5fe0e5085e366fdd702a4890e60572c5197',
    },
    {
        name: 'explicit defaults',
        config: { ...baseConfig, width: 16, height: 12, repeats: 1, border: true, title: 'image' },
        args: [
            ...BLOCKS,
            ...['--width', '16', '--height', '12', '--repeats', '1', '--border', 'true'],
            ...['--title', 'image'],
        ],
        pngHash: '1fc05414aca42b178fe4c4229e806fa04fc2dc8a8c9b62c4257bd5f224eb7842',
        pixelHash: '1dccea0068f9d04c89427d0264cdd5fe0e5085e366fdd702a4890e60572c5197',
    },
    {
        name: 'stripes',
        config: { ...baseConfig, mode: 'Stripes', width: 20, height: 10 },
        args: [
            ...BACKGROUND,
            ...FOREGROUND,
            ...['--mode', 'Stripes', '--width', '20', '--height', '10'],
        ],
        pngHash: 'caa3e047cb6b8ad491f9c1925cb354e723510342e36d63df8ef79c4f59e0cfb6',
        pixelHash: 'e70974b1efa52c3005b123e6cdbface53a8c73e846587f31e5f9b85bb3801581',
    },
    {
        name: 'option accent',
        config: { ...baseConfig, accent: { tag: 'Some', value: { r: 250, g: 10, b: 20, a: 255 } } },
        args: [...BLOCKS, '--accent', '250,10,20,255'],
        pngHash: '0f4f576e433514c2d4effdc9578c0db32f66fdccc0ddec314fa9cb3b72a6c61c',
        pixelHash: '82a336340699500e76a37676bc9c86914d2f0852bcd7c2ef4a30fed86da2a125',
    },
    {
        name: 'out of bounds handled',
        config: { ...baseConfig, width: 200 },
        args: [...BLOCKS, '--width', '200'],
        pngHash: '331fe25626cd99df11d05b53d2a87fcc444908dfde68bca031994d7c9ba38702',
        pixelHash: '3a34d72732ba52d5c3829b2717cde0b9f61a7117707e66ebfc85bf2b18aeb6ce',
    },
];

export type InvalidCase = {
    name: string;
    /** Native command line, when the case is expressible as text. */
    args?: string[];
    /** Browser configuration, when the case is expressible as a POJO. */
    config?: unknown;
    /** `code:path` the native CLI prints on stderr. */
    cli?: string;
    /** `code:path` of the first browser validation error. */
    pojo?: string;
};

// Text parsing and typed JSON are different front ends over one decoder: the codes agree except
// where a front end owns the failure (`canonical-integer` for text, `type` for JSON).
export const invalidCases: InvalidCase[] = [
    {
        name: 'missing required',
        args: [...BACKGROUND, ...FOREGROUND],
        config: { background: BG, foreground: FG },
        cli: 'missing:mode',
        pojo: 'missing:mode',
    },
    {
        name: 'unknown field',
        args: [...BLOCKS, '--bogus', '1'],
        config: { ...baseConfig, bogus: 1 },
        cli: 'unknown:bogus',
        pojo: 'unknown:bogus',
    },
    {
        name: 'out of range',
        args: [...BLOCKS, '--width', '300'],
        config: { ...baseConfig, width: 300 },
        cli: 'integer-range:width',
        pojo: 'integer-range:width',
    },
    {
        name: 'negative unsigned',
        args: [...BLOCKS, '--width', '-1'],
        config: { ...baseConfig, width: -1 },
        cli: 'canonical-integer:width',
        pojo: 'integer-range:width',
    },
    {
        name: 'enum case',
        args: [...BACKGROUND, ...FOREGROUND, '--mode', 'Wide'],
        config: { ...baseConfig, mode: 'Wide' },
        cli: 'enum-case:mode',
        pojo: 'enum-case:mode',
    },
    {
        name: 'bad record channel',
        args: ['--background', '1,2,300,255', ...FOREGROUND, '--mode', 'Blocks'],
        config: { ...baseConfig, background: { ...BG, b: 300 } },
        cli: 'integer-range:background.b',
        pojo: 'integer-range:background.b',
    },
    // Command-line only.
    {
        name: 'duplicate flag',
        args: [...BACKGROUND, ...BACKGROUND, ...FOREGROUND, '--mode', 'Blocks'],
        cli: 'duplicate:background',
    },
    { name: 'bool token', args: [...BLOCKS, '--border', 'yes'], cli: 'bool-token:border' },
    {
        name: 'record arity',
        args: ['--background', '1,2,3', ...FOREGROUND, '--mode', 'Blocks'],
        cli: 'record-arity:background',
    },
    {
        name: 'canonical integer',
        args: [...BLOCKS, '--width', '01'],
        cli: 'canonical-integer:width',
    },
    { name: 'missing flag value', args: [...BLOCKS, '--width'], cli: 'missing-value:width' },
    // POJO only.
    { name: 'bool type', config: { ...baseConfig, border: 'yes' }, pojo: 'type:border' },
    { name: 'not a record', config: 7, pojo: 'shape:' },
];

export const cliInvalid = () => invalidCases.filter((c) => c.args && c.cli);
export const pojoInvalid = () => invalidCases.filter((c) => c.config !== undefined && c.pojo);

/** The surface the browser products draw into. */
export type Surface = {
    width: number;
    height: number;
    put(x: number, y: number, rgba: number[]): void;
};

export function surface(): { pixels: Uint8Array; target: Surface } {
    const pixels = new Uint8Array(CANVAS_WIDTH * CANVAS_HEIGHT * 4);
    return {
        pixels,
        target: {
            width: CANVAS_WIDTH,
            height: CANVAS_HEIGHT,
            put(x, y, rgba) {
                pixels.set(rgba, (y * CANVAS_WIDTH + x) * 4);
            },
        },
    };
}

/** Decode the deterministic 8-bit RGBA, filter-0 PNG the native hosts write. */
export function decodePng(png: Buffer): Uint8Array {
    let at = 8;
    let width = 0;
    let height = 0;
    const data: Buffer[] = [];
    while (at < png.length) {
        const length = png.readUInt32BE(at);
        const type = png.toString('latin1', at + 4, at + 8);
        const body = png.subarray(at + 8, at + 8 + length);
        if (type === 'IHDR') {
            width = body.readUInt32BE(0);
            height = body.readUInt32BE(4);
        } else if (type === 'IDAT') data.push(body);
        at += 12 + length;
    }
    const raw = inflateSync(Buffer.concat(data));
    const rgba = new Uint8Array(width * height * 4);
    const stride = width * 4 + 1;
    for (let y = 0; y < height; y++) {
        if (raw[y * stride] !== 0) throw Error('image-draw PNG rows must use filter 0');
        rgba.set(raw.subarray(y * stride + 1, (y + 1) * stride), y * width * 4);
    }
    return rgba;
}

export type WorkspaceOptions = {
    settings?: string;
    main?: string;
    mode?: string;
    manifest?: (json: any) => void;
    /** Extra application modules, by file name (for example `Token.lm`). */
    extra?: Record<string, string>;
};

/** A private copy of the example package and an application under one temporary root. */
export function createWorkspace(options: WorkspaceOptions = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-image-draw-')));
    cpSync(join(import.meta.dir, '../../examples/platforms/image-draw'), join(root, 'pf'), {
        recursive: true,
        filter: (path) => !/(^|[\\/])laminar_generated($|[\\/])/.test(path),
    });
    mkdirSync(join(root, 'app'));
    writeFileSync(join(root, 'app/Mode.lm'), options.mode ?? MODE);
    writeFileSync(join(root, 'app/Settings.lm'), options.settings ?? SETTINGS);
    const file = join(root, 'app/main.lm');
    writeFileSync(file, options.main ?? MAIN);
    for (const [name, text] of Object.entries(options.extra ?? {}))
        writeFileSync(join(root, 'app', name), text);
    if (options.manifest) {
        const path = join(root, 'pf/platform.json');
        const json = JSON.parse(readFileSync(path, 'utf8'));
        options.manifest(json);
        writeFileSync(path, JSON.stringify(json));
    }
    return { root, file, text: readFileSync(file, 'utf8') };
}

/** Rewrite the application sources of an existing workspace (the package copy is untouched). */
export function rewriteWorkspace(
    made: ReturnType<typeof createWorkspace>,
    options: Pick<WorkspaceOptions, 'settings' | 'main' | 'mode' | 'extra'>,
): { text: string } {
    writeFileSync(join(made.root, 'app/Mode.lm'), options.mode ?? MODE);
    writeFileSync(join(made.root, 'app/Settings.lm'), options.settings ?? SETTINGS);
    for (const [name, text] of Object.entries(options.extra ?? {}))
        writeFileSync(join(made.root, 'app', name), text);
    const text = options.main ?? MAIN;
    writeFileSync(made.file, text);
    return { text };
}
