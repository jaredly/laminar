/* Native image-draw host.
 *
 * argv[1..] is forwarded to `app_run_args` as one NUL-separated UTF-8 string; a NUL byte cannot
 * occur inside a POSIX argument, so this loses nothing. The host owns every canvas allocation
 * behind a `uint64_t` handle, checks coordinates in `host_put_pixel`, and writes the raw RGBA
 * buffer during `host_present`. Release frees exactly once; `main` verifies that before exiting.
 *
 * Output policy: `host_present` writes a deterministic PNG (8-bit RGBA, filter 0 rows,
 * uncompressed "stored" deflate blocks, so no compression library is needed) to
 * `LAMINAR_IMAGE_OUTPUT` when that variable is set; the Go host emits byte-identical files, so
 * conformance tests compare one hash. Without the variable the image goes to the terminal as
 * base64 (iTerm2 inline protocol).
 */
#include "bindings.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

typedef lm_t_e3b365e75d0f0ab84e665918972c8b8c0e59177c507d1427c3ec9a5150914011 lm_rgb;

typedef struct {
    int width;
    int height;
    uint8_t *pixels;
} lm_canvas;

typedef struct {
    lm_canvas *live;
    int allocated;
    int released;
} lm_host_state;

int lm_canvas_display(const lm_canvas *canvas);
uint8_t *lm_canvas_to_bmp(const lm_canvas *canvas);
uint64_t calc_bmp_size(const lm_canvas *canvas);
uint8_t *lm_canvas_to_png(const lm_canvas *canvas, size_t *length);

static lm_status fail(lm_failure *failure, const char *code, const char *message) {
    failure->code = code;
    failure->message = message;
    return LM_STATUS_FATAL;
}

static lm_status host_bounds(void *context, uint64_t handle, lm_bounds_outcome *out) {
    (void)context;
    *out = (lm_bounds_outcome){0};
    lm_canvas *canvas = (lm_canvas *)(uintptr_t)handle;
    if (!canvas) {
        out->status = fail(&out->as.failure, "invalid-value", "unknown canvas handle");
        return out->status;
    }
    out->as.ok.value.f_7769647468 = canvas->width;   /* width */
    out->as.ok.value.f_686569676874 = canvas->height; /* height */
    out->status = LM_STATUS_OK;
    return LM_STATUS_OK;
}

static lm_status host_create(void *context, int64_t width, int64_t height, lm_create_outcome *out) {
    lm_host_state *host = context;
    *out = (lm_create_outcome){0};
    if (width <= 0 || height <= 0 || width > 4096 || height > 4096) {
        out->status = fail(&out->as.failure, "invalid-value", "canvas dimensions must be positive");
        return out->status;
    }
    lm_canvas *canvas = calloc(1, sizeof *canvas);
    if (!canvas) {
        out->status = fail(&out->as.failure, "allocation", "canvas allocation failed");
        return out->status;
    }
    size_t bytes = (size_t)width * (size_t)height * 4u;
    canvas->pixels = calloc(1, bytes);
    if (!canvas->pixels) {
        free(canvas);
        out->status = fail(&out->as.failure, "allocation", "pixel allocation failed");
        return out->status;
    }
    canvas->width = (int)width;
    canvas->height = (int)height;
    host->live = canvas;
    host->allocated += 1;
    out->status = LM_STATUS_OK;
    out->as.ok.value = (uint64_t)(uintptr_t)canvas;
    return LM_STATUS_OK;
}

static lm_status host_put_pixel(void *context, uint64_t handle, int64_t x, int64_t y,
                                const lm_rgb *rgb, lm_put_pixel_outcome *out) {
    (void)context;
    *out = (lm_put_pixel_outcome){0};
    lm_canvas *canvas = (lm_canvas *)(uintptr_t)handle;
    if (!canvas) {
        out->status = fail(&out->as.failure, "invalid-value", "unknown canvas handle");
        return out->status;
    }
    if (x < 0 || y < 0 || x >= canvas->width || y >= canvas->height) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* OutOfBounds */
        out->as.declared.error.as.c1.v0.f_78 = x;
        out->as.declared.error.as.c1.v0.f_79 = y;
        return out->status;
    }
    size_t at = ((size_t)y * (size_t)canvas->width + (size_t)x) * 4u;
    canvas->pixels[at + 0] = rgb->f_72; /* r */
    canvas->pixels[at + 1] = rgb->f_67; /* g */
    canvas->pixels[at + 2] = rgb->f_62; /* b */
    canvas->pixels[at + 3] = rgb->f_61; /* a */
    out->status = LM_STATUS_OK;
    return LM_STATUS_OK;
}

static lm_status host_present(void *context, uint64_t handle, lm_present_outcome *out) {
    (void)context;
    *out = (lm_present_outcome){0};
    lm_canvas *canvas = (lm_canvas *)(uintptr_t)handle;
    if (!canvas) {
        out->status = fail(&out->as.failure, "invalid-value", "unknown canvas handle");
        return out->status;
    }
    const char *path = getenv("LAMINAR_IMAGE_OUTPUT");
    if (!path || !*path) {
        if (lm_canvas_display(canvas) != 1) {
            out->status = fail(&out->as.failure, "output", "failed to write the image");
            return out->status;
        }
    } else {
        FILE *file = fopen(path, "wb");
        if (!file) {
            out->status = fail(&out->as.failure, "output", "failed to open the output path");
            return out->status;
        }
        size_t length = 0;
        uint8_t *png = lm_canvas_to_png(canvas, &length);
        size_t written = png ? fwrite(png, 1, length, file) : 0;
        free(png);
        if (!png || fclose(file) != 0 || written != length) {
            out->status = fail(&out->as.failure, "output", "failed to write the image");
            return out->status;
        }
    }
    out->status = LM_STATUS_OK;
    return LM_STATUS_OK;
}

static lm_status host_release(void *context, uint64_t handle, lm_release_outcome *out) {
    lm_host_state *host = context;
    *out = (lm_release_outcome){0};
    lm_canvas *canvas = (lm_canvas *)(uintptr_t)handle;
    if (!canvas) {
        out->status = fail(&out->as.failure, "invalid-value", "unknown canvas handle");
        return out->status;
    }
    free(canvas->pixels);
    free(canvas);
    if (host->live == canvas) host->live = NULL;
    host->released += 1;
    out->status = LM_STATUS_OK;
    return LM_STATUS_OK;
}

static lm_status host_report(void *context, lm_view text, lm_report_outcome *out) {
    (void)context;
    *out = (lm_report_outcome){0};
    if (text.length != 0 && fwrite(text.data, 1, (size_t)text.length, stderr) != text.length) {
        out->status = fail(&out->as.failure, "output", "failed to write diagnostics");
        return out->status;
    }
    if (fputc('\n', stderr) == EOF || fflush(stderr) == EOF) {
        out->status = fail(&out->as.failure, "output", "failed to write diagnostics");
        return out->status;
    }
    out->status = LM_STATUS_OK;
    return LM_STATUS_OK;
}

/* Join argv[1..] with NUL separators, as one UTF-8 byte view. */
static char *join_arguments(int argc, char **argv, size_t *length) {
    size_t total = 0;
    for (int index = 1; index < argc; index++)
        total += strlen(argv[index]) + (index > 1 ? 1u : 0u);
    char *joined = malloc(total ? total : 1u);
    if (!joined) return NULL;
    size_t at = 0;
    for (int index = 1; index < argc; index++) {
        if (index > 1) joined[at++] = '\0';
        size_t size = strlen(argv[index]);
        memcpy(joined + at, argv[index], size);
        at += size;
    }
    *length = total;
    return joined;
}

int main(int argc, char **argv) {
    size_t length = 0;
    char *joined = join_arguments(argc, argv, &length);
    if (!joined) return 70;

    lm_host_state state = {0};
    lm_host host = {
        .context = &state,
        .host_bounds = host_bounds,
        .host_create = host_create,
        .host_put_pixel = host_put_pixel,
        .host_present = host_present,
        .host_release = host_release,
        .host_report = host_report,
    };
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) {
        free(joined);
        return 70;
    }
    lm_run_args_args args = {.a0 = {(const uint8_t *)joined, (uint64_t)length}};
    lm_run_args_outcome out = {0};
    lm_status status = app_run_args(instance, &args, &out);
    if (out.owner.release) out.owner.release(out.owner.context);
    if (lm_destroy(instance) != LM_STATUS_OK) {
        free(joined);
        return 70;
    }
    free(joined);
    // A fatal outcome maps to 70, matching the Go host. Release parity is checked only after a
    // completed entry, so an unreleased canvas is reported as 71 rather than a generic failure.
    if (status != LM_STATUS_OK) return 70;
    if (state.allocated != state.released) return 71;
    return (int)out.as.ok.value;
}

static void lm_write_u16(uint8_t *p, uint16_t v) {
    p[0] = v;
    p[1] = v >> 8;
}

static void lm_write_u32(uint8_t *p, uint32_t v) {
    p[0] = v;
    p[1] = v >> 8;
    p[2] = v >> 16;
    p[3] = v >> 24;
}

static char *lm_base64_encode(const uint8_t *data, size_t len) {
    static const char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
                                "abcdefghijklmnopqrstuvwxyz"
                                "0123456789+/";

    size_t groups = len / 3 + (len % 3 != 0);

    if (groups > (SIZE_MAX - 1) / 4) return NULL;

    size_t out_len = groups * 4;
    char *out = malloc(out_len + 1);

    if (!out) return NULL;

    size_t j = 0;

    for (size_t i = 0; i < len;) {
        size_t remaining = len - i;

        uint32_t a = data[i++];
        uint32_t b = remaining > 1 ? data[i++] : 0;
        uint32_t c = remaining > 2 ? data[i++] : 0;

        uint32_t v = (a << 16) | (b << 8) | c;

        out[j++] = table[(v >> 18) & 63];
        out[j++] = table[(v >> 12) & 63];
        out[j++] = remaining > 1 ? table[(v >> 6) & 63] : '=';
        out[j++] = remaining > 2 ? table[v & 63] : '=';
    }

    out[j] = '\0';
    return out;
}

uint64_t calc_bmp_size(const lm_canvas *canvas) {
    uint64_t w = canvas->width;
    uint64_t h = canvas->height;

    /* Each row must be aligned to 4 bytes. */
    uint64_t stride = (w * 3 + 3) & ~UINT64_C(3);
    uint64_t image_size = stride * h;
    uint64_t file_size = 54 + image_size;
    return file_size;
}

uint8_t *lm_canvas_to_bmp(const lm_canvas *canvas) {
    if (!canvas || !canvas->pixels || canvas->width <= 0 || canvas->height <= 0) return NULL;

    uint64_t w = canvas->width;
    uint64_t h = canvas->height;

    /* Each row must be aligned to 4 bytes. */
    uint64_t stride = (w * 3 + 3) & ~UINT64_C(3);
    uint64_t image_size = stride * h;
    uint64_t file_size = 54 + image_size;

    if (file_size > UINT32_MAX || file_size > SIZE_MAX || w * h > SIZE_MAX / 4) return NULL;

    uint8_t *bmp = calloc(1, (size_t)file_size);

    if (!bmp) return NULL;

    /* BMP file header (14 bytes). */
    bmp[0] = 'B';
    bmp[1] = 'M';

    lm_write_u32(bmp + 2, (uint32_t)file_size);
    lm_write_u32(bmp + 10, 54);

    /* BITMAPINFOHEADER (40 bytes). */
    lm_write_u32(bmp + 14, 40);
    lm_write_u32(bmp + 18, (uint32_t)w);
    lm_write_u32(bmp + 22, (uint32_t)h);
    lm_write_u16(bmp + 26, 1);
    lm_write_u16(bmp + 28, 24);
    lm_write_u32(bmp + 30, 0);
    lm_write_u32(bmp + 34, (uint32_t)image_size);

    /* Write bottom-up BGR pixels. */
    for (size_t y = 0; y < h; y++) {
        const uint8_t *src = canvas->pixels + (h - 1 - y) * w * 4;

        uint8_t *dst = bmp + 54 + y * stride;

        for (size_t x = 0; x < w; x++) {
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];

            src += 4;
            dst += 3;
        }
    }

    return bmp;
}

/* Deterministic PNG: 8-bit RGBA, filter-0 rows, stored (uncompressed) deflate
 * blocks and no compression library. The Go host emits byte-identical files,
 * so conformance compares one hash per configuration. */

static void lm_write_u32be(uint8_t *p, uint32_t v) {
    p[0] = v >> 24;
    p[1] = v >> 16;
    p[2] = v >> 8;
    p[3] = v;
}

static uint32_t lm_crc32(const uint8_t *data, size_t length) {
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < length; i++) {
        crc ^= data[i];
        for (int bit = 0; bit < 8; bit++)
            crc = (crc & 1u) ? ((crc >> 1) ^ 0xEDB88320u) : (crc >> 1);
    }
    return crc ^ 0xFFFFFFFFu;
}

static uint32_t lm_adler32(const uint8_t *data, size_t length) {
    uint32_t a = 1u, b = 0u;
    for (size_t i = 0; i < length; i++) {
        a = (a + data[i]) % 65521u;
        b = (b + a) % 65521u;
    }
    return (b << 16) | a;
}

static void lm_png_chunk(uint8_t **cursor, const char *type, const uint8_t *data, size_t length) {
    uint8_t *out = *cursor;
    lm_write_u32be(out, (uint32_t)length);
    memcpy(out + 4, type, 4);
    if (length) memcpy(out + 8, data, length);
    lm_write_u32be(out + 8 + length, lm_crc32(out + 4, 4 + length));
    *cursor = out + 12 + length;
}

uint8_t *lm_canvas_to_png(const lm_canvas *canvas, size_t *length) {
    if (!canvas || !canvas->pixels || canvas->width <= 0 || canvas->height <= 0) return NULL;
    size_t width = (size_t)canvas->width;
    size_t height = (size_t)canvas->height;
    size_t raw = height * (1 + width * 4);
    size_t blocks = (raw + 65534) / 65535;
    if (blocks == 0) blocks = 1;
    size_t zlib = 2 + blocks * 5 + raw + 4;
    /* signature + IHDR chunk + IDAT chunk + IEND chunk */
    size_t total = 8 + 25 + (12 + zlib) + 12;
    uint8_t *png = calloc(1, total);
    uint8_t *rows = calloc(1, raw);
    uint8_t *stream = calloc(1, zlib);
    if (!png || !rows || !stream) {
        free(png);
        free(rows);
        free(stream);
        return NULL;
    }
    size_t at = 0;
    for (size_t y = 0; y < height; y++) {
        rows[at++] = 0; /* filter: none */
        for (size_t x = 0; x < width; x++) {
            const uint8_t *pixel = canvas->pixels + (y * width + x) * 4;
            rows[at++] = pixel[0];
            rows[at++] = pixel[1];
            rows[at++] = pixel[2];
            rows[at++] = pixel[3];
        }
    }
    const uint8_t signature[8] = {0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};
    memcpy(png, signature, 8);
    uint8_t *cursor = png + 8;
    uint8_t ihdr[13];
    lm_write_u32be(ihdr, (uint32_t)width);
    lm_write_u32be(ihdr + 4, (uint32_t)height);
    ihdr[8] = 8;  /* bit depth */
    ihdr[9] = 6;  /* color type: RGBA */
    ihdr[10] = 0; /* compression: deflate */
    ihdr[11] = 0; /* filter: none */
    ihdr[12] = 0; /* interlace: none */
    lm_png_chunk(&cursor, "IHDR", ihdr, 13);
    stream[0] = 0x78;
    stream[1] = 0x01;
    size_t z = 2;
    size_t done = 0;
    for (size_t block = 0; block < blocks; block++) {
        size_t take = raw - done;
        if (take > 65535) take = 65535;
        /* One header byte: BFINAL, then BTYPE=00 (stored). */
        stream[z++] = (uint8_t)((done + take >= raw) ? 1 : 0);
        /* LEN and NLEN are little-endian u16. */
        lm_write_u16(stream + z, (uint16_t)take);
        z += 2;
        lm_write_u16(stream + z, (uint16_t)(~take));
        z += 2;
        memcpy(stream + z, rows + done, take);
        z += take;
        done += take;
    }
    lm_write_u32be(stream + z, lm_adler32(rows, raw));
    lm_png_chunk(&cursor, "IDAT", stream, zlib);
    lm_png_chunk(&cursor, "IEND", NULL, 0);
    free(rows);
    free(stream);
    *length = (size_t)(cursor - png);
    return png;
}

int lm_canvas_display(const lm_canvas *canvas) {
    uint8_t *bmp = lm_canvas_to_bmp(canvas);

    char *encoded = lm_base64_encode(bmp, calc_bmp_size(canvas));
    free(bmp);

    if (!encoded) return 0;

    // iTerm2 image encoding
    printf("\033]1337;File=inline=1:%s\007\n", encoded);
    fflush(stdout);

    free(encoded);
    return 1;
}