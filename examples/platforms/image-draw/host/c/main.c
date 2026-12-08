/* Native image-draw host.
 *
 * argv[1..] is forwarded to `app_run_args` as one NUL-separated UTF-8 string; a NUL byte cannot
 * occur inside a POSIX argument, so this loses nothing. The host owns every canvas allocation
 * behind a `uint64_t` handle, checks coordinates in `host_put_pixel`, and writes the raw RGBA
 * buffer during `host_present`. Release frees exactly once; `main` verifies that before exiting.
 *
 * Output policy: `host_present` writes the raw (not PNG-encoded) `width * height * 4` RGBA buffer
 * to `LAMINAR_IMAGE_OUTPUT` when that variable is set, otherwise to stdout. The platform fixes
 * the canvas at 32 x 24, so the buffer is always 3072 bytes.
 */
#include "bindings.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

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

static lm_status fail(lm_failure *failure, const char *code, const char *message) {
    failure->code = code;
    failure->message = message;
    return LM_STATUS_FATAL;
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

static lm_status host_put_pixel(
    void *context,
    uint64_t handle,
    int64_t x,
    int64_t y,
    const lm_rgb *rgb,
    lm_put_pixel_outcome *out
) {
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
    size_t bytes = (size_t)canvas->width * (size_t)canvas->height * 4u;
    const char *path = getenv("LAMINAR_IMAGE_OUTPUT");
    if (!path || !*path) {
        if (fwrite(canvas->pixels, 1, bytes, stdout) != bytes || fflush(stdout) == EOF) {
            out->status = fail(&out->as.failure, "output", "failed to write the image");
            return out->status;
        }
    } else {
        FILE *file = fopen(path, "wb");
        if (!file) {
            out->status = fail(&out->as.failure, "output", "failed to open the output path");
            return out->status;
        }
        size_t written = fwrite(canvas->pixels, 1, bytes, file);
        if (fclose(file) != 0 || written != bytes) {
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
