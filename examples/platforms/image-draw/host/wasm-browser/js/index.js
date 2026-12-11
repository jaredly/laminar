// The browser module for the wasm-browser adapter. `createImageDraw()` instantiates the
// Emscripten module once; the returned `draw` validates a plain configuration with the
// generated schema module, encodes the canonical transport bytes, and calls the C host's
// `image_draw`. The module serves many draws (repeatable entry): rejected and successful
// calls leave it ready, and a fatal outcome makes the host discard the poisoned instance.
import createLaminarModule from './program.js';
import { decodeConfigInput, descriptor, encodeInput } from './schema/config.js';
import { formModelFor } from './form.js';

export { descriptor };

/** The configuration form, derived from the generated descriptor and its doc comments. */
export const formModel = () => formModelFor(descriptor);

/** Validate a plain object against the generated schema; errors carry code and path. */
export function validate(input) {
    const result = decodeConfigInput(input);
    return result.ok ? { ok: true, value: result.value } : { ok: false, errors: result.errors };
}

/**
 * Instantiate the Wasm module. `target` for `draw` is `{ width, height, put(x, y, rgba) }`.
 * @param {object} [options] Passed to the Emscripten module factory (e.g. `locateFile`).
 */
export async function createImageDraw(options = {}) {
    const module = await createLaminarModule(options);
    const text = (pointer) => module.UTF8ToString(pointer);

    function draw(target, config) {
        const encoded = encodeInput(config);
        if (!encoded.ok) return { ok: false, kind: 'invalid', errors: encoded.errors };
        const bytes = encoded.bytes;
        const buffer = module._malloc(bytes.length || 1);
        try {
            module.HEAPU8.set(bytes, buffer);
            const status = module._image_draw(buffer, bytes.length);
            if (status === 70)
                return {
                    ok: false,
                    kind: 'fatal',
                    message: 'the program stopped with a fatal outcome',
                };
            if (status === 71)
                return { ok: false, kind: 'fatal', message: 'a canvas was not released' };
            if (status !== 0)
                return {
                    ok: false,
                    kind: 'rejected',
                    status,
                    message: text(module._image_diagnostics()),
                };
            const width = module._image_width();
            const height = module._image_height();
            if (target.width < width || target.height < height)
                return {
                    ok: false,
                    kind: 'fatal',
                    message: `canvas target ${target.width}x${target.height} is smaller than the ${width}x${height} frame`,
                };
            const frame = module._image_frame();
            const pixels = module.HEAPU8.subarray(frame, frame + width * height * 4);
            for (let y = 0; y < height; y++)
                for (let x = 0; x < width; x++) {
                    const at = (y * width + x) * 4;
                    target.put(x, y, [pixels[at], pixels[at + 1], pixels[at + 2], pixels[at + 3]]);
                }
            return { ok: true };
        } finally {
            module._free(buffer);
        }
    }

    return { draw, validate, formModel, alive: () => module._image_alive() === 1 };
}
