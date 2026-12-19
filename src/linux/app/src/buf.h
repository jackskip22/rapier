#ifndef RAPIER_BUF_H
#define RAPIER_BUF_H

#include <errno.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

typedef struct {
    char *data;
    size_t len;
    size_t cap;
} Buf;

static inline void buf_init(Buf *b) {
    b->data = NULL;
    b->len = 0;
    b->cap = 0;
}

static inline void buf_free(Buf *b) {
    free(b->data);
    b->data = NULL;
    b->len = 0;
    b->cap = 0;
}

static inline bool buf_reserve(Buf *b, size_t extra) {
    if (extra > SIZE_MAX - b->len - 1) return false;
    size_t needed = b->len + extra + 1;
    if (needed <= b->cap) return true;
    size_t next = b->cap ? b->cap : 64;
    while (next < needed) {
        if (next > SIZE_MAX / 2) {
            next = needed;
            break;
        }
        next *= 2;
    }
    char *p = (char *)realloc(b->data, next);
    if (!p) return false;
    b->data = p;
    b->cap = next;
    return true;
}

static inline bool buf_push_bytes(Buf *b, const void *src, size_t n) {
    if (!buf_reserve(b, n)) return false;
    if (n > 0) memcpy(b->data + b->len, src, n);
    b->len += n;
    b->data[b->len] = '\0';
    return true;
}

static inline bool buf_push_char(Buf *b, char c) {
    if (!buf_reserve(b, 1)) return false;
    b->data[b->len++] = c;
    b->data[b->len] = '\0';
    return true;
}

static inline bool buf_push_str(Buf *b, const char *s) {
    if (!s) return true;
    return buf_push_bytes(b, s, strlen(s));
}

static inline bool buf_printf(Buf *b, const char *fmt, ...) {
    va_list ap, ap2;
    va_start(ap, fmt);
    va_copy(ap2, ap);
    int n = vsnprintf(NULL, 0, fmt, ap);
    va_end(ap);
    if (n < 0) {
        va_end(ap2);
        return false;
    }
    if (!buf_reserve(b, (size_t)n)) {
        va_end(ap2);
        return false;
    }
    vsnprintf(b->data + b->len, (size_t)n + 1, fmt, ap2);
    va_end(ap2);
    b->len += (size_t)n;
    return true;
}

static inline char *buf_detach(Buf *b) {
    if (!b->data) {
        char *empty = (char *)malloc(1);
        if (empty) empty[0] = '\0';
        return empty;
    }
    char *out = b->data;
    b->data = NULL;
    b->len = 0;
    b->cap = 0;
    return out;
}

static inline char *rapier_strdup(const char *s) {
    if (!s) s = "";
    size_t n = strlen(s);
    char *p = (char *)malloc(n + 1);
    if (!p) return NULL;
    memcpy(p, s, n + 1);
    return p;
}

static inline char *rapier_strndup(const char *s, size_t n) {
    if (!s) s = "";
    size_t actual = 0;
    while (actual < n && s[actual]) actual++;
    char *p = (char *)malloc(actual + 1);
    if (!p) return NULL;
    memcpy(p, s, actual);
    p[actual] = '\0';
    return p;
}

static inline char *rapier_fmt(const char *fmt, ...) {
    va_list ap, ap2;
    va_start(ap, fmt);
    va_copy(ap2, ap);
    int n = vsnprintf(NULL, 0, fmt, ap);
    va_end(ap);
    if (n < 0) {
        va_end(ap2);
        return NULL;
    }
    char *out = (char *)malloc((size_t)n + 1);
    if (!out) {
        va_end(ap2);
        return NULL;
    }
    vsnprintf(out, (size_t)n + 1, fmt, ap2);
    va_end(ap2);
    return out;
}

static inline char *rapier_path_join(const char *a, const char *b) {
    if (!a || !a[0]) return rapier_strdup(b ? b : "");
    if (!b || !b[0]) return rapier_strdup(a);
    if (b[0] == '/') return rapier_strdup(b);
    size_t la = strlen(a);
    while (la > 1 && a[la - 1] == '/') la--;
    if (la == 1 && a[0] == '/') return rapier_fmt("/%s", b);
    return rapier_fmt("%.*s/%s", (int)la, a, b);
}

static inline bool rapier_mkdir_p(const char *path, mode_t mode) {
    if (!path || !path[0]) return false;
    char *tmp = rapier_strdup(path);
    if (!tmp) return false;
    size_t len = strlen(tmp);
    while (len > 1 && tmp[len - 1] == '/') tmp[--len] = '\0';
    for (char *p = tmp + 1; *p; p++) {
        if (*p == '/') {
            *p = '\0';
            if (mkdir(tmp, mode) != 0 && errno != EEXIST) {
                struct stat st;
                if (stat(tmp, &st) != 0 || !S_ISDIR(st.st_mode)) {
                    free(tmp);
                    return false;
                }
            }
            *p = '/';
        }
    }
    if (mkdir(tmp, mode) != 0 && errno != EEXIST) {
        struct stat st;
        if (stat(tmp, &st) != 0 || !S_ISDIR(st.st_mode)) {
            free(tmp);
            return false;
        }
    } else {
        struct stat st;
        if (stat(tmp, &st) != 0 || !S_ISDIR(st.st_mode)) {
            free(tmp);
            return false;
        }
    }
    free(tmp);
    return true;
}

static inline bool rapier_is_dir(const char *path) {
    if (!path || !path[0]) return false;
    struct stat st;
    return stat(path, &st) == 0 && S_ISDIR(st.st_mode);
}

static inline bool rapier_is_file(const char *path) {
    if (!path || !path[0]) return false;
    struct stat st;
    return stat(path, &st) == 0 && S_ISREG(st.st_mode);
}

static inline uint8_t *rapier_read_file(const char *path, size_t *out_len) {
    if (out_len) *out_len = 0;
    if (!path) return NULL;
    FILE *fp = fopen(path, "rb");
    if (!fp) return NULL;
    Buf b;
    buf_init(&b);
    uint8_t chunk[16384];
    for (;;) {
        size_t n = fread(chunk, 1, sizeof(chunk), fp);
        if (n > 0) {
            if (!buf_push_bytes(&b, chunk, n)) {
                buf_free(&b);
                fclose(fp);
                return NULL;
            }
        }
        if (n < sizeof(chunk)) {
            if (ferror(fp)) {
                buf_free(&b);
                fclose(fp);
                return NULL;
            }
            break;
        }
    }
    fclose(fp);
    if (out_len) *out_len = b.len;
    return (uint8_t *)buf_detach(&b);
}

static inline bool rapier_utf8_valid(const uint8_t *s, size_t len, size_t *valid_prefix_out, bool *incomplete_tail_out) {
    size_t i = 0;
    while (i < len) {
        uint8_t c = s[i];
        if (c < 0x80) {
            i++;
            continue;
        }
        size_t need = 0;
        uint32_t cp = 0;
        uint32_t min_cp = 0;
        if ((c & 0xE0) == 0xC0) {
            need = 2;
            cp = c & 0x1F;
            min_cp = 0x80;
        } else if ((c & 0xF0) == 0xE0) {
            need = 3;
            cp = c & 0x0F;
            min_cp = 0x800;
        } else if ((c & 0xF8) == 0xF0) {
            need = 4;
            cp = c & 0x07;
            min_cp = 0x10000;
        } else {
            if (valid_prefix_out) *valid_prefix_out = i;
            if (incomplete_tail_out) *incomplete_tail_out = false;
            return false;
        }
        if (i + need > len) {
            for (size_t k = 1; i + k < len; k++) {
                if ((s[i + k] & 0xC0) != 0x80) {
                    if (valid_prefix_out) *valid_prefix_out = i;
                    if (incomplete_tail_out) *incomplete_tail_out = false;
                    return false;
                }
                cp = (cp << 6) | (s[i + k] & 0x3F);
            }
            if (need == 3 && i + 1 < len) {
                if (c == 0xE0 && s[i + 1] < 0xA0) {
                    if (valid_prefix_out) *valid_prefix_out = i;
                    if (incomplete_tail_out) *incomplete_tail_out = false;
                    return false;
                }
                if (c == 0xED && s[i + 1] >= 0xA0) {
                    if (valid_prefix_out) *valid_prefix_out = i;
                    if (incomplete_tail_out) *incomplete_tail_out = false;
                    return false;
                }
            }
            if (need == 4 && i + 1 < len) {
                if ((c == 0xF0 && s[i + 1] < 0x90) || (c == 0xF4 && s[i + 1] >= 0x90) || c > 0xF4) {
                    if (valid_prefix_out) *valid_prefix_out = i;
                    if (incomplete_tail_out) *incomplete_tail_out = false;
                    return false;
                }
            }
            if (need == 2 && c < 0xC2) {
                if (valid_prefix_out) *valid_prefix_out = i;
                if (incomplete_tail_out) *incomplete_tail_out = false;
                return false;
            }
            if (need == 4 && c > 0xF4) {
                if (valid_prefix_out) *valid_prefix_out = i;
                if (incomplete_tail_out) *incomplete_tail_out = false;
                return false;
            }
            if (valid_prefix_out) *valid_prefix_out = i;
            if (incomplete_tail_out) *incomplete_tail_out = true;
            return false;
        }
        for (size_t k = 1; k < need; k++) {
            if ((s[i + k] & 0xC0) != 0x80) {
                if (valid_prefix_out) *valid_prefix_out = i;
                if (incomplete_tail_out) *incomplete_tail_out = false;
                return false;
            }
            cp = (cp << 6) | (s[i + k] & 0x3F);
        }
        if (cp < min_cp || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
            if (valid_prefix_out) *valid_prefix_out = i;
            if (incomplete_tail_out) *incomplete_tail_out = false;
            return false;
        }
        i += need;
    }
    if (valid_prefix_out) *valid_prefix_out = len;
    if (incomplete_tail_out) *incomplete_tail_out = false;
    return true;
}

#endif
