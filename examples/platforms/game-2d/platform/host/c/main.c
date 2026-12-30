/* SDL2 C host for local:game-2d.
 *
 * The host owns one non-resizable window, a blend-enabled accelerated renderer, the event queue,
 * the frame clock and the application's State value. Each frame it clears the target to opaque
 * black, calls `platform_start` (frame 0) or pumps SDL events into an Input and calls
 * `platform_step` (later frames), presents the frame, and stops after the frame in which `done` is
 * true or `quit` is set. Hosted Draw operations render immediately into the current target, so call
 * order is draw order.
 *
 * `platform_step` updates the state where it is, in the host's own variable (boundary ABI 3).
 * docs/host-invariants.md says what the host has to keep true of the program's values.
 *
 * Input state keeps the name rules in plain functions (`input_key_down`, `input_mouse_up`, ...)
 * that take names, not SDL events, so the headless scripted mode (`--headless --script <file>`)
 * drives the same state without touching SDL: draw operations append normalized entries to a
 * per-frame log and each presented frame prints one line (`frame <n> done=<0|1> | <entries>`).
 *
 * Exit codes: 0 on done/quit; 1 on SDL init/window/renderer failure or a bad script; 70 on a
 * fatal program status or a host invariant violation.
 */
#define SDL_MAIN_HANDLED
#include <SDL.h>
#include "./laminar_generated/bindings.h"
#include <ctype.h>
#include <errno.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* The state is the application's own type, so the host never names it. */
typedef __typeof__(((lm_platform_start_outcome *)0)->as.ok.value.item0) app_state;

#define PI 3.14159265358979323846
#define KEY_NAME_MAX 16
#define CIRCLE_SEGMENTS_MIN 12
#define CIRCLE_SEGMENTS_MAX 256

/* ---- failure helpers ----------------------------------------------------------------------- */

static void print_failure(const lm_failure *failure) {
    const char *code = (failure != NULL && failure->code != NULL) ? failure->code : "unknown";
    const char *message =
        (failure != NULL && failure->message != NULL) ? failure->message : "unknown failure";
    fprintf(stderr, "fatal: %s: %s\n", code, message);
}

static void host_oom(void) {
    fprintf(stderr, "fatal: host-fault: out of memory\n");
    exit(70);
}

/* ---- host state and drawing ---------------------------------------------------------------- */

typedef struct {
    SDL_Window *window;
    SDL_Renderer *renderer;
    int frame_active;
    int headless;
    char *log;
    size_t log_len;
    size_t log_cap;
} host_state;

/* ---- headless draw log --------------------------------------------------------------------- */

static void log_reserve(host_state *host, size_t extra) {
    size_t needed = host->log_len + extra + 1;
    if (needed <= host->log_cap) return;
    size_t next = host->log_cap == 0 ? 256 : host->log_cap;
    while (next < needed) next *= 2;
    char *grown = realloc(host->log, next);
    if (grown == NULL) host_oom();
    host->log = grown;
    host->log_cap = next;
}

static void log_appendf(host_state *host, const char *format, ...) {
    va_list args;
    va_start(args, format);
    va_list copy;
    va_copy(copy, args);
    int needed = vsnprintf(NULL, 0, format, copy);
    va_end(copy);
    if (needed < 0) host_oom();
    log_reserve(host, (size_t)needed);
    (void)vsnprintf(host->log + host->log_len, host->log_cap - host->log_len, format, args);
    va_end(args);
    host->log_len += (size_t)needed;
}

static void log_clear(host_state *host) {
    host->log_len = 0;
    if (host->log != NULL) host->log[0] = '\0';
}

static void log_separator(host_state *host) {
    if (host->log_len > 0) log_appendf(host, "; ");
}

static void log_entry_prefix(host_state *host, const char *op, int skipped) {
    log_separator(host);
    log_appendf(host, "%s%s ", skipped ? "skip " : "", op);
}

#define LOG_COLOR_ARGS(color) (unsigned)(color).r, (unsigned)(color).g, (unsigned)(color).b

/* A draw operation has no result to fill in. It fails only if the host itself is wrong. */
#define DRAW_BEGIN(host_ptr, out) \
    do { \
        if (!(host_ptr)->frame_active) { \
            (out)->as.failure = (lm_failure){"host-fault", "draw outside active frame"}; \
            return LM_STATUS_FATAL; \
        } \
    } while (0)

/* The ABI requires every callback. The SDL loop uses the three native entries. */
static const lm_failure browser_only = {
    "host-fault", "browser frame operations require the web editor"
};

static lm_status configure_browser(
    void *context, lm_Driver_Config config, lm_driver_configure_browser_outcome *out
) {
    (void)context;
    (void)config;
    out->as.failure = browser_only;
    return LM_STATUS_FATAL;
}

static lm_status next_browser_frame(void *context, lm_driver_next_browser_frame_outcome *out) {
    (void)context;
    out->as.failure = browser_only;
    return LM_STATUS_FATAL;
}

static SDL_Color to_sdl_color(lm_Draw_Color color) {
    SDL_Color out;
    out.r = *lm_Draw_Color_at_r(&color);
    out.g = *lm_Draw_Color_at_g(&color);
    out.b = *lm_Draw_Color_at_b(&color);
    out.a = *lm_Draw_Color_at_a(&color);
    return out;
}

static void set_draw_color(SDL_Renderer *renderer, SDL_Color c) {
    (void)SDL_SetRenderDrawColor(renderer, c.r, c.g, c.b, c.a);
}

static SDL_Vertex make_vertex(double x, double y, SDL_Color color) {
    SDL_Vertex v;
    v.position.x = (float)x;
    v.position.y = (float)y;
    v.color = color;
    v.tex_coord.x = 0.0f;
    v.tex_coord.y = 0.0f;
    return v;
}

static int points_finite(double x1, double y1, double x2, double y2) {
    return isfinite(x1) && isfinite(y1) && isfinite(x2) && isfinite(y2);
}

/* Segment count for circles: about one segment per 6 logical pixels of circumference, clamped. */
static int circle_segments(double radius) {
    double estimate = ceil(2.0 * PI * radius / 6.0);
    if (!(estimate > (double)CIRCLE_SEGMENTS_MIN)) return CIRCLE_SEGMENTS_MIN;
    if (estimate > (double)CIRCLE_SEGMENTS_MAX) return CIRCLE_SEGMENTS_MAX;
    return (int)estimate;
}

/* A line of positive thickness is a four-vertex quad built around the segment's perpendicular.
 * A zero-length line draws a thickness x thickness square centered on the point. */
static void render_thick_line(SDL_Renderer *renderer, double x1, double y1, double x2, double y2,
                              double thickness, SDL_Color c) {
    double dx = x2 - x1;
    double dy = y2 - y1;
    double length = hypot(dx, dy);
    if (!(length > 0.0)) {
        SDL_FRect dot;
        dot.x = (float)(x1 - thickness / 2.0);
        dot.y = (float)(y1 - thickness / 2.0);
        dot.w = (float)thickness;
        dot.h = (float)thickness;
        set_draw_color(renderer, c);
        (void)SDL_RenderFillRectF(renderer, &dot);
        return;
    }
    double half = thickness / 2.0;
    double nx = -dy / length * half;
    double ny = dx / length * half;
    SDL_Vertex vertices[4];
    vertices[0] = make_vertex(x1 + nx, y1 + ny, c);
    vertices[1] = make_vertex(x1 - nx, y1 - ny, c);
    vertices[2] = make_vertex(x2 - nx, y2 - ny, c);
    vertices[3] = make_vertex(x2 + nx, y2 + ny, c);
    int indices[6] = {0, 1, 2, 0, 2, 3};
    (void)SDL_RenderGeometry(renderer, NULL, vertices, 4, indices, 6);
}

static lm_status draw_clear(void *context, lm_Draw_Color a0, lm_draw_clear_outcome *out) {
    host_state *host = context;
    DRAW_BEGIN(host, out);
    /* clear ignores alpha and clears to an opaque color */
    SDL_Color c = to_sdl_color(a0);
    c.a = 255;
    if (host->headless) {
        log_separator(host);
        log_appendf(host, "clear #%02x%02x%02x", LOG_COLOR_ARGS(c));
        return LM_STATUS_OK;
    }
    set_draw_color(host->renderer, c);
    (void)SDL_RenderClear(host->renderer);
    return LM_STATUS_OK;
}

static lm_status draw_rect(void *context, double a0, double a1, double a2, double a3, bool a4,
                           lm_Draw_Color a5, lm_draw_rect_outcome *out) {
    host_state *host = context;
    DRAW_BEGIN(host, out);
    SDL_Color c = to_sdl_color(a5);
    int skip = !points_finite(a0, a1, a2, a3) || !(a2 > 0.0) || !(a3 > 0.0);
    if (host->headless) {
        log_entry_prefix(host, "rect", skip);
        log_appendf(host, "%.3f %.3f %.3f %.3f %d #%02x%02x%02x", a0, a1, a2, a3, a4 ? 1 : 0,
                    LOG_COLOR_ARGS(c));
        return LM_STATUS_OK;
    }
    if (skip) return LM_STATUS_OK;
    SDL_FRect rect;
    rect.x = (float)a0;
    rect.y = (float)a1;
    rect.w = (float)a2;
    rect.h = (float)a3;
    set_draw_color(host->renderer, c);
    if (a4) (void)SDL_RenderFillRectF(host->renderer, &rect);
    else (void)SDL_RenderDrawRectF(host->renderer, &rect);
    return LM_STATUS_OK;
}

static lm_status draw_circle(void *context, double a0, double a1, double a2, bool a3,
                             lm_Draw_Color a4, lm_draw_circle_outcome *out) {
    host_state *host = context;
    DRAW_BEGIN(host, out);
    SDL_Color c = to_sdl_color(a4);
    int skip = !isfinite(a0) || !isfinite(a1) || !isfinite(a2) || !(a2 > 0.0);
    if (host->headless) {
        log_entry_prefix(host, "circle", skip);
        log_appendf(host, "%.3f %.3f %.3f %d #%02x%02x%02x", a0, a1, a2, a3 ? 1 : 0,
                    LOG_COLOR_ARGS(c));
        return LM_STATUS_OK;
    }
    if (skip) return LM_STATUS_OK;
    double cx = a0;
    double cy = a1;
    double radius = a2;
    int segments = circle_segments(radius);
    if (a3) {
        SDL_Vertex vertices[CIRCLE_SEGMENTS_MAX + 1];
        int indices[CIRCLE_SEGMENTS_MAX * 3];
        vertices[0] = make_vertex(cx, cy, c);
        for (int i = 0; i < segments; i++) {
            double angle = 2.0 * PI * (double)i / (double)segments;
            vertices[i + 1] =
                make_vertex(cx + radius * cos(angle), cy + radius * sin(angle), c);
        }
        for (int i = 0; i < segments; i++) {
            indices[i * 3 + 0] = 0;
            indices[i * 3 + 1] = i + 1;
            indices[i * 3 + 2] = ((i + 1) % segments) + 1;
        }
        (void)SDL_RenderGeometry(
            host->renderer,
            NULL,
            vertices,
            segments + 1,
            indices,
            segments * 3
        );
    } else {
        /* A one-pixel ring (thickness clamped to the radius) built as triangle pairs. */
        double thickness = radius < 1.0 ? radius : 1.0;
        double inner = radius - thickness;
        SDL_Vertex vertices[CIRCLE_SEGMENTS_MAX * 2];
        int indices[CIRCLE_SEGMENTS_MAX * 6];
        for (int i = 0; i < segments; i++) {
            double angle = 2.0 * PI * (double)i / (double)segments;
            double cos_a = cos(angle);
            double sin_a = sin(angle);
            vertices[i * 2 + 0] =
                make_vertex(cx + radius * cos_a, cy + radius * sin_a, c);
            vertices[i * 2 + 1] =
                make_vertex(cx + inner * cos_a, cy + inner * sin_a, c);
        }
        for (int i = 0; i < segments; i++) {
            int next = (i + 1) % segments;
            int outer_i = i * 2;
            int inner_i = i * 2 + 1;
            int outer_next = next * 2;
            int inner_next = next * 2 + 1;
            indices[i * 6 + 0] = outer_i;
            indices[i * 6 + 1] = outer_next;
            indices[i * 6 + 2] = inner_next;
            indices[i * 6 + 3] = outer_i;
            indices[i * 6 + 4] = inner_next;
            indices[i * 6 + 5] = inner_i;
        }
        (void)SDL_RenderGeometry(
            host->renderer,
            NULL,
            vertices,
            segments * 2,
            indices,
            segments * 6
        );
    }
    return LM_STATUS_OK;
}

static lm_status draw_line(void *context, double a0, double a1, double a2, double a3, double a4,
                           lm_Draw_Color a5, lm_draw_line_outcome *out) {
    host_state *host = context;
    DRAW_BEGIN(host, out);
    SDL_Color c = to_sdl_color(a5);
    int skip = !points_finite(a0, a1, a2, a3) || !isfinite(a4) || !(a4 > 0.0);
    if (host->headless) {
        log_entry_prefix(host, "line", skip);
        log_appendf(host, "%.3f %.3f %.3f %.3f %.3f #%02x%02x%02x", a0, a1, a2, a3, a4,
                    LOG_COLOR_ARGS(c));
        return LM_STATUS_OK;
    }
    if (skip) return LM_STATUS_OK;
    render_thick_line(host->renderer, a0, a1, a2, a3, a4, c);
    return LM_STATUS_OK;
}

/* ---- embedded 8x8 bitmap font ------------------------------------------------------------- */

/* Public-domain 8x8 monochrome bitmap font, one byte per row from top to bottom with bit 0 at the
 * left. Tables come from Daniel Hepper's font8x8 (public domain), based on Marcel Sondaar's
 * public-domain IBM VGA font: printable ASCII U+0020..U+007E (95 glyphs) and Latin-1
 * U+00A0..U+00FF (96 glyphs). Every other code point, including control characters, renders as
 * the fallback outline box below. Like every other character, a fallback box advances one 8-pixel
 * cell. Malformed UTF-8 bytes are each treated as one U+FFFD fallback box. */
static const uint8_t font8x8_ascii[95][8] = {
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
    {0x18, 0x3c, 0x3c, 0x18, 0x18, 0x00, 0x18, 0x00},
    {0x36, 0x36, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
    {0x36, 0x36, 0x7f, 0x36, 0x7f, 0x36, 0x36, 0x00},
    {0x0c, 0x3e, 0x03, 0x1e, 0x30, 0x1f, 0x0c, 0x00},
    {0x00, 0x63, 0x33, 0x18, 0x0c, 0x66, 0x63, 0x00},
    {0x1c, 0x36, 0x1c, 0x6e, 0x3b, 0x33, 0x6e, 0x00},
    {0x06, 0x06, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00},
    {0x18, 0x0c, 0x06, 0x06, 0x06, 0x0c, 0x18, 0x00},
    {0x06, 0x0c, 0x18, 0x18, 0x18, 0x0c, 0x06, 0x00},
    {0x00, 0x66, 0x3c, 0xff, 0x3c, 0x66, 0x00, 0x00},
    {0x00, 0x0c, 0x0c, 0x3f, 0x0c, 0x0c, 0x00, 0x00},
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c, 0x06},
    {0x00, 0x00, 0x00, 0x3f, 0x00, 0x00, 0x00, 0x00},
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c, 0x00},
    {0x60, 0x30, 0x18, 0x0c, 0x06, 0x03, 0x01, 0x00},
    {0x3e, 0x63, 0x73, 0x7b, 0x6f, 0x67, 0x3e, 0x00},
    {0x0c, 0x0e, 0x0c, 0x0c, 0x0c, 0x0c, 0x3f, 0x00},
    {0x1e, 0x33, 0x30, 0x1c, 0x06, 0x33, 0x3f, 0x00},
    {0x1e, 0x33, 0x30, 0x1c, 0x30, 0x33, 0x1e, 0x00},
    {0x38, 0x3c, 0x36, 0x33, 0x7f, 0x30, 0x78, 0x00},
    {0x3f, 0x03, 0x1f, 0x30, 0x30, 0x33, 0x1e, 0x00},
    {0x1c, 0x06, 0x03, 0x1f, 0x33, 0x33, 0x1e, 0x00},
    {0x3f, 0x33, 0x30, 0x18, 0x0c, 0x0c, 0x0c, 0x00},
    {0x1e, 0x33, 0x33, 0x1e, 0x33, 0x33, 0x1e, 0x00},
    {0x1e, 0x33, 0x33, 0x3e, 0x30, 0x18, 0x0e, 0x00},
    {0x00, 0x0c, 0x0c, 0x00, 0x00, 0x0c, 0x0c, 0x00},
    {0x00, 0x0c, 0x0c, 0x00, 0x00, 0x0c, 0x0c, 0x06},
    {0x18, 0x0c, 0x06, 0x03, 0x06, 0x0c, 0x18, 0x00},
    {0x00, 0x00, 0x3f, 0x00, 0x00, 0x3f, 0x00, 0x00},
    {0x06, 0x0c, 0x18, 0x30, 0x18, 0x0c, 0x06, 0x00},
    {0x1e, 0x33, 0x30, 0x18, 0x0c, 0x00, 0x0c, 0x00},
    {0x3e, 0x63, 0x7b, 0x7b, 0x7b, 0x03, 0x1e, 0x00},
    {0x0c, 0x1e, 0x33, 0x33, 0x3f, 0x33, 0x33, 0x00},
    {0x3f, 0x66, 0x66, 0x3e, 0x66, 0x66, 0x3f, 0x00},
    {0x3c, 0x66, 0x03, 0x03, 0x03, 0x66, 0x3c, 0x00},
    {0x1f, 0x36, 0x66, 0x66, 0x66, 0x36, 0x1f, 0x00},
    {0x7f, 0x46, 0x16, 0x1e, 0x16, 0x46, 0x7f, 0x00},
    {0x7f, 0x46, 0x16, 0x1e, 0x16, 0x06, 0x0f, 0x00},
    {0x3c, 0x66, 0x03, 0x03, 0x73, 0x66, 0x7c, 0x00},
    {0x33, 0x33, 0x33, 0x3f, 0x33, 0x33, 0x33, 0x00},
    {0x1e, 0x0c, 0x0c, 0x0c, 0x0c, 0x0c, 0x1e, 0x00},
    {0x78, 0x30, 0x30, 0x30, 0x33, 0x33, 0x1e, 0x00},
    {0x67, 0x66, 0x36, 0x1e, 0x36, 0x66, 0x67, 0x00},
    {0x0f, 0x06, 0x06, 0x06, 0x46, 0x66, 0x7f, 0x00},
    {0x63, 0x77, 0x7f, 0x7f, 0x6b, 0x63, 0x63, 0x00},
    {0x63, 0x67, 0x6f, 0x7b, 0x73, 0x63, 0x63, 0x00},
    {0x1c, 0x36, 0x63, 0x63, 0x63, 0x36, 0x1c, 0x00},
    {0x3f, 0x66, 0x66, 0x3e, 0x06, 0x06, 0x0f, 0x00},
    {0x1e, 0x33, 0x33, 0x33, 0x3b, 0x1e, 0x38, 0x00},
    {0x3f, 0x66, 0x66, 0x3e, 0x36, 0x66, 0x67, 0x00},
    {0x1e, 0x33, 0x07, 0x0e, 0x38, 0x33, 0x1e, 0x00},
    {0x3f, 0x2d, 0x0c, 0x0c, 0x0c, 0x0c, 0x1e, 0x00},
    {0x33, 0x33, 0x33, 0x33, 0x33, 0x33, 0x3f, 0x00},
    {0x33, 0x33, 0x33, 0x33, 0x33, 0x1e, 0x0c, 0x00},
    {0x63, 0x63, 0x63, 0x6b, 0x7f, 0x77, 0x63, 0x00},
    {0x63, 0x63, 0x36, 0x1c, 0x1c, 0x36, 0x63, 0x00},
    {0x33, 0x33, 0x33, 0x1e, 0x0c, 0x0c, 0x1e, 0x00},
    {0x7f, 0x63, 0x31, 0x18, 0x4c, 0x66, 0x7f, 0x00},
    {0x1e, 0x06, 0x06, 0x06, 0x06, 0x06, 0x1e, 0x00},
    {0x03, 0x06, 0x0c, 0x18, 0x30, 0x60, 0x40, 0x00},
    {0x1e, 0x18, 0x18, 0x18, 0x18, 0x18, 0x1e, 0x00},
    {0x08, 0x1c, 0x36, 0x63, 0x00, 0x00, 0x00, 0x00},
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff},
    {0x0c, 0x0c, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00},
    {0x00, 0x00, 0x1e, 0x30, 0x3e, 0x33, 0x6e, 0x00},
    {0x07, 0x06, 0x06, 0x3e, 0x66, 0x66, 0x3b, 0x00},
    {0x00, 0x00, 0x1e, 0x33, 0x03, 0x33, 0x1e, 0x00},
    {0x38, 0x30, 0x30, 0x3e, 0x33, 0x33, 0x6e, 0x00},
    {0x00, 0x00, 0x1e, 0x33, 0x3f, 0x03, 0x1e, 0x00},
    {0x1c, 0x36, 0x06, 0x0f, 0x06, 0x06, 0x0f, 0x00},
    {0x00, 0x00, 0x6e, 0x33, 0x33, 0x3e, 0x30, 0x1f},
    {0x07, 0x06, 0x36, 0x6e, 0x66, 0x66, 0x67, 0x00},
    {0x0c, 0x00, 0x0e, 0x0c, 0x0c, 0x0c, 0x1e, 0x00},
    {0x30, 0x00, 0x30, 0x30, 0x30, 0x33, 0x33, 0x1e},
    {0x07, 0x06, 0x66, 0x36, 0x1e, 0x36, 0x67, 0x00},
    {0x0e, 0x0c, 0x0c, 0x0c, 0x0c, 0x0c, 0x1e, 0x00},
    {0x00, 0x00, 0x33, 0x7f, 0x7f, 0x6b, 0x63, 0x00},
    {0x00, 0x00, 0x1f, 0x33, 0x33, 0x33, 0x33, 0x00},
    {0x00, 0x00, 0x1e, 0x33, 0x33, 0x33, 0x1e, 0x00},
    {0x00, 0x00, 0x3b, 0x66, 0x66, 0x3e, 0x06, 0x0f},
    {0x00, 0x00, 0x6e, 0x33, 0x33, 0x3e, 0x30, 0x78},
    {0x00, 0x00, 0x3b, 0x6e, 0x66, 0x06, 0x0f, 0x00},
    {0x00, 0x00, 0x3e, 0x03, 0x1e, 0x30, 0x1f, 0x00},
    {0x08, 0x0c, 0x3e, 0x0c, 0x0c, 0x2c, 0x18, 0x00},
    {0x00, 0x00, 0x33, 0x33, 0x33, 0x33, 0x6e, 0x00},
    {0x00, 0x00, 0x33, 0x33, 0x33, 0x1e, 0x0c, 0x00},
    {0x00, 0x00, 0x63, 0x6b, 0x7f, 0x7f, 0x36, 0x00},
    {0x00, 0x00, 0x63, 0x36, 0x1c, 0x36, 0x63, 0x00},
    {0x00, 0x00, 0x33, 0x33, 0x33, 0x3e, 0x30, 0x1f},
    {0x00, 0x00, 0x3f, 0x19, 0x0c, 0x26, 0x3f, 0x00},
    {0x38, 0x0c, 0x0c, 0x07, 0x0c, 0x0c, 0x38, 0x00},
    {0x18, 0x18, 0x18, 0x00, 0x18, 0x18, 0x18, 0x00},
    {0x07, 0x0c, 0x0c, 0x38, 0x0c, 0x0c, 0x07, 0x00},
    {0x6e, 0x3b, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
};

static const uint8_t font8x8_latin1[96][8] = {
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
    {0x18, 0x18, 0x00, 0x18, 0x18, 0x18, 0x18, 0x00},
    {0x18, 0x18, 0x7e, 0x03, 0x03, 0x7e, 0x18, 0x18},
    {0x1c, 0x36, 0x26, 0x0f, 0x06, 0x67, 0x3f, 0x00},
    {0x00, 0x00, 0x63, 0x3e, 0x36, 0x3e, 0x63, 0x00},
    {0x33, 0x33, 0x1e, 0x3f, 0x0c, 0x3f, 0x0c, 0x0c},
    {0x18, 0x18, 0x18, 0x00, 0x18, 0x18, 0x18, 0x00},
    {0x7c, 0xc6, 0x1c, 0x36, 0x36, 0x1c, 0x33, 0x1e},
    {0x33, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
    {0x3c, 0x42, 0x99, 0x85, 0x85, 0x99, 0x42, 0x3c},
    {0x3c, 0x36, 0x36, 0x7c, 0x00, 0x00, 0x00, 0x00},
    {0x00, 0xcc, 0x66, 0x33, 0x66, 0xcc, 0x00, 0x00},
    {0x00, 0x00, 0x00, 0x3f, 0x30, 0x30, 0x00, 0x00},
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
    {0x3c, 0x42, 0x9d, 0xa5, 0x9d, 0xa5, 0x42, 0x3c},
    {0x7e, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
    {0x1c, 0x36, 0x36, 0x1c, 0x00, 0x00, 0x00, 0x00},
    {0x18, 0x18, 0x7e, 0x18, 0x18, 0x00, 0x7e, 0x00},
    {0x1c, 0x30, 0x18, 0x0c, 0x3c, 0x00, 0x00, 0x00},
    {0x1c, 0x30, 0x18, 0x30, 0x1c, 0x00, 0x00, 0x00},
    {0x18, 0x0c, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
    {0x00, 0x00, 0x66, 0x66, 0x66, 0x3e, 0x06, 0x03},
    {0xfe, 0xdb, 0xdb, 0xde, 0xd8, 0xd8, 0xd8, 0x00},
    {0x00, 0x00, 0x00, 0x18, 0x18, 0x00, 0x00, 0x00},
    {0x00, 0x00, 0x00, 0x00, 0x00, 0x18, 0x30, 0x1e},
    {0x08, 0x0c, 0x08, 0x1c, 0x00, 0x00, 0x00, 0x00},
    {0x1c, 0x36, 0x36, 0x1c, 0x00, 0x00, 0x00, 0x00},
    {0x00, 0x33, 0x66, 0xcc, 0x66, 0x33, 0x00, 0x00},
    {0xc3, 0x63, 0x33, 0xbd, 0xec, 0xf6, 0xf3, 0x03},
    {0xc3, 0x63, 0x33, 0x7b, 0xcc, 0x66, 0x33, 0xf0},
    {0x03, 0xc4, 0x63, 0xb4, 0xdb, 0xac, 0xe6, 0x80},
    {0x0c, 0x00, 0x0c, 0x06, 0x03, 0x33, 0x1e, 0x00},
    {0x07, 0x00, 0x1c, 0x36, 0x63, 0x7f, 0x63, 0x00},
    {0x70, 0x00, 0x1c, 0x36, 0x63, 0x7f, 0x63, 0x00},
    {0x1c, 0x36, 0x00, 0x3e, 0x63, 0x7f, 0x63, 0x00},
    {0x6e, 0x3b, 0x00, 0x3e, 0x63, 0x7f, 0x63, 0x00},
    {0x63, 0x1c, 0x36, 0x63, 0x7f, 0x63, 0x63, 0x00},
    {0x0c, 0x0c, 0x00, 0x1e, 0x33, 0x3f, 0x33, 0x00},
    {0x7c, 0x36, 0x33, 0x7f, 0x33, 0x33, 0x73, 0x00},
    {0x1e, 0x33, 0x03, 0x33, 0x1e, 0x18, 0x30, 0x1e},
    {0x07, 0x00, 0x3f, 0x06, 0x1e, 0x06, 0x3f, 0x00},
    {0x38, 0x00, 0x3f, 0x06, 0x1e, 0x06, 0x3f, 0x00},
    {0x0c, 0x12, 0x3f, 0x06, 0x1e, 0x06, 0x3f, 0x00},
    {0x36, 0x00, 0x3f, 0x06, 0x1e, 0x06, 0x3f, 0x00},
    {0x07, 0x00, 0x1e, 0x0c, 0x0c, 0x0c, 0x1e, 0x00},
    {0x38, 0x00, 0x1e, 0x0c, 0x0c, 0x0c, 0x1e, 0x00},
    {0x0c, 0x12, 0x00, 0x1e, 0x0c, 0x0c, 0x1e, 0x00},
    {0x33, 0x00, 0x1e, 0x0c, 0x0c, 0x0c, 0x1e, 0x00},
    {0x3f, 0x66, 0x6f, 0x6f, 0x66, 0x66, 0x3f, 0x00},
    {0x3f, 0x00, 0x33, 0x37, 0x3f, 0x3b, 0x33, 0x00},
    {0x0e, 0x00, 0x18, 0x3c, 0x66, 0x3c, 0x18, 0x00},
    {0x70, 0x00, 0x18, 0x3c, 0x66, 0x3c, 0x18, 0x00},
    {0x3c, 0x66, 0x18, 0x3c, 0x66, 0x3c, 0x18, 0x00},
    {0x6e, 0x3b, 0x00, 0x3e, 0x63, 0x63, 0x3e, 0x00},
    {0xc3, 0x18, 0x3c, 0x66, 0x66, 0x3c, 0x18, 0x00},
    {0x00, 0x36, 0x1c, 0x08, 0x1c, 0x36, 0x00, 0x00},
    {0x5c, 0x36, 0x73, 0x7b, 0x6f, 0x36, 0x1d, 0x00},
    {0x0e, 0x00, 0x66, 0x66, 0x66, 0x66, 0x3c, 0x00},
    {0x70, 0x00, 0x66, 0x66, 0x66, 0x66, 0x3c, 0x00},
    {0x3c, 0x66, 0x00, 0x66, 0x66, 0x66, 0x3c, 0x00},
    {0x33, 0x00, 0x33, 0x33, 0x33, 0x33, 0x1e, 0x00},
    {0x70, 0x00, 0x66, 0x66, 0x3c, 0x18, 0x18, 0x00},
    {0x0f, 0x06, 0x3e, 0x66, 0x66, 0x3e, 0x06, 0x0f},
    {0x00, 0x1e, 0x33, 0x1f, 0x33, 0x1f, 0x03, 0x03},
    {0x07, 0x00, 0x1e, 0x30, 0x3e, 0x33, 0x7e, 0x00},
    {0x38, 0x00, 0x1e, 0x30, 0x3e, 0x33, 0x7e, 0x00},
    {0x7e, 0xc3, 0x3c, 0x60, 0x7c, 0x66, 0xfc, 0x00},
    {0x6e, 0x3b, 0x1e, 0x30, 0x3e, 0x33, 0x7e, 0x00},
    {0x33, 0x00, 0x1e, 0x30, 0x3e, 0x33, 0x7e, 0x00},
    {0x0c, 0x0c, 0x1e, 0x30, 0x3e, 0x33, 0x7e, 0x00},
    {0x00, 0x00, 0xfe, 0x30, 0xfe, 0x33, 0xfe, 0x00},
    {0x00, 0x00, 0x1e, 0x03, 0x03, 0x1e, 0x30, 0x1c},
    {0x07, 0x00, 0x1e, 0x33, 0x3f, 0x03, 0x1e, 0x00},
    {0x38, 0x00, 0x1e, 0x33, 0x3f, 0x03, 0x1e, 0x00},
    {0x7e, 0xc3, 0x3c, 0x66, 0x7e, 0x06, 0x3c, 0x00},
    {0x33, 0x00, 0x1e, 0x33, 0x3f, 0x03, 0x1e, 0x00},
    {0x07, 0x00, 0x0e, 0x0c, 0x0c, 0x0c, 0x1e, 0x00},
    {0x1c, 0x00, 0x0e, 0x0c, 0x0c, 0x0c, 0x1e, 0x00},
    {0x3e, 0x63, 0x1c, 0x18, 0x18, 0x18, 0x3c, 0x00},
    {0x33, 0x00, 0x0e, 0x0c, 0x0c, 0x0c, 0x1e, 0x00},
    {0x1b, 0x0e, 0x1b, 0x30, 0x3e, 0x33, 0x1e, 0x00},
    {0x00, 0x1f, 0x00, 0x1f, 0x33, 0x33, 0x33, 0x00},
    {0x00, 0x07, 0x00, 0x1e, 0x33, 0x33, 0x1e, 0x00},
    {0x00, 0x38, 0x00, 0x1e, 0x33, 0x33, 0x1e, 0x00},
    {0x1e, 0x33, 0x00, 0x1e, 0x33, 0x33, 0x1e, 0x00},
    {0x6e, 0x3b, 0x00, 0x1e, 0x33, 0x33, 0x1e, 0x00},
    {0x00, 0x33, 0x00, 0x1e, 0x33, 0x33, 0x1e, 0x00},
    {0x18, 0x18, 0x00, 0x7e, 0x00, 0x18, 0x18, 0x00},
    {0x00, 0x60, 0x3c, 0x76, 0x7e, 0x6e, 0x3c, 0x06},
    {0x00, 0x07, 0x00, 0x33, 0x33, 0x33, 0x7e, 0x00},
    {0x00, 0x38, 0x00, 0x33, 0x33, 0x33, 0x7e, 0x00},
    {0x1e, 0x33, 0x00, 0x33, 0x33, 0x33, 0x7e, 0x00},
    {0x00, 0x33, 0x00, 0x33, 0x33, 0x33, 0x7e, 0x00},
    {0x00, 0x38, 0x00, 0x33, 0x33, 0x3e, 0x30, 0x1f},
    {0x00, 0x00, 0x06, 0x3e, 0x66, 0x3e, 0x06, 0x00},
    {0x00, 0x33, 0x00, 0x33, 0x33, 0x3e, 0x30, 0x1f},
};

static const uint8_t font8x8_fallback[8] = {0x7e, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x7e};

#define TEXT_MAX_SCALE 4096.0

/* The effective text pixel scale: 0 when the size draws nothing (non-finite or non-positive), 1
 * for 0 < size < 1, otherwise floor(size) capped at 4096. `Draw.textWidth` models the same rule. */
static double text_scale(double size) {
    if (!isfinite(size) || !(size > 0.0)) return 0.0;
    double scale = floor(size);
    if (scale < 1.0) scale = 1.0;
    if (scale > TEXT_MAX_SCALE) scale = TEXT_MAX_SCALE;
    return scale;
}

/* Decode one UTF-8 scalar from `data[*index]`, advancing `*index`. An invalid sequence yields
 * U+FFFD and consumes one byte. */
static uint32_t text_decode_utf8(const uint8_t *data, size_t length, size_t *index) {
    size_t start = *index;
    uint8_t first = data[start];
    if (first < 0x80) {
        *index = start + 1;
        return (uint32_t)first;
    }
    size_t extra;
    uint32_t code;
    uint32_t minimum;
    if ((first & 0xe0) == 0xc0) {
        extra = 1;
        code = first & 0x1f;
        minimum = 0x80;
    } else if ((first & 0xf0) == 0xe0) {
        extra = 2;
        code = first & 0x0f;
        minimum = 0x800;
    } else if ((first & 0xf8) == 0xf0) {
        extra = 3;
        code = first & 0x07;
        minimum = 0x10000;
    } else {
        *index = start + 1;
        return 0xfffd;
    }
    if (start + extra >= length) {
        *index = start + 1;
        return 0xfffd;
    }
    for (size_t k = 1; k <= extra; k++) {
        uint8_t next = data[start + k];
        if ((next & 0xc0) != 0x80) {
            *index = start + 1;
            return 0xfffd;
        }
        code = (code << 6) | (next & 0x3f);
    }
    if (code < minimum || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        *index = start + 1;
        return 0xfffd;
    }
    *index = start + extra + 1;
    return code;
}

static const uint8_t *text_glyph(uint32_t code) {
    if (code >= 0x20 && code <= 0x7e) return font8x8_ascii[code - 0x20];
    if (code >= 0xa0 && code <= 0xff) return font8x8_latin1[code - 0xa0];
    return font8x8_fallback;
}

/* Headless string arguments are quoted with `"`; `"` and `\` are backslash-escaped, newline,
 * carriage return and tab use \n, \r and \t, other C0 controls and DEL use \xHH, and printable
 * ASCII and UTF-8 bytes pass through unchanged. */
static void log_append_text(host_state *host, lm_String text) {
    const char *bytes = lm_String_bytes(text);
    log_appendf(host, "\"");
    for (size_t i = 0; i < lm_String_length(text); i++) {
        unsigned char c = (unsigned char)bytes[i];
        if (c == '"') log_appendf(host, "\\\"");
        else if (c == '\\') log_appendf(host, "\\\\");
        else if (c == '\n') log_appendf(host, "\\n");
        else if (c == '\r') log_appendf(host, "\\r");
        else if (c == '\t') log_appendf(host, "\\t");
        else if (c < 0x20 || c == 0x7f) log_appendf(host, "\\x%02x", (unsigned)c);
        else log_appendf(host, "%c", c);
    }
    log_appendf(host, "\"");
}

/* Render UTF-8 `data` at (x, y) with an integer pixel `scale` (from text_scale). Shared by the
 * hosted Draw.text op and the host-side debug overlay, which must not enter the draw log. */
static void render_text(
    SDL_Renderer *renderer,
    double x,
    double y,
    double scale,
    const uint8_t *data,
    size_t length,
    SDL_Color c
) {
    (void)SDL_SetRenderDrawColor(renderer, c.r, c.g, c.b, c.a);
    size_t index = 0;
    double pen_x = x;
    while (index < length) {
        const uint8_t *glyph = text_glyph(text_decode_utf8(data, length, &index));
        for (int row = 0; row < 8; row++) {
            uint8_t bits = glyph[row];
            if (bits == 0) continue;
            for (int col = 0; col < 8; col++) {
                if ((bits & (1 << col)) == 0) continue;
                SDL_FRect pixel;
                pixel.x = (float)(pen_x + (double)col * scale);
                pixel.y = (float)(y + (double)row * scale);
                pixel.w = (float)scale;
                pixel.h = (float)scale;
                (void)SDL_RenderFillRectF(renderer, &pixel);
            }
        }
        pen_x += 8.0 * scale;
    }
}

static lm_status draw_text(void *context, double a0, double a1, double a2, lm_String a3,
                           lm_Draw_Color a4, lm_draw_text_outcome *out) {
    host_state *host = context;
    DRAW_BEGIN(host, out);
    SDL_Color c = to_sdl_color(a4);
    size_t length = lm_String_length(a3);
    int skip = !isfinite(a0) || !isfinite(a1) || !isfinite(a2) || !(a2 > 0.0) || length == 0;
    if (host->headless) {
        log_entry_prefix(host, "text", skip);
        log_appendf(host, "%.3f %.3f %.3f #%02x%02x%02x ", a0, a1, a2, LOG_COLOR_ARGS(c));
        log_append_text(host, a3);
        return LM_STATUS_OK;
    }
    if (skip) return LM_STATUS_OK;
    render_text(host->renderer, a0, a1, text_scale(a2), (const uint8_t *)lm_String_bytes(a3),
                length, c);
    return LM_STATUS_OK;
}

static lm_status draw_triangle(void *context, double a0, double a1, double a2, double a3, double a4,
                               double a5, bool a6, lm_Draw_Color a7,
                               lm_draw_triangle_outcome *out) {
    host_state *host = context;
    DRAW_BEGIN(host, out);
    SDL_Color c = to_sdl_color(a7);
    int skip = !points_finite(a0, a1, a2, a3) || !isfinite(a4) || !isfinite(a5);
    if (host->headless) {
        log_entry_prefix(host, "triangle", skip);
        log_appendf(host, "%.3f %.3f %.3f %.3f %.3f %.3f %d #%02x%02x%02x", a0, a1, a2, a3, a4, a5,
                    a6 ? 1 : 0, LOG_COLOR_ARGS(c));
        return LM_STATUS_OK;
    }
    if (skip) return LM_STATUS_OK;
    if (a6) {
        SDL_Vertex vertices[3];
        vertices[0] = make_vertex(a0, a1, c);
        vertices[1] = make_vertex(a2, a3, c);
        vertices[2] = make_vertex(a4, a5, c);
        int indices[3] = {0, 1, 2};
        (void)SDL_RenderGeometry(host->renderer, NULL, vertices, 3, indices, 3);
    } else {
        render_thick_line(host->renderer, a0, a1, a2, a3, 1.0, c);
        render_thick_line(host->renderer, a2, a3, a4, a5, 1.0, c);
        render_thick_line(host->renderer, a4, a5, a0, a1, 1.0, c);
    }
    return LM_STATUS_OK;
}

/* ---- input state ------------------------------------------------------------------------- */

typedef struct {
    int64_t id;
    double x;
    double y;
} touch_point;

typedef struct {
    char **names;
    size_t *lengths;
    size_t name_count;
    size_t name_capacity;

    uint32_t *held_keys;
    size_t held_key_count;
    size_t held_key_capacity;
    uint32_t *held_buttons;
    size_t held_button_count;
    size_t held_button_capacity;

    uint32_t *pressed_keys;
    size_t pressed_key_count;
    size_t pressed_key_capacity;
    uint32_t *released_keys;
    size_t released_key_count;
    size_t released_key_capacity;
    uint32_t *pressed_buttons;
    size_t pressed_button_count;
    size_t pressed_button_capacity;
    uint32_t *released_buttons;
    size_t released_button_count;
    size_t released_button_capacity;

    touch_point *touches;
    size_t touch_count;
    size_t touch_capacity;
    touch_point *touches_pressed;
    size_t touches_pressed_count;
    size_t touches_pressed_capacity;
    touch_point *touches_released;
    size_t touches_released_count;
    size_t touches_released_capacity;

    double mouse_x;
    double mouse_y;
    double wheel;
    int quit;
} input_state;

static uint32_t input_intern(input_state *in, const char *name, size_t length) {
    for (size_t i = 0; i < in->name_count; i++) {
        if (in->lengths[i] == length && memcmp(in->names[i], name, length) == 0)
            return (uint32_t)i;
    }
    if (in->name_count == in->name_capacity) {
        size_t next = in->name_capacity == 0 ? 16 : in->name_capacity * 2;
        char **names = realloc(in->names, next * sizeof *names);
        if (names == NULL) host_oom();
        in->names = names;
        size_t *lengths = realloc(in->lengths, next * sizeof *lengths);
        if (lengths == NULL) host_oom();
        in->lengths = lengths;
        in->name_capacity = next;
    }
    char *copy = malloc(length == 0 ? 1 : length);
    if (copy == NULL) host_oom();
    if (length > 0) memcpy(copy, name, length);
    uint32_t id = (uint32_t)in->name_count;
    in->names[id] = copy;
    in->lengths[id] = length;
    in->name_count += 1;
    return id;
}

static void id_list_push(uint32_t **ids, size_t *count, size_t *capacity, uint32_t id) {
    if (*count == *capacity) {
        size_t next = *capacity == 0 ? 8 : *capacity * 2;
        uint32_t *grown = realloc(*ids, next * sizeof *grown);
        if (grown == NULL) host_oom();
        *ids = grown;
        *capacity = next;
    }
    (*ids)[(*count)++] = id;
}

static int id_list_contains(const uint32_t *ids, size_t count, uint32_t id) {
    for (size_t i = 0; i < count; i++) {
        if (ids[i] == id) return 1;
    }
    return 0;
}

static void id_list_remove(uint32_t *ids, size_t *count, uint32_t id) {
    for (size_t i = 0; i < *count; i++) {
        if (ids[i] == id) {
            for (size_t j = i + 1; j < *count; j++) ids[j - 1] = ids[j];
            *count -= 1;
            return;
        }
    }
}

/* Named-event state transitions: shared by SDL events and (later) scripted input. Names are
 * plain byte strings; interned storage keeps held names alive across frames. */
static void input_key_down(input_state *in, const char *name, size_t length) {
    uint32_t id = input_intern(in, name, length);
    if (!id_list_contains(in->held_keys, in->held_key_count, id))
        id_list_push(&in->held_keys, &in->held_key_count, &in->held_key_capacity, id);
    id_list_push(&in->pressed_keys, &in->pressed_key_count, &in->pressed_key_capacity, id);
}

static void input_key_up(input_state *in, const char *name, size_t length) {
    uint32_t id = input_intern(in, name, length);
    id_list_remove(in->held_keys, &in->held_key_count, id);
    id_list_push(&in->released_keys, &in->released_key_count, &in->released_key_capacity, id);
}

static void input_mouse_down(input_state *in, const char *button, size_t length) {
    uint32_t id = input_intern(in, button, length);
    if (!id_list_contains(in->held_buttons, in->held_button_count, id))
        id_list_push(&in->held_buttons, &in->held_button_count, &in->held_button_capacity, id);
    id_list_push(
        &in->pressed_buttons,
        &in->pressed_button_count,
        &in->pressed_button_capacity,
        id
    );
}

static void input_mouse_up(input_state *in, const char *button, size_t length) {
    uint32_t id = input_intern(in, button, length);
    id_list_remove(in->held_buttons, &in->held_button_count, id);
    id_list_push(
        &in->released_buttons,
        &in->released_button_count,
        &in->released_button_capacity,
        id
    );
}

static void input_mouse_move(input_state *in, double x, double y) {
    in->mouse_x = x;
    in->mouse_y = y;
}

static void input_wheel_add(input_state *in, double delta) {
    in->wheel += delta;
}

static void touch_points_push(touch_point **points, size_t *count, size_t *capacity,
                              int64_t id, double x, double y) {
    if (*count == *capacity) {
        size_t next = *capacity == 0 ? 8 : *capacity * 2;
        touch_point *grown = realloc(*points, next * sizeof *grown);
        if (grown == NULL) host_oom();
        *points = grown;
        *capacity = next;
    }
    (*points)[*count] = (touch_point){id, x, y};
    *count += 1;
}

static int input_touch_index(const input_state *in, int64_t id) {
    for (size_t i = 0; i < in->touch_count; i++) {
        if (in->touches[i].id == id) return (int)i;
    }
    return -1;
}

/* Touch contacts mirror the key lists: active contacts are held state, while press and release
 * events accumulate in arrival order until the next frame. */
static int input_touch_down(input_state *in, int64_t id, double x, double y) {
    if (input_touch_index(in, id) >= 0) return 0;
    touch_points_push(&in->touches, &in->touch_count, &in->touch_capacity, id, x, y);
    touch_points_push(&in->touches_pressed, &in->touches_pressed_count,
                      &in->touches_pressed_capacity, id, x, y);
    return 1;
}

static int input_touch_move(input_state *in, int64_t id, double x, double y) {
    int index = input_touch_index(in, id);
    if (index < 0) return 0;
    in->touches[index].x = x;
    in->touches[index].y = y;
    return 1;
}

static int input_touch_release(input_state *in, int64_t id) {
    int index = input_touch_index(in, id);
    if (index < 0) return 0;
    touch_point ended = in->touches[index];
    for (size_t i = (size_t)index + 1; i < in->touch_count; i++)
        in->touches[i - 1] = in->touches[i];
    in->touch_count -= 1;
    touch_points_push(&in->touches_released, &in->touches_released_count,
                      &in->touches_released_capacity, ended.id, ended.x, ended.y);
    return 1;
}

static void input_quit(input_state *in) {
    in->quit = 1;
}

/* Focus loss: drop held keys, buttons and touches so nothing sticks; per-frame events stay as
 * received. */
static void input_clear_held(input_state *in) {
    in->held_key_count = 0;
    in->held_button_count = 0;
    in->touch_count = 0;
}

/* Start a new frame: reset per-frame events, wheel and quit; held state persists. */
static void input_begin_frame(input_state *in) {
    in->pressed_key_count = 0;
    in->released_key_count = 0;
    in->pressed_button_count = 0;
    in->released_button_count = 0;
    in->touches_pressed_count = 0;
    in->touches_released_count = 0;
    in->wheel = 0.0;
    in->quit = 0;
}

static void input_state_free(input_state *in) {
    for (size_t i = 0; i < in->name_count; i++) free(in->names[i]);
    free(in->names);
    free(in->lengths);
    free(in->held_keys);
    free(in->held_buttons);
    free(in->pressed_keys);
    free(in->released_keys);
    free(in->pressed_buttons);
    free(in->released_buttons);
    free(in->touches);
    free(in->touches_pressed);
    free(in->touches_released);
    memset(in, 0, sizeof *in);
}

/* The names with these ids, as a list of the program. */
static lm_List_String make_names(const input_state *in, const uint32_t *ids, size_t count) {
    lm_List_String names = lm_List_String_make_nil();
    while (count-- > 0) {
        lm_String name = lm_String_make(in->names[ids[count]], in->lengths[ids[count]]);
        names = lm_List_String_make_cons(name, names);
    }
    return names;
}

/* The touches in these records, as a list of the program. */
static lm_List_Input_Touch make_touches(const touch_point *points, size_t count) {
    lm_List_Input_Touch touches = lm_List_Input_Touch_make_nil();
    while (count-- > 0) {
        lm_Input_Touch touch =
            lm_Input_Touch_make(points[count].id, points[count].x, points[count].y);
        touches = lm_List_Input_Touch_make_cons(touch, touches);
    }
    return touches;
}

/* The instance is idle between frames, so a span on it can only fail if the host is wrong. */
static void begin_values(lm_instance *instance) {
    if (lm_begin(instance) == LM_STATUS_OK) return;
    fprintf(stderr, "fatal: host-fault: the program is not idle\n");
    exit(70);
}

/* Build this frame's Input from the current input state. `drop_input` ends the host's hold. */
static lm_Input make_input(lm_instance *instance, const input_state *in, double dt, double time,
                           uint32_t width, uint32_t height) {
    begin_values(instance);
    lm_List_String keys_down = make_names(in, in->held_keys, in->held_key_count);
    lm_List_String keys_pressed = make_names(in, in->pressed_keys, in->pressed_key_count);
    lm_List_String keys_released = make_names(in, in->released_keys, in->released_key_count);
    lm_List_String mouse_down = make_names(in, in->held_buttons, in->held_button_count);
    lm_List_String mouse_pressed = make_names(in, in->pressed_buttons, in->pressed_button_count);
    lm_List_String mouse_released = make_names(in, in->released_buttons, in->released_button_count);
    lm_List_Input_Touch touches_down = make_touches(in->touches, in->touch_count);
    lm_List_Input_Touch touches_pressed =
        make_touches(in->touches_pressed, in->touches_pressed_count);
    lm_List_Input_Touch touches_released =
        make_touches(in->touches_released, in->touches_released_count);
    /* The fields of a record are in name order. */
    lm_Input made = lm_Input_make(dt, height, keys_down, keys_pressed, keys_released, mouse_down,
                                  mouse_pressed, mouse_released, in->mouse_x, in->mouse_y,
                                  in->quit != 0, time, touches_down, touches_pressed,
                                  touches_released, in->wheel, width);
    (void)lm_end(instance);
    return made;
}

static void drop_input(lm_instance *instance, lm_Input made) {
    begin_values(instance);
    lm_Input_drop(made);
    (void)lm_end(instance);
}

/* ---- headless script --------------------------------------------------------------------- */

/* Read the next script line into `*buf` (reallocated as needed), stripping trailing CR/LF.
 * EOF yields an empty line, matching a blank script line. */
static void script_read_line(FILE *script, char **buf, size_t *cap) {
    if (*cap == 0) {
        *cap = 64;
        *buf = malloc(*cap);
        if (*buf == NULL) host_oom();
    }
    size_t len = 0;
    int c;
    while ((c = fgetc(script)) != EOF) {
        if (len + 1 >= *cap) {
            size_t next = *cap * 2;
            char *grown = realloc(*buf, next);
            if (grown == NULL) host_oom();
            *buf = grown;
            *cap = next;
        }
        if (c == '\n') break;
        (*buf)[len++] = (char)c;
    }
    (*buf)[len] = '\0';
    while (len > 0 && ((*buf)[len - 1] == '\r' || (*buf)[len - 1] == '\n')) (*buf)[--len] = '\0';
}

static int parse_double_token(const char *text, double *out) {
    if (text[0] == '\0') return 0;
    char *end = NULL;
    double value = strtod(text, &end);
    if (end == text || *end != '\0') return 0;
    *out = value;
    return 1;
}

static int parse_int64_token(const char *text, int64_t *out) {
    if (text[0] == '\0') return 0;
    errno = 0;
    char *end = NULL;
    long long value = strtoll(text, &end, 10);
    if (end == text || *end != '\0' || errno == ERANGE) return 0;
    if (value < (long long)INT64_MIN || value > (long long)INT64_MAX) return 0;
    *out = (int64_t)value;
    return 1;
}

/* Parse `<id>,<x>,<y>` for a touch token, restoring the token's bytes afterwards. */
static int parse_touch_point(char *text, int64_t *id, double *x, double *y) {
    char *first = strchr(text, ',');
    if (first == NULL || first == text) return 0;
    char *second = strchr(first + 1, ',');
    if (second == NULL || second == first + 1 || strchr(second + 1, ',') != NULL) return 0;
    char saved_first = *first;
    char saved_second = *second;
    *first = '\0';
    *second = '\0';
    int ok = parse_int64_token(text, id) && parse_double_token(first + 1, x) &&
             parse_double_token(second + 1, y);
    *first = saved_first;
    *second = saved_second;
    return ok;
}

static int token_after_prefix(char *token, const char *prefix, char **value) {
    size_t length = strlen(prefix);
    if (strncmp(token, prefix, length) != 0) return 0;
    *value = token + length;
    return 1;
}

/* Apply one script token to the input state. Returns 0 and prints to stderr if malformed. */
static int apply_script_token(char *token, input_state *in, unsigned long frame) {
    char *value = NULL;
    if (token_after_prefix(token, "keydown:", &value)) {
        if (value[0] == '\0') goto bad;
        input_key_down(in, value, strlen(value));
        return 1;
    }
    if (token_after_prefix(token, "keyup:", &value)) {
        if (value[0] == '\0') goto bad;
        input_key_up(in, value, strlen(value));
        return 1;
    }
    if (token_after_prefix(token, "mousedown:", &value)) {
        if (value[0] == '\0') goto bad;
        input_mouse_down(in, value, strlen(value));
        return 1;
    }
    if (token_after_prefix(token, "mouseup:", &value)) {
        if (value[0] == '\0') goto bad;
        input_mouse_up(in, value, strlen(value));
        return 1;
    }
    if (token_after_prefix(token, "mouse:", &value)) {
        char *comma = strchr(value, ',');
        if (comma == NULL || comma == value || strchr(comma + 1, ',') != NULL) goto bad;
        *comma = '\0';
        double x = 0.0;
        double y = 0.0;
        if (!parse_double_token(value, &x) || !parse_double_token(comma + 1, &y)) goto bad;
        input_mouse_move(in, x, y);
        return 1;
    }
    if (token_after_prefix(token, "wheel:", &value)) {
        double delta = 0.0;
        if (!parse_double_token(value, &delta)) goto bad;
        input_wheel_add(in, delta);
        return 1;
    }
    if (token_after_prefix(token, "touchdown:", &value)) {
        int64_t id = 0;
        double x = 0.0;
        double y = 0.0;
        if (!parse_touch_point(value, &id, &x, &y) || !input_touch_down(in, id, x, y)) goto bad;
        return 1;
    }
    if (token_after_prefix(token, "touchmove:", &value)) {
        int64_t id = 0;
        double x = 0.0;
        double y = 0.0;
        if (!parse_touch_point(value, &id, &x, &y) || !input_touch_move(in, id, x, y)) goto bad;
        return 1;
    }
    if (token_after_prefix(token, "touchup:", &value) ||
        token_after_prefix(token, "touchcancel:", &value)) {
        int64_t id = 0;
        if (!parse_int64_token(value, &id) || !input_touch_release(in, id)) goto bad;
        return 1;
    }
    if (strcmp(token, "quit") == 0) {
        input_quit(in);
        return 1;
    }
bad:
    fprintf(stderr, "script error: invalid token `%s` on frame %lu\n", token, frame);
    return 0;
}

/* Split a script line on whitespace and apply each token in order. */
static int apply_script_line(char *line, input_state *in, unsigned long frame) {
    char *cursor = line;
    while (*cursor != '\0') {
        while (*cursor != '\0' && isspace((unsigned char)*cursor)) cursor++;
        if (*cursor == '\0') break;
        char *token = cursor;
        while (*cursor != '\0' && !isspace((unsigned char)*cursor)) cursor++;
        if (*cursor != '\0') *cursor++ = '\0';
        if (!apply_script_token(token, in, frame)) return 0;
    }
    return 1;
}

/* ---- SDL event mapping ------------------------------------------------------------------- */

/* Browser KeyboardEvent.key spellings for named keys. */
static const char *named_key_name(SDL_Keycode sym) {
    switch (sym) {
    case SDLK_UP: return "ArrowUp";
    case SDLK_DOWN: return "ArrowDown";
    case SDLK_LEFT: return "ArrowLeft";
    case SDLK_RIGHT: return "ArrowRight";
    case SDLK_ESCAPE: return "Escape";
    case SDLK_RETURN: return "Enter";
    case SDLK_TAB: return "Tab";
    case SDLK_BACKSPACE: return "Backspace";
    case SDLK_DELETE: return "Delete";
    case SDLK_INSERT: return "Insert";
    case SDLK_HOME: return "Home";
    case SDLK_END: return "End";
    case SDLK_PAGEUP: return "PageUp";
    case SDLK_PAGEDOWN: return "PageDown";
    case SDLK_F1: return "F1";
    case SDLK_F2: return "F2";
    case SDLK_F3: return "F3";
    case SDLK_F4: return "F4";
    case SDLK_F5: return "F5";
    case SDLK_F6: return "F6";
    case SDLK_F7: return "F7";
    case SDLK_F8: return "F8";
    case SDLK_F9: return "F9";
    case SDLK_F10: return "F10";
    case SDLK_F11: return "F11";
    case SDLK_F12: return "F12";
    case SDLK_LSHIFT:
    case SDLK_RSHIFT: return "Shift";
    case SDLK_LCTRL:
    case SDLK_RCTRL: return "Control";
    case SDLK_LALT:
    case SDLK_RALT: return "Alt";
    case SDLK_LGUI:
    case SDLK_RGUI: return "Meta";
    default: return NULL;
    }
}

/* Map an SDL key sym/modifiers to a key name. Printable ASCII (including " ") comes from the
 * US layout with Shift applied; Caps Lock uppercases letters. Unmapped keys are ignored. */
static int map_key_name(SDL_Keycode sym, Uint16 mod, char *buf, size_t *length) {
    const char *named = named_key_name(sym);
    if (named != NULL) {
        size_t len = strlen(named);
        memcpy(buf, named, len);
        buf[len] = '\0';
        *length = len;
        return 1;
    }
    if (sym < 32 || sym > 126) return 0;
    char c = (char)sym;
    int shift = (mod & KMOD_SHIFT) != 0;
    int caps = (mod & KMOD_CAPS) != 0;
    if (c >= 'a' && c <= 'z') {
        if (shift != caps) c = (char)(c - 'a' + 'A');
    } else if (shift) {
        static const char *const unshifted = "`1234567890-=[]\\;',./";
        static const char *const shifted = "~!@#$%^&*()_+{}|:\"<>?";
        const char *at = strchr(unshifted, c);
        if (at != NULL) c = shifted[(size_t)(at - unshifted)];
    }
    buf[0] = c;
    buf[1] = '\0';
    *length = 1;
    return 1;
}

static const char *mouse_button_name(Uint8 button) {
    switch (button) {
    case SDL_BUTTON_LEFT: return "left";
    case SDL_BUTTON_RIGHT: return "right";
    case SDL_BUTTON_MIDDLE: return "middle";
    default: return NULL;
    }
}

static void update_mouse_position(host_state *host, input_state *in, int x, int y) {
    float logical_x = 0.0f;
    float logical_y = 0.0f;
    SDL_RenderWindowToLogical(host->renderer, x, y, &logical_x, &logical_y);
    input_mouse_move(in, (double)logical_x, (double)logical_y);
}

/* Pump all pending SDL events into the input state. `scancode_names` remembers the key name a
 * physical key produced on key-down so key-up releases the same name even if modifiers changed. */
static void pump_events(
    host_state *host,
    input_state *in,
    char (*scancode_names)[KEY_NAME_MAX]
) {
    SDL_Event event;
    while (SDL_PollEvent(&event)) {
        switch (event.type) {
        case SDL_QUIT:
            input_quit(in);
            break;
        case SDL_WINDOWEVENT:
            if (event.window.event == SDL_WINDOWEVENT_CLOSE) {
                input_quit(in);
            } else if (event.window.event == SDL_WINDOWEVENT_FOCUS_LOST) {
                input_clear_held(in);
                memset(scancode_names, 0, (size_t)SDL_NUM_SCANCODES * KEY_NAME_MAX);
            }
            break;
        case SDL_KEYDOWN: {
            char name[KEY_NAME_MAX];
            size_t length = 0;
            if (!map_key_name(event.key.keysym.sym, event.key.keysym.mod, name, &length)) break;
            int scancode = (int)event.key.keysym.scancode;
            if (scancode >= 0 && scancode < SDL_NUM_SCANCODES) {
                memcpy(scancode_names[scancode], name, length);
                scancode_names[scancode][length] = '\0';
            }
            input_key_down(in, name, length);
            break;
        }
        case SDL_KEYUP: {
            char name[KEY_NAME_MAX];
            size_t length = 0;
            int scancode = (int)event.key.keysym.scancode;
            if (scancode >= 0 && scancode < SDL_NUM_SCANCODES &&
                scancode_names[scancode][0] != '\0') {
                length = strlen(scancode_names[scancode]);
                if (length >= KEY_NAME_MAX) length = KEY_NAME_MAX - 1;
                memcpy(name, scancode_names[scancode], length);
                name[length] = '\0';
                scancode_names[scancode][0] = '\0';
            } else if (!map_key_name(
                           event.key.keysym.sym,
                           event.key.keysym.mod,
                           name,
                           &length
                       )) {
                break;
            }
            input_key_up(in, name, length);
            break;
        }
        case SDL_MOUSEMOTION:
            update_mouse_position(host, in, event.motion.x, event.motion.y);
            break;
        case SDL_MOUSEBUTTONDOWN:
        case SDL_MOUSEBUTTONUP: {
            const char *button = mouse_button_name(event.button.button);
            update_mouse_position(host, in, event.button.x, event.button.y);
            if (button == NULL) break;
            size_t length = strlen(button);
            if (event.type == SDL_MOUSEBUTTONDOWN) input_mouse_down(in, button, length);
            else input_mouse_up(in, button, length);
            break;
        }
        case SDL_MOUSEWHEEL: {
            double delta = (double)event.wheel.preciseY;
            if (delta == 0.0) delta = (double)event.wheel.y;
            input_wheel_add(in, delta);
            break;
        }
        default:
            break;
        }
    }
}

/* ---- FPS debug overlay ------------------------------------------------------------------- */

/* Enabled by LAMINAR_GAME2D_DEBUG (any non-empty value other than "0") in window mode only. It
 * records each presented frame's SDL performance-counter timestamp and the platform_start/platform_step
 * duration, summarizes the frames presented in the last second, and draws the summary top-left
 * after platform_step and before present. Overlay drawing bypasses the hosted Draw path, so it never
 * reaches the headless draw log. */
#define FPS_WINDOW_MS 1000.0
#define FPS_SAMPLES 1024
#define FPS_OVERLAY_SCALE 2.0
#define FPS_OVERLAY_LINES 4
#define FPS_OVERLAY_COLUMNS 24

typedef struct {
    Uint64 presented[FPS_SAMPLES];
    double step_ms[FPS_SAMPLES];
    double scratch[FPS_SAMPLES];
    size_t head;
    size_t count;
} fps_history;

static double counter_ms(Uint64 from, Uint64 to, Uint64 frequency) {
    return (double)(to - from) * 1000.0 / (double)frequency;
}

static void fps_record(fps_history *h, Uint64 presented_at, double step_ms) {
    h->presented[h->head] = presented_at;
    h->step_ms[h->head] = step_ms;
    h->head = (h->head + 1) % FPS_SAMPLES;
    if (h->count < FPS_SAMPLES) h->count += 1;
}

static int compare_doubles(const void *a, const void *b) {
    double x = *(const double *)a;
    double y = *(const double *)b;
    return (x > y) - (x < y);
}

static int fps_env_enabled(void) {
    const char *value = getenv("LAMINAR_GAME2D_DEBUG");
    return value != NULL && value[0] != '\0' && strcmp(value, "0") != 0;
}

/* Draw the overlay onto the current target. Presented fps and frame-time statistics use the
 * presents inside the rolling window ending at `now`; the step time is the newest platform_step. */
static void draw_fps_overlay(
    SDL_Renderer *renderer,
    fps_history *h,
    Uint64 now,
    Uint64 frequency,
    uint32_t target_fps
) {
    size_t in_window = 0;
    while (in_window < h->count) {
        size_t i = (h->head + FPS_SAMPLES - 1 - in_window) % FPS_SAMPLES;
        if (counter_ms(h->presented[i], now, frequency) > FPS_WINDOW_MS) break;
        in_window += 1;
    }
    if (in_window == 0) return;
    size_t oldest = (h->head + FPS_SAMPLES - in_window) % FPS_SAMPLES;
    size_t newest = (h->head + FPS_SAMPLES - 1) % FPS_SAMPLES;

    double fps = 0.0;
    double max_ms = 0.0;
    double p90_ms = 0.0;
    if (in_window >= 2) {
        double span_s = (double)(h->presented[newest] - h->presented[oldest]) / (double)frequency;
        if (span_s > 0.0) fps = (double)(in_window - 1) / span_s;
        size_t deltas = 0;
        for (size_t k = 1; k < in_window; k++) {
            size_t prev = (oldest + FPS_SAMPLES + k - 1) % FPS_SAMPLES;
            size_t cur = (oldest + k) % FPS_SAMPLES;
            h->scratch[deltas++] = counter_ms(h->presented[prev], h->presented[cur], frequency);
        }
        qsort(h->scratch, deltas, sizeof h->scratch[0], compare_doubles);
        max_ms = h->scratch[deltas - 1];
        size_t rank = (size_t)ceil(0.9 * (double)deltas);
        if (rank < 1) rank = 1;
        p90_ms = h->scratch[rank - 1];
    }
    double step_ms = h->step_ms[newest];

    char lines[FPS_OVERLAY_LINES][FPS_OVERLAY_COLUMNS];
    if (target_fps > 0) {
        snprintf(lines[0], sizeof lines[0], "FPS %.1f / %u", fps, (unsigned)target_fps);
        snprintf(lines[1], sizeof lines[1], "PERIOD %.2f MS", 1000.0 / (double)target_fps);
    } else {
        snprintf(lines[0], sizeof lines[0], "FPS %.1f / UNCAPPED", fps);
        snprintf(lines[1], sizeof lines[1], "PERIOD OFF");
    }
    snprintf(lines[2], sizeof lines[2], "P90 %.2f MAX %.2f MS", p90_ms, max_ms);
    snprintf(lines[3], sizeof lines[3], "STEP %.2f MS", step_ms);

    double pad = FPS_OVERLAY_SCALE * 2.0;
    double line_step = FPS_OVERLAY_SCALE * 10.0;
    size_t widest = 0;
    for (int i = 0; i < FPS_OVERLAY_LINES; i++) {
        size_t len = strlen(lines[i]);
        if (len > widest) widest = len;
    }
    SDL_FRect backing;
    backing.x = 4.0f;
    backing.y = 4.0f;
    backing.w = (float)(widest * 8.0 * FPS_OVERLAY_SCALE + pad * 2.0);
    backing.h = (float)(FPS_OVERLAY_LINES * line_step + pad * 2.0 - FPS_OVERLAY_SCALE * 2.0);
    (void)SDL_SetRenderDrawColor(renderer, 0, 0, 0, 160);
    (void)SDL_RenderFillRectF(renderer, &backing);

    SDL_Color yellow = {255, 255, 0, 255};
    for (int i = 0; i < FPS_OVERLAY_LINES; i++) {
        size_t len = strlen(lines[i]);
        render_text(
            renderer,
            4.0 + pad,
            4.0 + pad + (double)i * line_step,
            FPS_OVERLAY_SCALE,
            (const uint8_t *)lines[i],
            len,
            yellow
        );
    }
}

/* Catch-up cap: if the frame deadline is more than this far behind the clock, drop the missed
 * deadlines instead of trying to catch up. */
#define FPS_CLAMP_MS 100.0

/* ---- main loop --------------------------------------------------------------------------- */

int main(int argc, char **argv) {
    host_state host = {0};
    input_state input = {0};
    lm_platform_config_outcome config_out;
    lm_platform_start_outcome start_out;
    lm_platform_step_outcome step_out;
    lm_instance *instance = NULL;
    app_state state;
    char scancode_names[SDL_NUM_SCANCODES][KEY_NAME_MAX];
    char *title = NULL;
    FILE *script = NULL;
    char *script_line = NULL;
    size_t script_line_cap = 0;
    int headless = 0;
    uint32_t config_width = 0;
    uint32_t config_height = 0;
    uint32_t fps = 0;
    Uint64 frequency = 1;
    Uint64 start_counter = 0;
    Uint64 prev_frame_start = 0;
    double next_deadline = 0.0;
    fps_history fps_hist = {0};
    int overlay = 0;
    int sdl_started = 0;
    int exit_code = 0;

    if (argc == 1) {
        headless = 0;
    } else if (
        argc == 4 && strcmp(argv[1], "--headless") == 0 && strcmp(argv[2], "--script") == 0
    ) {
        headless = 1;
        script = fopen(argv[3], "r");
        if (script == NULL) {
            fprintf(stderr, "cannot open script: %s\n", argv[3]);
            return 1;
        }
    } else {
        fprintf(stderr, "usage: %s [--headless --script <file>]\n", argv[0]);
        return 1;
    }
    host.headless = headless;

    memset(scancode_names, 0, sizeof scancode_names);

    lm_host host_table = {0};
    host_table.context = &host;
    host_table.draw_clear = draw_clear;
    host_table.draw_rect = draw_rect;
    host_table.draw_circle = draw_circle;
    host_table.draw_line = draw_line;
    host_table.draw_triangle = draw_triangle;
    host_table.draw_text = draw_text;
    host_table.driver_configure_browser = configure_browser;
    host_table.driver_next_browser_frame = next_browser_frame;

    lm_failure create_failure = {0};
    if (lm_create(&host_table, &instance, &create_failure) != LM_STATUS_OK) {
        print_failure(&create_failure);
        if (script != NULL) fclose(script);
        return 70;
    }

    /* Window config is read once; copy the title into a NUL-terminated buffer. */
    if (platform_config(instance, &config_out) != LM_STATUS_OK) {
        print_failure(&config_out.as.failure);
        exit_code = 70;
        goto cleanup;
    }
    {
        lm_Driver_Config config = config_out.as.ok.value;
        config_width = *lm_Driver_Config_at_width(&config);
        config_height = *lm_Driver_Config_at_height(&config);
        fps = *lm_Driver_Config_at_fps(&config);
        lm_String text = *lm_Driver_Config_at_title(&config);
        size_t length = lm_String_length(text);
        title = malloc(length + 1);
        if (title == NULL) host_oom();
        memcpy(title, lm_String_bytes(text), length);
        title[length] = '\0';
        begin_values(instance);
        lm_Driver_Config_drop(config);
        (void)lm_end(instance);
    }

    if (headless) {
        uint64_t frame_index = 1;
        log_clear(&host);
        host.frame_active = 1;
        lm_status status = platform_start(instance, &start_out);
        host.frame_active = 0;
        if (status != LM_STATUS_OK) {
            print_failure(&start_out.as.failure);
            exit_code = 70;
            goto cleanup;
        }
        state = start_out.as.ok.value.item0;
        {
            int done = start_out.as.ok.value.item1;
            printf("frame 0 done=%d |", done);
            if (host.log_len > 0) printf(" %s", host.log);
            printf("\n");
            fflush(stdout);
            if (done) {
                exit_code = 0;
                goto cleanup;
            }
        }
        for (;;) {
            script_read_line(script, &script_line, &script_line_cap);
            input_begin_frame(&input);
            if (!apply_script_line(script_line, &input, (unsigned long)frame_index)) {
                exit_code = 1;
                goto cleanup;
            }
            double dt = fps > 0 ? 1.0 / (double)fps : 0.0;
            double time = (double)frame_index * dt;
            lm_Input made = make_input(instance, &input, dt, time, config_width, config_height);
            log_clear(&host);
            host.frame_active = 1;
            status = platform_step(instance, &state, made, &step_out);
            host.frame_active = 0;
            if (status != LM_STATUS_OK) {
                print_failure(&step_out.as.failure);
                exit_code = 70;
                goto cleanup;
            }
            drop_input(instance, made);
            {
                int done = step_out.as.ok.value;
                printf("frame %llu done=%d |", (unsigned long long)frame_index, done);
                if (host.log_len > 0) printf(" %s", host.log);
                printf("\n");
                fflush(stdout);
                if (done || input.quit) {
                    exit_code = 0;
                    break;
                }
            }
            frame_index++;
        }
        goto cleanup;
    }

    overlay = fps_env_enabled();

    SDL_SetMainReady();
    if (SDL_Init(SDL_INIT_VIDEO) != 0) {
        fprintf(stderr, "SDL_Init: %s\n", SDL_GetError());
        exit_code = 1;
        goto cleanup;
    }
    sdl_started = 1;
    host.window = SDL_CreateWindow(
        title,
        SDL_WINDOWPOS_CENTERED,
        SDL_WINDOWPOS_CENTERED,
        (int)config_width,
        (int)config_height,
        0
    );
    if (host.window == NULL) {
        fprintf(stderr, "SDL_CreateWindow: %s\n", SDL_GetError());
        exit_code = 1;
        goto cleanup;
    }
    host.renderer = SDL_CreateRenderer(host.window, -1, SDL_RENDERER_ACCELERATED);
    if (host.renderer == NULL) {
        fprintf(stderr, "SDL_CreateRenderer: %s\n", SDL_GetError());
        exit_code = 1;
        goto cleanup;
    }
    if (SDL_SetRenderDrawBlendMode(host.renderer, SDL_BLENDMODE_BLEND) != 0) {
        fprintf(stderr, "SDL_SetRenderDrawBlendMode: %s\n", SDL_GetError());
        exit_code = 1;
        goto cleanup;
    }

    {
        int mouse_x = 0;
        int mouse_y = 0;
        (void)SDL_GetMouseState(&mouse_x, &mouse_y);
        update_mouse_position(&host, &input, mouse_x, mouse_y);
    }

    frequency = SDL_GetPerformanceFrequency();
    if (frequency == 0) frequency = 1;
    start_counter = SDL_GetPerformanceCounter();
    prev_frame_start = start_counter;
    next_deadline = (double)start_counter;

    /* Frame 0: no Input yet, and a clean black target. */
    {
        (void)SDL_SetRenderDrawColor(host.renderer, 0, 0, 0, 255);
        (void)SDL_RenderClear(host.renderer);
        host.frame_active = 1;
        Uint64 step_begin = SDL_GetPerformanceCounter();
        lm_status status = platform_start(instance, &start_out);
        Uint64 step_end = SDL_GetPerformanceCounter();
        host.frame_active = 0;
        if (status != LM_STATUS_OK) {
            print_failure(&start_out.as.failure);
            exit_code = 70;
            goto cleanup;
        }
        state = start_out.as.ok.value.item0;
        SDL_RenderPresent(host.renderer);
        if (overlay)
            fps_record(&fps_hist, SDL_GetPerformanceCounter(),
                       counter_ms(step_begin, step_end, frequency));
        if (start_out.as.ok.value.item1) {
            exit_code = 0;
            goto cleanup;
        }
    }

    for (;;) {
        /* Pace to fps by accumulating deadlines, so late sleeps are corrected on later frames
         * instead of shifting every period. A long stall drops missed deadlines rather than
         * running a burst of unthrottled frames to catch up. */
        if (fps > 0) {
            Uint64 check = SDL_GetPerformanceCounter();
            double wait_ms = (next_deadline - (double)check) * 1000.0 / (double)frequency;
            if (wait_ms < -FPS_CLAMP_MS) {
                next_deadline = (double)check;
            } else {
                if (wait_ms >= 1.0) SDL_Delay((Uint32)ceil(wait_ms));
                next_deadline += (double)frequency / (double)fps;
            }
        }

        Uint64 now = SDL_GetPerformanceCounter();
        double dt = (double)(now - prev_frame_start) / (double)frequency;
        double time = (double)(now - start_counter) / (double)frequency;
        prev_frame_start = now;

        input_begin_frame(&input);
        pump_events(&host, &input, scancode_names);

        lm_Input made = make_input(instance, &input, dt, time, config_width, config_height);

        (void)SDL_SetRenderDrawColor(host.renderer, 0, 0, 0, 255);
        (void)SDL_RenderClear(host.renderer);

        host.frame_active = 1;
        Uint64 step_begin = SDL_GetPerformanceCounter();
        lm_status status = platform_step(instance, &state, made, &step_out);
        Uint64 step_end = SDL_GetPerformanceCounter();
        host.frame_active = 0;
        if (status != LM_STATUS_OK) {
            print_failure(&step_out.as.failure);
            exit_code = 70;
            goto cleanup;
        }
        drop_input(instance, made);
        if (overlay) draw_fps_overlay(host.renderer, &fps_hist, step_end, frequency, fps);
        SDL_RenderPresent(host.renderer);
        if (overlay)
            fps_record(&fps_hist, SDL_GetPerformanceCounter(),
                       counter_ms(step_begin, step_end, frequency));
        if (step_out.as.ok.value || input.quit) {
            exit_code = 0;
            goto cleanup;
        }
    }

cleanup:
    /* This frees the state too, and all else that the program made. */
    if (instance != NULL) (void)lm_destroy(instance);
    if (host.renderer != NULL) SDL_DestroyRenderer(host.renderer);
    if (host.window != NULL) SDL_DestroyWindow(host.window);
    if (sdl_started) SDL_Quit();
    free(title);
    free(host.log);
    free(script_line);
    if (script != NULL) fclose(script);
    input_state_free(&input);
    return exit_code;
}
