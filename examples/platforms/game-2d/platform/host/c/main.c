/* Desktop SDL2 shell for local:game-2d.
 *
 * The shared host core in ../common/game_host.h owns the draw target, all hosted Draw
 * operations, headless draw logging, input state and named-event transitions, and Input
 * construction. This shell keeps argument parsing, headless script reading, the SDL desktop
 * window/event loop, SDL event mapping, the FPS overlay and the process lifecycle.
 *
 * Each frame it clears the target to opaque black, calls `platform_start` (frame 0) or pumps SDL
 * events into an Input and calls `platform_step` (later frames), presents the frame, and stops
 * after the frame in which `done` is true or `quit` is set. Hosted Draw operations render
 * immediately into the current target, so call order is draw order.
 *
 * `platform_step` updates the state where it is, in the host's own variable (boundary ABI 3).
 * docs/host-invariants.md says what the host has to keep true of the program's values.
 *
 * The headless scripted mode (`--headless --script <file>`) drives the same input state without
 * touching SDL: draw operations append normalized entries to a per-frame log and each presented
 * frame prints one line (`frame <n> done=<0|1> | <entries>`).
 *
 * Exit codes: 0 on done/quit; 1 on SDL init/window/renderer failure or a bad script; 70 on a
 * fatal program status or a host invariant violation.
 */
#define SDL_MAIN_HANDLED
#include <SDL.h>
#include "../common/game_host.h"
#include <ctype.h>
#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* The state is the application's own type, so the host never names it. */
typedef __typeof__(((lm_platform_start_outcome *)0)->as.ok.value.item0) app_state;

/* ---- headless script --------------------------------------------------------------------- */

/* Read the next script line into `*buf` (reallocated as needed), stripping trailing CR/LF.
 * EOF yields an empty line, matching a blank script line. */
static void script_read_line(FILE *script, char **buf, size_t *cap) {
    if (*cap == 0) {
        *cap = 64;
        *buf = malloc(*cap);
        if (*buf == NULL) game_host_oom();
    }
    size_t len = 0;
    int c;
    while ((c = fgetc(script)) != EOF) {
        if (len + 1 >= *cap) {
            size_t next = *cap * 2;
            char *grown = realloc(*buf, next);
            if (grown == NULL) game_host_oom();
            *buf = grown;
            *cap = next;
        }
        if (c == '\n') break;
        (*buf)[len++] = (char)c;
    }
    (*buf)[len] = '\0';
    while (len > 0 && ((*buf)[len - 1] == '\r' || (*buf)[len - 1] == '\n'))
        (*buf)[--len] = '\0';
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
        game_input_key_down(in, value, strlen(value));
        return 1;
    }
    if (token_after_prefix(token, "keyup:", &value)) {
        if (value[0] == '\0') goto bad;
        game_input_key_up(in, value, strlen(value));
        return 1;
    }
    if (token_after_prefix(token, "mousedown:", &value)) {
        if (value[0] == '\0') goto bad;
        game_input_mouse_down(in, value, strlen(value));
        return 1;
    }
    if (token_after_prefix(token, "mouseup:", &value)) {
        if (value[0] == '\0') goto bad;
        game_input_mouse_up(in, value, strlen(value));
        return 1;
    }
    if (token_after_prefix(token, "mouse:", &value)) {
        char *comma = strchr(value, ',');
        if (comma == NULL || comma == value || strchr(comma + 1, ',') != NULL) goto bad;
        *comma = '\0';
        double x = 0.0;
        double y = 0.0;
        if (!parse_double_token(value, &x) || !parse_double_token(comma + 1, &y)) goto bad;
        game_input_mouse_move(in, x, y);
        return 1;
    }
    if (token_after_prefix(token, "wheel:", &value)) {
        double delta = 0.0;
        if (!parse_double_token(value, &delta)) goto bad;
        game_input_wheel_add(in, delta);
        return 1;
    }
    if (token_after_prefix(token, "touchdown:", &value) ||
        token_after_prefix(token, "pointerdown:", &value)) {
        int64_t id = 0;
        double x = 0.0;
        double y = 0.0;
        if (!parse_touch_point(value, &id, &x, &y) || !game_input_pointer_down(in, id, x, y))
            goto bad;
        return 1;
    }
    if (token_after_prefix(token, "touchmove:", &value) ||
        token_after_prefix(token, "pointermove:", &value)) {
        int64_t id = 0;
        double x = 0.0;
        double y = 0.0;
        if (!parse_touch_point(value, &id, &x, &y) || !game_input_pointer_move(in, id, x, y))
            goto bad;
        return 1;
    }
    if (token_after_prefix(token, "touchup:", &value) ||
        token_after_prefix(token, "pointerup:", &value)) {
        int64_t id = 0;
        if (!parse_int64_token(value, &id) || !game_input_pointer_up(in, id)) goto bad;
        return 1;
    }
    if (token_after_prefix(token, "touchcancel:", &value) ||
        token_after_prefix(token, "pointercancel:", &value)) {
        int64_t id = 0;
        if (!parse_int64_token(value, &id) || !game_input_pointer_cancel(in, id)) goto bad;
        return 1;
    }
    if (token_after_prefix(token, "vkeydown:", &value)) {
        char *comma = strchr(value, ',');
        if (comma == NULL || comma == value || comma[1] == '\0') goto bad;
        *comma = '\0';
        int64_t id = 0;
        if (!parse_int64_token(value, &id)) goto bad;
        game_input_virtual_key_down(in, id, comma + 1, strlen(comma + 1));
        return 1;
    }
    if (token_after_prefix(token, "vkeyup:", &value)) {
        int64_t id = 0;
        if (!parse_int64_token(value, &id)) goto bad;
        game_input_virtual_key_up(in, id);
        return 1;
    }
    if (token_after_prefix(token, "vkeycancel:", &value)) {
        int64_t id = 0;
        if (!parse_int64_token(value, &id)) goto bad;
        game_input_virtual_key_cancel(in, id);
        return 1;
    }
    if (strcmp(token, "blur") == 0 || strcmp(token, "pause") == 0) {
        game_input_clear_held(in);
        return 1;
    }
    if (strcmp(token, "touchcapable") == 0) {
        game_input_set_touch_capable(in, 1);
        return 1;
    }
    if (strcmp(token, "quit") == 0) {
        game_input_quit(in);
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
        while (*cursor != '\0' && isspace((unsigned char)*cursor))
            cursor++;
        if (*cursor == '\0') break;
        char *token = cursor;
        while (*cursor != '\0' && !isspace((unsigned char)*cursor))
            cursor++;
        if (*cursor != '\0') *cursor++ = '\0';
        if (!apply_script_token(token, in, frame)) return 0;
    }
    return 1;
}

/* ---- SDL event mapping ------------------------------------------------------------------- */

/* Browser KeyboardEvent.key spellings for named keys. */
static const char *named_key_name(SDL_Keycode sym) {
    switch (sym) {
    case SDLK_UP:
        return "ArrowUp";
    case SDLK_DOWN:
        return "ArrowDown";
    case SDLK_LEFT:
        return "ArrowLeft";
    case SDLK_RIGHT:
        return "ArrowRight";
    case SDLK_ESCAPE:
        return "Escape";
    case SDLK_RETURN:
        return "Enter";
    case SDLK_TAB:
        return "Tab";
    case SDLK_BACKSPACE:
        return "Backspace";
    case SDLK_DELETE:
        return "Delete";
    case SDLK_INSERT:
        return "Insert";
    case SDLK_HOME:
        return "Home";
    case SDLK_END:
        return "End";
    case SDLK_PAGEUP:
        return "PageUp";
    case SDLK_PAGEDOWN:
        return "PageDown";
    case SDLK_F1:
        return "F1";
    case SDLK_F2:
        return "F2";
    case SDLK_F3:
        return "F3";
    case SDLK_F4:
        return "F4";
    case SDLK_F5:
        return "F5";
    case SDLK_F6:
        return "F6";
    case SDLK_F7:
        return "F7";
    case SDLK_F8:
        return "F8";
    case SDLK_F9:
        return "F9";
    case SDLK_F10:
        return "F10";
    case SDLK_F11:
        return "F11";
    case SDLK_F12:
        return "F12";
    case SDLK_LSHIFT:
    case SDLK_RSHIFT:
        return "Shift";
    case SDLK_LCTRL:
    case SDLK_RCTRL:
        return "Control";
    case SDLK_LALT:
    case SDLK_RALT:
        return "Alt";
    case SDLK_LGUI:
    case SDLK_RGUI:
        return "Meta";
    default:
        return NULL;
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
    case SDL_BUTTON_LEFT:
        return "left";
    case SDL_BUTTON_RIGHT:
        return "right";
    case SDL_BUTTON_MIDDLE:
        return "middle";
    default:
        return NULL;
    }
}

static void update_mouse_position(host_state *host, input_state *in, int x, int y) {
    float logical_x = 0.0f;
    float logical_y = 0.0f;
    SDL_RenderWindowToLogical(host->renderer, x, y, &logical_x, &logical_y);
    game_input_mouse_move(in, (double)logical_x, (double)logical_y);
}

/* Pump all pending SDL events into the input state. `scancode_names` remembers the key name a
 * physical key produced on key-down so key-up releases the same name even if modifiers changed. */
static void pump_events(host_state *host, input_state *in, char (*scancode_names)[KEY_NAME_MAX]) {
    SDL_Event event;
    while (SDL_PollEvent(&event)) {
        switch (event.type) {
        case SDL_QUIT:
            game_input_quit(in);
            break;
        case SDL_WINDOWEVENT:
            if (event.window.event == SDL_WINDOWEVENT_CLOSE) {
                game_input_quit(in);
            } else if (event.window.event == SDL_WINDOWEVENT_FOCUS_LOST) {
                game_input_clear_held(in);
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
            game_input_key_down(in, name, length);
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
            } else if (!map_key_name(event.key.keysym.sym, event.key.keysym.mod, name, &length)) {
                break;
            }
            game_input_key_up(in, name, length);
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
            if (event.type == SDL_MOUSEBUTTONDOWN)
                game_input_mouse_down(in, button, length);
            else
                game_input_mouse_up(in, button, length);
            break;
        }
        case SDL_MOUSEWHEEL: {
            double delta = (double)event.wheel.preciseY;
            if (delta == 0.0) delta = (double)event.wheel.y;
            game_input_wheel_add(in, delta);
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
static void draw_fps_overlay(SDL_Renderer *renderer, fps_history *h, Uint64 now, Uint64 frequency,
                             uint32_t target_fps) {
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
        game_host_render_text(renderer, 4.0 + pad, 4.0 + pad + (double)i * line_step,
                              FPS_OVERLAY_SCALE, (const uint8_t *)lines[i], len, yellow);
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
    SDL_Window *window = NULL;
    SDL_Renderer *renderer = NULL;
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
    } else if (argc == 4 && strcmp(argv[1], "--headless") == 0 &&
               strcmp(argv[2], "--script") == 0) {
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
    game_host_set_headless(&host, headless);

    memset(scancode_names, 0, sizeof scancode_names);

    lm_host host_table = {0};
    game_host_bind(&host_table, &host);

    lm_failure create_failure = {0};
    if (lm_create(&host_table, &instance, &create_failure) != LM_STATUS_OK) {
        game_host_print_failure(&create_failure);
        if (script != NULL) fclose(script);
        return 70;
    }

    /* Window config is read once; copy the title into a NUL-terminated buffer. */
    if (platform_config(instance, &config_out) != LM_STATUS_OK) {
        game_host_print_failure(&config_out.as.failure);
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
        if (title == NULL) game_host_oom();
        memcpy(title, lm_String_bytes(text), length);
        title[length] = '\0';
        lm_Input_TouchMode touch = *lm_Driver_Config_at_touch(&config);
        game_input_configure_touch(&input, &touch, (double)config_width, (double)config_height,
                                   0.0);
        game_host_begin_values(instance);
        lm_Driver_Config_drop(config);
        (void)lm_end(instance);
    }

    if (headless) {
        uint64_t frame_index = 1;
        game_host_log_clear(&host);
        game_host_begin_frame(&host);
        lm_status status = platform_start(instance, &start_out);
        game_host_end_frame(&host);
        if (status != LM_STATUS_OK) {
            game_host_print_failure(&start_out.as.failure);
            exit_code = 70;
            goto cleanup;
        }
        state = start_out.as.ok.value.item0;
        {
            int done = start_out.as.ok.value.item1;
            printf("frame 0 done=%d |", done);
            if (game_host_log_length(&host) > 0) printf(" %s", game_host_log_text(&host));
            printf("\n");
            fflush(stdout);
            if (done) {
                exit_code = 0;
                goto cleanup;
            }
        }
        for (;;) {
            script_read_line(script, &script_line, &script_line_cap);
            game_input_begin_frame(&input);
            if (!apply_script_line(script_line, &input, (unsigned long)frame_index)) {
                exit_code = 1;
                goto cleanup;
            }
            double dt = fps > 0 ? 1.0 / (double)fps : 0.0;
            double time = (double)frame_index * dt;
            lm_Input made =
                game_host_make_input(instance, &input, dt, time, config_width, config_height);
            game_host_log_clear(&host);
            game_host_begin_frame(&host);
            status = platform_step(instance, &state, made, &step_out);
            game_host_end_frame(&host);
            if (status != LM_STATUS_OK) {
                game_host_print_failure(&step_out.as.failure);
                exit_code = 70;
                goto cleanup;
            }
            game_host_drop_input(instance, made);
            {
                int done = step_out.as.ok.value;
                printf("frame %llu done=%d |", (unsigned long long)frame_index, done);
                if (game_host_log_length(&host) > 0) printf(" %s", game_host_log_text(&host));
                printf("\n");
                fflush(stdout);
                if (done || game_input_quit_requested(&input)) {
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
    window = SDL_CreateWindow(title, SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED,
                              (int)config_width, (int)config_height, 0);
    if (window == NULL) {
        fprintf(stderr, "SDL_CreateWindow: %s\n", SDL_GetError());
        exit_code = 1;
        goto cleanup;
    }
    renderer = SDL_CreateRenderer(window, -1, SDL_RENDERER_ACCELERATED);
    if (renderer == NULL) {
        fprintf(stderr, "SDL_CreateRenderer: %s\n", SDL_GetError());
        exit_code = 1;
        goto cleanup;
    }
    game_host_set_renderer(&host, renderer);
    if (SDL_SetRenderDrawBlendMode(renderer, SDL_BLENDMODE_BLEND) != 0) {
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
        (void)SDL_SetRenderDrawColor(renderer, 0, 0, 0, 255);
        (void)SDL_RenderClear(renderer);
        game_host_begin_frame(&host);
        Uint64 step_begin = SDL_GetPerformanceCounter();
        lm_status status = platform_start(instance, &start_out);
        Uint64 step_end = SDL_GetPerformanceCounter();
        game_host_end_frame(&host);
        if (status != LM_STATUS_OK) {
            game_host_print_failure(&start_out.as.failure);
            exit_code = 70;
            goto cleanup;
        }
        state = start_out.as.ok.value.item0;
        SDL_RenderPresent(renderer);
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

        game_input_begin_frame(&input);
        pump_events(&host, &input, scancode_names);

        lm_Input made =
            game_host_make_input(instance, &input, dt, time, config_width, config_height);

        (void)SDL_SetRenderDrawColor(renderer, 0, 0, 0, 255);
        (void)SDL_RenderClear(renderer);

        game_host_begin_frame(&host);
        Uint64 step_begin = SDL_GetPerformanceCounter();
        lm_status status = platform_step(instance, &state, made, &step_out);
        Uint64 step_end = SDL_GetPerformanceCounter();
        game_host_end_frame(&host);
        if (status != LM_STATUS_OK) {
            game_host_print_failure(&step_out.as.failure);
            exit_code = 70;
            goto cleanup;
        }
        game_host_drop_input(instance, made);
        if (overlay) draw_fps_overlay(renderer, &fps_hist, step_end, frequency, fps);
        SDL_RenderPresent(renderer);
        if (overlay)
            fps_record(&fps_hist, SDL_GetPerformanceCounter(),
                       counter_ms(step_begin, step_end, frequency));
        if (step_out.as.ok.value || game_input_quit_requested(&input)) {
            exit_code = 0;
            goto cleanup;
        }
    }

cleanup:
    /* This frees the state too, and all else that the program made. */
    if (instance != NULL) (void)lm_destroy(instance);
    if (renderer != NULL) SDL_DestroyRenderer(renderer);
    if (window != NULL) SDL_DestroyWindow(window);
    if (sdl_started) SDL_Quit();
    free(title);
    game_host_state_free(&host);
    free(script_line);
    if (script != NULL) fclose(script);
    game_input_state_free(&input);
    return exit_code;
}
