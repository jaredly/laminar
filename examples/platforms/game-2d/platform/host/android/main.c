/* Android SDL2 shell for local:game-2d.
 *
 * Android builds this file into a shared library (libmain.so) loaded by SDL's Java SDLActivity.
 * SDL_main.h renames main to the exported SDL_main symbol; the desktop SDL_MAIN_HANDLED entry is
 * only for non-Android sanity builds of this translation unit. The shared host core in
 * ../common/game_host.h owns the draw target, hosted Draw operations, input state and Input
 * construction. This shell owns the fullscreen surface, letterboxed logical presentation,
 * SDL event/lifecycle translation and the frame loop.
 *
 * The app's logical size comes from Driver.Config and never changes: SDL's renderer logical size
 * stays fixed to it, so resize and orientation changes adjust the viewport and transform instead.
 * Frame pacing follows the desktop shell. Lifecycle events stop stepping and clear held input in
 * the background, reset the clock on resume, and redraw after surface recreation. Program failures
 * are logged to logcat with their code and message before the activity thread finishes.
 */
#ifdef __ANDROID__
#include <SDL.h>
#include <SDL_main.h>
#include <SDL_system.h>
#include <android/log.h>
#include <jni.h>
#else
#define SDL_MAIN_HANDLED
#include <SDL.h>
#endif
#include "../common/game_host.h"
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* The state is the application's own type, so the host never names it. */
typedef __typeof__(((lm_platform_start_outcome *)0)->as.ok.value.item0) app_state;

#define ANDROID_LOG_TAG "LaminarGame"
#define PAUSE_POLL_MS 16
/* Catch-up cap: if the frame deadline is more than this far behind the clock, drop the missed
 * deadlines instead of trying to catch up. */
#define FPS_CLAMP_MS 100.0

/* ---- logging ----------------------------------------------------------------------------- */

#ifdef __ANDROID__
static void log_info(const char *format, ...) {
    va_list args;
    va_start(args, format);
    __android_log_vprint(ANDROID_LOG_INFO, ANDROID_LOG_TAG, format, args);
    va_end(args);
}

static void report_failure(const lm_failure *failure) {
    const char *code = (failure != NULL && failure->code != NULL) ? failure->code : "unknown";
    const char *message =
        (failure != NULL && failure->message != NULL) ? failure->message : "unknown failure";
    __android_log_print(ANDROID_LOG_FATAL, ANDROID_LOG_TAG, "fatal: %s: %s", code, message);
    fprintf(stderr, "fatal: %s: %s\n", code, message);
}

static void report_host_failure(const char *message) {
    __android_log_print(ANDROID_LOG_FATAL, ANDROID_LOG_TAG, "fatal: host-fault: %s", message);
    fprintf(stderr, "fatal: host-fault: %s\n", message);
}
#else
static void log_info(const char *format, ...) { (void)format; }

static void report_failure(const lm_failure *failure) {
    const char *code = (failure != NULL && failure->code != NULL) ? failure->code : "unknown";
    const char *message =
        (failure != NULL && failure->message != NULL) ? failure->message : "unknown failure";
    fprintf(stderr, "fatal: %s: %s\n", code, message);
}

static void report_host_failure(const char *message) {
    fprintf(stderr, "fatal: host-fault: %s\n", message);
}
#endif

static void report_sdl_failure(const char *step) {
    char message[512];
    snprintf(message, sizeof message, "%s: %s", step, SDL_GetError());
    report_host_failure(message);
}

/* ---- rendering presentation -------------------------------------------------------------- */

/* Keep the app's logical size fixed and let SDL recompute the aspect-preserving letterboxed
 * viewport and logical-to-window transform for the current output size. The nearest scale hint
 * is set before renderer creation; re-reading the transform here makes resize and orientation
 * events explicit instead of assuming the startup viewport still applies. */
static int configure_presentation(SDL_Renderer *renderer, uint32_t logical_w, uint32_t logical_h) {
    if (SDL_RenderSetLogicalSize(renderer, (int)logical_w, (int)logical_h) != 0) return 0;
    if (SDL_RenderSetIntegerScale(renderer, SDL_FALSE) != 0) return 0;
    int got_w = 0;
    int got_h = 0;
    SDL_RenderGetLogicalSize(renderer, &got_w, &got_h);
    float scale_x = 1.0f;
    float scale_y = 1.0f;
    SDL_RenderGetScale(renderer, &scale_x, &scale_y);
    int output_w = 0;
    int output_h = 0;
    (void)SDL_GetRendererOutputSize(renderer, &output_w, &output_h);
    /* SDL's renderer viewport is reported in logical units; derive the physical letterbox for
     * diagnostics from the scale so logcat shows the actual device presentation. */
    int content_w = (int)((double)got_w * (double)scale_x + 0.5);
    int content_h = (int)((double)got_h * (double)scale_y + 0.5);
    log_info("surface %dx%d logical %dx%d content %dx%d+%d+%d scale %.3fx%.3f", output_w, output_h,
             got_w, got_h, content_w, content_h, (output_w - content_w) / 2,
             (output_h - content_h) / 2, (double)scale_x, (double)scale_y);
    return got_w == (int)logical_w && got_h == (int)logical_h;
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

typedef struct {
    int paused;
    int resumed;
    int viewport_dirty;
    int renderer_reset;
    int redraw_requested;
    int finish_requested;
    double dp_px;
} shell_state;

/* Physical/window pixels per Android dp for the window's display, or 1 when unavailable. */
static double display_dp_px(SDL_Window *window) {
    float hdpi = 0.0f;
    int display = SDL_GetWindowDisplayIndex(window);
    if (display >= 0 && SDL_GetDisplayDPI(display, NULL, &hdpi, NULL) == 0 && hdpi > 0.0f)
        return (double)hdpi / 160.0;
    return 1.0;
}

/* The virtual key target is at least 44 dp on the device; logical pixels scale by the renderer's
 * letterbox scale. */
static double touch_key_size_logical(SDL_Renderer *renderer, double dp_px) {
    float scale_x = 1.0f;
    float scale_y = 1.0f;
    SDL_RenderGetScale(renderer, &scale_x, &scale_y);
    double scale = (double)(scale_x < scale_y ? scale_x : scale_y);
    if (!(scale > 0.0)) scale = 1.0;
    if (!(dp_px > 0.0)) dp_px = 1.0;
    return 44.0 * dp_px / scale;
}

#ifdef __ANDROID__
static int android_package_feature(JNIEnv *env, jobject activity, const char *feature_name) {
    jclass activity_class = (*env)->GetObjectClass(env, activity);
    if (activity_class == NULL) return 0;
    jmethodID get_package_manager = (*env)->GetMethodID(env, activity_class, "getPackageManager",
                                                        "()Landroid/content/pm/PackageManager;");
    int found = 0;
    if (get_package_manager != NULL) {
        jobject manager = (*env)->CallObjectMethod(env, activity, get_package_manager);
        if (manager != NULL) {
            jclass manager_class = (*env)->GetObjectClass(env, manager);
            if (manager_class != NULL) {
                jmethodID has_feature = (*env)->GetMethodID(env, manager_class, "hasSystemFeature",
                                                            "(Ljava/lang/String;)Z");
                if (has_feature != NULL) {
                    jstring feature = (*env)->NewStringUTF(env, feature_name);
                    if (feature != NULL) {
                        found = (*env)->CallBooleanMethod(env, manager, has_feature, feature) ==
                                JNI_TRUE;
                        (*env)->DeleteLocalRef(env, feature);
                    }
                }
                (*env)->DeleteLocalRef(env, manager_class);
            }
            (*env)->DeleteLocalRef(env, manager);
        }
    }
    (*env)->DeleteLocalRef(env, activity_class);
    return found;
}

static int android_has_touchscreen(void) {
    JNIEnv *env = (JNIEnv *)SDL_AndroidGetJNIEnv();
    jobject activity = (jobject)SDL_AndroidGetActivity();
    if (env == NULL || activity == NULL) return 0;
    int found = android_package_feature(env, activity, "android.hardware.touchscreen") ||
                android_package_feature(env, activity, "android.hardware.touchscreen.multitouch");
    if ((*env)->ExceptionCheck(env)) {
        (*env)->ExceptionClear(env);
        found = 0;
    }
    return found;
}
#endif

static int device_has_touch(SDL_Window *window) {
    if (SDL_GetNumTouchDevices() > 0) return 1;
#ifdef __ANDROID__
    (void)window;
    return android_has_touchscreen();
#else
    (void)window;
    return 0;
#endif
}

static void clear_held_input(input_state *in, char (*scancode_names)[KEY_NAME_MAX]) {
    game_input_clear_held(in);
    memset(scancode_names, 0, (size_t)SDL_NUM_SCANCODES * KEY_NAME_MAX);
}

/* SDL's logical size transform filters mouse event coordinates into logical pixels, which are fed
 * directly to the shared core. Finger coordinates stay fractions (0..1) of that logical area, with
 * touches in the letterbox bars clamped to its edges, so they are scaled to logical pixels here.
 * Emulated mouse events from touch contacts are ignored in every touch mode. */
static void pump_events(SDL_Renderer *renderer, input_state *in,
                        char (*scancode_names)[KEY_NAME_MAX], shell_state *shell,
                        uint32_t logical_w, uint32_t logical_h) {
    SDL_Event event;
    while (SDL_PollEvent(&event)) {
        switch (event.type) {
        case SDL_QUIT:
            clear_held_input(in, scancode_names);
            game_input_quit(in);
            break;
        case SDL_APP_TERMINATING:
            clear_held_input(in, scancode_names);
            shell->finish_requested = 1;
            game_input_quit(in);
            break;
        case SDL_APP_WILLENTERBACKGROUND:
        case SDL_APP_DIDENTERBACKGROUND:
            shell->paused = 1;
            clear_held_input(in, scancode_names);
            break;
        case SDL_APP_WILLENTERFOREGROUND:
        case SDL_APP_DIDENTERFOREGROUND:
            shell->paused = 0;
            shell->resumed = 1;
            shell->viewport_dirty = 1;
            shell->redraw_requested = 1;
            break;
        case SDL_WINDOWEVENT:
            switch (event.window.event) {
            case SDL_WINDOWEVENT_CLOSE:
                clear_held_input(in, scancode_names);
                game_input_quit(in);
                break;
            case SDL_WINDOWEVENT_FOCUS_LOST:
            case SDL_WINDOWEVENT_HIDDEN:
            case SDL_WINDOWEVENT_MINIMIZED:
                clear_held_input(in, scancode_names);
                break;
            case SDL_WINDOWEVENT_RESIZED:
            case SDL_WINDOWEVENT_SIZE_CHANGED:
            case SDL_WINDOWEVENT_SHOWN:
            case SDL_WINDOWEVENT_RESTORED:
            case SDL_WINDOWEVENT_EXPOSED:
                shell->viewport_dirty = 1;
                shell->redraw_requested = 1;
                break;
            default:
                break;
            }
            break;
        case SDL_RENDER_TARGETS_RESET:
        case SDL_RENDER_DEVICE_RESET:
            shell->renderer_reset = 1;
            shell->viewport_dirty = 1;
            shell->redraw_requested = 1;
            break;
        case SDL_KEYDOWN: {
            if (event.key.keysym.sym == SDLK_AC_BACK) {
                clear_held_input(in, scancode_names);
                game_input_key_down(in, "Escape", 6);
                game_input_quit(in);
                break;
            }
            if (shell->paused) break;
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
            if (shell->paused) break;
            if (event.key.keysym.sym == SDLK_AC_BACK) break;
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
        case SDL_FINGERDOWN:
            if (shell->paused) break;
            (void)game_input_pointer_down(in, (int64_t)event.tfinger.fingerId,
                                          (double)event.tfinger.x * logical_w,
                                          (double)event.tfinger.y * logical_h);
            break;
        case SDL_FINGERMOTION:
            if (shell->paused) break;
            (void)game_input_pointer_move(in, (int64_t)event.tfinger.fingerId,
                                          (double)event.tfinger.x * logical_w,
                                          (double)event.tfinger.y * logical_h);
            break;
        case SDL_FINGERUP:
            if (shell->paused) break;
            (void)game_input_pointer_move(in, (int64_t)event.tfinger.fingerId,
                                          (double)event.tfinger.x * logical_w,
                                          (double)event.tfinger.y * logical_h);
            (void)game_input_pointer_up(in, (int64_t)event.tfinger.fingerId);
            break;
        case SDL_MOUSEMOTION:
            if (shell->paused) break;
            if (event.motion.which == SDL_TOUCH_MOUSEID) break;
            game_input_mouse_move(in, (double)event.motion.x, (double)event.motion.y);
            break;
        case SDL_MOUSEBUTTONDOWN:
        case SDL_MOUSEBUTTONUP: {
            if (shell->paused) break;
            if (event.button.which == SDL_TOUCH_MOUSEID) break;
            const char *button = mouse_button_name(event.button.button);
            game_input_mouse_move(in, (double)event.button.x, (double)event.button.y);
            if (button == NULL) break;
            size_t length = strlen(button);
            if (event.type == SDL_MOUSEBUTTONDOWN)
                game_input_mouse_down(in, button, length);
            else
                game_input_mouse_up(in, button, length);
            break;
        }
        case SDL_MOUSEWHEEL: {
            if (shell->paused) break;
            if (event.wheel.which == SDL_TOUCH_MOUSEID) break;
            double delta = (double)event.wheel.preciseY;
            if (delta == 0.0) delta = (double)event.wheel.y;
            game_input_wheel_add(in, delta);
            break;
        }
        default:
            break;
        }
    }
    if (shell->renderer_reset) {
        (void)SDL_SetRenderDrawBlendMode(renderer, SDL_BLENDMODE_BLEND);
        shell->renderer_reset = 0;
    }
    if (shell->viewport_dirty) {
        if (!configure_presentation(renderer, logical_w, logical_h))
            report_sdl_failure("SDL_RenderSetLogicalSize");
        shell->viewport_dirty = 0;
    }
    game_input_set_virtual_key_size(in, touch_key_size_logical(renderer, shell->dp_px));
}

static void reset_clock_on_resume(shell_state *shell, Uint64 *prev_frame_start,
                                  double *next_deadline) {
    if (!shell->resumed) return;
    Uint64 now = SDL_GetPerformanceCounter();
    *prev_frame_start = now;
    *next_deadline = (double)now;
    shell->resumed = 0;
}

/* ---- main loop --------------------------------------------------------------------------- */

int main(int argc, char **argv) {
    (void)argc;
    (void)argv;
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
    uint32_t config_width = 0;
    uint32_t config_height = 0;
    uint32_t fps = 0;
    Uint64 frequency = 1;
    Uint64 prev_frame_start = 0;
    double next_deadline = 0.0;
    double elapsed = 0.0;
    uint64_t presented_frames = 0;
    shell_state shell = {0};
    int sdl_started = 0;
    int exit_code = 0;

    memset(scancode_names, 0, sizeof scancode_names);

    lm_host host_table = {0};
    game_host_bind(&host_table, &host);

    lm_failure create_failure = {0};
    if (lm_create(&host_table, &instance, &create_failure) != LM_STATUS_OK) {
        report_failure(&create_failure);
        return 70;
    }

    /* The app's logical size and frame rate are read once. */
    if (platform_config(instance, &config_out) != LM_STATUS_OK) {
        report_failure(&config_out.as.failure);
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
    if (config_width == 0 || config_height == 0) {
        report_host_failure("Driver.Config width and height must be positive");
        exit_code = 70;
        goto cleanup;
    }

#ifdef SDL_HINT_ANDROID_BLOCK_ON_PAUSE
    /* The shell handles pause/resume itself instead of blocking inside SDL_PollEvent. */
    (void)SDL_SetHint(SDL_HINT_ANDROID_BLOCK_ON_PAUSE, "0");
#endif
#ifdef SDL_HINT_ANDROID_TRAP_BACK_BUTTON
    /* Trap Back as SDLK_AC_BACK so it follows the game's quit path instead of finishing the
     * activity before a final frame can be presented. */
    (void)SDL_SetHint(SDL_HINT_ANDROID_TRAP_BACK_BUTTON, "1");
#endif
    /* Touch contacts are delivered as finger events; never synthesize mouse clicks from them. */
    (void)SDL_SetHint(SDL_HINT_TOUCH_MOUSE_EVENTS, "0");
    (void)SDL_SetHint(SDL_HINT_RENDER_SCALE_QUALITY, "nearest");
#ifndef __ANDROID__
    SDL_SetMainReady();
#endif
    if (SDL_Init(SDL_INIT_VIDEO) != 0) {
        report_sdl_failure("SDL_Init");
        exit_code = 1;
        goto cleanup;
    }
    sdl_started = 1;
    window = SDL_CreateWindow(title, SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED,
                              (int)config_width, (int)config_height, SDL_WINDOW_FULLSCREEN);
    if (window == NULL) {
        report_sdl_failure("SDL_CreateWindow");
        exit_code = 1;
        goto cleanup;
    }
    renderer = SDL_CreateRenderer(window, -1, SDL_RENDERER_ACCELERATED);
    if (renderer == NULL) {
        report_sdl_failure("SDL_CreateRenderer");
        exit_code = 1;
        goto cleanup;
    }
    game_host_set_renderer(&host, renderer);
    if (SDL_SetRenderDrawBlendMode(renderer, SDL_BLENDMODE_BLEND) != 0) {
        report_sdl_failure("SDL_SetRenderDrawBlendMode");
        exit_code = 1;
        goto cleanup;
    }
    if (!configure_presentation(renderer, config_width, config_height)) {
        report_sdl_failure("configure presentation");
        exit_code = 1;
        goto cleanup;
    }
    shell.dp_px = display_dp_px(window);
    game_input_set_touch_capable(&input, device_has_touch(window));
    game_input_set_virtual_key_size(&input, touch_key_size_logical(renderer, shell.dp_px));

    frequency = SDL_GetPerformanceFrequency();
    if (frequency == 0) frequency = 1;
    prev_frame_start = SDL_GetPerformanceCounter();
    next_deadline = (double)prev_frame_start;

    /* Frame 0: no Input yet, and a clean black target. */
    {
        (void)SDL_SetRenderDrawColor(renderer, 0, 0, 0, 255);
        (void)SDL_RenderClear(renderer);
        game_host_begin_frame(&host);
        lm_status status = platform_start(instance, &start_out);
        game_host_end_frame(&host);
        if (status != LM_STATUS_OK) {
            report_failure(&start_out.as.failure);
            exit_code = 70;
            goto cleanup;
        }
        state = start_out.as.ok.value.item0;
        game_host_draw_virtual_bar(&host, &input);
        SDL_RenderPresent(renderer);
        presented_frames = 1;
        if (start_out.as.ok.value.item1) {
            exit_code = 0;
            goto cleanup;
        }
    }

    for (;;) {
        game_input_begin_frame(&input);
        pump_events(renderer, &input, scancode_names, &shell, config_width, config_height);
        reset_clock_on_resume(&shell, &prev_frame_start, &next_deadline);
        if (shell.paused) {
            if (game_input_quit_requested(&input) || shell.finish_requested) break;
            SDL_Delay(PAUSE_POLL_MS);
            continue;
        }
        if (shell.finish_requested) break;

        /* Pace to fps by accumulating deadlines; a long stall drops missed deadlines instead of
         * running a burst of unthrottled frames to catch up. A redraw after surface loss or
         * resize skips the wait so the recreated surface is repainted promptly. */
        if (fps > 0 && !shell.redraw_requested && !game_input_quit_requested(&input)) {
            Uint64 check = SDL_GetPerformanceCounter();
            double wait_ms = (next_deadline - (double)check) * 1000.0 / (double)frequency;
            if (wait_ms < -FPS_CLAMP_MS) {
                next_deadline = (double)check;
            } else {
                if (wait_ms >= 1.0) SDL_Delay((Uint32)ceil(wait_ms));
                next_deadline += (double)frequency / (double)fps;
            }
        }

        /* Collect input and lifecycle changes that arrived while waiting. */
        pump_events(renderer, &input, scancode_names, &shell, config_width, config_height);
        reset_clock_on_resume(&shell, &prev_frame_start, &next_deadline);
        if (shell.paused) {
            if (game_input_quit_requested(&input) || shell.finish_requested) break;
            continue;
        }
        if (shell.finish_requested) break;

        Uint64 now = SDL_GetPerformanceCounter();
        double dt = (double)(now - prev_frame_start) / (double)frequency;
        if (dt < 0.0) dt = 0.0;
        elapsed += dt;
        double time = elapsed;
        prev_frame_start = now;

        lm_Input made =
            game_host_make_input(instance, &input, dt, time, config_width, config_height);

        (void)SDL_SetRenderDrawColor(renderer, 0, 0, 0, 255);
        (void)SDL_RenderClear(renderer);

        game_host_begin_frame(&host);
        lm_status status = platform_step(instance, &state, made, &step_out);
        game_host_end_frame(&host);
        if (status != LM_STATUS_OK) {
            report_failure(&step_out.as.failure);
            exit_code = 70;
            goto cleanup;
        }
        game_host_drop_input(instance, made);
        game_host_draw_virtual_bar(&host, &input);
        SDL_RenderPresent(renderer);
        presented_frames += 1;
        shell.redraw_requested = 0;
        if (step_out.as.ok.value || game_input_quit_requested(&input) || shell.finish_requested) {
            exit_code = 0;
            break;
        }
    }

cleanup:
    if (exit_code == 0)
        log_info("finished after %llu frame(s)", (unsigned long long)presented_frames);
    /* This frees the state too, and all else that the program made. */
    if (instance != NULL) (void)lm_destroy(instance);
    if (renderer != NULL) SDL_DestroyRenderer(renderer);
    if (window != NULL) SDL_DestroyWindow(window);
    if (sdl_started) SDL_Quit();
    free(title);
    game_host_state_free(&host);
    game_input_state_free(&input);
    return exit_code;
}
