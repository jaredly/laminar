/* Shared SDL2 host core for local:game-2d.
 *
 * Desktop and Android shells own their windows, event loops and clocks; this core owns the draw
 * target, all hosted Draw operations, headless draw logging, input state and named-event
 * transitions, and Input construction. Hosts feed SDL events through the named input functions
 * (`game_input_key_down`, `game_input_mouse_move`, ...), wrap each platform_start/platform_step
 * call in `game_host_begin_frame`/`game_host_end_frame`, and build their lm_host table with
 * `game_host_bind`.
 */
#ifndef GAME_HOST_H
#define GAME_HOST_H

#include <SDL.h>
#include "bindings.h"
#include <stddef.h>
#include <stdint.h>

#define KEY_NAME_MAX 16

typedef struct {
    SDL_Renderer *renderer;
    int frame_active;
    int headless;
    char *log;
    size_t log_len;
    size_t log_cap;
} host_state;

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

/* ---- failure helpers ----------------------------------------------------------------------- */

void game_host_print_failure(const lm_failure *failure);
void game_host_oom(void);

/* ---- host table, draw target and frame lifecycle ------------------------------------------- */

/* Fill `table` with the host callbacks and this host's context. */
void game_host_bind(lm_host *table, host_state *host);
void game_host_set_headless(host_state *host, int headless);
void game_host_set_renderer(host_state *host, SDL_Renderer *renderer);
void game_host_begin_frame(host_state *host);
void game_host_end_frame(host_state *host);
void game_host_log_clear(host_state *host);
const char *game_host_log_text(const host_state *host);
size_t game_host_log_length(const host_state *host);
/* Release the draw log; the shell owns and destroys the SDL renderer. */
void game_host_state_free(host_state *host);

/* Render UTF-8 text directly into a target (used by the hosted Draw.text op and host overlays).
 * Overlay text bypasses the hosted Draw path and never enters the headless draw log. */
void game_host_render_text(SDL_Renderer *renderer, double x, double y, double scale,
                           const uint8_t *data, size_t length, SDL_Color c);

/* ---- input state and named-event transitions ----------------------------------------------- */

/* Named-event state transitions: shared by SDL events and scripted input. Names are plain byte
 * strings; interned storage keeps held names alive across frames. */
void game_input_key_down(input_state *in, const char *name, size_t length);
void game_input_key_up(input_state *in, const char *name, size_t length);
void game_input_mouse_down(input_state *in, const char *button, size_t length);
void game_input_mouse_up(input_state *in, const char *button, size_t length);
void game_input_mouse_move(input_state *in, double x, double y);
void game_input_wheel_add(input_state *in, double delta);

/* Touch contacts mirror the key lists: active contacts are held state, while press and release
 * events accumulate in arrival order until the next frame. */
int game_input_touch_down(input_state *in, int64_t id, double x, double y);
int game_input_touch_move(input_state *in, int64_t id, double x, double y);
int game_input_touch_release(input_state *in, int64_t id);

void game_input_quit(input_state *in);
int game_input_quit_requested(const input_state *in);
/* Focus loss: drop held keys, buttons and touches so nothing sticks; per-frame events stay as
 * received. */
void game_input_clear_held(input_state *in);
/* Start a new frame: reset per-frame events, wheel and quit; held state persists. */
void game_input_begin_frame(input_state *in);
void game_input_state_free(input_state *in);

/* ---- Laminar values and Input construction ------------------------------------------------- */

/* The instance is idle between frames, so a span on it can only fail if the host is wrong. */
void game_host_begin_values(lm_instance *instance);

/* Build this frame's Input from the current input state. */
lm_Input game_host_make_input(lm_instance *instance, const input_state *in, double dt, double time,
                              uint32_t width, uint32_t height);
void game_host_drop_input(lm_instance *instance, lm_Input made);

#endif
