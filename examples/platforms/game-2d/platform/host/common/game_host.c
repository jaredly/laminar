/* Shared SDL2 host core for local:game-2d. See game_host.h for the host contract. */
#include "game_host.h"
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define PI 3.14159265358979323846
#define CIRCLE_SEGMENTS_MIN 12
#define CIRCLE_SEGMENTS_MAX 256

/* ---- headless draw log --------------------------------------------------------------------- */

static void log_reserve(host_state *host, size_t extra) {
    size_t needed = host->log_len + extra + 1;
    if (needed <= host->log_cap) return;
    size_t next = host->log_cap == 0 ? 256 : host->log_cap;
    while (next < needed)
        next *= 2;
    char *grown = realloc(host->log, next);
    if (grown == NULL) game_host_oom();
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
    if (needed < 0) game_host_oom();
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
#define DRAW_BEGIN(host_ptr, out)                                                                  \
    do {                                                                                           \
        if (!(host_ptr)->frame_active) {                                                           \
            (out)->as.failure = (lm_failure){"host-fault", "draw outside active frame"};           \
            return LM_STATUS_FATAL;                                                                \
        }                                                                                          \
    } while (0)

/* The ABI requires every callback. The SDL loop uses the three native entries. */
static const lm_failure browser_only = {"host-fault",
                                        "browser frame operations require the web editor"};

static lm_status configure_browser(void *context, lm_Driver_Config config,
                                   lm_driver_configure_browser_outcome *out) {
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
    /* SDL_RenderClear ignores the viewport. When a logical size is set (the Android shell
     * letterboxes the app), fill the logical canvas so the bars outside the viewport stay black. */
    int logical_w = 0;
    int logical_h = 0;
    SDL_RenderGetLogicalSize(host->renderer, &logical_w, &logical_h);
    if (logical_w > 0 && logical_h > 0) {
        SDL_Rect canvas;
        canvas.x = 0;
        canvas.y = 0;
        canvas.w = logical_w;
        canvas.h = logical_h;
        (void)SDL_RenderFillRect(host->renderer, &canvas);
    } else {
        (void)SDL_RenderClear(host->renderer);
    }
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
    if (a4)
        (void)SDL_RenderFillRectF(host->renderer, &rect);
    else
        (void)SDL_RenderDrawRectF(host->renderer, &rect);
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
            vertices[i + 1] = make_vertex(cx + radius * cos(angle), cy + radius * sin(angle), c);
        }
        for (int i = 0; i < segments; i++) {
            indices[i * 3 + 0] = 0;
            indices[i * 3 + 1] = i + 1;
            indices[i * 3 + 2] = ((i + 1) % segments) + 1;
        }
        (void)SDL_RenderGeometry(host->renderer, NULL, vertices, segments + 1, indices,
                                 segments * 3);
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
            vertices[i * 2 + 0] = make_vertex(cx + radius * cos_a, cy + radius * sin_a, c);
            vertices[i * 2 + 1] = make_vertex(cx + inner * cos_a, cy + inner * sin_a, c);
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
        (void)SDL_RenderGeometry(host->renderer, NULL, vertices, segments * 2, indices,
                                 segments * 6);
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
        if (c == '"')
            log_appendf(host, "\\\"");
        else if (c == '\\')
            log_appendf(host, "\\\\");
        else if (c == '\n')
            log_appendf(host, "\\n");
        else if (c == '\r')
            log_appendf(host, "\\r");
        else if (c == '\t')
            log_appendf(host, "\\t");
        else if (c < 0x20 || c == 0x7f)
            log_appendf(host, "\\x%02x", (unsigned)c);
        else
            log_appendf(host, "%c", c);
    }
    log_appendf(host, "\"");
}

/* Render UTF-8 `data` at (x, y) with an integer pixel `scale` (from text_scale). Shared by the
 * hosted Draw.text op and the host-side debug overlay, which must not enter the draw log. */
void game_host_render_text(SDL_Renderer *renderer, double x, double y, double scale,
                           const uint8_t *data, size_t length, SDL_Color c) {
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
    game_host_render_text(host->renderer, a0, a1, text_scale(a2),
                          (const uint8_t *)lm_String_bytes(a3), length, c);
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

static uint32_t input_intern(input_state *in, const char *name, size_t length) {
    for (size_t i = 0; i < in->name_count; i++) {
        if (in->lengths[i] == length && memcmp(in->names[i], name, length) == 0) return (uint32_t)i;
    }
    if (in->name_count == in->name_capacity) {
        size_t next = in->name_capacity == 0 ? 16 : in->name_capacity * 2;
        char **names = realloc(in->names, next * sizeof *names);
        if (names == NULL) game_host_oom();
        in->names = names;
        size_t *lengths = realloc(in->lengths, next * sizeof *lengths);
        if (lengths == NULL) game_host_oom();
        in->lengths = lengths;
        in->name_capacity = next;
    }
    char *copy = malloc(length == 0 ? 1 : length);
    if (copy == NULL) game_host_oom();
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
        if (grown == NULL) game_host_oom();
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
            for (size_t j = i + 1; j < *count; j++)
                ids[j - 1] = ids[j];
            *count -= 1;
            return;
        }
    }
}

static int physical_key_held(const input_state *in, uint32_t id) {
    return id_list_contains(in->held_keys, in->held_key_count, id);
}

static int virtual_key_held(const input_state *in, uint32_t id) {
    for (size_t i = 0; i < in->virtual_pointer_count; i++) {
        if (in->virtual_pointers[i].key_id == id) return 1;
    }
    return 0;
}

static int key_held(const input_state *in, uint32_t id) {
    return physical_key_held(in, id) || virtual_key_held(in, id);
}

/* Named-event state transitions: shared by SDL events and scripted input. Names are plain byte
 * strings; interned storage keeps held names alive across frames. Physical and virtual sources
 * are tracked separately so one source releasing does not release a key held by the other. */
void game_input_key_down(input_state *in, const char *name, size_t length) {
    uint32_t id = input_intern(in, name, length);
    int was_physical = physical_key_held(in, id);
    int was_held = key_held(in, id);
    if (!was_physical)
        id_list_push(&in->held_keys, &in->held_key_count, &in->held_key_capacity, id);
    /* A repeat from the same physical source is a separate press; a different source already
     * holding the key does not add a press edge. */
    if (!was_held || was_physical)
        id_list_push(&in->pressed_keys, &in->pressed_key_count, &in->pressed_key_capacity, id);
}

void game_input_key_up(input_state *in, const char *name, size_t length) {
    uint32_t id = input_intern(in, name, length);
    if (!physical_key_held(in, id)) return;
    id_list_remove(in->held_keys, &in->held_key_count, id);
    if (!key_held(in, id))
        id_list_push(&in->released_keys, &in->released_key_count, &in->released_key_capacity, id);
}

void game_input_mouse_down(input_state *in, const char *button, size_t length) {
    uint32_t id = input_intern(in, button, length);
    if (id_list_contains(in->held_buttons, in->held_button_count, id)) return;
    id_list_push(&in->held_buttons, &in->held_button_count, &in->held_button_capacity, id);
    id_list_push(&in->pressed_buttons, &in->pressed_button_count, &in->pressed_button_capacity, id);
}

void game_input_mouse_up(input_state *in, const char *button, size_t length) {
    uint32_t id = input_intern(in, button, length);
    if (!id_list_contains(in->held_buttons, in->held_button_count, id)) return;
    id_list_remove(in->held_buttons, &in->held_button_count, id);
    id_list_push(&in->released_buttons, &in->released_button_count, &in->released_button_capacity,
                 id);
}

void game_input_mouse_move(input_state *in, double x, double y) {
    in->mouse_x = x;
    in->mouse_y = y;
}

void game_input_wheel_add(input_state *in, double delta) { in->wheel += delta; }

static void touch_points_push(touch_point **points, size_t *count, size_t *capacity, int64_t id,
                              double x, double y) {
    if (*count == *capacity) {
        size_t next = *capacity == 0 ? 8 : *capacity * 2;
        touch_point *grown = realloc(*points, next * sizeof *grown);
        if (grown == NULL) game_host_oom();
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
int game_input_touch_down(input_state *in, int64_t id, double x, double y) {
    if (input_touch_index(in, id) >= 0) return 0;
    touch_points_push(&in->touches, &in->touch_count, &in->touch_capacity, id, x, y);
    touch_points_push(&in->touches_pressed, &in->touches_pressed_count,
                      &in->touches_pressed_capacity, id, x, y);
    return 1;
}

int game_input_touch_move(input_state *in, int64_t id, double x, double y) {
    int index = input_touch_index(in, id);
    if (index < 0) return 0;
    in->touches[index].x = x;
    in->touches[index].y = y;
    return 1;
}

int game_input_touch_release(input_state *in, int64_t id) {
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

/* ---- touch modes, virtual keys and host pointer routing ------------------------------------ */

void game_input_configure_touch(input_state *in, const lm_Input_TouchMode *mode, double width,
                                double height, double key_size) {
    in->virtual_key_count = 0;
    in->virtual_pointer_count = 0;
    in->touch_width = width;
    in->touch_height = height;
    in->touch_key_size = key_size > 0.0 && isfinite(key_size) ? key_size : 44.0;
    in->touch_capable = 0;
    in->touch_seen = 0;
    in->touch_mode = GAME_TOUCH_OFF;
    if (mode == NULL) return;
    if (mode->tag == LM_Input_TouchMode_Keys) {
        in->touch_mode = GAME_TOUCH_KEYS;
        if (mode->as.Keys != NULL) {
            lm_List_String list = *mode->as.Keys;
            while (list.tag == LM_List_String_cons && list.as.cons != NULL) {
                lm_String key = list.as.cons->item0;
                uint32_t id = input_intern(in, lm_String_bytes(key), lm_String_length(key));
                id_list_push(&in->virtual_keys, &in->virtual_key_count, &in->virtual_key_capacity,
                             id);
                list = list.as.cons->item1;
            }
        }
    } else if (mode->tag == LM_Input_TouchMode_Native) {
        in->touch_mode = GAME_TOUCH_NATIVE;
    }
}

void game_input_set_touch_surface(input_state *in, double width, double height) {
    in->touch_width = width;
    in->touch_height = height;
}

void game_input_set_virtual_key_size(input_state *in, double size) {
    if (size > 0.0 && isfinite(size)) in->touch_key_size = size;
}

void game_input_set_touch_capable(input_state *in, int capable) {
    in->touch_capable = capable != 0;
}

int game_input_touch_mode(const input_state *in) { return (int)in->touch_mode; }

int game_input_virtual_bar_visible(const input_state *in) {
    return in->touch_mode == GAME_TOUCH_KEYS && in->virtual_key_count > 0 &&
           (in->touch_capable || in->touch_seen) && in->touch_width > 0.0 && in->touch_height > 0.0;
}

static int compute_virtual_layout(const input_state *in, game_rect *bar, double *cell_width,
                                  double *cell_height, size_t *columns) {
    size_t count = in->virtual_key_count;
    double width = in->touch_width;
    double height = in->touch_height;
    double target =
        in->touch_key_size > 0.0 && isfinite(in->touch_key_size) ? in->touch_key_size : 44.0;
    if (count == 0 || !(width > 0.0) || !(height > 0.0) || !isfinite(width) || !isfinite(height))
        return 0;
    if (target > height) target = height;
    size_t cols = (size_t)floor(width / target);
    if (cols < 1) cols = 1;
    if (cols > count) cols = count;
    size_t rows = (count + cols - 1) / cols;
    if ((double)rows * target > height) target = height / (double)rows;
    double bar_height = (double)rows * target;
    double cell_w = width / (double)cols;
    *bar = (game_rect){0.0, height - bar_height, width, bar_height};
    *cell_width = cell_w;
    *cell_height = target;
    *columns = cols;
    return 1;
}

int game_host_virtual_key_rect(const input_state *in, size_t index, game_rect *out) {
    if (out == NULL || index >= in->virtual_key_count) return 0;
    game_rect bar;
    double cell_w = 0.0;
    double cell_h = 0.0;
    size_t cols = 0;
    if (!compute_virtual_layout(in, &bar, &cell_w, &cell_h, &cols)) return 0;
    size_t col = index % cols;
    size_t row = index / cols;
    *out = (game_rect){bar.x + (double)col * cell_w, bar.y + (double)row * cell_h, cell_w, cell_h};
    return 1;
}

static int virtual_key_at(const input_state *in, double x, double y) {
    game_rect bar;
    double cell_w = 0.0;
    double cell_h = 0.0;
    size_t cols = 0;
    if (!compute_virtual_layout(in, &bar, &cell_w, &cell_h, &cols)) return -1;
    if (!(cell_w > 0.0) || !(cell_h > 0.0)) return -1;
    if (x < bar.x || x >= bar.x + bar.width || y < bar.y || y >= bar.y + bar.height) return -1;
    size_t col = (size_t)floor((x - bar.x) / cell_w);
    size_t row = (size_t)floor((y - bar.y) / cell_h);
    if (col >= cols) return -1;
    size_t index = row * cols + col;
    if (index >= in->virtual_key_count) return -1;
    return (int)index;
}

static int virtual_pointer_index(const input_state *in, int64_t id) {
    for (size_t i = 0; i < in->virtual_pointer_count; i++) {
        if (in->virtual_pointers[i].id == id) return (int)i;
    }
    return -1;
}

static void virtual_pointer_push(input_state *in, int64_t id, uint32_t key_id) {
    if (in->virtual_pointer_count == in->virtual_pointer_capacity) {
        size_t next = in->virtual_pointer_capacity == 0 ? 8 : in->virtual_pointer_capacity * 2;
        virtual_pointer *grown = realloc(in->virtual_pointers, next * sizeof *grown);
        if (grown == NULL) game_host_oom();
        in->virtual_pointers = grown;
        in->virtual_pointer_capacity = next;
    }
    in->virtual_pointers[in->virtual_pointer_count++] = (virtual_pointer){id, key_id};
}

static void virtual_pointer_remove_at(input_state *in, size_t index) {
    for (size_t i = index + 1; i < in->virtual_pointer_count; i++)
        in->virtual_pointers[i - 1] = in->virtual_pointers[i];
    in->virtual_pointer_count -= 1;
}

void game_input_virtual_key_down(input_state *in, int64_t pointer_id, const char *name,
                                 size_t length) {
    if (in->touch_mode != GAME_TOUCH_KEYS) return;
    uint32_t key_id = input_intern(in, name, length);
    int index = virtual_pointer_index(in, pointer_id);
    if (index >= 0) {
        uint32_t previous = in->virtual_pointers[index].key_id;
        if (previous == key_id) return;
        virtual_pointer_remove_at(in, (size_t)index);
        if (!key_held(in, previous))
            id_list_push(&in->released_keys, &in->released_key_count, &in->released_key_capacity,
                         previous);
    }
    int active = key_held(in, key_id);
    virtual_pointer_push(in, pointer_id, key_id);
    if (!active)
        id_list_push(&in->pressed_keys, &in->pressed_key_count, &in->pressed_key_capacity, key_id);
}

static void virtual_key_release(input_state *in, int64_t pointer_id) {
    int index = virtual_pointer_index(in, pointer_id);
    if (index < 0) return;
    uint32_t key_id = in->virtual_pointers[index].key_id;
    virtual_pointer_remove_at(in, (size_t)index);
    if (!key_held(in, key_id))
        id_list_push(&in->released_keys, &in->released_key_count, &in->released_key_capacity,
                     key_id);
}

void game_input_virtual_key_up(input_state *in, int64_t pointer_id) {
    virtual_key_release(in, pointer_id);
}

void game_input_virtual_key_cancel(input_state *in, int64_t pointer_id) {
    virtual_key_release(in, pointer_id);
}

int game_input_pointer_down(input_state *in, int64_t id, double x, double y) {
    if (in->touch_mode == GAME_TOUCH_OFF) return 1;
    if (in->touch_mode == GAME_TOUCH_NATIVE) {
        in->touch_seen = 1;
        return game_input_touch_down(in, id, x, y);
    }
    int was_visible = game_input_virtual_bar_visible(in);
    in->touch_seen = 1;
    if (virtual_pointer_index(in, id) >= 0) return 0;
    if (!was_visible) return 1;
    int index = virtual_key_at(in, x, y);
    if (index < 0) return 1;
    uint32_t key_id = in->virtual_keys[index];
    game_input_virtual_key_down(in, id, in->names[key_id], in->lengths[key_id]);
    return 1;
}

int game_input_pointer_move(input_state *in, int64_t id, double x, double y) {
    if (in->touch_mode == GAME_TOUCH_OFF) return 1;
    in->touch_seen = 1;
    if (in->touch_mode == GAME_TOUCH_NATIVE) return game_input_touch_move(in, id, x, y);
    return 1;
}

int game_input_pointer_up(input_state *in, int64_t id) {
    if (in->touch_mode == GAME_TOUCH_OFF) return 1;
    in->touch_seen = 1;
    if (in->touch_mode == GAME_TOUCH_NATIVE) return game_input_touch_release(in, id);
    virtual_key_release(in, id);
    return 1;
}

int game_input_pointer_cancel(input_state *in, int64_t id) {
    if (in->touch_mode == GAME_TOUCH_OFF) return 1;
    in->touch_seen = 1;
    if (in->touch_mode == GAME_TOUCH_NATIVE) return game_input_touch_release(in, id);
    virtual_key_release(in, id);
    return 1;
}

static int name_is(const char *bytes, size_t length, const char *text) {
    size_t text_len = strlen(text);
    return length == text_len && memcmp(bytes, text, length) == 0;
}

static const char *virtual_key_label(const char *bytes, size_t length, char *buffer,
                                     size_t buffer_size, size_t *label_length) {
    if (name_is(bytes, length, "ArrowUp")) {
        *label_length = 2;
        return "Up";
    }
    if (name_is(bytes, length, "ArrowDown")) {
        *label_length = 4;
        return "Down";
    }
    if (name_is(bytes, length, "ArrowLeft")) {
        *label_length = 4;
        return "Left";
    }
    if (name_is(bytes, length, "ArrowRight")) {
        *label_length = 5;
        return "Right";
    }
    if (name_is(bytes, length, " ")) {
        *label_length = 5;
        return "Space";
    }
    if (length < buffer_size) {
        memcpy(buffer, bytes, length);
        buffer[length] = '\0';
        *label_length = length;
        return buffer;
    }
    *label_length = length;
    return bytes;
}

void game_host_draw_virtual_bar(host_state *host, const input_state *in) {
    if (host == NULL || in == NULL || host->headless || host->renderer == NULL) return;
    if (!game_input_virtual_bar_visible(in)) return;
    game_rect bar;
    double cell_w = 0.0;
    double cell_h = 0.0;
    size_t cols = 0;
    if (!compute_virtual_layout(in, &bar, &cell_w, &cell_h, &cols)) return;
    SDL_Renderer *renderer = host->renderer;
    (void)SDL_SetRenderDrawColor(renderer, 8, 10, 18, 180);
    SDL_FRect background;
    background.x = (float)bar.x;
    background.y = (float)bar.y;
    background.w = (float)bar.width;
    background.h = (float)bar.height;
    (void)SDL_RenderFillRectF(renderer, &background);
    for (size_t i = 0; i < in->virtual_key_count; i++) {
        game_rect rect;
        if (!game_host_virtual_key_rect(in, i, &rect)) continue;
        int pressed = key_held(in, in->virtual_keys[i]);
        if (pressed)
            (void)SDL_SetRenderDrawColor(renderer, 72, 116, 210, 235);
        else
            (void)SDL_SetRenderDrawColor(renderer, 28, 32, 48, 215);
        SDL_FRect key_rect;
        key_rect.x = (float)(rect.x + 1.0);
        key_rect.y = (float)(rect.y + 1.0);
        key_rect.w = (float)(rect.width - 2.0);
        key_rect.h = (float)(rect.height - 2.0);
        (void)SDL_RenderFillRectF(renderer, &key_rect);
        (void)SDL_SetRenderDrawColor(renderer, 220, 228, 245, 220);
        (void)SDL_RenderDrawRectF(renderer, &key_rect);
        char label_buffer[KEY_NAME_MAX];
        size_t label_length = 0;
        const char *label =
            virtual_key_label(in->names[in->virtual_keys[i]], in->lengths[in->virtual_keys[i]],
                              label_buffer, sizeof label_buffer, &label_length);
        if (label_length == 0) continue;
        double max_w = (rect.width - 12.0) / (8.0 * (double)label_length);
        double max_h = (rect.height - 12.0) / 8.0;
        double scale = floor(max_w < max_h ? max_w : max_h);
        if (scale < 1.0) scale = 1.0;
        double text_w = 8.0 * scale * (double)label_length;
        double text_h = 8.0 * scale;
        double text_x = rect.x + (rect.width - text_w) * 0.5;
        double text_y = rect.y + (rect.height - text_h) * 0.5;
        SDL_Color white = {255, 255, 255, 255};
        game_host_render_text(renderer, text_x, text_y, scale, (const uint8_t *)label, label_length,
                              white);
    }
}

void game_input_quit(input_state *in) { in->quit = 1; }

int game_input_quit_requested(const input_state *in) { return in->quit != 0; }

/* Focus loss, pause or cancellation: release every held key, button and touch so nothing sticks.
 * Events already received this frame stay; release edges are appended for held state. */
void game_input_clear_held(input_state *in) {
    for (size_t i = 0; i < in->held_key_count; i++) {
        id_list_push(&in->released_keys, &in->released_key_count, &in->released_key_capacity,
                     in->held_keys[i]);
    }
    for (size_t i = 0; i < in->virtual_pointer_count; i++) {
        uint32_t key_id = in->virtual_pointers[i].key_id;
        if (physical_key_held(in, key_id)) continue;
        int earlier = 0;
        for (size_t j = 0; j < i; j++) {
            if (in->virtual_pointers[j].key_id == key_id) {
                earlier = 1;
                break;
            }
        }
        if (!earlier)
            id_list_push(&in->released_keys, &in->released_key_count, &in->released_key_capacity,
                         key_id);
    }
    in->held_key_count = 0;
    in->virtual_pointer_count = 0;
    for (size_t i = 0; i < in->held_button_count; i++) {
        id_list_push(&in->released_buttons, &in->released_button_count,
                     &in->released_button_capacity, in->held_buttons[i]);
    }
    in->held_button_count = 0;
    for (size_t i = 0; i < in->touch_count; i++) {
        touch_points_push(&in->touches_released, &in->touches_released_count,
                          &in->touches_released_capacity, in->touches[i].id, in->touches[i].x,
                          in->touches[i].y);
    }
    in->touch_count = 0;
}

/* Start a new frame: reset per-frame events, wheel and quit; held state persists. */
void game_input_begin_frame(input_state *in) {
    in->pressed_key_count = 0;
    in->released_key_count = 0;
    in->pressed_button_count = 0;
    in->released_button_count = 0;
    in->touches_pressed_count = 0;
    in->touches_released_count = 0;
    in->wheel = 0.0;
    in->quit = 0;
}

void game_input_state_free(input_state *in) {
    for (size_t i = 0; i < in->name_count; i++)
        free(in->names[i]);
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
    free(in->virtual_keys);
    free(in->virtual_pointers);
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

/* Held keys are the union of physical and virtual sources, each name once. Physical keys come
 * first, then virtual keys in first-hold order. */
static lm_List_String make_held_key_names(const input_state *in) {
    lm_List_String names = lm_List_String_make_nil();
    for (size_t i = in->virtual_pointer_count; i-- > 0;) {
        uint32_t id = in->virtual_pointers[i].key_id;
        if (physical_key_held(in, id)) continue;
        int earlier = 0;
        for (size_t j = 0; j < i; j++) {
            if (in->virtual_pointers[j].key_id == id) {
                earlier = 1;
                break;
            }
        }
        if (earlier) continue;
        lm_String name = lm_String_make(in->names[id], in->lengths[id]);
        names = lm_List_String_make_cons(name, names);
    }
    for (size_t i = in->held_key_count; i-- > 0;) {
        uint32_t id = in->held_keys[i];
        lm_String name = lm_String_make(in->names[id], in->lengths[id]);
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
void game_host_begin_values(lm_instance *instance) {
    if (lm_begin(instance) == LM_STATUS_OK) return;
    fprintf(stderr, "fatal: host-fault: the program is not idle\n");
    exit(70);
}

/* Build this frame's Input from the current input state. `drop_input` ends the host's hold. */
lm_Input game_host_make_input(lm_instance *instance, const input_state *in, double dt, double time,
                              uint32_t width, uint32_t height) {
    game_host_begin_values(instance);
    lm_List_String keys_down = make_held_key_names(in);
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
    lm_Input made =
        lm_Input_make(dt, height, keys_down, keys_pressed, keys_released, mouse_down, mouse_pressed,
                      mouse_released, in->mouse_x, in->mouse_y, in->quit != 0, time, touches_down,
                      touches_pressed, touches_released, in->wheel, width);
    (void)lm_end(instance);
    return made;
}

void game_host_drop_input(lm_instance *instance, lm_Input made) {
    game_host_begin_values(instance);
    lm_Input_drop(made);
    (void)lm_end(instance);
}

/* ---- lifecycle and host table --------------------------------------------------------------- */

void game_host_print_failure(const lm_failure *failure) {
    const char *code = (failure != NULL && failure->code != NULL) ? failure->code : "unknown";
    const char *message =
        (failure != NULL && failure->message != NULL) ? failure->message : "unknown failure";
    fprintf(stderr, "fatal: %s: %s\n", code, message);
}

void game_host_oom(void) {
    fprintf(stderr, "fatal: host-fault: out of memory\n");
    exit(70);
}

void game_host_bind(lm_host *table, host_state *host) {
    memset(table, 0, sizeof *table);
    table->context = host;
    table->draw_clear = draw_clear;
    table->draw_rect = draw_rect;
    table->draw_circle = draw_circle;
    table->draw_line = draw_line;
    table->draw_triangle = draw_triangle;
    table->draw_text = draw_text;
    table->driver_configure_browser = configure_browser;
    table->driver_next_browser_frame = next_browser_frame;
}

void game_host_set_headless(host_state *host, int headless) { host->headless = headless; }

void game_host_set_renderer(host_state *host, SDL_Renderer *renderer) { host->renderer = renderer; }

void game_host_begin_frame(host_state *host) { host->frame_active = 1; }

void game_host_end_frame(host_state *host) { host->frame_active = 0; }

void game_host_log_clear(host_state *host) { log_clear(host); }

const char *game_host_log_text(const host_state *host) {
    return host->log != NULL ? host->log : "";
}

size_t game_host_log_length(const host_state *host) { return host->log_len; }

void game_host_state_free(host_state *host) {
    free(host->log);
    memset(host, 0, sizeof *host);
}
