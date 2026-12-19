#define _GNU_SOURCE

#include "app_env.h"
#include "buf.h"
#include "files.h"
#include "host.h"
#include "json.h"
#include "note_shortcuts.h"
#include "payload.h"
#include "portal.h"
#include "sha256.h"

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

struct EventQueue {
    pthread_mutex_t mu;
    pthread_cond_t cv;
    atomic_int refs;
    bool closed;
    RapierEvent *items;
    size_t head;
    size_t len;
    size_t cap;
};

void rapier_event_free_fields(RapierEvent *ev) {
    if (!ev) return;
    json_free(ev->cdp);
    free(ev->open_path);
    free(ev->picked.value);
    free(ev->attachment.session);
    free(ev->attachment.id);
    free(ev->attachment.completion);
    free(ev->attachment.error);
    memset(ev, 0, sizeof(*ev));
}

EventQueue *event_queue_new(void) {
    EventQueue *q = (EventQueue *)calloc(1, sizeof(EventQueue));
    if (!q) return NULL;
    if (pthread_mutex_init(&q->mu, NULL) != 0) {
        free(q);
        return NULL;
    }
    pthread_condattr_t attr;
    if (pthread_condattr_init(&attr) != 0) {
        pthread_mutex_destroy(&q->mu);
        free(q);
        return NULL;
    }
    if (pthread_condattr_setclock(&attr, CLOCK_MONOTONIC) != 0 ||
        pthread_cond_init(&q->cv, &attr) != 0) {
        pthread_condattr_destroy(&attr);
        pthread_mutex_destroy(&q->mu);
        free(q);
        return NULL;
    }
    pthread_condattr_destroy(&attr);
    atomic_init(&q->refs, 1);
    return q;
}

EventQueue *event_queue_retain(EventQueue *q) {
    if (!q) return NULL;
    atomic_fetch_add(&q->refs, 1);
    return q;
}

void event_queue_release(EventQueue *q) {
    if (!q) return;
    if (atomic_fetch_sub(&q->refs, 1) == 1) {
        for (size_t i = 0; i < q->len; i++) {
            size_t idx = (q->head + i) % q->cap;
            rapier_event_free_fields(&q->items[idx]);
        }
        free(q->items);
        pthread_cond_destroy(&q->cv);
        pthread_mutex_destroy(&q->mu);
        free(q);
    }
}

void event_queue_close(EventQueue *q) {
    if (!q) return;
    pthread_mutex_lock(&q->mu);
    q->closed = true;
    pthread_cond_broadcast(&q->cv);
    pthread_mutex_unlock(&q->mu);
}

bool event_queue_push(EventQueue *q, RapierEvent ev) {
    if (!q) {
        rapier_event_free_fields(&ev);
        return false;
    }
    pthread_mutex_lock(&q->mu);
    if (q->closed) {
        pthread_mutex_unlock(&q->mu);
        rapier_event_free_fields(&ev);
        return false;
    }
    if (q->len == q->cap) {
        size_t next = q->cap ? q->cap * 2 : 32;
        RapierEvent *arr = (RapierEvent *)calloc(next, sizeof(RapierEvent));
        if (!arr) {
            pthread_mutex_unlock(&q->mu);
            rapier_event_free_fields(&ev);
            return false;
        }
        for (size_t i = 0; i < q->len; i++) {
            arr[i] = q->items[(q->head + i) % q->cap];
        }
        free(q->items);
        q->items = arr;
        q->head = 0;
        q->cap = next;
    }
    q->items[(q->head + q->len) % q->cap] = ev;
    q->len++;
    pthread_cond_signal(&q->cv);
    pthread_mutex_unlock(&q->mu);
    return true;
}

bool event_queue_pop(EventQueue *q, int timeout_ms, RapierEvent *out) {
    if (!q || !out) return false;
    memset(out, 0, sizeof(*out));
    struct timespec deadline;
    memset(&deadline, 0, sizeof(deadline));
    if (timeout_ms > 0) {
        clock_gettime(CLOCK_MONOTONIC, &deadline);
        deadline.tv_sec += timeout_ms / 1000;
        deadline.tv_nsec += (long)(timeout_ms % 1000) * 1000000L;
        if (deadline.tv_nsec >= 1000000000L) {
            deadline.tv_sec += 1;
            deadline.tv_nsec -= 1000000000L;
        }
    }
    pthread_mutex_lock(&q->mu);
    while (q->len == 0) {
        if (q->closed || timeout_ms == 0) {
            pthread_mutex_unlock(&q->mu);
            return false;
        }
        if (timeout_ms < 0) {
            pthread_cond_wait(&q->cv, &q->mu);
        } else {
            int rc = pthread_cond_timedwait(&q->cv, &q->mu, &deadline);
            if (rc == ETIMEDOUT && q->len == 0) {
                pthread_mutex_unlock(&q->mu);
                return false;
            }
        }
    }
    *out = q->items[q->head];
    q->head = (q->head + 1) % q->cap;
    q->len--;
    if (q->len == 0) q->head = 0;
    pthread_mutex_unlock(&q->mu);
    return true;
}

static const char *temp_dir_cstr(void) {
    const char *t = getenv("TMPDIR");
    return (t && t[0]) ? t : "/tmp";
}

static bool write_all_fd(int fd, const void *data, size_t len) {
    const uint8_t *p = (const uint8_t *)data;
    size_t off = 0;
    while (off < len) {
        ssize_t n = write(fd, p + off, len - off);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (n == 0) return false;
        off += (size_t)n;
    }
    return true;
}

static size_t utf8_maximal_bad_subpart(const uint8_t *s, size_t len) {
    if (len == 0) return 0;
    uint8_t c = s[0];
    if (c >= 0xC2 && c <= 0xDF) {
        return 1;
    }
    if (c >= 0xE0 && c <= 0xEF) {
        if (len >= 2) {
            uint8_t b1 = s[1];
            bool ok1 = (c == 0xE0) ? (b1 >= 0xA0 && b1 <= 0xBF)
                     : (c == 0xED) ? (b1 >= 0x80 && b1 <= 0x9F)
                     : (b1 >= 0x80 && b1 <= 0xBF);
            if (ok1) return 2;
        }
        return 1;
    }
    if (c >= 0xF0 && c <= 0xF4) {
        if (len >= 2) {
            uint8_t b1 = s[1];
            bool ok1 = (c == 0xF0) ? (b1 >= 0x90 && b1 <= 0xBF)
                     : (c == 0xF4) ? (b1 >= 0x80 && b1 <= 0x8F)
                     : (b1 >= 0x80 && b1 <= 0xBF);
            if (ok1) {
                if (len >= 3 && (s[2] & 0xC0) == 0x80) return 3;
                return 2;
            }
        }
        return 1;
    }
    return 1;
}

static char *utf8_lossy_bytes(const uint8_t *s, size_t len) {
    Buf b;
    buf_init(&b);
    size_t pos = 0;
    while (pos < len) {
        size_t valid_prefix = 0;
        if (rapier_utf8_valid(s + pos, len - pos, &valid_prefix, NULL)) {
            buf_push_bytes(&b, s + pos, len - pos);
            break;
        }
        if (valid_prefix > 0) {
            buf_push_bytes(&b, s + pos, valid_prefix);
            pos += valid_prefix;
        }
        buf_push_bytes(&b, "\xEF\xBF\xBD", 3);
        pos += utf8_maximal_bad_subpart(s + pos, len - pos);
    }
    return buf_detach(&b);
}

char *rapier_home(void) {
    const char *h = getenv("HOME");
    return rapier_strdup((h && h[0]) ? h : "/");
}

void rapier_random_hex(size_t num_bytes, char *out_hex) {
    if (!out_hex) return;
    if (num_bytes == 0) {
        out_hex[0] = '\0';
        return;
    }
    uint8_t stack_buf[64];
    uint8_t *buf = (num_bytes <= sizeof(stack_buf)) ? stack_buf : (uint8_t *)malloc(num_bytes);
    if (!buf) abort();
    int fd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
    if (fd < 0) abort();
    size_t got = 0;
    while (got < num_bytes) {
        ssize_t n = read(fd, buf + got, num_bytes - got);
        if (n < 0) {
            if (errno == EINTR) continue;
            close(fd);
            abort();
        }
        if (n == 0) {
            close(fd);
            abort();
        }
        got += (size_t)n;
    }
    close(fd);
    hex_encode_bytes(buf, num_bytes, out_hex);
    if (buf != stack_buf) free(buf);
}

char *rapier_random_hex_alloc(size_t num_bytes) {
    char *out = (char *)malloc(num_bytes * 2 + 1);
    if (!out) return NULL;
    rapier_random_hex(num_bytes, out);
    return out;
}

char *rapier_current_exe(void) {
    size_t cap = 512;
    while (cap <= 65536) {
        char *buf = (char *)malloc(cap);
        if (!buf) return NULL;
        ssize_t n = readlink("/proc/self/exe", buf, cap - 1);
        if (n < 0) {
            free(buf);
            return NULL;
        }
        if ((size_t)n < cap - 1) {
            buf[n] = '\0';
            return buf;
        }
        free(buf);
        cap *= 2;
    }
    return NULL;
}

static bool folder_usable(const char *base) {
    if (!base || !base[0]) return false;
    char *folder = rapier_path_join(base, "rapier");
    if (!folder) return false;
    if (!rapier_mkdir_p(folder, 0777)) {
        free(folder);
        return false;
    }
    char hex[9];
    rapier_random_hex(4, hex);
    char *pname = rapier_fmt(".probe-%s", hex);
    char *probe = rapier_path_join(folder, pname ? pname : ".probe");
    free(pname);
    free(folder);
    if (!probe) return false;
    int fd = open(probe, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
    bool ok = (fd >= 0);
    if (fd >= 0) close(fd);
    unlink(probe);
    free(probe);
    return ok;
}

char *rapier_writable_or_fallback(const char *wanted, const char *what) {
    const char *safe_wanted = wanted ? wanted : "";
    const char *safe_what = what ? what : "data";
    if (folder_usable(safe_wanted)) {
        return rapier_strdup(safe_wanted);
    }
    uid_t user = getuid();
    char *candidates[2] = {NULL, NULL};
    size_t cand_count = 0;
    const char *rt = getenv("XDG_RUNTIME_DIR");
    if (rt && rt[0] && rapier_is_dir(rt)) {
        char *sub = rapier_fmt("rapier-%s", safe_what);
        if (sub) {
            candidates[cand_count++] = rapier_path_join(rt, sub);
            free(sub);
        }
    }
    {
        char *sub = rapier_fmt("rapier-%u-%s", (unsigned)user, safe_what);
        if (sub) {
            candidates[cand_count++] = rapier_path_join(temp_dir_cstr(), sub);
            free(sub);
        }
    }
    for (size_t i = 0; i < cand_count; i++) {
        if (!candidates[i]) continue;
        rapier_mkdir_p(candidates[i], 0777);
        if (folder_usable(candidates[i])) {
            fprintf(stderr,
                    "Rapier: %s is not writable; Rapier keeps its %s in %s until the next restart.\n",
                    safe_wanted, safe_what, candidates[i]);
            char *chosen = candidates[i];
            for (size_t j = i + 1; j < cand_count; j++) free(candidates[j]);
            return chosen;
        }
        free(candidates[i]);
    }
    return rapier_strdup(safe_wanted);
}

static pthread_mutex_t g_dir_cache_mu = PTHREAD_MUTEX_INITIALIZER;
static char *g_cached_data_key = NULL;
static char *g_cached_data_dir = NULL;
static char *g_cached_inst_key = NULL;
static char *g_cached_inst_dir = NULL;

char *rapier_data_dir(void) {
    const char *xdg = getenv("XDG_DATA_HOME");
    char *wanted = NULL;
    if (xdg && xdg[0]) {
        wanted = rapier_strdup(xdg);
    } else {
        char *home = rapier_home();
        wanted = rapier_path_join(home, ".local/share");
        free(home);
    }
    const char *rt = getenv("XDG_RUNTIME_DIR");
    const char *tmp = getenv("TMPDIR");
    char *key = rapier_fmt("%s\n%s\n%s", wanted ? wanted : "", rt ? rt : "", tmp ? tmp : "");

    pthread_mutex_lock(&g_dir_cache_mu);
    if (key && g_cached_data_key && strcmp(key, g_cached_data_key) == 0 && g_cached_data_dir) {
        char *out = rapier_strdup(g_cached_data_dir);
        pthread_mutex_unlock(&g_dir_cache_mu);
        free(key);
        free(wanted);
        return out;
    }
    char *resolved = rapier_writable_or_fallback(wanted ? wanted : "", "data");
    free(g_cached_data_key);
    free(g_cached_data_dir);
    g_cached_data_key = key;
    g_cached_data_dir = rapier_strdup(resolved);
    pthread_mutex_unlock(&g_dir_cache_mu);
    free(wanted);
    return resolved;
}

static char *display_name_alloc(void) {
    const char *raw = getenv("WAYLAND_DISPLAY");
    if (!raw || !raw[0]) raw = getenv("DISPLAY");
    if (!raw) raw = "";
    size_t len = strlen(raw);
    Buf b;
    buf_init(&b);
    size_t i = 0;
    while (i < len) {
        uint8_t c = (uint8_t)raw[i];
        if (c < 0x80) {
            if (isalnum(c) || c == '-' || c == '.') {
                buf_push_char(&b, (char)c);
            } else {
                buf_push_char(&b, '_');
            }
            i++;
        } else {
            size_t seq = 1;
            if ((c & 0xE0) == 0xC0) seq = 2;
            else if ((c & 0xF0) == 0xE0) seq = 3;
            else if ((c & 0xF8) == 0xF0) seq = 4;
            if (i + seq <= len && rapier_utf8_valid((const uint8_t *)raw + i, seq, NULL, NULL)) {
                buf_push_char(&b, '_');
                i += seq;
            } else {
                buf_push_char(&b, '_');
                i += utf8_maximal_bad_subpart((const uint8_t *)raw + i, len - i);
            }
        }
    }
    return buf_detach(&b);
}

static bool read_utf8_trimmed(const char *path, char **out_trimmed) {
    *out_trimmed = NULL;
    size_t len = 0;
    uint8_t *raw = rapier_read_file(path, &len);
    if (!raw) return false;
    if (!rapier_utf8_valid(raw, len, NULL, NULL)) {
        free(raw);
        return false;
    }
    size_t start = 0;
    while (start < len && (raw[start] == ' ' || raw[start] == '\t' || raw[start] == '\n' || raw[start] == '\r' || raw[start] == '\f' || raw[start] == '\v')) {
        start++;
    }
    size_t end = len;
    while (end > start && (raw[end - 1] == ' ' || raw[end - 1] == '\t' || raw[end - 1] == '\n' || raw[end - 1] == '\r' || raw[end - 1] == '\f' || raw[end - 1] == '\v')) {
        end--;
    }
    *out_trimmed = rapier_strndup((const char *)raw + start, end - start);
    free(raw);
    return *out_trimmed != NULL;
}

char *rapier_instance_dir(void) {
    char *data = rapier_data_dir();
    char *name = display_name_alloc();
    char *key = rapier_fmt("%s\n%s", data ? data : "", name ? name : "");

    pthread_mutex_lock(&g_dir_cache_mu);
    if (key && g_cached_inst_key && strcmp(key, g_cached_inst_key) == 0 && g_cached_inst_dir) {
        char *out = rapier_strdup(g_cached_inst_dir);
        pthread_mutex_unlock(&g_dir_cache_mu);
        free(key);
        free(name);
        free(data);
        return out;
    }

    char *base = rapier_path_join(data, "rapier");
    char *first = rapier_path_join(base, "first-display");
    char *recorded = NULL;
    char *resolved = NULL;

    if (read_utf8_trimmed(first, &recorded)) {
        if (strcmp(recorded, name) != 0) {
            char *sub = rapier_fmt("display-%s", name);
            resolved = rapier_path_join(base, sub);
            free(sub);
        } else {
            resolved = rapier_strdup(base);
        }
        free(recorded);
    } else {
        rapier_mkdir_p(base, 0777);
        char hex[17];
        rapier_random_hex(8, hex);
        char *tname = rapier_fmt(".first-display-%s", hex);
        char *temporary = rapier_path_join(base, tname);
        free(tname);
        if (temporary) {
            int fd = open(temporary, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
            if (fd >= 0) {
                if (write_all_fd(fd, name, strlen(name))) {
                    int lr = link(temporary, first);
                    (void)lr;
                }
                close(fd);
                unlink(temporary);
            }
            free(temporary);
        }
        if (read_utf8_trimmed(first, &recorded) && strcmp(recorded, name) != 0) {
            char *sub = rapier_fmt("display-%s", name);
            resolved = rapier_path_join(base, sub);
            free(sub);
        } else {
            resolved = rapier_strdup(base);
        }
        free(recorded);
    }

    free(first);
    free(base);
    free(g_cached_inst_key);
    free(g_cached_inst_dir);
    g_cached_inst_key = key;
    g_cached_inst_dir = rapier_strdup(resolved);
    pthread_mutex_unlock(&g_dir_cache_mu);
    free(name);
    free(data);
    return resolved;
}

char *rapier_which(const char *name) {
    if (!name || !name[0]) return NULL;
    const char *path_env = getenv("PATH");
    if (!path_env) return NULL;
    const char *p = path_env;
    for (;;) {
        const char *colon = strchr(p, ':');
        size_t dlen = colon ? (size_t)(colon - p) : strlen(p);
        char *dir = rapier_strndup(p, dlen);
        char *candidate = rapier_path_join(dir ? dir : "", name);
        free(dir);
        if (candidate) {
            struct stat st;
            if (stat(candidate, &st) == 0 && S_ISREG(st.st_mode) && (st.st_mode & 0111) != 0) {
                return candidate;
            }
            free(candidate);
        }
        if (!colon) break;
        p = colon + 1;
    }
    return NULL;
}

const char *rapier_view_of(const char *path) {
    if (!path) return NULL;
    size_t plen = strlen(RAPIER_VIEW_PREFIX);
    if (strncmp(path, RAPIER_VIEW_PREFIX, plen) != 0) return NULL;
    const char *v = path + plen;
    if (strcmp(v, "notes") == 0 || strcmp(v, "draw") == 0 ||
        strcmp(v, "paint") == 0 || strcmp(v, "jxl") == 0) {
        return v;
    }
    return NULL;
}

char *rapier_launch_fragment(const char *path) {
    if (!path) return NULL;
    const char *view = rapier_view_of(path);
    if (view) return rapier_fmt("v/%s", view);
    size_t nlen = strlen(RAPIER_NOTE_PREFIX);
    if (strncmp(path, RAPIER_NOTE_PREFIX, nlen) == 0) {
        const char *id = path + nlen;
        if (note_shortcuts_valid_id(id)) {
            return rapier_fmt("n/%s", id);
        }
    }
    return NULL;
}

static bool unix_connect_path(const char *path) {
    if (!path || !path[0]) return false;
    struct sockaddr_un addr;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    size_t len = strlen(path);
    int dir_fd = -1;
    char proc_path[128];
    const char *connect_target = path;

    if (len >= sizeof(addr.sun_path)) {
        const char *slash = strrchr(path, '/');
        if (!slash || slash == path) return false;
        const char *base = slash + 1;
        if (strlen(base) + 32 >= sizeof(addr.sun_path)) return false;
        char *parent = rapier_strndup(path, (size_t)(slash - path));
        if (!parent) return false;
        dir_fd = open(parent, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
        free(parent);
        if (dir_fd < 0) return false;
        snprintf(proc_path, sizeof(proc_path), "/proc/self/fd/%d/%s", dir_fd, base);
        connect_target = proc_path;
        len = strlen(connect_target);
        if (len >= sizeof(addr.sun_path)) {
            close(dir_fd);
            return false;
        }
    }

    memcpy(addr.sun_path, connect_target, len + 1);
    socklen_t addrlen = (socklen_t)(offsetof(struct sockaddr_un, sun_path) + len + 1);
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    bool ok = false;
    if (fd >= 0) {
        ok = (connect(fd, (struct sockaddr *)&addr, addrlen) == 0);
        close(fd);
    }
    if (dir_fd >= 0) close(dir_fd);
    return ok;
}

static bool unix_connect_abstract(const char *name, size_t len) {
    struct sockaddr_un addr;
    if (1 + len > sizeof(addr.sun_path)) return false;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    addr.sun_path[0] = '\0';
    memcpy(addr.sun_path + 1, name, len);
    socklen_t addrlen = (socklen_t)(offsetof(struct sockaddr_un, sun_path) + 1 + len);
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return false;
    bool ok = (connect(fd, (struct sockaddr *)&addr, addrlen) == 0);
    close(fd);
    return ok;
}

static bool parse_u32_strict(const char *s, size_t len, uint32_t *out) {
    if (len == 0) return false;
    size_t i = 0;
    if (s[0] == '+') {
        if (len == 1) return false;
        i = 1;
    }
    uint64_t val = 0;
    for (; i < len; i++) {
        if (s[i] < '0' || s[i] > '9') return false;
        val = val * 10 + (uint64_t)(s[i] - '0');
        if (val > UINT32_MAX) return false;
    }
    *out = (uint32_t)val;
    return true;
}

const char *rapier_display_platform(char **err_out) {
    if (err_out) *err_out = NULL;
    const char *wd = getenv("WAYLAND_DISPLAY");
    const char *disp = getenv("DISPLAY");
    if (wd && wd[0]) {
        char *sock_path = NULL;
        if (wd[0] == '/') {
            sock_path = rapier_strdup(wd);
        } else {
            const char *rt = getenv("XDG_RUNTIME_DIR");
            if (rt && rt[0]) {
                sock_path = rapier_path_join(rt, wd);
            } else {
                sock_path = rapier_strdup(wd);
            }
        }
        bool ok = unix_connect_path(sock_path);
        free(sock_path);
        if (ok) return "wayland";
        if (!disp || !disp[0]) {
            if (err_out) {
                char *shown_wd = utf8_lossy_bytes((const uint8_t *)wd, strlen(wd));
                *err_out = rapier_fmt(
                    "the Wayland display %s does not answer (WAYLAND_DISPLAY), and no X display is set. Start Rapier from your desktop session.",
                    shown_wd ? shown_wd : "");
                free(shown_wd);
            }
            return NULL;
        }
    }
    if (disp && disp[0]) {
        char *shown = utf8_lossy_bytes((const uint8_t *)disp, strlen(disp));
        if (shown && shown[0] == ':') {
            const char *after = shown + 1;
            const char *dot = strchr(after, '.');
            size_t nlen = dot ? (size_t)(dot - after) : strlen(after);
            uint32_t num = 0;
            if (parse_u32_strict(after, nlen, &num)) {
                char *sock = rapier_fmt("/tmp/.X11-unix/X%u", num);
                bool answers = sock && (unix_connect_path(sock) || unix_connect_abstract(sock, strlen(sock)));
                free(sock);
                if (!answers) {
                    if (err_out) {
                        *err_out = rapier_fmt(
                            "the X display %s does not answer (DISPLAY=%s). Start Rapier from your desktop session.",
                            shown, shown);
                    }
                    free(shown);
                    return NULL;
                }
            }
        }
        free(shown);
        return "x11";
    }
    if (err_out) {
        *err_out = rapier_strdup(
            "no desktop display to open the window on (neither a Wayland display nor DISPLAY). Start Rapier from your desktop session.");
    }
    return NULL;
}

static bool is_known_run_option(const char *arg) {
    if (strcmp(arg, "-") == 0 ||
        strcmp(arg, "--online") == 0 ||
        strcmp(arg, "--new") == 0 ||
        strcmp(arg, "--notes") == 0 ||
        strcmp(arg, "--draw") == 0 ||
        strcmp(arg, "--paint") == 0 ||
        strcmp(arg, "--jxl") == 0) {
        return true;
    }
    if (strncmp(arg, "--note=", 7) == 0 && note_shortcuts_valid_id(arg + 7)) {
        return true;
    }
    return false;
}

CliParsed rapier_parse_cli(int argc, const char *const *argv) {
    CliParsed out;
    memset(&out, 0, sizeof(out));
    out.action = CLI_ACTION_RUN;
    if (argc <= 0 || !argv) return out;

    for (int i = 0; i < argc; i++) {
        const char *a = argv[i] ? argv[i] : "";
        size_t alen = strlen(a);
        if (!rapier_utf8_valid((const uint8_t *)a, alen, NULL, NULL)) {
            char *lossy = utf8_lossy_bytes((const uint8_t *)a, alen);
            out.action = CLI_ACTION_ERROR;
            out.error = rapier_fmt(
                "Rapier: cannot open %s: the name is not valid UTF-8. Rename the file, or open it from the file manager.",
                lossy ? lossy : "");
            free(lossy);
            return out;
        }
    }

    const char *first = argv[0] ? argv[0] : "";
    if (strcmp(first, "--uninstall") == 0) {
        out.action = CLI_ACTION_UNINSTALL;
        return out;
    }
    if (strcmp(first, "--version") == 0) {
        out.action = CLI_ACTION_VERSION;
        return out;
    }
    if (strcmp(first, "--theme-changed") == 0) {
        out.action = CLI_ACTION_THEME_CHANGED;
        return out;
    }
    if (strcmp(first, "--help") == 0 || strcmp(first, "-h") == 0) {
        out.action = CLI_ACTION_HELP;
        return out;
    }
    if (strcmp(first, "--install") == 0) {
        out.action = CLI_ACTION_INSTALL;
        return out;
    }
    if (strcmp(first, "--licenses") == 0) {
        out.action = CLI_ACTION_LICENSES;
        return out;
    }

    bool options = true;
    for (int i = 0; i < argc; i++) {
        const char *arg = argv[i] ? argv[i] : "";
        if (strcmp(arg, "--") == 0) {
            options = false;
        } else if (options && arg[0] == '-' && !is_known_run_option(arg)) {
            out.action = CLI_ACTION_ERROR;
            out.error = rapier_fmt("Rapier: unknown option %s\n%s\nrapier-linux --help lists every option.",
                                   arg, RAPIER_USAGE);
            return out;
        }
    }

    char **items = (char **)calloc((size_t)argc, sizeof(char *));
    bool *literals = (bool *)calloc((size_t)argc, sizeof(bool));
    if (!items || !literals) {
        free(items);
        free(literals);
        out.action = CLI_ACTION_ERROR;
        out.error = rapier_strdup("Rapier: out of memory");
        return out;
    }

    size_t count = 0;
    options = true;
    for (int i = 0; i < argc; i++) {
        const char *arg = argv[i] ? argv[i] : "";
        bool opt_here = options;
        if (strcmp(arg, "--") == 0) {
            options = false;
        }
        if (opt_here && strcmp(arg, "--") == 0) {
            continue;
        }
        if (opt_here && strcmp(arg, "--online") == 0) {
            out.online = true;
            continue;
        }
        items[count] = rapier_strdup(arg);
        literals[count] = !opt_here;
        count++;
    }

    out.raw_items = items;
    out.item_is_literal = literals;
    out.items_len = count;
    return out;
}

void rapier_cli_parsed_free(CliParsed *p) {
    if (!p) return;
    for (size_t i = 0; i < p->items_len; i++) {
        free(p->raw_items[i]);
    }
    free(p->raw_items);
    free(p->item_is_literal);
    free(p->error);
    memset(p, 0, sizeof(*p));
}

#ifndef RAPIER_NO_MAIN

static const char *const BROWSERS[8] = {
    "chromium",
    "google-chrome-stable",
    "google-chrome",
    "brave",
    "brave-browser",
    "microsoft-edge-stable",
    "vivaldi-stable",
    "helium-browser"
};

static const char *const NOT_TEXT_EXTS[21] = {
    ".docx", ".pdf", ".textpack", ".zip", ".ora", ".png", ".jpg", ".jpeg",
    ".gif", ".webp", ".avif", ".heic", ".heif", ".bmp", ".tif", ".tiff",
    ".jxl", ".ico", ".jp2", ".cr2", ".dng"
};

static void say_bytes(const void *data, size_t len) {
    if (!data || len == 0) return;
    (void)write_all_fd(STDOUT_FILENO, data, len);
    fflush(stdout);
}

static void say_cstr(const char *text) {
    if (!text) return;
    say_bytes(text, strlen(text));
}

static void fail_and_exit(const char *message) {
    const char *msg = message ? message : "unknown error";
    fprintf(stderr, "Rapier: %s\n", msg);
    if (!isatty(STDERR_FILENO)) {
        portal_tell("Rapier could not start", msg);
    }
    exit(1);
}

static bool ends_with_ascii_ci(const char *s, const char *suffix) {
    size_t slen = strlen(s);
    size_t xlen = strlen(suffix);
    if (slen < xlen) return false;
    const char *tail = s + (slen - xlen);
    for (size_t i = 0; i < xlen; i++) {
        if (tolower((unsigned char)tail[i]) != tolower((unsigned char)suffix[i])) {
            return false;
        }
    }
    return true;
}

static char *refusal(const uint8_t *head, size_t len, const char *what) {
    if (len >= 2 && ((head[0] == 0xFF && head[1] == 0xFE) || (head[0] == 0xFE && head[1] == 0xFF))) {
        return rapier_fmt("could not open %s: it is UTF-16 text; Rapier opens UTF-8.", what);
    }
    if (len > 0 && memchr(head, 0, len) != NULL) {
        return rapier_fmt("could not open %s: it is not text (it has a NUL byte).", what);
    }
    bool incomplete_tail = false;
    if (!rapier_utf8_valid(head, len, NULL, &incomplete_tail) && !incomplete_tail) {
        return rapier_fmt("could not open %s: it is not UTF-8 text.", what);
    }
    return NULL;
}

static char *not_text(const char *path, int fd) {
    for (size_t i = 0; i < 21; i++) {
        if (ends_with_ascii_ci(path, NOT_TEXT_EXTS[i])) {
            return NULL;
        }
    }
    uint8_t *head = (uint8_t *)malloc(65536);
    if (!head) return NULL;
    size_t got = 0;
    while (got < 65536) {
        ssize_t n = read(fd, head + got, 65536 - got);
        if (n < 0) {
            if (errno == EINTR) continue;
            free(head);
            return NULL;
        }
        if (n == 0) break;
        got += (size_t)n;
    }
    char *why = refusal(head, got, path);
    free(head);
    return why;
}

static char *through_file(const char *path) {
    char *copy = rapier_strdup(path);
    if (!copy) return NULL;
    size_t len = strlen(copy);
    while (len > 1 && copy[len - 1] == '/') {
        copy[--len] = '\0';
    }
    for (;;) {
        char *slash = strrchr(copy, '/');
        if (!slash) break;
        if (slash == copy) {
            copy[1] = '\0';
        } else {
            *slash = '\0';
        }
        struct stat st;
        if (stat(copy, &st) == 0) {
            if (!S_ISDIR(st.st_mode)) {
                char *msg = rapier_fmt("could not open %s: %s is a file.", path, copy);
                free(copy);
                return msg;
            }
            free(copy);
            return NULL;
        }
        if (slash == copy) break;
    }
    free(copy);
    return NULL;
}

static const char *io_reason(int err_no) {
    if (err_no == EACCES || err_no == EPERM) return "no permission to read it";
    return strerror(err_no);
}

static char *unopenable(const char *path) {
    if (strcmp(path, RAPIER_NEW_DOCUMENT) == 0 ||
        strncmp(path, RAPIER_STDIN_DOCUMENT, strlen(RAPIER_STDIN_DOCUMENT)) == 0) {
        return NULL;
    }
    char *frag = rapier_launch_fragment(path);
    if (frag) {
        free(frag);
        return NULL;
    }
    if (rapier_is_dir(path)) {
        return rapier_fmt("%s is a folder; open a file in it.", path);
    }
    struct stat st;
    if (stat(path, &st) == 0) {
        if (!S_ISREG(st.st_mode)) {
            return rapier_fmt("could not open %s: it is not a file.", path);
        }
        int fd = open(path, O_RDONLY | O_CLOEXEC);
        if (fd < 0) {
            return rapier_fmt("could not open %s: %s.", path, io_reason(errno));
        }
        char *why = not_text(path, fd);
        close(fd);
        return why;
    }
    int e = errno;
    if (e == ENOENT || e == ENOTDIR) {
        return through_file(path);
    }
    return rapier_fmt("could not open %s: %s.", path, io_reason(e));
}

static char *stdin_document(size_t *refused_count) {
    uint8_t *text = NULL;
    size_t text_len = 0;
    char *err = NULL;
    if (!files_read_document_fd(STDIN_FILENO, &text, &text_len, &err)) {
        fail_and_exit(err ? err : "failed to read standard input");
    }
    size_t head_len = text_len < 65536 ? text_len : 65536;
    char *why = refusal(text, head_len, "standard input");
    if (why) {
        fprintf(stderr, "Rapier: %s\n", why);
        if (!isatty(STDERR_FILENO)) {
            portal_tell("Rapier could not open it", why);
        }
        (*refused_count)++;
        free(why);
        free(text);
        return NULL;
    }
    const char *rt = getenv("XDG_RUNTIME_DIR");
    const char *folder = (rt && rt[0] && rapier_is_dir(rt)) ? rt : temp_dir_cstr();
    char hex[17];
    rapier_random_hex(8, hex);
    char *fname = rapier_fmt("rapier-stdin-%s.md", hex);
    char *fpath = rapier_path_join(folder, fname ? fname : "rapier-stdin.md");
    free(fname);
    if (!fpath) fail_and_exit("out of memory");
    int fd = open(fpath, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (fd < 0) {
        int e = errno;
        free(fpath);
        free(text);
        fail_and_exit(strerror(e));
    }
    if (!write_all_fd(fd, text, text_len)) {
        int e = errno;
        close(fd);
        unlink(fpath);
        free(fpath);
        free(text);
        fail_and_exit(strerror(e));
    }
    close(fd);
    free(text);

    JsonValue *obj = json_new_object();
    json_object_set_str(obj, "path", fpath);
    char *cwd = getcwd(NULL, 0);
    if (cwd) {
        json_object_set_str(obj, "folder", cwd);
        free(cwd);
    } else {
        json_object_set_null(obj, "folder");
    }
    char *js = json_stringify(obj, NULL);
    json_free(obj);
    free(fpath);
    char *res = rapier_fmt("%s%s", RAPIER_STDIN_DOCUMENT, js ? js : "{}");
    free(js);
    return res;
}

static char *find_browser(void) {
    const char *named = getenv("RAPIER_BROWSER");
    if (named) {
        return rapier_strdup(named);
    }
    for (size_t i = 0; i < 8; i++) {
        char *found = rapier_which(BROWSERS[i]);
        if (found) return found;
    }
    static const char *const FALLBACKS[9] = {
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/usr/lib/chromium/chromium",
        "/usr/bin/google-chrome-stable",
        "/opt/google/chrome/chrome",
        "/opt/brave.com/brave/brave",
        "/opt/microsoft/msedge/msedge",
        "/opt/vivaldi/vivaldi",
        "/snap/bin/chromium"
    };
    for (size_t i = 0; i < 9; i++) {
        if (rapier_is_file(FALLBACKS[i])) {
            return rapier_strdup(FALLBACKS[i]);
        }
    }
    return NULL;
}

static char *extract_os_field(const char *text, const char *key) {
    size_t klen = strlen(key);
    const char *p = text;
    while (*p) {
        const char *nl = strchr(p, '\n');
        size_t llen = nl ? (size_t)(nl - p) : strlen(p);
        if (llen >= klen && strncmp(p, key, klen) == 0) {
            const char *v = p + klen;
            size_t vlen = llen - klen;
            while (vlen > 0 && (v[vlen - 1] == '\r' || v[vlen - 1] == '"')) vlen--;
            while (vlen > 0 && v[0] == '"') {
                v++;
                vlen--;
            }
            char *out = rapier_strndup(v, vlen);
            if (out) {
                for (size_t i = 0; out[i]; i++) {
                    out[i] = (char)tolower((unsigned char)out[i]);
                }
            }
            return out;
        }
        if (!nl) break;
        p = nl + 1;
    }
    return rapier_strdup("");
}

static bool has_word(const char *ids, const char *word) {
    size_t wlen = strlen(word);
    const char *p = ids;
    while (*p) {
        while (*p && isspace((unsigned char)*p)) p++;
        if (!*p) break;
        const char *start = p;
        while (*p && !isspace((unsigned char)*p)) p++;
        if ((size_t)(p - start) == wlen && strncmp(start, word, wlen) == 0) {
            return true;
        }
    }
    return false;
}

static const char *chromium_hint(void) {
    size_t len = 0;
    uint8_t *raw = rapier_read_file("/etc/os-release", &len);
    if (!raw) raw = rapier_read_file("/usr/lib/os-release", &len);
    const char *text = raw ? (const char *)raw : "";
    char *id = extract_os_field(text, "ID=");
    char *id_like = extract_os_field(text, "ID_LIKE=");
    free(raw);
    char *ids = rapier_fmt("%s %s", id ? id : "", id_like ? id_like : "");
    free(id);
    free(id_like);
    if (!ids) return NULL;

    char *home = rapier_home();
    char *omarchy = rapier_path_join(home, ".config/omarchy");
    bool is_omarchy = rapier_is_dir(omarchy);
    free(omarchy);
    free(home);

    const char *hint = NULL;
    if (has_word(ids, "ubuntu")) {
        hint = "sudo snap install chromium";
    } else if (has_word(ids, "debian")) {
        hint = "sudo apt install chromium";
    } else if (has_word(ids, "arch") || is_omarchy) {
        hint = "sudo pacman -S chromium";
    } else if (has_word(ids, "fedora") || has_word(ids, "rhel")) {
        hint = "sudo dnf install chromium";
    } else if (has_word(ids, "suse") || has_word(ids, "opensuse")) {
        hint = "sudo zypper install chromium";
    }
    free(ids);
    return hint;
}

static char *no_browser_message(void) {
    char *home = rapier_home();
    char *user_fp = rapier_fmt("%s/.local/share/flatpak/app/org.chromium.Chromium", home ? home : "");
    free(home);
    bool flatpak = rapier_is_dir("/var/lib/flatpak/app/org.chromium.Chromium") ||
                   (user_fp && rapier_is_dir(user_fp));
    free(user_fp);

    const char *hint = chromium_hint();
    char *install = hint ? rapier_fmt("Install Chromium (%s)", hint) : rapier_strdup("Install Chromium");
    char *msg = rapier_fmt(
        "no Chromium-based browser found; Rapier opens its window in one. %s, or Chrome, Brave, Edge, Vivaldi or Helium, then open Rapier again.%s",
        install ? install : "Install Chromium",
        flatpak ? " The Flatpak Chromium cannot host Rapier's window; install your distribution's Chromium package." : "");
    free(install);
    return msg;
}

static socklen_t instance_socket_addr(struct sockaddr_un *addr) {
    char *inst = rapier_instance_dir();
    char *data = rapier_data_dir();
    char *base = rapier_path_join(data, "rapier");
    uid_t uid = getuid();
    char *name = NULL;
    if (inst && base && strcmp(inst, base) == 0) {
        name = rapier_fmt("rapier-%u", (unsigned)uid);
    } else {
        char *dn = display_name_alloc();
        name = rapier_fmt("rapier-%u-%s", (unsigned)uid, dn ? dn : "");
        free(dn);
    }
    free(base);
    free(data);
    free(inst);

    memset(addr, 0, sizeof(*addr));
    addr->sun_family = AF_UNIX;
    addr->sun_path[0] = '\0';
    size_t nlen = name ? strlen(name) : 0;
    if (1 + nlen > sizeof(addr->sun_path)) {
        nlen = sizeof(addr->sun_path) - 1;
    }
    if (nlen > 0) memcpy(addr->sun_path + 1, name, nlen);
    free(name);
    return (socklen_t)(offsetof(struct sockaddr_un, sun_path) + 1 + nlen);
}

static int single_instance_bind_or_forward(char *const *paths, size_t paths_len) {
    struct sockaddr_un addr;
    socklen_t addrlen = instance_socket_addr(&addr);
    int listener = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (listener >= 0) {
        if (bind(listener, (struct sockaddr *)&addr, addrlen) == 0 && listen(listener, 128) == 0) {
            return listener;
        }
        close(listener);
    }

    int client = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (client >= 0 && connect(client, (struct sockaddr *)&addr, addrlen) == 0) {
        JsonValue *arr = json_new_array();
        if (paths_len == 0) {
            json_array_push(arr, json_new_string(RAPIER_FOCUS));
        } else {
            for (size_t i = 0; i < paths_len; i++) {
                json_array_push(arr, json_new_string(paths[i]));
            }
        }
        size_t jlen = 0;
        char *js = json_stringify(arr, &jlen);
        json_free(arr);
        if (js) {
            (void)write_all_fd(client, js, jlen);
            free(js);
        }
        close(client);
        if (paths_len == 0) {
            fprintf(stderr, "Rapier is already open; its window is brought to the front.\n");
        }
        exit(0);
    }
    if (client >= 0) close(client);
    fail_and_exit("another Rapier is starting; try again in a moment.");
    return -1;
}

typedef struct {
    int listener_fd;
    EventQueue *events;
} AcceptCtx;

static void *accept_thread_main(void *arg) {
    AcceptCtx *ctx = (AcceptCtx *)arg;
    int listener_fd = ctx->listener_fd;
    EventQueue *events = ctx->events;
    free(ctx);

    for (;;) {
        int conn = accept4(listener_fd, NULL, NULL, SOCK_CLOEXEC);
        if (conn < 0) {
            if (errno == EINTR) continue;
            break;
        }
        struct ucred peer;
        socklen_t peer_len = sizeof(peer);
        if (getsockopt(conn, SOL_SOCKET, SO_PEERCRED, &peer, &peer_len) != 0 || peer.uid != getuid()) {
            close(conn);
            continue;
        }
        Buf b;
        buf_init(&b);
        uint8_t chunk[16384];
        size_t limit = (size_t)(1U << 20);
        while (b.len < limit) {
            size_t want = limit - b.len;
            if (want > sizeof(chunk)) want = sizeof(chunk);
            ssize_t n = read(conn, chunk, want);
            if (n < 0) {
                if (errno == EINTR) continue;
                break;
            }
            if (n == 0) break;
            if (!buf_push_bytes(&b, chunk, (size_t)n)) break;
        }
        close(conn);

        if (b.data && b.len > 0) {
            JsonValue *arr = json_parse(b.data, b.len, NULL);
            if (json_is_array(arr)) {
                size_t alen = json_array_len(arr);
                bool all_strings = true;
                for (size_t i = 0; i < alen; i++) {
                    if (!json_is_string(json_array_get(arr, i))) {
                        all_strings = false;
                        break;
                    }
                }
                if (all_strings) {
                    for (size_t i = 0; i < alen; i++) {
                        const char *s = json_as_str(json_array_get(arr, i), NULL);
                        RapierEvent ev;
                        memset(&ev, 0, sizeof(ev));
                        ev.kind = EVENT_OPEN;
                        ev.open_path = rapier_strdup(s ? s : "");
                        if (!event_queue_push(events, ev)) {
                            json_free(arr);
                            buf_free(&b);
                            close(listener_fd);
                            event_queue_release(events);
                            return NULL;
                        }
                    }
                }
            }
            json_free(arr);
        }
        buf_free(&b);
    }

    close(listener_fd);
    event_queue_release(events);
    return NULL;
}

static _Atomic int signal_pipe_fd = -1;

static void on_termination_signal(int sig) {
    (void)sig;
    int saved = errno;
    int fd = atomic_load(&signal_pipe_fd);
    if (fd >= 0) {
        unsigned char byte = 1;
        ssize_t n = write(fd, &byte, 1);
        (void)n;
    }
    errno = saved;
}

typedef struct {
    int read_fd;
    EventQueue *events;
} SignalCtx;

static void *signal_thread(void *arg) {
    SignalCtx *ctx = (SignalCtx *)arg;
    unsigned char byte;
    for (;;) {
        ssize_t n = read(ctx->read_fd, &byte, 1);
        if (n > 0) {
            RapierEvent ev;
            memset(&ev, 0, sizeof(ev));
            ev.kind = EVENT_TERMINATE;
            event_queue_push(ctx->events, ev);
            break;
        }
        if (n == 0 || errno != EINTR) break;
    }
    close(ctx->read_fd);
    event_queue_release(ctx->events);
    free(ctx);
    return NULL;
}

static void watch_signals(EventQueue *events) {
    int fds[2];
    if (pipe2(fds, O_CLOEXEC | O_NONBLOCK) != 0) return;
    SignalCtx *ctx = (SignalCtx *)malloc(sizeof(SignalCtx));
    if (!ctx) {
        close(fds[0]);
        close(fds[1]);
        return;
    }
    int flags = fcntl(fds[0], F_GETFL);
    if (flags >= 0) (void)fcntl(fds[0], F_SETFL, flags & ~O_NONBLOCK);
    ctx->read_fd = fds[0];
    ctx->events = event_queue_retain(events);
    pthread_t th;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    if (pthread_create(&th, &attr, signal_thread, ctx) != 0) {
        pthread_attr_destroy(&attr);
        event_queue_release(ctx->events);
        free(ctx);
        close(fds[0]);
        close(fds[1]);
        return;
    }
    pthread_attr_destroy(&attr);
    atomic_store(&signal_pipe_fd, fds[1]);
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_termination_signal;
    sa.sa_flags = SA_RESTART;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGHUP, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
}

static void accept_forever(int listener_fd, EventQueue *events) {
    AcceptCtx *ctx = (AcceptCtx *)malloc(sizeof(AcceptCtx));
    if (!ctx) {
        close(listener_fd);
        return;
    }
    ctx->listener_fd = listener_fd;
    ctx->events = event_queue_retain(events);
    pthread_t th;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    if (pthread_create(&th, &attr, accept_thread_main, ctx) != 0) {
        event_queue_release(ctx->events);
        close(listener_fd);
        free(ctx);
    }
    pthread_attr_destroy(&attr);
}

static char *absolute_arg(const char *arg) {
    char *raw = NULL;
    if (strncmp(arg, "file://", 7) == 0) {
        raw = portal_percent_decode(arg + 7);
    } else {
        raw = rapier_strdup(arg);
    }
    if (!raw) return rapier_strdup("/");
    char *joined = NULL;
    if (raw[0] == '/') {
        joined = raw;
    } else {
        char *cwd = getcwd(NULL, 0);
        joined = rapier_path_join(cwd ? cwd : "", raw);
        free(cwd);
        free(raw);
    }
    char *norm = files_normalize(joined ? joined : "/");
    free(joined);
    return norm ? norm : rapier_strdup("/");
}

int main(int argc, char **argv) {
    signal(SIGPIPE, SIG_IGN);

    CliParsed cli = rapier_parse_cli(argc > 1 ? argc - 1 : 0,
                                     argc > 1 ? (const char *const *)(argv + 1) : NULL);
    switch (cli.action) {
        case CLI_ACTION_ERROR: {
            fprintf(stderr, "%s\n", cli.error ? cli.error : "");
            rapier_cli_parsed_free(&cli);
            return 2;
        }
        case CLI_ACTION_UNINSTALL: {
            rapier_cli_parsed_free(&cli);
            payload_uninstall();
            return 0;
        }
        case CLI_ACTION_VERSION: {
            rapier_cli_parsed_free(&cli);
            char *ver = payload_version_line();
            char *line = rapier_fmt("Rapier %s\n", ver ? ver : "");
            say_cstr(line);
            free(line);
            free(ver);
            return 0;
        }
        case CLI_ACTION_THEME_CHANGED: {
            rapier_cli_parsed_free(&cli);
            struct sockaddr_un addr;
            socklen_t addrlen = instance_socket_addr(&addr);
            int client = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
            if (client >= 0) {
                if (connect(client, (struct sockaddr *)&addr, addrlen) == 0) {
                    JsonValue *arr = json_new_array();
                    json_array_push(arr, json_new_string(RAPIER_THEME_CHANGED));
                    size_t jlen = 0;
                    char *js = json_stringify(arr, &jlen);
                    json_free(arr);
                    if (js) {
                        (void)write_all_fd(client, js, jlen);
                        free(js);
                    }
                }
                close(client);
            }
            return 0;
        }
        case CLI_ACTION_HELP: {
            rapier_cli_parsed_free(&cli);
            char *ver = payload_version_line();
            char *help = rapier_fmt(
                "Rapier %s \xE2\x80\x94 Markdown editor, notes, drawing and painting, offline.\n\n"
                "%s\n\n"
                "  FILE...      open these files (.md, .markdown, .txt, .rapier.html)\n"
                "  -            open the text on standard input as a new document\n"
                "  --new        open a new document\n"
                "  --notes      open Notes; --draw, --paint and --jxl open drawing, painting and the JPEG XL converter\n"
                "  --online     let the app use the network (it starts offline)\n"
                "  --install    add Rapier to your app launcher and make it open Markdown\n"
                "  --uninstall  remove the launcher entry and the unpacked cache (documents stay)\n"
                "  --licenses   print the included license notices\n"
                "  --version    print the version\n"
                "  -h, --help   print this help\n",
                ver ? ver : "", RAPIER_USAGE);
            say_cstr(help);
            free(help);
            free(ver);
            return 0;
        }
        case CLI_ACTION_INSTALL: {
            rapier_cli_parsed_free(&cli);
            char *err = NULL;
            char *app = payload_unpacked(&err);
            if (!app) {
                fail_and_exit(err);
            }
            if (!payload_install(app, &err)) {
                free(app);
                fail_and_exit(err);
            }
            free(app);
            char *browser = find_browser();
            if (!browser) {
                const char *hint = chromium_hint();
                if (hint) {
                    printf("Install a Chromium-based browser before you open Rapier: Chromium (%s), Chrome, Brave, Edge, Vivaldi or Helium.\n", hint);
                } else {
                    printf("Install a Chromium-based browser before you open Rapier: Chromium, Chrome, Brave, Edge, Vivaldi or Helium.\n");
                }
                fflush(stdout);
            }
            free(browser);
            return 0;
        }
        case CLI_ACTION_LICENSES: {
            rapier_cli_parsed_free(&cli);
            char *err = NULL;
            char *app = payload_unpacked(&err);
            if (!app) {
                fail_and_exit(err);
            }
            char *lic_path = rapier_path_join(app, "LICENSES.txt");
            free(app);
            size_t lic_len = 0;
            uint8_t *lic = rapier_read_file(lic_path, &lic_len);
            if (!lic) {
                int e = errno;
                free(lic_path);
                fail_and_exit(strerror(e));
            }
            free(lic_path);
            say_bytes(lic, lic_len);
            free(lic);
            return 0;
        }
        case CLI_ACTION_RUN:
            break;
    }

    bool online = cli.online;
    char **paths = (char **)calloc(cli.items_len + 1, sizeof(char *));
    if (!paths) fail_and_exit("out of memory");
    size_t paths_len = 0;
    size_t stdin_refused = 0;

    for (size_t i = 0; i < cli.items_len; i++) {
        const char *a = cli.raw_items[i];
        bool literal = cli.item_is_literal[i];
        char *resolved = NULL;
        if (literal) {
            resolved = absolute_arg(a);
        } else if (strncmp(a, "--note=", 7) == 0) {
            resolved = rapier_fmt("%s%s", RAPIER_NOTE_PREFIX, a + 7);
        } else if (strcmp(a, "--new") == 0) {
            resolved = rapier_strdup(RAPIER_NEW_DOCUMENT);
        } else if (strcmp(a, "--notes") == 0 || strcmp(a, "--draw") == 0 ||
                   strcmp(a, "--paint") == 0 || strcmp(a, "--jxl") == 0) {
            resolved = rapier_fmt("%s%s", RAPIER_VIEW_PREFIX, a + 2);
        } else if (strcmp(a, "-") == 0) {
            resolved = stdin_document(&stdin_refused);
        } else {
            resolved = absolute_arg(a);
        }
        if (resolved) {
            paths[paths_len++] = resolved;
        }
    }
    rapier_cli_parsed_free(&cli);

    size_t given = paths_len + stdin_refused;
    size_t kept_len = 0;
    for (size_t i = 0; i < paths_len; i++) {
        char *why = unopenable(paths[i]);
        if (why) {
            fprintf(stderr, "Rapier: %s\n", why);
            if (!isatty(STDERR_FILENO)) {
                portal_tell("Rapier could not open it", why);
            }
            free(why);
            free(paths[i]);
        } else {
            paths[kept_len++] = paths[i];
        }
    }

    if (given > 0 && kept_len == 0) {
        free(paths);
        return 2;
    }

    int listener = single_instance_bind_or_forward(paths, kept_len);

    char *err = NULL;
    char *app = payload_unpacked(&err);
    if (!app) {
        close(listener);
        fail_and_exit(err);
    }

    char *browser = find_browser();
    if (!browser) {
        close(listener);
        free(app);
        char *msg = no_browser_message();
        fail_and_exit(msg);
    }

    EventQueue *events = event_queue_new();
    if (!events) {
        close(listener);
        free(browser);
        free(app);
        fail_and_exit("out of memory");
    }

    accept_forever(listener, events);
    watch_signals(events);

    Host *host = host_launch(app, browser, online, (const char *const *)paths, kept_len, events, &err);
    for (size_t i = 0; i < kept_len; i++) free(paths[i]);
    free(paths);
    free(browser);
    free(app);

    if (!host) {
        event_queue_close(events);
        event_queue_release(events);
        fail_and_exit(err);
    }

    if (!host_run(host, events, &err)) {
        host_close_folder(host);
        host_free(host);
        event_queue_close(events);
        event_queue_release(events);
        fail_and_exit(err);
    }

    host_close_folder(host);
    host_free(host);
    event_queue_close(events);
    event_queue_release(events);
    return 0;
}

#endif
