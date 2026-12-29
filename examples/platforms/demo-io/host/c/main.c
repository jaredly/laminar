#include "./laminar_generated/bindings.h"
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

/* Host state lives behind the context pointer the host hands to lm_create. */
typedef struct {
    uint32_t rng;
} demo;

/* The IoError payload record. Its field names are the hex of the Laminar field names, so a
 * change to the declaration changes these identifiers (the generated header is the reference). */
typedef lm_t_31e1eb62fdebf5aece4460e008b3131e69226aa663de1820cdfebe50a06213af io_payload;

/* Reports a checked IoError. All three views share one allocation, released through `owner`. */
static lm_status fail_io(lm_status *status, uint32_t *tag, uint32_t tag_value, io_payload *payload,
                         lm_owner *owner, const char *operation, const char *resource,
                         const char *message) {
    size_t m = strlen(message), o = strlen(operation), r = strlen(resource);
    uint8_t *block = malloc(m + o + r + 1);
    if (!block) return *status = LM_STATUS_FATAL;
    memcpy(block, message, m);
    memcpy(block + m, operation, o);
    memcpy(block + m + o, resource, r);
    payload->f_6d657373616765 = (lm_view){block, m};
    payload->f_6f7065726174696f6e = (lm_view){block + m, o};
    payload->f_7265736f75726365 = (lm_view){block + m + o, r};
    *owner = (lm_owner){block, free};
    *tag = tag_value;
    return *status = LM_STATUS_DECLARED_ERROR;
}

/* The Console.Error row has one case (IoError, tag 1); writeFile's row is InvalidByte (1), IoError (2). */
#define IO_ERROR(out, operation, resource, message)                                                \
    fail_io(&(out)->status, &(out)->as.declared.error.tag, 1, &(out)->as.declared.error.as.c1.v0,  \
            &(out)->owner, operation, resource, message)
#define WRITE_FILE_IO_ERROR(out, resource, message)                                                \
    fail_io(&(out)->status, &(out)->as.declared.error.tag, 2, &(out)->as.declared.error.as.c2.v0,  \
            &(out)->owner, "writeFile", resource, message)

/* Input views are call-borrowed. Paths need a NUL-terminated copy. */
static char *cstring(lm_view text) {
    char *copy = malloc(text.length + 1);
    if (!copy) return NULL;
    if (text.length) memcpy(copy, text.data, text.length);
    copy[text.length] = 0;
    return copy;
}

static int put_out(const uint8_t *data, size_t length, int newline) {
    return !((length && fwrite(data, 1, length, stdout) != length) ||
             (newline && fputc('\n', stdout) == EOF) || fflush(stdout) == EOF);
}

/* Console.print :: (String) ={Error, !Stdout}> () */
static lm_status print(void *context, lm_view text, lm_console_print_outcome *out) {
    (void)context;
    *out = (lm_console_print_outcome){0};
    if (!put_out(text.data, text.length, 1))
        return IO_ERROR(out, "print", "stdout", strerror(errno));
    return out->status = LM_STATUS_OK;
}

/* Console.write :: (String) ={Error, !Stdout}> (); output is flushed on every call. */
static lm_status write_text(void *context, lm_view text, lm_console_write_outcome *out) {
    (void)context;
    *out = (lm_console_write_outcome){0};
    if (!put_out(text.data, text.length, 0))
        return IO_ERROR(out, "write", "stdout", strerror(errno));
    return out->status = LM_STATUS_OK;
}

static int valid_utf8(const unsigned char *s, size_t n) {
    for (size_t i = 0; i < n;) {
        unsigned char c = s[i];
        size_t extra = c < 0x80                   ? 0
                       : (c >= 0xc2 && c <= 0xdf) ? 1
                       : (c >= 0xe0 && c <= 0xef) ? 2
                       : (c >= 0xf0 && c <= 0xf4) ? 3
                                                  : (size_t)-1;
        if (extra == (size_t)-1 || (extra && i + extra >= n)) return 0;
        for (size_t k = 1; k <= extra; k++)
            if ((s[i + k] & 0xc0) != 0x80) return 0;
        if (extra == 2 && ((c == 0xe0 && s[i + 1] < 0xa0) || (c == 0xed && s[i + 1] >= 0xa0)))
            return 0;
        if (extra == 3 && ((c == 0xf0 && s[i + 1] < 0x90) || (c == 0xf4 && s[i + 1] >= 0x90)))
            return 0;
        i += extra + 1;
    }
    return 1;
}

/* One stdin line without its newline (and without a trailing carriage return), in a malloc'd
 * buffer; NULL on allocation failure. End of input ends the line. */
static uint8_t *read_line(size_t *length) {
    size_t capacity = 64, used = 0;
    uint8_t *buffer = malloc(capacity);
    if (!buffer) return NULL;
    for (int c; (c = getchar()) != EOF && c != '\n';) {
        if (used == capacity) {
            uint8_t *grown = realloc(buffer, capacity *= 2);
            if (!grown) {
                free(buffer);
                return NULL;
            }
            buffer = grown;
        }
        buffer[used++] = (uint8_t)c;
    }
    if (used && buffer[used - 1] == '\r') used--;
    *length = used;
    return buffer;
}

/* Console.getInput :: (String) ={Error, ![Stdin, Stdout]}> String */
static lm_status get_input(void *context, lm_view prompt, lm_console_get_input_outcome *out) {
    (void)context;
    *out = (lm_console_get_input_outcome){0};
    if (!put_out(prompt.data, prompt.length, 0))
        return IO_ERROR(out, "getInput", "stdout", strerror(errno));
    size_t length = 0;
    uint8_t *line = read_line(&length);
    if (!line) return LM_STATUS_FATAL;
    /* Strings are UTF-8 at the boundary; undecodable input is replaced rather than rejected. */
    if (!valid_utf8(line, length))
        for (size_t i = 0; i < length; i++)
            if (line[i] >= 0x80) line[i] = '?';
    out->as.ok.value = (lm_view){line, length};
    out->owner = (lm_owner){line, free};
    return out->status = LM_STATUS_OK;
}

/* Console.waitKey :: (Int) ={Error, ![Stdin, Stdout]}> String. The timeout is ignored. */
static lm_status wait_key(void *context, int64_t timeout_ms, lm_console_wait_key_outcome *out) {
    (void)context;
    (void)timeout_ms;
    *out = (lm_console_wait_key_outcome){0};
    if (fflush(stdout) == EOF) return IO_ERROR(out, "waitKey", "stdout", strerror(errno));
    int c = getchar();
    uint8_t *text = malloc(2);
    if (!text) return LM_STATUS_FATAL;
    size_t length = 0;
    /* The byte as a character: bytes above 0x7f are Latin-1 code points, two bytes of UTF-8. */
    if (c != EOF) {
        if (c < 0x80)
            text[length++] = (uint8_t)c;
        else {
            text[length++] = (uint8_t)(0xc0 | (c >> 6));
            text[length++] = (uint8_t)(0x80 | (c & 0x3f));
        }
    }
    out->as.ok.value = (lm_view){text, length};
    out->owner = (lm_owner){text, free};
    return out->status = LM_STATUS_OK;
}

/* File.readBytes :: (String) ={Console.Error, !Read}> Vector(U8) */
static lm_status read_bytes(void *context, lm_view path, lm_file_read_bytes_outcome *out) {
    (void)context;
    *out = (lm_file_read_bytes_outcome){0};
    char *name = cstring(path);
    if (!name) return LM_STATUS_FATAL;
    FILE *file = fopen(name, "rb");
    if (!file) {
        lm_status status = IO_ERROR(out, "readBytes", name, strerror(errno));
        free(name);
        return status;
    }
    size_t capacity = 4096, used = 0;
    uint8_t *data = malloc(capacity);
    while (data) {
        if (used == capacity) {
            uint8_t *grown = realloc(data, capacity *= 2);
            if (!grown) {
                free(data);
                data = NULL;
                break;
            }
            data = grown;
        }
        size_t got = fread(data + used, 1, capacity - used, file);
        used += got;
        if (got == 0) break;
    }
    int failed = ferror(file);
    int saved = errno;
    fclose(file);
    if (!data) {
        free(name);
        return LM_STATUS_FATAL;
    }
    if (failed) {
        free(data);
        lm_status status = IO_ERROR(out, "readBytes", name, strerror(saved));
        free(name);
        return status;
    }
    free(name);
    out->as.ok.value = (lm_view){data, used};
    out->owner = (lm_owner){data, free};
    return out->status = LM_STATUS_OK;
}

/* Writes the whole buffer to the path, replacing the file; returns an errno value or 0. */
static int save(const char *name, const uint8_t *data, size_t length) {
    FILE *file = fopen(name, "wb");
    if (!file) return errno;
    int err = (length && fwrite(data, 1, length, file) != length) ? (errno ? errno : EIO) : 0;
    if (fclose(file) != 0 && !err) err = errno ? errno : EIO;
    return err;
}

/* File.writeFile :: (String, Vector(Int)) ={Console.Error, Error, !Write}> () */
static lm_status
write_file(void *context, lm_view path,
           lm_l_6776a655b1991ab170a4d8a0e9f2638df680465c6907bcf6f071b9fde0ac5ee4 values,
           lm_file_write_file_outcome *out) {
    (void)context;
    *out = (lm_file_write_file_outcome){0};
    uint8_t *data = malloc(values.length ? values.length : 1);
    if (!data) return LM_STATUS_FATAL;
    for (uint64_t i = 0; i < values.length; i++) {
        int64_t v = values.data[i];
        if (v < 0 || v > 255) {
            free(data);
            out->status = LM_STATUS_DECLARED_ERROR;
            out->as.declared.error.tag = 1; /* InvalidByte */
            out->as.declared.error.as.c1.v0.f_696e646578 = (int64_t)i;
            out->as.declared.error.as.c1.v0.f_76616c7565 = v;
            return out->status;
        }
        data[i] = (uint8_t)v;
    }
    char *name = cstring(path);
    if (!name) {
        free(data);
        return LM_STATUS_FATAL;
    }
    int err = save(name, data, values.length);
    free(data);
    lm_status status =
        err ? WRITE_FILE_IO_ERROR(out, name, strerror(err)) : (out->status = LM_STATUS_OK);
    free(name);
    return status;
}

/* File.writeBytes :: (String, Vector(U8)) ={Console.Error, !Write}> () */
static lm_status write_bytes(void *context, lm_view path, lm_view data,
                             lm_file_write_bytes_outcome *out) {
    (void)context;
    *out = (lm_file_write_bytes_outcome){0};
    char *name = cstring(path);
    if (!name) return LM_STATUS_FATAL;
    int err = save(name, data.data, data.length);
    lm_status status =
        err ? IO_ERROR(out, "writeBytes", name, strerror(err)) : (out->status = LM_STATUS_OK);
    free(name);
    return status;
}

/* Random.below :: (Int) ={Random.Error, !Draw}> Int: xorshift32 (13, 17, 5). */
static lm_status below(void *context, int64_t bound, lm_random_below_outcome *out) {
    demo *state = context;
    *out = (lm_random_below_outcome){0};
    if (bound < 1 || bound >= ((int64_t)1 << 32)) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* InvalidRandomBound */
        out->as.declared.error.as.c1.v0 = bound;
        return out->status;
    }
    if (state->rng == 0) {
        const char *seed = getenv("LAMINAR_SEED");
        state->rng =
            seed ? (uint32_t)strtoull(seed, NULL, 10) : (uint32_t)((uint64_t)time(NULL) * 1000u);
        if (state->rng == 0) state->rng = 2463534242u;
    }
    uint32_t x = state->rng;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    state->rng = x;
    out->as.ok.value = (int64_t)((uint64_t)x % (uint64_t)bound);
    return out->status = LM_STATUS_OK;
}

int main(void) {
    demo state = {0};
    lm_host host = {
        .context = &state,
        .console_print = print,
        .console_write = write_text,
        .console_get_input = get_input,
        .console_wait_key = wait_key,
        .file_read_bytes = read_bytes,
        .file_write_file = write_file,
        .file_write_bytes = write_bytes,
        .random_below = below,
    };
    lm_instance *instance = NULL;
    lm_failure failure = {0};
    if (lm_create(&host, &instance, &failure) != LM_STATUS_OK) return 70;
    lm_platform_run_outcome out = {0};
    lm_status status = platform_run(instance, &out);
    int code = status == LM_STATUS_OK ? (int)out.as.ok.value : 70;
    if (out.owner.release) out.owner.release(out.owner.context);
    if (lm_destroy(instance) != LM_STATUS_OK) return 70;
    return code;
}
