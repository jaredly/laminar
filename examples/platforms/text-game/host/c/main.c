#define _POSIX_C_SOURCE 200809L

#include "./laminar_generated/bindings.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

/* C host for the text-game platform (docs/plans/text-game-native-backends.md, phase 3).
 *
 * The timed reader and key decoder mirror src/hot/timed-input.ts (the behavioral specification):
 * `/dev/tty` when stdin is a terminal, else `/dev/stdin`, opened non-blocking; on a terminal only
 * ICANON|ECHO|ISIG are cleared and the saved state is restored on close, fatal paths and external
 * signals. Ctrl-C is read as byte 0x03 and restores before exiting 130. The assembly stages only
 * this directory, so this reader is independent and kept in agreement by conformance tests. */

#define ESCAPE_GRACE_MS 25
#define POLL_SLICE_MS 5
#define READ_BUFFER 256
#define DEFAULT_SEED 2463534242u

typedef lm_l_e16ce01651823e9900c8b4cce949b365722cbd61e4c18395b548479e31b7e807 lm_input_wait_list;

static const int TERMINAL_SIGNALS[] = {SIGINT, SIGTERM, SIGHUP};

typedef struct {
    int fd;
    struct termios saved;
    int have_saved;
    int signals_installed;
    volatile sig_atomic_t restored;
    int closed;
    int ended;
    uint8_t *pending;
    size_t pending_len;
    size_t pending_cap;
    int64_t pending_since; /* monotonic ms; -1 when no pending sequence has started */
    uint8_t buffer[READ_BUFFER];
} timed_input;

typedef struct {
    timed_input input;
    int input_opened;
    uint32_t random_state;
} host_state;

static timed_input *active_input = NULL;

/* One decoded key: either a static browser key name or one printable ASCII byte. */
typedef struct {
    const char *name;
    uint8_t byte;
} key_event;

typedef struct {
    key_event *items;
    size_t len;
    size_t cap;
} key_list;

static void key_list_free(key_list *keys) {
    free(keys->items);
    keys->items = NULL;
    keys->len = 0;
    keys->cap = 0;
}

static size_t key_event_length(const key_event *event) {
    return event->name ? strlen(event->name) : 1;
}

static int key_list_push(key_list *keys, const char *name, uint8_t byte) {
    if (keys->len == keys->cap) {
        size_t capacity = keys->cap ? keys->cap * 2 : 16;
        if (capacity <= keys->cap || capacity > SIZE_MAX / sizeof(key_event)) return -1;
        key_event *grown = realloc(keys->items, capacity * sizeof *grown);
        if (!grown) return -1;
        keys->items = grown;
        keys->cap = capacity;
    }
    keys->items[keys->len].name = name;
    keys->items[keys->len].byte = byte;
    keys->len += 1;
    return 0;
}

static int push_named(key_list *keys, const char *name) { return key_list_push(keys, name, 0); }

static int push_char(key_list *keys, uint8_t byte) { return key_list_push(keys, NULL, byte); }

static const char *csi_letter_key(uint8_t terminator) {
    switch (terminator) {
    case 0x41:
        return "ArrowUp";
    case 0x42:
        return "ArrowDown";
    case 0x43:
        return "ArrowRight";
    case 0x44:
        return "ArrowLeft";
    case 0x48:
        return "Home";
    case 0x46:
        return "End";
    default:
        return NULL;
    }
}

static const char *csi_tilde_key(const uint8_t *parameters, size_t length) {
    if (length != 1) return NULL;
    switch (parameters[0]) {
    case '1':
        return "Home";
    case '3':
        return "Delete";
    case '4':
        return "End";
    case '5':
        return "PageUp";
    case '6':
        return "PageDown";
    default:
        return NULL;
    }
}

/* Decode complete key events from the front of `pending`, keeping an incomplete escape sequence
 * pending. Printable ASCII is itself, CR is Enter, tab is Tab, DEL and BS are Backspace, a lone ESC
 * is Escape, and the common CSI sequences are named. Any other escape sequence is unknown and
 * dropped whole; control bytes other than the table above are dropped too. */
static int decode_pending(timed_input *in, key_list *keys) {
    uint8_t *bytes = in->pending;
    size_t length = in->pending_len;
    size_t index = 0;
    while (index < length) {
        uint8_t byte = bytes[index];
        if (byte == 0x1b) {
            if (index + 1 >= length) break; /* a lone ESC, or the start of a sequence */
            if (bytes[index + 1] != 0x5b) {
                /* Not a CSI sequence: the ESC is Escape and the next byte stands on its own. */
                if (push_named(keys, "Escape") != 0) return -1;
                index += 1;
                continue;
            }
            /* CSI: the first final byte in 0x40..0x7e ends it, after any parameter bytes. */
            size_t final = index + 2;
            while (final < length) {
                uint8_t candidate = bytes[final];
                if (candidate >= 0x40 && candidate <= 0x7e) break;
                final += 1;
            }
            if (final >= length) break; /* incomplete; keep it pending */
            uint8_t terminator = bytes[final];
            size_t parameter_length = final - (index + 2);
            if (parameter_length == 0) {
                const char *named = csi_letter_key(terminator);
                if (named && push_named(keys, named) != 0) return -1;
            } else if (terminator == 0x7e && parameter_length <= 4) {
                const char *named = csi_tilde_key(bytes + index + 2, parameter_length);
                if (named && push_named(keys, named) != 0) return -1;
            }
            /* Any other sequence is unknown and dropped whole. */
            index = final + 1;
            continue;
        }
        int result = 0;
        if (byte == 0x0d)
            result = push_named(keys, "Enter");
        else if (byte == 0x09)
            result = push_named(keys, "Tab");
        else if (byte == 0x7f || byte == 0x08)
            result = push_named(keys, "Backspace");
        else if (byte >= 0x20 && byte <= 0x7e)
            result = push_char(keys, byte);
        if (result != 0) return -1;
        index += 1;
    }
    size_t remaining = length - index;
    if (remaining > 0) memmove(bytes, bytes + index, remaining);
    in->pending_len = remaining;
    return 0;
}

static int64_t now_monotonic_ms(void) {
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now) != 0) return 0;
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static void sleep_slice(int64_t milliseconds) {
    if (milliseconds < 1) milliseconds = 1;
    if (milliseconds > 2147483647LL) milliseconds = 2147483647LL;
    struct pollfd idle;
    idle.fd = -1;
    idle.events = 0;
    idle.revents = 0;
    (void)poll(&idle, 1, (int)milliseconds);
}

/* Restore the saved terminal attributes idempotently; safe from a signal handler. */
static void restore_terminal(timed_input *in) {
    if (!in || in->restored) return;
    if (in->have_saved && in->fd >= 0) (void)tcsetattr(in->fd, TCSANOW, &in->saved);
    in->restored = 1;
}

/* External SIGINT/SIGTERM/SIGHUP: restore the terminal, then terminate with the default
 * disposition so the signal dictates the exit status. */
static void terminal_signal_handler(int sig) {
    int saved_errno = errno;
    restore_terminal(active_input);
    struct sigaction action;
    action.sa_handler = SIG_DFL;
    sigemptyset(&action.sa_mask);
    action.sa_flags = 0;
    (void)sigaction(sig, &action, NULL);
    errno = saved_errno;
    raise(sig);
    _exit(128 + sig);
}

static void reset_signal_handlers(void) {
    struct sigaction action;
    action.sa_handler = SIG_DFL;
    sigemptyset(&action.sa_mask);
    action.sa_flags = 0;
    for (size_t index = 0; index < sizeof TERMINAL_SIGNALS / sizeof TERMINAL_SIGNALS[0]; index++)
        (void)sigaction(TERMINAL_SIGNALS[index], &action, NULL);
}

static int install_signal_handlers(timed_input *in) {
    struct sigaction action;
    action.sa_handler = terminal_signal_handler;
    sigemptyset(&action.sa_mask);
    action.sa_flags = 0;
    int installed = 0;
    for (size_t index = 0; index < sizeof TERMINAL_SIGNALS / sizeof TERMINAL_SIGNALS[0]; index++) {
        if (sigaction(TERMINAL_SIGNALS[index], &action, NULL) != 0) {
            if (installed) reset_signal_handlers();
            return -1;
        }
        installed += 1;
    }
    in->signals_installed = 1;
    return 0;
}

/* Open the terminal (or stdin when it is a pipe) and prepare non-blocking timed reads. */
static int open_timed_input(timed_input *in) {
    memset(in, 0, sizeof *in);
    in->fd = -1;
    in->pending_since = -1;
    int is_tty = isatty(STDIN_FILENO);
    const char *path = is_tty ? "/dev/tty" : "/dev/stdin";
    int fd = open(path, O_RDONLY | O_NONBLOCK);
    if (fd < 0 && is_tty) {
        /* `/dev/tty` needs a controlling terminal; stdin is the usual fallback. */
        path = "/dev/stdin";
        fd = open(path, O_RDONLY | O_NONBLOCK);
    }
    /* Linux cannot open a socket by path, and a parent such as Node or Bun may pass one as stdin.
     * Read the inherited descriptor itself then. */
    if (fd < 0 && errno == ENXIO) fd = dup(STDIN_FILENO);
    if (fd < 0) return -1;
    in->fd = fd;
    /* Opening /dev/stdin on macOS can clear O_NONBLOCK on the new descriptor; set it again. */
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) != 0) {
        (void)close(fd);
        in->fd = -1;
        return -1;
    }
    if (is_tty) {
        if (tcgetattr(fd, &in->saved) != 0) {
            (void)close(fd);
            in->fd = -1;
            return -1;
        }
        struct termios raw = in->saved;
        /* Mirror `stty -icanon -echo -isig`: clear only those three local flags, preserving every
         * other attribute. -isig is off and Ctrl-C arrives as a byte handled in the read loop. */
        raw.c_lflag &= ~(tcflag_t)(ICANON | ECHO | ISIG);
        if (tcsetattr(fd, TCSANOW, &raw) != 0) {
            (void)close(fd);
            in->fd = -1;
            return -1;
        }
        in->have_saved = 1;
        active_input = in;
        if (install_signal_handlers(in) != 0) {
            restore_terminal(in);
            active_input = NULL;
            (void)close(fd);
            in->fd = -1;
            return -1;
        }
    }
    return 0;
}

/* Restore the terminal and release the descriptor. Idempotent. */
static void close_timed_input(timed_input *in) {
    if (!in || in->closed) return;
    in->closed = 1;
    restore_terminal(in);
    int fd = in->fd;
    in->fd = -1;
    if (in->signals_installed) {
        reset_signal_handlers();
        in->signals_installed = 0;
    }
    if (active_input == in) active_input = NULL;
    free(in->pending);
    in->pending = NULL;
    in->pending_len = 0;
    in->pending_cap = 0;
    if (fd >= 0) (void)close(fd);
}

static void host_state_init(host_state *state) {
    memset(state, 0, sizeof *state);
    state->input.fd = -1;
    state->input.pending_since = -1;
}

static void close_input(host_state *state) {
    if (!state->input_opened) return;
    close_timed_input(&state->input);
    state->input_opened = 0;
}

static int pending_append(timed_input *in, uint8_t byte) {
    if (in->pending_len == in->pending_cap) {
        size_t capacity = in->pending_cap ? in->pending_cap * 2 : 64;
        if (capacity <= in->pending_cap) return -1;
        uint8_t *grown = realloc(in->pending, capacity);
        if (!grown) return -1;
        in->pending = grown;
        in->pending_cap = capacity;
    }
    in->pending[in->pending_len] = byte;
    in->pending_len += 1;
    return 0;
}

/* Settle an incomplete escape sequence once its grace window has passed. */
static int settle_pending(timed_input *in, key_list *keys) {
    if (in->pending_len == 0) {
        in->pending_since = -1;
        return 0;
    }
    int64_t now = now_monotonic_ms();
    if (in->pending_since < 0) in->pending_since = now;
    if (now - in->pending_since < ESCAPE_GRACE_MS) return 0;
    if (in->pending_len == 1 && in->pending[0] == 0x1b) {
        if (push_named(keys, "Escape") != 0) return -1;
    }
    in->pending_len = 0;
    in->pending_since = -1;
    return 0;
}

/* The frame period is max(1, round(1000 / fps)), computed overflow-safely in 64-bit arithmetic as
 * max(1, floor((2000 + fps) / (2 * fps))). `fps == 0` waits until at least one key. */
static int64_t frame_period_ms(uint32_t fps) {
    if (fps == 0) return 0;
    uint64_t rate = (uint64_t)fps;
    uint64_t period = (2000ULL + rate) / (2ULL * rate);
    if (period < 1) period = 1;
    return (int64_t)period;
}

/* The key events received before deadlineMs elapses, in arrival order. A deadlineMs of 0 or less
 * waits until at least one key arrives. ok=0 means end of input and release of the descriptor;
 * -1 is a fatal read/open/allocation failure (the input is closed before returning). */
static int read_events(host_state *state, int64_t deadline_ms, key_list *keys, int *ok) {
    timed_input *in = &state->input;
    if (in->closed) {
        *ok = 0;
        return 0;
    }
    int until_key = deadline_ms <= 0;
    int64_t deadline = until_key ? 0 : now_monotonic_ms() + deadline_ms;
    for (;;) {
        if (!in->ended) {
            /* Drain every byte currently available; a non-blocking read reports EAGAIN idle. */
            for (;;) {
                ssize_t count = read(in->fd, in->buffer, sizeof in->buffer);
                if (count < 0) {
                    if (errno == EAGAIN || errno == EWOULDBLOCK) break;
                    if (errno == EINTR) continue;
                    key_list_free(keys);
                    close_input(state);
                    return -1;
                }
                if (count == 0) {
                    in->ended = 1;
                    break;
                }
                for (ssize_t index = 0; index < count; index++) {
                    uint8_t byte = in->buffer[index];
                    if (byte == 0x03) {
                        /* Ctrl-C under -isig: restore before exiting, so the shell prompt after
                         * the interrupt is clean. */
                        key_list_free(keys);
                        close_input(state);
                        _exit(130);
                    }
                    if (pending_append(in, byte) != 0) {
                        key_list_free(keys);
                        close_input(state);
                        return -1;
                    }
                }
            }
        }

        if (in->pending_len > 0) {
            if (decode_pending(in, keys) != 0) {
                key_list_free(keys);
                close_input(state);
                return -1;
            }
            if (in->pending_len == 0) in->pending_since = -1;
        }
        if (settle_pending(in, keys) != 0) {
            key_list_free(keys);
            close_input(state);
            return -1;
        }

        if (in->ended) {
            if (keys->len == 0 && in->pending_len > 0) {
                /* Let a final lone ESC settle before reporting end of input. */
                sleep_slice(POLL_SLICE_MS);
                continue;
            }
            if (keys->len == 0) {
                close_input(state);
                *ok = 0;
                return 0;
            }
            if (until_key) {
                *ok = 1;
                return 0;
            }
            /* With fps > 0, finish the frame window so frames stay paced when input ends. */
        }

        if (until_key) {
            if (keys->len > 0) {
                *ok = 1;
                return 0;
            }
        } else if (now_monotonic_ms() >= deadline) {
            *ok = 1;
            return 0;
        }

        int64_t now = now_monotonic_ms();
        int64_t slice = POLL_SLICE_MS;
        if (!until_key) {
            int64_t remaining = deadline - now;
            if (remaining < slice) slice = remaining;
        }
        if (in->pending_len > 0 && in->pending_since >= 0) {
            int64_t remaining = (int64_t)ESCAPE_GRACE_MS - (now - in->pending_since);
            if (remaining < slice) slice = remaining;
        }
        sleep_slice(slice);
    }
}

/* Write the whole buffer, retrying short writes and EINTR; returns -1 on failure. */
static int write_all(int fd, const uint8_t *data, size_t length) {
    size_t offset = 0;
    while (offset < length) {
        ssize_t written = write(fd, data + offset, length - offset);
        if (written < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (written == 0) return -1;
        offset += (size_t)written;
    }
    return 0;
}

/* `Screen.show :: (String) ={!Output}> ()`: write the ANSI clear followed by the frame bytes to
 * stdout, then flush. Write failures are fatal host errors. */
static lm_status screen_show(void *context, lm_view frame, lm_screen_show_outcome *out) {
    (void)context;
    *out = (lm_screen_show_outcome){0};
    static const uint8_t clear[] = "\x1b[H\x1b[2J";
    if (write_all(STDOUT_FILENO, clear, sizeof clear - 1) != 0 ||
        (frame.length > 0 && write_all(STDOUT_FILENO, frame.data, (size_t)frame.length) != 0) ||
        fflush(stdout) == EOF) {
        out->status = LM_STATUS_FATAL;
        out->as.failure = (lm_failure){"io-error", "Screen.show failed"};
        return out->status;
    }
    out->status = LM_STATUS_OK;
    return out->status;
}

/* Build the returned list of String views in one owned allocation: the element array and key
 * bytes live in one block released through the outcome owner. Empty keys use a zero-length view
 * with no owner. */
static int publish_keys(key_list *keys, lm_input_wait_outcome *out) {
    size_t count = keys->len;
    if (count == 0) {
        out->as.ok.value = (lm_input_wait_list){NULL, 0};
        return 0;
    }
    size_t total = 0;
    for (size_t index = 0; index < count; index++) {
        size_t length = key_event_length(&keys->items[index]);
        if (total > SIZE_MAX - length) return -1;
        total += length;
    }
    if (count > (SIZE_MAX - total) / sizeof(lm_view)) return -1;
    uint8_t *block = malloc(count * sizeof(lm_view) + total);
    if (!block) return -1;
    lm_view *views = (lm_view *)block;
    uint8_t *cursor = block + count * sizeof(lm_view);
    for (size_t index = 0; index < count; index++) {
        const key_event *event = &keys->items[index];
        size_t length = key_event_length(event);
        if (event->name)
            memcpy(cursor, event->name, length);
        else
            *cursor = event->byte;
        views[index] = (lm_view){cursor, (uint64_t)length};
        cursor += length;
    }
    out->as.ok.value = (lm_input_wait_list){views, (uint64_t)count};
    out->owner = (lm_owner){block, free};
    return 0;
}

/* `Input.wait :: (U32) ={Error, !Read}> List(String)`: the keys received in the frame window, in
 * arrival order. End of input raises Closed; read/open failures are fatal host errors. */
static lm_status input_wait(void *context, uint32_t fps, lm_input_wait_outcome *out) {
    host_state *state = context;
    *out = (lm_input_wait_outcome){0};
    if (!state->input_opened) {
        if (open_timed_input(&state->input) != 0) {
            out->status = LM_STATUS_FATAL;
            out->as.failure = (lm_failure){"io-error", "Input.wait failed"};
            return out->status;
        }
        state->input_opened = 1;
    }
    key_list keys = {0};
    int ok = 0;
    if (read_events(state, frame_period_ms(fps), &keys, &ok) != 0) {
        key_list_free(&keys);
        out->status = LM_STATUS_FATAL;
        out->as.failure = (lm_failure){"io-error", "Input.wait failed"};
        return out->status;
    }
    if (!ok) {
        key_list_free(&keys);
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* Closed */
        return out->status;
    }
    if (publish_keys(&keys, out) != 0) {
        key_list_free(&keys);
        close_input(state);
        out->status = LM_STATUS_FATAL;
        out->as.failure = (lm_failure){"allocation", "Input.wait list allocation failed"};
        return out->status;
    }
    key_list_free(&keys);
    out->status = LM_STATUS_OK;
    return out->status;
}

static int ascii_space(unsigned char byte) {
    return byte == ' ' || byte == '\t' || byte == '\n' || byte == '\r' || byte == '\v' ||
           byte == '\f';
}

/* Trim ASCII whitespace and accept only a nonempty run of ASCII decimal digits, accumulated modulo
 * 2^32; an empty, invalid, or zero value becomes 2463534242. */
static uint32_t parse_seed_text(const char *text) {
    const unsigned char *bytes = (const unsigned char *)text;
    size_t length = strlen(text);
    size_t start = 0;
    while (start < length && ascii_space(bytes[start]))
        start += 1;
    size_t end = length;
    while (end > start && ascii_space(bytes[end - 1]))
        end -= 1;
    if (end == start) return DEFAULT_SEED;
    uint32_t seed = 0;
    for (size_t index = start; index < end; index++) {
        unsigned char byte = bytes[index];
        if (byte < '0' || byte > '9') return DEFAULT_SEED;
        seed = seed * 10u + (uint32_t)(byte - '0');
    }
    return seed == 0 ? DEFAULT_SEED : seed;
}

/* Clock milliseconds truncated to uint32; zero becomes 2463534242. */
static uint32_t clock_seed_ms(void) {
    struct timespec now;
    if (clock_gettime(CLOCK_REALTIME, &now) != 0) return DEFAULT_SEED;
    uint64_t milliseconds = (uint64_t)now.tv_sec * 1000ULL + (uint64_t)(now.tv_nsec / 1000000);
    uint32_t seed = (uint32_t)milliseconds;
    return seed == 0 ? DEFAULT_SEED : seed;
}

/* `Random.below :: (Int) ={Error, !Draw}> Int`: validate the bound in [1, 2^32), seed xorshift32
 * (13, 17, 5) on the first draw from LAMINAR_SEED or the clock, and return state % bound. */
static lm_status random_below(void *context, int64_t bound, lm_random_below_outcome *out) {
    host_state *state = context;
    *out = (lm_random_below_outcome){0};
    if (bound < 1 || bound >= ((int64_t)1 << 32)) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* InvalidRandomBound */
        out->as.declared.error.as.c1.v0 = bound;
        return out->status;
    }
    if (state->random_state == 0) {
        const char *seed = getenv("LAMINAR_SEED");
        state->random_state = seed ? parse_seed_text(seed) : clock_seed_ms();
    }
    uint32_t x = state->random_state;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    state->random_state = x;
    out->as.ok.value = (int64_t)((uint64_t)x % (uint64_t)bound);
    out->status = LM_STATUS_OK;
    return out->status;
}

int main(void) {
    host_state state;
    host_state_init(&state);
    lm_host host = {
        .context = &state,
        .screen_show = screen_show,
        .input_wait = input_wait,
        .random_below = random_below,
    };
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) {
        close_input(&state);
        return 70;
    }
    lm_platform_run_outcome out = {0};
    lm_status status = platform_run(instance, &out);
    int code = status == LM_STATUS_OK ? (int)out.as.ok.value : 70;
    if (out.owner.release) out.owner.release(out.owner.context);
    if (lm_destroy(instance) != LM_STATUS_OK) code = 70;
    close_input(&state);
    return code;
}
