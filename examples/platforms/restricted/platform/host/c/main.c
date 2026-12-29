#include "./laminar_generated/bindings.h"
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Fs.Error case tags are one-based and alphabetical: 1 NotFound, 2 Unreadable. */
#define FS_NOT_FOUND 1
#define FS_UNREADABLE 2

static lm_status line(void *context, lm_view text, lm_console_line_outcome *out) {
    (void)context;
    *out = (lm_console_line_outcome){0};
    if (fwrite(text.data, 1, (size_t)text.length, stdout) != text.length ||
        fputc('\n', stdout) == EOF || fflush(stdout) == EOF) {
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* OutputFailed */
        return out->status;
    }
    out->status = LM_STATUS_OK;
    return out->status;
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

/* Input views are call-borrowed and not NUL-terminated: copy a path before using it. */
static char *c_path(lm_view path) {
    char *copy = malloc(path.length + 1);
    if (!copy) return NULL;
    memcpy(copy, path.data, path.length);
    copy[path.length] = 0;
    return copy;
}

static lm_status unreadable(lm_fs_read_file_outcome *out, const char *reason) {
    out->status = LM_STATUS_DECLARED_ERROR;
    out->as.declared.error.tag = FS_UNREADABLE;
    out->as.declared.error.as.c2.v0 = (lm_view){(const uint8_t *)reason, strlen(reason)};
    return out->status;
}

/* Fs.readFile :: (String) ={Error, !Read}> String */
static lm_status read_file(void *context, lm_view path, lm_fs_read_file_outcome *out) {
    (void)context;
    *out = (lm_fs_read_file_outcome){0};
    if (memchr(path.data, 0, path.length)) return unreadable(out, "path contains NUL");
    char *name = c_path(path);
    if (!name) return LM_STATUS_FATAL;
    FILE *file = fopen(name, "rb");
    free(name);
    if (!file) {
        if (errno == ENOENT) {
            uint8_t *copy = malloc(path.length ? path.length : 1);
            if (!copy) return LM_STATUS_FATAL;
            memcpy(copy, path.data, path.length);
            out->status = LM_STATUS_DECLARED_ERROR;
            out->as.declared.error.tag = FS_NOT_FOUND;
            out->as.declared.error.as.c1.v0 = (lm_view){copy, path.length};
            out->owner = (lm_owner){copy, free};
            return out->status;
        }
        return unreadable(out, "read failed");
    }
    size_t capacity = 4096, length = 0;
    uint8_t *data = malloc(capacity);
    if (!data) {
        fclose(file);
        return LM_STATUS_FATAL;
    }
    for (;;) {
        size_t got = fread(data + length, 1, capacity - length, file);
        length += got;
        if (length < capacity) break;
        capacity *= 2;
        uint8_t *grown = realloc(data, capacity);
        if (!grown) {
            free(data);
            fclose(file);
            return LM_STATUS_FATAL;
        }
        data = grown;
    }
    int failed = ferror(file);
    fclose(file);
    if (failed || !valid_utf8(data, length)) {
        free(data);
        return unreadable(out, failed ? "read failed" : "content is not valid UTF-8");
    }
    out->as.ok.value = (lm_view){data, length};
    out->owner = (lm_owner){data, free};
    out->status = LM_STATUS_OK;
    return out->status;
}

/* Privileged.writeFile :: (String, String) ={Error, !Write}> (): bound, never exposed. */
static lm_status write_file(void *context, lm_view path, lm_view text, lm_privileged_write_file_outcome *out) {
    (void)context;
    *out = (lm_privileged_write_file_outcome){0};
    char *name = c_path(path);
    if (!name) return LM_STATUS_FATAL;
    FILE *file = fopen(name, "wb");
    free(name);
    int ok = file && fwrite(text.data, 1, (size_t)text.length, file) == text.length;
    if (file && fclose(file) != 0) ok = 0;
    if (!ok) {
        const char *reason = "write failed";
        out->status = LM_STATUS_DECLARED_ERROR;
        out->as.declared.error.tag = 1; /* WriteFailed */
        out->as.declared.error.as.c1.v0 = (lm_view){(const uint8_t *)reason, strlen(reason)};
        return out->status;
    }
    out->status = LM_STATUS_OK;
    return out->status;
}

int main(void) {
    lm_host host = {
        .context = NULL,
        .console_line = line,
        .fs_read_file = read_file,
        .privileged_write_file = write_file,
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
