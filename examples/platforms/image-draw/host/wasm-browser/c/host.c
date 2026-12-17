/* Browser (Emscripten) image-draw host.
 *
 * JavaScript hands this module the canonical `Input` bytes through `image_draw`. The host
 * owns every canvas behind a `uint64_t` handle (checked bounds, released exactly once) and
 * keeps the last presented frame in `frame`, which JavaScript copies into the page's canvas
 * target. Under the repeatable entry policy one instance serves many draws: a successful or
 * rejected entry leaves it Ready, a fatal outcome poisons it, so `image_draw` discards the
 * instance and the next call creates a fresh one.
 *
 * Status codes returned by `image_draw`: 0 drawn, 2 configuration rejected (diagnostics hold
 * the text), 70 fatal outcome, 71 a canvas was not released.
 */
#include "bindings.h"
#include <emscripten.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef lm_t_e3b365e75d0f0ab84e665918972c8b8c0e59177c507d1427c3ec9a5150914011 lm_rgb;

typedef struct {
    int width;
    int height;
    uint8_t *pixels;
} lm_canvas;

typedef struct {
    int allocated;
    int released;
    uint8_t *frame;
    int frame_width;
    int frame_height;
    char *diagnostics;
    size_t diagnostics_length;
} lm_host_state;

static lm_host_state state;
static lm_host host_table;
static lm_instance *instance;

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
    canvas->pixels = calloc(1, (size_t)width * (size_t)height * 4u);
    if (!canvas->pixels) {
        free(canvas);
        out->status = fail(&out->as.failure, "allocation", "pixel allocation failed");
        return out->status;
    }
    canvas->width = (int)width;
    canvas->height = (int)height;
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
    lm_host_state *host = context;
    *out = (lm_present_outcome){0};
    lm_canvas *canvas = (lm_canvas *)(uintptr_t)handle;
    if (!canvas) {
        out->status = fail(&out->as.failure, "invalid-value", "unknown canvas handle");
        return out->status;
    }
    size_t bytes = (size_t)canvas->width * (size_t)canvas->height * 4u;
    uint8_t *copy = malloc(bytes);
    if (!copy) {
        out->status = fail(&out->as.failure, "allocation", "frame allocation failed");
        return out->status;
    }
    memcpy(copy, canvas->pixels, bytes);
    free(host->frame);
    host->frame = copy;
    host->frame_width = canvas->width;
    host->frame_height = canvas->height;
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
    host->released += 1;
    out->status = LM_STATUS_OK;
    return LM_STATUS_OK;
}

static lm_status host_report(void *context, lm_view text, lm_report_outcome *out) {
    lm_host_state *host = context;
    *out = (lm_report_outcome){0};
    char *grown = realloc(host->diagnostics, host->diagnostics_length + (size_t)text.length + 2u);
    if (!grown) {
        out->status = fail(&out->as.failure, "allocation", "diagnostics allocation failed");
        return out->status;
    }
    host->diagnostics = grown;
    if (host->diagnostics_length) host->diagnostics[host->diagnostics_length++] = '\n';
    if (text.length)
        memcpy(host->diagnostics + host->diagnostics_length, text.data, (size_t)text.length);
    host->diagnostics_length += (size_t)text.length;
    host->diagnostics[host->diagnostics_length] = '\0';
    out->status = LM_STATUS_OK;
    return LM_STATUS_OK;
}

/* Draw one canonical configuration. Returns a status code described above. */
EMSCRIPTEN_KEEPALIVE int image_draw(const uint8_t *bytes, int length) {
    free(state.diagnostics);
    state.diagnostics = NULL;
    state.diagnostics_length = 0;
    state.allocated = 0;
    state.released = 0;
    if (!instance) {
        host_table = (lm_host){
            .context = &state,
            .host_bounds = host_bounds,
            .host_create = host_create,
            .host_put_pixel = host_put_pixel,
            .host_present = host_present,
            .host_release = host_release,
            .host_report = host_report,
        };
        lm_failure failure = {0};
        if (lm_create(&host_table, &instance, &failure) != LM_STATUS_OK) {
            instance = NULL;
            return 70;
        }
    }
    lm_run_input_args args = {.a0 = {bytes, (uint64_t)length}};
    lm_run_input_outcome out = {0};
    lm_status status = app_run_input(instance, &args, &out);
    if (out.owner.release) out.owner.release(out.owner.context);
    if (status != LM_STATUS_OK) {
        /* A fatal outcome poisons the instance: discard it; the next draw starts fresh. */
        lm_destroy(instance);
        instance = NULL;
        return 70;
    }
    if (state.allocated != state.released) return 71;
    return (int)out.as.ok.value;
}

EMSCRIPTEN_KEEPALIVE const uint8_t *image_frame(void) { return state.frame; }
EMSCRIPTEN_KEEPALIVE int image_width(void) { return state.frame_width; }
EMSCRIPTEN_KEEPALIVE int image_height(void) { return state.frame_height; }
EMSCRIPTEN_KEEPALIVE const char *image_diagnostics(void) {
    return state.diagnostics ? state.diagnostics : "";
}
EMSCRIPTEN_KEEPALIVE int image_balance(void) { return state.allocated - state.released; }
EMSCRIPTEN_KEEPALIVE int image_alive(void) { return instance != NULL; }
