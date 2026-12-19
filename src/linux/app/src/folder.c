#define _GNU_SOURCE

#include "folder.h"
#include "buf.h"
#include "sha256.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/openat2.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/vfs.h>
#include <unistd.h>

#define RESOLVE_NO_LINKS_MASK ((uint64_t)(RESOLVE_NO_MAGICLINKS | RESOLVE_NO_SYMLINKS))
#define RESOLVE_BENEATH_MASK ((uint64_t)(RESOLVE_BENEATH | RESOLVE_NO_MAGICLINKS | RESOLVE_NO_SYMLINKS | RESOLVE_NO_XDEV))

#define LEASE_SLOTS 64

static atomic_int g_lease_fds[LEASE_SLOTS] = {
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1
};
static atomic_bool g_lease_broken[LEASE_SLOTS];

static void break_reads(int sig) {
    (void)sig;
    for (size_t i = 0; i < LEASE_SLOTS; i++) {
        int fd = atomic_load_explicit(&g_lease_fds[i], memory_order_seq_cst);
        if (fd >= 0) {
            atomic_store_explicit(&g_lease_broken[i], true, memory_order_seq_cst);
            (void)fcntl(fd, F_SETLEASE, F_UNLCK);
        }
    }
}

static void install_sigio_handler(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = break_reads;
    sa.sa_flags = SA_RESTART;
    sigemptyset(&sa.sa_mask);
    (void)sigaction(SIGIO, &sa, NULL);
}

static int acquire_lease_slot(int raw_fd) {
    for (size_t i = 0; i < LEASE_SLOTS; i++) {
        int expected = -1;
        if (atomic_compare_exchange_strong_explicit(
                &g_lease_fds[i], &expected, raw_fd, memory_order_seq_cst, memory_order_seq_cst)) {
            atomic_store_explicit(&g_lease_broken[i], false, memory_order_seq_cst);
            return (int)i;
        }
    }
    return -1;
}

static void release_lease_slot(int slot) {
    if (slot >= 0 && slot < LEASE_SLOTS) {
        atomic_store_explicit(&g_lease_fds[slot], -1, memory_order_seq_cst);
        atomic_store_explicit(&g_lease_broken[slot], false, memory_order_seq_cst);
    }
}

typedef enum {
    FERR_OK = 0,
    FERR_REFUSAL,
    FERR_OS,
    FERR_UNICODE
} FolderErrKind;

typedef struct {
    FolderErrKind kind;
    const char *refusal;
    int os_err;
} FolderErr;

static inline FolderErr ferr_ok(void) {
    FolderErr e = { FERR_OK, NULL, 0 };
    return e;
}

static inline FolderErr ferr_refusal(const char *code) {
    FolderErr e = { FERR_REFUSAL, code, 0 };
    return e;
}

static inline FolderErr ferr_os(int err) {
    FolderErr e = { FERR_OS, NULL, err };
    return e;
}

static inline FolderErr ferr_unicode(void) {
    FolderErr e = { FERR_UNICODE, NULL, 0 };
    return e;
}

static const char *errno_code(int err) {
    switch (err) {
        case ENOENT:
            return "missing";
        case EACCES:
        case EPERM:
            return "unavailable";
        case ENOTDIR:
            return "stale_locator";
        case ELOOP:
            return "symlink_refused";
        case EXDEV:
            return "escape_refused";
        case EAGAIN:
            return "resolution_race";
        case ENOSYS:
            return "openat2_unavailable";
        default:
            return "unavailable";
    }
}

static const char *ferr_to_code(FolderErr e) {
    switch (e.kind) {
        case FERR_REFUSAL:
            return e.refusal ? e.refusal : "unavailable";
        case FERR_OS:
            return errno_code(e.os_err);
        case FERR_UNICODE:
            return "invalid_name";
        default:
            return "unavailable";
    }
}

typedef struct {
    int fd;
    size_t refs;
} FdRef;

static FdRef *fdref_new(int fd) {
    FdRef *r = (FdRef *)malloc(sizeof(FdRef));
    if (!r) {
        if (fd >= 0) close(fd);
        return NULL;
    }
    r->fd = fd;
    r->refs = 1;
    return r;
}

static FdRef *fdref_retain(FdRef *r) {
    if (r) r->refs++;
    return r;
}

static void fdref_release(FdRef *r) {
    if (!r) return;
    r->refs--;
    if (r->refs == 0) {
        if (r->fd >= 0) close(r->fd);
        free(r);
    }
}

static int raw_openat2(int dirfd, const char *path, uint64_t flags, uint64_t resolve, FolderErr *err) {
    struct open_how how;
    memset(&how, 0, sizeof(how));
    how.flags = flags | (uint64_t)O_CLOEXEC;
    how.mode = 0;
    how.resolve = resolve;
    long fd;
    do {
        fd = syscall(SYS_openat2, dirfd, path, &how, sizeof(how));
    } while (fd < 0 && errno == EINTR);
    if (fd < 0) {
        *err = ferr_os(errno);
        return -1;
    }
    return (int)fd;
}

static bool same_identity(const struct stat *a, const struct stat *b) {
    return (uint64_t)a->st_dev == (uint64_t)b->st_dev &&
           (uint64_t)a->st_ino == (uint64_t)b->st_ino;
}

static bool require_local_filesystem(int fd, FolderErr *err) {
    static const int64_t LOCAL_FS[5] = {
        0xEF53LL, 0x58465342LL, 0x9123683ELL, 0x01021994LL, 0x794C7630LL
    };
    struct statfs sfs;
    if (fstatfs(fd, &sfs) != 0) {
        *err = ferr_refusal("filesystem_guarantee_unavailable");
        return false;
    }
    int64_t ft = (int64_t)sfs.f_type;
    for (size_t i = 0; i < 5; i++) {
        if (ft == LOCAL_FS[i]) return true;
    }
    *err = ferr_refusal("filesystem_guarantee_unavailable");
    return false;
}

static void format_i128(__int128 val, char out[64]) {
    if (val == 0) {
        out[0] = '0';
        out[1] = '\0';
        return;
    }
    bool neg = val < 0;
    unsigned __int128 u = neg ? (unsigned __int128)(-(val + 1)) + 1u : (unsigned __int128)val;
    char tmp[64];
    size_t n = 0;
    while (u > 0) {
        tmp[n++] = (char)('0' + (unsigned)(u % 10u));
        u /= 10u;
    }
    size_t pos = 0;
    if (neg) out[pos++] = '-';
    while (n > 0) {
        out[pos++] = tmp[--n];
    }
    out[pos] = '\0';
}

static char *stat_version(const struct stat *s) {
    __int128 mtime_ns = (__int128)s->st_mtim.tv_sec * (__int128)1000000000LL + (__int128)s->st_mtim.tv_nsec;
    __int128 ctime_ns = (__int128)s->st_ctim.tv_sec * (__int128)1000000000LL + (__int128)s->st_ctim.tv_nsec;
    char mbuf[64];
    char cbuf[64];
    format_i128(mtime_ns, mbuf);
    format_i128(ctime_ns, cbuf);
    return rapier_fmt("%llu:%llu:%lld:%s:%s:%llu",
                      (unsigned long long)s->st_dev,
                      (unsigned long long)s->st_ino,
                      (long long)s->st_size,
                      mbuf,
                      cbuf,
                      (unsigned long long)s->st_nlink);
}

static const char *pathcheck(const char *path, size_t path_len, FolderErr *err) {
    if (!path || path_len > 8192 || memchr(path, '\0', path_len) != NULL) {
        *err = ferr_refusal("invalid_path");
        return NULL;
    }
    if (path_len == 0) {
        return ".";
    }
    size_t parts_count = 1;
    size_t seg_start = 0;
    for (size_t i = 0; i <= path_len; i++) {
        if (i == path_len || path[i] == '/') {
            if (i < path_len) parts_count++;
            size_t seg_len = i - seg_start;
            const char *seg = path + seg_start;
            if (seg_len == 0 ||
                seg_len > 255 ||
                (seg_len == 1 && seg[0] == '.') ||
                (seg_len == 2 && seg[0] == '.' && seg[1] == '.') ||
                memchr(seg, '\\', seg_len) != NULL) {
                *err = ferr_refusal("invalid_path");
                return NULL;
            }
            seg_start = i + 1;
        }
    }
    if (parts_count > 64) {
        *err = ferr_refusal("invalid_path");
        return NULL;
    }
    return path;
}

static char *abspath_lexical(const char *path) {
    char *joined = NULL;
    if (path && path[0] == '/') {
        joined = rapier_strdup(path);
    } else {
        char *cwd = getcwd(NULL, 0);
        if (!cwd) cwd = rapier_strdup("/");
        if (!cwd) return NULL;
        if (!path || !path[0]) {
            joined = cwd;
        } else {
            joined = rapier_path_join(cwd, path);
            free(cwd);
        }
    }
    if (!joined) return NULL;

    char **segs = NULL;
    size_t segs_len = 0;
    size_t segs_cap = 0;

    char *p = joined;
    while (*p) {
        while (*p == '/') p++;
        if (!*p) break;
        char *start = p;
        while (*p && *p != '/') p++;
        size_t slen = (size_t)(p - start);
        if (slen == 1 && start[0] == '.') {
            continue;
        }
        if (slen == 2 && start[0] == '.' && start[1] == '.') {
            if (segs_len > 0) {
                free(segs[--segs_len]);
            }
            continue;
        }
        if (segs_len == segs_cap) {
            size_t next_cap = segs_cap ? segs_cap * 2 : 8;
            char **np = (char **)realloc(segs, next_cap * sizeof(char *));
            if (!np) {
                for (size_t i = 0; i < segs_len; i++) free(segs[i]);
                free(segs);
                free(joined);
                return NULL;
            }
            segs = np;
            segs_cap = next_cap;
        }
        char *copy = rapier_strndup(start, slen);
        if (!copy) {
            for (size_t i = 0; i < segs_len; i++) free(segs[i]);
            free(segs);
            free(joined);
            return NULL;
        }
        segs[segs_len++] = copy;
    }
    free(joined);

    if (segs_len == 0) {
        free(segs);
        return rapier_strdup("/");
    }
    Buf b;
    buf_init(&b);
    for (size_t i = 0; i < segs_len; i++) {
        buf_push_char(&b, '/');
        buf_push_str(&b, segs[i]);
        free(segs[i]);
    }
    free(segs);
    return buf_detach(&b);
}

typedef struct {
    const char *ptr;
    size_t len;
} StrSlice;

static size_t split_parent_slices(const char *path, StrSlice *out, size_t max_out) {
    if (!path || !path[0]) return 0;
    size_t count = 0;
    const char *p = path;
    for (;;) {
        const char *slash = strchr(p, '/');
        if (!slash) break;
        if (count < max_out) {
            out[count].ptr = p;
            out[count].len = (size_t)(slash - p);
        }
        count++;
        p = slash + 1;
    }
    return count;
}

static size_t split_all_slices(const char *path, StrSlice *out, size_t max_out) {
    if (!path || !path[0]) return 0;
    size_t count = 0;
    const char *p = path;
    for (;;) {
        const char *slash = strchr(p, '/');
        if (!slash) {
            if (count < max_out) {
                out[count].ptr = p;
                out[count].len = strlen(p);
            }
            count++;
            break;
        }
        if (count < max_out) {
            out[count].ptr = p;
            out[count].len = (size_t)(slash - p);
        }
        count++;
        p = slash + 1;
    }
    return count;
}

static const char *leaf_name(const char *path) {
    if (!path) return "";
    const char *slash = strrchr(path, '/');
    return slash ? (slash + 1) : path;
}

static void splitext_name(const char *name, size_t *stem_len_out, const char **ext_out) {
    size_t n = strlen(name);
    size_t first_non_dot = 0;
    while (first_non_dot < n && name[first_non_dot] == '.') first_non_dot++;
    if (first_non_dot == n) {
        *stem_len_out = n;
        *ext_out = "";
        return;
    }
    const char *dot = strrchr(name, '.');
    if (dot && (size_t)(dot - name) > first_non_dot) {
        *stem_len_out = (size_t)(dot - name);
        *ext_out = dot;
    } else {
        *stem_len_out = n;
        *ext_out = "";
    }
}

static bool folder_random_hex(size_t num_bytes, char *out_hex, FolderErr *err) {
    int fd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        *err = ferr_os(errno);
        return false;
    }
    uint8_t tmp[64];
    if (num_bytes > sizeof(tmp)) {
        close(fd);
        *err = ferr_os(EINVAL);
        return false;
    }
    size_t got = 0;
    while (got < num_bytes) {
        ssize_t n = read(fd, tmp + got, num_bytes - got);
        if (n < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            close(fd);
            *err = ferr_os(e);
            return false;
        }
        if (n == 0) {
            close(fd);
            *err = ferr_os(EIO);
            return false;
        }
        got += (size_t)n;
    }
    close(fd);
    hex_encode_bytes(tmp, num_bytes, out_hex);
    return true;
}

static int folder_b64_val(uint8_t b) {
    if (b >= 'A' && b <= 'Z') return (int)(b - 'A');
    if (b >= 'a' && b <= 'z') return (int)(b - 'a' + 26);
    if (b >= '0' && b <= '9') return (int)(b - '0' + 52);
    if (b == '+') return 62;
    if (b == '/') return 63;
    return -1;
}

static bool folder_b64_decode(const char *text, size_t len, uint8_t **out_bytes, size_t *out_len) {
    *out_bytes = NULL;
    *out_len = 0;
    if ((len % 4) != 0) return false;
    if (len == 0) {
        uint8_t *empty = (uint8_t *)malloc(1);
        if (!empty) return false;
        empty[0] = 0;
        *out_bytes = empty;
        *out_len = 0;
        return true;
    }
    size_t cap = (len / 4) * 3;
    uint8_t *out = (uint8_t *)malloc(cap + 1);
    if (!out) return false;
    size_t j = 0;
    size_t total_chunks = len / 4;
    for (size_t i = 0; i < total_chunks; i++) {
        bool last = (i + 1 == total_chunks);
        const uint8_t *q = (const uint8_t *)(text + i * 4);
        int c0 = folder_b64_val(q[0]);
        int c1 = folder_b64_val(q[1]);
        if (c0 < 0 || c1 < 0) {
            free(out);
            return false;
        }
        if (q[2] == '=' && q[3] == '=' && last) {
            uint32_t triple = ((uint32_t)c0 << 18) | ((uint32_t)c1 << 12);
            out[j++] = (uint8_t)((triple >> 16) & 0xFFu);
        } else if (q[2] == '=') {
            free(out);
            return false;
        } else if (q[3] == '=' && last) {
            int c2 = folder_b64_val(q[2]);
            if (c2 < 0) {
                free(out);
                return false;
            }
            uint32_t triple = ((uint32_t)c0 << 18) | ((uint32_t)c1 << 12) | ((uint32_t)c2 << 6);
            out[j++] = (uint8_t)((triple >> 16) & 0xFFu);
            out[j++] = (uint8_t)((triple >> 8) & 0xFFu);
        } else if (q[3] == '=') {
            free(out);
            return false;
        } else {
            int c2 = folder_b64_val(q[2]);
            int c3 = folder_b64_val(q[3]);
            if (c2 < 0 || c3 < 0) {
                free(out);
                return false;
            }
            uint32_t triple = ((uint32_t)c0 << 18) | ((uint32_t)c1 << 12) | ((uint32_t)c2 << 6) | (uint32_t)c3;
            out[j++] = (uint8_t)((triple >> 16) & 0xFFu);
            out[j++] = (uint8_t)((triple >> 8) & 0xFFu);
            out[j++] = (uint8_t)(triple & 0xFFu);
        }
    }
    out[j] = 0;
    *out_bytes = out;
    *out_len = j;
    return true;
}

static char *platform_string(void) {
#if defined(__aarch64__)
    const char *arch = "aarch64";
#elif defined(__x86_64__)
    const char *arch = "x86_64";
#else
    const char *arch = "linux";
#endif
    size_t rlen = 0;
    uint8_t *raw = rapier_read_file("/proc/sys/kernel/osrelease", &rlen);
    if (!raw) return rapier_fmt("Linux-%s", arch);
    size_t s = 0;
    while (s < rlen && (raw[s] == ' ' || raw[s] == '\t' || raw[s] == '\r' || raw[s] == '\n')) s++;
    size_t e = rlen;
    while (e > s && (raw[e - 1] == ' ' || raw[e - 1] == '\t' || raw[e - 1] == '\r' || raw[e - 1] == '\n')) e--;
    char *out = NULL;
    if (e == s) {
        out = rapier_fmt("Linux-%s", arch);
    } else {
        out = rapier_fmt("Linux-%.*s-%s", (int)(e - s), (const char *)(raw + s), arch);
    }
    free(raw);
    return out;
}

static bool strict_i64(const JsonValue *v, int64_t *out) {
    if (!v) return false;
    if (v->type == JSON_INT) {
        *out = v->u.i;
        return true;
    }
    if (v->type == JSON_UINT && v->u.u <= (uint64_t)INT64_MAX) {
        *out = (int64_t)v->u.u;
        return true;
    }
    return false;
}

static size_t utf8_scalar_count(const char *s, size_t byte_len) {
    size_t count = 0;
    for (size_t i = 0; i < byte_len; i++) {
        if (((uint8_t)s[i] & 0xC0u) != 0x80u) count++;
    }
    return count;
}

typedef struct {
    char *key;
    char *path;
    FdRef *fd;
    FdRef **parents;
    size_t parents_len;
} Pin;

static void pin_cleanup(Pin *p) {
    if (!p) return;
    free(p->key);
    free(p->path);
    fdref_release(p->fd);
    for (size_t i = 0; i < p->parents_len; i++) {
        fdref_release(p->parents[i]);
    }
    free(p->parents);
    memset(p, 0, sizeof(*p));
}

static bool pin_clone(const Pin *src, Pin *dst) {
    memset(dst, 0, sizeof(*dst));
    dst->key = rapier_strdup(src->key);
    dst->path = rapier_strdup(src->path);
    if (!dst->key || !dst->path) {
        pin_cleanup(dst);
        return false;
    }
    if (src->parents_len > 0) {
        dst->parents = (FdRef **)calloc(src->parents_len, sizeof(FdRef *));
        if (!dst->parents) {
            pin_cleanup(dst);
            return false;
        }
        dst->parents_len = src->parents_len;
        for (size_t i = 0; i < src->parents_len; i++) {
            dst->parents[i] = fdref_retain(src->parents[i]);
        }
    }
    dst->fd = fdref_retain(src->fd);
    return true;
}

typedef struct {
    char *token;
    FdRef *fd;
    Pin pin;
    int slot;
    bool broken;
    char *version;
} ReadState;

static void read_state_cleanup(ReadState *r) {
    if (!r) return;
    release_lease_slot(r->slot);
    free(r->token);
    fdref_release(r->fd);
    pin_cleanup(&r->pin);
    free(r->version);
    memset(r, 0, sizeof(*r));
}

typedef struct {
    char *id;
    char *path;
    FdRef *fd;
    DIR *dirp;
    char *version;
} CursorState;

static void cursor_state_cleanup(CursorState *c) {
    if (!c) return;
    free(c->id);
    free(c->path);
    if (c->dirp) closedir(c->dirp);
    fdref_release(c->fd);
    free(c->version);
    memset(c, 0, sizeof(*c));
}

typedef struct {
    char *token;
    Pin pin;
    FdRef *parent;
    char *stage;
    FdRef *fd;
    uint64_t size;
    uint64_t offset;
    int64_t exp_size;
    char *exp_version;
    char exp_digest[65];
    char digest[65];
} WriteState;

static void write_state_cleanup(WriteState *w) {
    if (!w) return;
    free(w->token);
    pin_cleanup(&w->pin);
    fdref_release(w->parent);
    free(w->stage);
    fdref_release(w->fd);
    free(w->exp_version);
    memset(w, 0, sizeof(*w));
}

typedef struct {
    uint64_t metadata;
    uint64_t entries;
    uint64_t body_reads;
    uint64_t body_bytes;
    uint64_t writes;
    size_t pins_peak;
    size_t cursors_peak;
    size_t chunk_peak;
} Metrics;

struct Broker {
    char *root_path;
    FdRef *root_fd;
    uint64_t root_dev;
    uint64_t root_ino;
    Pin pins[FOLDER_MAX_PINS];
    size_t pins_len;
    CursorState cursors[FOLDER_MAX_CURSORS];
    size_t cursors_len;
    ReadState reads[FOLDER_MAX_READS];
    size_t reads_len;
    WriteState writes[FOLDER_MAX_WRITES];
    size_t writes_len;
    size_t anchors;
    uint64_t serial;
    Metrics metrics;
    JsonValue *root;
};

static char *broker_new_id(Broker *b) {
    b->serial++;
    return rapier_fmt("%llu", (unsigned long long)b->serial);
}

static bool broker_stat(Broker *b, int fd, struct stat *out, FolderErr *err) {
    b->metrics.metadata++;
    if (fstat(fd, out) != 0) {
        *err = ferr_os(errno);
        return false;
    }
    return true;
}

static bool broker_check_root(const Broker *b, FolderErr *err) {
    int fd = raw_openat2(AT_FDCWD, b->root_path, (uint64_t)(O_PATH | O_DIRECTORY), RESOLVE_NO_LINKS_MASK, err);
    if (fd < 0) return false;
    struct stat s;
    if (fstat(fd, &s) != 0) {
        int e = errno;
        close(fd);
        *err = ferr_os(e);
        return false;
    }
    close(fd);
    if ((uint64_t)s.st_dev != b->root_dev || (uint64_t)s.st_ino != b->root_ino) {
        *err = ferr_refusal("stale_root");
        return false;
    }
    return true;
}

static const Pin *broker_find_pin(const Broker *b, const char *key) {
    if (!key) return NULL;
    for (size_t i = 0; i < b->pins_len; i++) {
        if (strcmp(b->pins[i].key, key) == 0) return &b->pins[i];
    }
    return NULL;
}

static bool broker_get_pin_clone(const Broker *b, const char *key, Pin *out, FolderErr *err) {
    const Pin *p = broker_find_pin(b, key);
    if (!p) {
        *err = ferr_refusal("stale_locator");
        return false;
    }
    if (!pin_clone(p, out)) {
        *err = ferr_os(ENOMEM);
        return false;
    }
    return true;
}

static bool broker_release_pin(Broker *b, const char *key) {
    if (!key) return true;
    for (size_t i = 0; i < b->pins_len; i++) {
        if (strcmp(b->pins[i].key, key) == 0) {
            b->anchors -= b->pins[i].parents_len;
            pin_cleanup(&b->pins[i]);
            for (size_t j = i + 1; j < b->pins_len; j++) {
                b->pins[j - 1] = b->pins[j];
            }
            b->pins_len--;
            memset(&b->pins[b->pins_len], 0, sizeof(Pin));
            break;
        }
    }
    return true;
}

static JsonValue *make_pin_row(const char *id, const char *path, const char *kind, const struct stat *s) {
    JsonValue *obj = json_new_object();
    char *ver = stat_version(s);
    if (!obj || !ver) {
        json_free(obj);
        free(ver);
        return NULL;
    }
    if (!json_object_set_str(obj, "id", id) ||
        !json_object_set_str(obj, "name", leaf_name(path)) ||
        !json_object_set_str(obj, "displayPath", path) ||
        !json_object_set_str(obj, "kind", kind) ||
        !json_object_set_int(obj, "size", (int64_t)s->st_size) ||
        !json_object_set_str(obj, "version", ver)) {
        free(ver);
        json_free(obj);
        return NULL;
    }
    free(ver);
    return obj;
}

static JsonValue *broker_pin(Broker *b, const char *path, int raw_fd, FolderErr *err) {
    if (b->pins_len >= FOLDER_MAX_PINS) {
        close(raw_fd);
        *err = ferr_refusal("pin_limit");
        return NULL;
    }
    struct stat s;
    if (!broker_stat(b, raw_fd, &s, err)) {
        close(raw_fd);
        return NULL;
    }
    const char *kind = NULL;
    if (S_ISDIR(s.st_mode)) {
        kind = "directory";
    } else if (S_ISREG(s.st_mode)) {
        if ((uint64_t)s.st_nlink != 1) {
            close(raw_fd);
            *err = ferr_refusal("hardlink_refused");
            return NULL;
        }
        kind = "file";
    } else {
        close(raw_fd);
        *err = ferr_refusal("unsupported_entry");
        return NULL;
    }

    StrSlice comps[64];
    size_t comp_len = split_parent_slices(path, comps, 64);
    if (comp_len > 64 || b->anchors + comp_len > FOLDER_MAX_ANCHORS) {
        close(raw_fd);
        *err = ferr_refusal("pin_limit");
        return NULL;
    }

    FdRef **parents = NULL;
    if (comp_len > 0) {
        parents = (FdRef **)calloc(comp_len, sizeof(FdRef *));
        if (!parents) {
            close(raw_fd);
            *err = ferr_os(ENOMEM);
            return NULL;
        }
    }

    for (size_t i = 0; i < comp_len; i++) {
        int pfd = (i > 0) ? parents[i - 1]->fd : b->root_fd->fd;
        char name_buf[256];
        if (comps[i].len >= sizeof(name_buf)) {
            for (size_t k = 0; k < i; k++) fdref_release(parents[k]);
            free(parents);
            close(raw_fd);
            *err = ferr_refusal("invalid_path");
            return NULL;
        }
        memcpy(name_buf, comps[i].ptr, comps[i].len);
        name_buf[comps[i].len] = '\0';
        int next_fd = raw_openat2(pfd, name_buf, (uint64_t)(O_PATH | O_DIRECTORY), RESOLVE_BENEATH_MASK, err);
        if (next_fd < 0) {
            for (size_t k = 0; k < i; k++) fdref_release(parents[k]);
            free(parents);
            close(raw_fd);
            return NULL;
        }
        parents[i] = fdref_new(next_fd);
        if (!parents[i]) {
            for (size_t k = 0; k < i; k++) fdref_release(parents[k]);
            free(parents);
            close(raw_fd);
            *err = ferr_os(ENOMEM);
            return NULL;
        }
    }

    if (path[0] != '\0') {
        int pfd = (comp_len > 0) ? parents[comp_len - 1]->fd : b->root_fd->fd;
        int cur_fd = raw_openat2(pfd, leaf_name(path), (uint64_t)O_PATH, RESOLVE_BENEATH_MASK, err);
        if (cur_fd < 0) {
            for (size_t k = 0; k < comp_len; k++) fdref_release(parents[k]);
            free(parents);
            close(raw_fd);
            return NULL;
        }
        struct stat cur_st;
        bool ok_st = broker_stat(b, cur_fd, &cur_st, err);
        close(cur_fd);
        if (!ok_st) {
            for (size_t k = 0; k < comp_len; k++) fdref_release(parents[k]);
            free(parents);
            close(raw_fd);
            return NULL;
        }
        if (!same_identity(&cur_st, &s)) {
            for (size_t k = 0; k < comp_len; k++) fdref_release(parents[k]);
            free(parents);
            close(raw_fd);
            *err = ferr_refusal("stale_locator");
            return NULL;
        }
    }

    FdRef *fref = fdref_new(raw_fd);
    char *key = broker_new_id(b);
    char *path_copy = rapier_strdup(path);
    if (!fref || !key || !path_copy) {
        fdref_release(fref);
        free(key);
        free(path_copy);
        for (size_t k = 0; k < comp_len; k++) fdref_release(parents[k]);
        free(parents);
        *err = ferr_os(ENOMEM);
        return NULL;
    }

    Pin *slot = &b->pins[b->pins_len++];
    slot->key = key;
    slot->path = path_copy;
    slot->fd = fref;
    slot->parents = parents;
    slot->parents_len = comp_len;
    b->anchors += comp_len;
    if (b->pins_len > b->metrics.pins_peak) b->metrics.pins_peak = b->pins_len;

    JsonValue *row = make_pin_row(key, path, kind, &s);
    if (!row) {
        broker_release_pin(b, key);
        *err = ferr_os(ENOMEM);
        return NULL;
    }
    return row;
}

static FdRef *broker_checked_parent(Broker *b, const Pin *pin, FolderErr *err) {
    if (!broker_check_root(b, err)) return NULL;
    FdRef *parent = fdref_retain(b->root_fd);
    StrSlice comps[64];
    size_t comp_len = split_parent_slices(pin->path, comps, 64);
    size_t limit = comp_len < pin->parents_len ? comp_len : pin->parents_len;
    for (size_t i = 0; i < limit; i++) {
        char name_buf[256];
        memcpy(name_buf, comps[i].ptr, comps[i].len);
        name_buf[comps[i].len] = '\0';
        int cur_fd = raw_openat2(parent->fd, name_buf, (uint64_t)(O_PATH | O_DIRECTORY), RESOLVE_BENEATH_MASK, err);
        if (cur_fd < 0) {
            fdref_release(parent);
            return NULL;
        }
        struct stat cur_st;
        bool ok_cur = broker_stat(b, cur_fd, &cur_st, err);
        close(cur_fd);
        if (!ok_cur) {
            fdref_release(parent);
            return NULL;
        }
        struct stat held_st;
        if (!broker_stat(b, pin->parents[i]->fd, &held_st, err)) {
            fdref_release(parent);
            return NULL;
        }
        if (!same_identity(&cur_st, &held_st)) {
            fdref_release(parent);
            *err = ferr_refusal("stale_locator");
            return NULL;
        }
        fdref_release(parent);
        parent = fdref_retain(pin->parents[i]);
    }
    return parent;
}

static int broker_checked_fd(Broker *b, const Pin *pin, uint64_t flags, FolderErr *err) {
    FdRef *parent = broker_checked_parent(b, pin, err);
    if (!parent) return -1;
    const char *target = (pin->path[0] == '\0') ? "." : leaf_name(pin->path);
    int fd = raw_openat2(parent->fd, target, flags, RESOLVE_BENEATH_MASK, err);
    fdref_release(parent);
    if (fd < 0) return -1;
    struct stat actual;
    struct stat expected;
    if (!broker_stat(b, fd, &actual, err) || !broker_stat(b, pin->fd->fd, &expected, err)) {
        close(fd);
        return -1;
    }
    if (!same_identity(&actual, &expected)) {
        close(fd);
        *err = ferr_refusal("stale_locator");
        return -1;
    }
    if (S_ISREG(actual.st_mode) && (uint64_t)actual.st_nlink != 1) {
        close(fd);
        *err = ferr_refusal("hardlink_refused");
        return -1;
    }
    return fd;
}

static int broker_checked_cursor_fd(Broker *b, const char *path, int anchor_fd, uint64_t flags, FolderErr *err) {
    if (!broker_check_root(b, err)) return -1;
    const char *checked = pathcheck(path, strlen(path), err);
    if (!checked) return -1;
    int fd = raw_openat2(b->root_fd->fd, checked, flags, RESOLVE_BENEATH_MASK, err);
    if (fd < 0) return -1;
    struct stat actual;
    struct stat expected;
    if (!broker_stat(b, fd, &actual, err) || !broker_stat(b, anchor_fd, &expected, err)) {
        close(fd);
        return -1;
    }
    if (!same_identity(&actual, &expected)) {
        close(fd);
        *err = ferr_refusal("stale_locator");
        return -1;
    }
    if (S_ISREG(actual.st_mode) && (uint64_t)actual.st_nlink != 1) {
        close(fd);
        *err = ferr_refusal("hardlink_refused");
        return -1;
    }
    return fd;
}

static JsonValue *broker_validate(Broker *b, const char *key, FolderErr *err) {
    Pin pin;
    if (!broker_get_pin_clone(b, key, &pin, err)) return NULL;
    int fd = broker_checked_fd(b, &pin, (uint64_t)O_PATH, err);
    pin_cleanup(&pin);
    if (fd < 0) return NULL;
    struct stat s;
    bool ok = broker_stat(b, fd, &s, err);
    close(fd);
    if (!ok) return NULL;
    JsonValue *obj = json_new_object();
    char *ver = stat_version(&s);
    if (!obj || !ver ||
        !json_object_set_int(obj, "size", (int64_t)s.st_size) ||
        !json_object_set_str(obj, "version", ver)) {
        free(ver);
        json_free(obj);
        *err = ferr_os(ENOMEM);
        return NULL;
    }
    free(ver);
    return obj;
}

static JsonValue *broker_lookup(Broker *b, const char *path, size_t path_len, FolderErr *err) {
    if (!broker_check_root(b, err)) return NULL;
    const char *checked = pathcheck(path, path_len, err);
    if (!checked) return NULL;
    int fd = raw_openat2(b->root_fd->fd, checked, (uint64_t)O_PATH, RESOLVE_BENEATH_MASK, err);
    if (fd < 0) return NULL;
    return broker_pin(b, path, fd, err);
}

static JsonValue *broker_relative(Broker *b, const char *key, const char *path, size_t path_len, FolderErr *err) {
    Pin source;
    if (!broker_get_pin_clone(b, key, &source, err)) return NULL;
    int sfd = broker_checked_fd(b, &source, (uint64_t)O_PATH, err);
    if (sfd < 0) {
        pin_cleanup(&source);
        return NULL;
    }
    close(sfd);

    const char *checked = pathcheck(path, path_len, err);
    if (!checked) {
        pin_cleanup(&source);
        return NULL;
    }

    StrSlice parts[64];
    size_t parts_len = split_all_slices(checked, parts, 64);
    StrSlice origin[64];
    size_t origin_len = split_parent_slices(source.path, origin, 64);

    size_t max_common = parts_len > 0 ? (parts_len - 1) : 0;
    if (origin_len < max_common) max_common = origin_len;
    size_t common = 0;
    while (common < max_common &&
           origin[common].len == parts[common].len &&
           memcmp(origin[common].ptr, parts[common].ptr, origin[common].len) == 0) {
        common++;
    }

    int parent_fd = (common > 0) ? source.parents[common - 1]->fd : b->root_fd->fd;
    Buf sub;
    buf_init(&sub);
    for (size_t i = common; i < parts_len; i++) {
        if (i > common) buf_push_char(&sub, '/');
        buf_push_bytes(&sub, parts[i].ptr, parts[i].len);
    }
    char *subpath = buf_detach(&sub);
    int fd = raw_openat2(parent_fd, subpath, (uint64_t)O_PATH, RESOLVE_BENEATH_MASK, err);
    free(subpath);
    if (fd < 0) {
        pin_cleanup(&source);
        return NULL;
    }

    JsonValue *row = broker_pin(b, path, fd, err);
    if (!row) {
        pin_cleanup(&source);
        return NULL;
    }

    const char *row_id_ptr = json_get_str(row, "id");
    char *row_id = rapier_strdup(row_id_ptr ? row_id_ptr : "");
    Pin target;
    if (!broker_get_pin_clone(b, row_id, &target, err)) {
        broker_release_pin(b, row_id);
        free(row_id);
        json_free(row);
        pin_cleanup(&source);
        return NULL;
    }

    for (size_t i = 0; i < common; i++) {
        struct stat sa;
        struct stat sb;
        if (!broker_stat(b, source.parents[i]->fd, &sa, err) ||
            !broker_stat(b, target.parents[i]->fd, &sb, err)) {
            pin_cleanup(&target);
            broker_release_pin(b, row_id);
            free(row_id);
            json_free(row);
            pin_cleanup(&source);
            return NULL;
        }
        if (!same_identity(&sa, &sb)) {
            pin_cleanup(&target);
            broker_release_pin(b, row_id);
            free(row_id);
            json_free(row);
            pin_cleanup(&source);
            *err = ferr_refusal("stale_locator");
            return NULL;
        }
    }
    pin_cleanup(&target);

    int sfd2 = broker_checked_fd(b, &source, (uint64_t)O_PATH, err);
    pin_cleanup(&source);
    if (sfd2 < 0) {
        broker_release_pin(b, row_id);
        free(row_id);
        json_free(row);
        return NULL;
    }
    close(sfd2);
    free(row_id);
    return row;
}

static JsonValue *broker_retain(Broker *b, const char *key, FolderErr *err) {
    Pin pin;
    if (!broker_get_pin_clone(b, key, &pin, err)) return NULL;
    int fd = broker_checked_fd(b, &pin, (uint64_t)O_PATH, err);
    if (fd < 0) {
        pin_cleanup(&pin);
        return NULL;
    }
    JsonValue *row = broker_pin(b, pin.path, fd, err);
    pin_cleanup(&pin);
    return row;
}

static JsonValue *broker_retain_for_save(Broker *b, const char *key, FolderErr *err) {
    Pin pin;
    if (!broker_get_pin_clone(b, key, &pin, err)) return NULL;
    FdRef *cp = broker_checked_parent(b, &pin, err);
    if (!cp) {
        pin_cleanup(&pin);
        return NULL;
    }
    fdref_release(cp);

    if (b->pins_len >= FOLDER_MAX_PINS || b->anchors + pin.parents_len > FOLDER_MAX_ANCHORS) {
        pin_cleanup(&pin);
        *err = ferr_refusal("pin_limit");
        return NULL;
    }

    int dup_fd = fcntl(pin.fd->fd, F_DUPFD_CLOEXEC, 0);
    if (dup_fd < 0) {
        *err = ferr_os(errno);
        pin_cleanup(&pin);
        return NULL;
    }

    FdRef **dup_parents = NULL;
    if (pin.parents_len > 0) {
        dup_parents = (FdRef **)calloc(pin.parents_len, sizeof(FdRef *));
        if (!dup_parents) {
            close(dup_fd);
            pin_cleanup(&pin);
            *err = ferr_os(ENOMEM);
            return NULL;
        }
        for (size_t i = 0; i < pin.parents_len; i++) {
            int dp = fcntl(pin.parents[i]->fd, F_DUPFD_CLOEXEC, 0);
            if (dp < 0) {
                int e = errno;
                for (size_t k = 0; k < i; k++) fdref_release(dup_parents[k]);
                free(dup_parents);
                close(dup_fd);
                pin_cleanup(&pin);
                *err = ferr_os(e);
                return NULL;
            }
            dup_parents[i] = fdref_new(dp);
            if (!dup_parents[i]) {
                for (size_t k = 0; k < i; k++) fdref_release(dup_parents[k]);
                free(dup_parents);
                close(dup_fd);
                pin_cleanup(&pin);
                *err = ferr_os(ENOMEM);
                return NULL;
            }
        }
    }

    FdRef *owned_fd = fdref_new(dup_fd);
    char *new_key = broker_new_id(b);
    char *path_copy = rapier_strdup(pin.path);
    if (!owned_fd || !new_key || !path_copy) {
        fdref_release(owned_fd);
        free(new_key);
        free(path_copy);
        for (size_t k = 0; k < pin.parents_len; k++) fdref_release(dup_parents[k]);
        free(dup_parents);
        pin_cleanup(&pin);
        *err = ferr_os(ENOMEM);
        return NULL;
    }

    size_t plen = pin.parents_len;
    Pin *slot = &b->pins[b->pins_len++];
    slot->key = new_key;
    slot->path = path_copy;
    slot->fd = owned_fd;
    slot->parents = dup_parents;
    slot->parents_len = plen;
    b->anchors += plen;

    struct stat s;
    if (!broker_stat(b, owned_fd->fd, &s, err)) {
        pin_cleanup(&pin);
        return NULL;
    }
    JsonValue *row = make_pin_row(new_key, pin.path, "file", &s);
    pin_cleanup(&pin);
    if (!row) *err = ferr_os(ENOMEM);
    return row;
}

static ReadState *broker_find_read(Broker *b, const char *token) {
    if (!token) return NULL;
    for (size_t i = 0; i < b->reads_len; i++) {
        if (strcmp(b->reads[i].token, token) == 0) return &b->reads[i];
    }
    return NULL;
}

static JsonValue *broker_read_start(Broker *b, const char *key, FolderErr *err) {
    if (b->reads_len >= FOLDER_MAX_READS) {
        *err = ferr_refusal("read_limit");
        return NULL;
    }
    Pin pin;
    if (!broker_get_pin_clone(b, key, &pin, err)) return NULL;
    int fd = broker_checked_fd(b, &pin, (uint64_t)(O_RDONLY | O_NONBLOCK), err);
    if (fd < 0) {
        pin_cleanup(&pin);
        return NULL;
    }
    struct stat before;
    if (!broker_stat(b, fd, &before, err)) {
        close(fd);
        pin_cleanup(&pin);
        return NULL;
    }
    if (!S_ISREG(before.st_mode)) {
        close(fd);
        pin_cleanup(&pin);
        *err = ferr_refusal("not_file");
        return NULL;
    }
    char *token = broker_new_id(b);
    char *ver = stat_version(&before);
    if (!token || !ver) {
        free(token);
        free(ver);
        close(fd);
        pin_cleanup(&pin);
        *err = ferr_os(ENOMEM);
        return NULL;
    }
    int slot = acquire_lease_slot(fd);
    if (slot < 0) {
        free(token);
        free(ver);
        close(fd);
        pin_cleanup(&pin);
        *err = ferr_refusal("read_limit");
        return NULL;
    }
    if (fcntl(fd, F_SETLEASE, F_RDLCK) < 0) {
        int e = errno;
        release_lease_slot(slot);
        free(token);
        free(ver);
        close(fd);
        pin_cleanup(&pin);
        *err = ferr_refusal(e == EAGAIN ? "changed_during_read" : "coherent_snapshot_unavailable");
        return NULL;
    }

    FdRef *fref = fdref_new(fd);
    if (!fref) {
        release_lease_slot(slot);
        free(token);
        free(ver);
        pin_cleanup(&pin);
        *err = ferr_os(ENOMEM);
        return NULL;
    }

    ReadState *rs = &b->reads[b->reads_len++];
    rs->token = token;
    rs->fd = fref;
    rs->pin = pin;
    rs->slot = slot;
    rs->broken = false;
    rs->version = ver;

    JsonValue *obj = json_new_object();
    if (!obj ||
        !json_object_set_str(obj, "read", token) ||
        !json_object_set_int(obj, "size", (int64_t)before.st_size) ||
        !json_object_set_str(obj, "version", ver)) {
        json_free(obj);
        *err = ferr_os(ENOMEM);
        return NULL;
    }
    return obj;
}

static bool broker_read_close(Broker *b, const char *token) {
    if (!token) return true;
    for (size_t i = 0; i < b->reads_len; i++) {
        if (strcmp(b->reads[i].token, token) == 0) {
            read_state_cleanup(&b->reads[i]);
            for (size_t j = i + 1; j < b->reads_len; j++) {
                b->reads[j - 1] = b->reads[j];
            }
            b->reads_len--;
            memset(&b->reads[b->reads_len], 0, sizeof(ReadState));
            break;
        }
    }
    return true;
}

static bool broker_check_read_current(Broker *b, const char *token, FdRef **out_fd, char **out_ver, FolderErr *err) {
    ReadState *rs = broker_find_read(b, token);
    if (!rs) {
        *err = ferr_refusal("stale_read");
        return false;
    }
    if (!rs->broken && atomic_load_explicit(&g_lease_broken[rs->slot], memory_order_seq_cst)) {
        rs->broken = true;
    }
    int lease = fcntl(rs->fd->fd, F_GETLEASE);
    if (rs->broken || lease != F_RDLCK) {
        *err = ferr_refusal("changed_during_read");
        return false;
    }
    FdRef *held_fd = fdref_retain(rs->fd);
    Pin held_pin;
    if (!pin_clone(&rs->pin, &held_pin)) {
        fdref_release(held_fd);
        *err = ferr_os(ENOMEM);
        return false;
    }
    char *expected_ver = rapier_strdup(rs->version);
    if (!expected_ver) {
        pin_cleanup(&held_pin);
        fdref_release(held_fd);
        *err = ferr_os(ENOMEM);
        return false;
    }

    struct stat s;
    if (!broker_stat(b, held_fd->fd, &s, err)) {
        free(expected_ver);
        pin_cleanup(&held_pin);
        fdref_release(held_fd);
        return false;
    }
    char *cur_ver = stat_version(&s);
    bool same_ver = cur_ver && strcmp(cur_ver, expected_ver) == 0;
    free(cur_ver);
    if (!same_ver) {
        free(expected_ver);
        pin_cleanup(&held_pin);
        fdref_release(held_fd);
        *err = ferr_refusal("changed_during_read");
        return false;
    }
    int cfd = broker_checked_fd(b, &held_pin, (uint64_t)O_PATH, err);
    pin_cleanup(&held_pin);
    if (cfd < 0) {
        free(expected_ver);
        fdref_release(held_fd);
        return false;
    }
    close(cfd);

    if (out_fd) *out_fd = held_fd;
    else fdref_release(held_fd);
    if (out_ver) *out_ver = expected_ver;
    else free(expected_ver);
    return true;
}

static ssize_t pread_retry(int fd, void *buf, size_t len, uint64_t offset) {
    ssize_t n;
    do {
        n = pread(fd, buf, len, (off_t)offset);
    } while (n < 0 && errno == EINTR);
    return n;
}

static JsonValue *broker_read_chunk(Broker *b, const char *token, const JsonValue *offset_v, const JsonValue *length_v, FolderErr *err) {
    if (!broker_find_read(b, token)) {
        *err = ferr_refusal("stale_read");
        return NULL;
    }
    int64_t offset = 0;
    if (!strict_i64(offset_v, &offset) || offset < 0) {
        *err = ferr_refusal("invalid_range");
        return NULL;
    }
    int64_t length = 0;
    if (!strict_i64(length_v, &length) || length < 0 || length > (int64_t)FOLDER_MAX_CHUNK) {
        *err = ferr_refusal("invalid_range");
        return NULL;
    }

    FdRef *fref = NULL;
    char *ver = NULL;
    if (!broker_check_read_current(b, token, &fref, &ver, err)) return NULL;

    uint8_t *data = (uint8_t *)malloc((size_t)length + 1);
    if (!data) {
        fdref_release(fref);
        free(ver);
        *err = ferr_os(ENOMEM);
        return NULL;
    }
    ssize_t n = 0;
    if (length > 0) {
        n = pread_retry(fref->fd, data, (size_t)length, (uint64_t)offset);
    }
    fdref_release(fref);
    if (n < 0) {
        int e = errno;
        free(data);
        free(ver);
        *err = ferr_os(e);
        return NULL;
    }

    if (!broker_check_read_current(b, token, NULL, NULL, err)) {
        free(data);
        free(ver);
        return NULL;
    }

    size_t got = (size_t)n;
    b->metrics.body_reads++;
    b->metrics.body_bytes += (uint64_t)got;
    if (got > b->metrics.chunk_peak) b->metrics.chunk_peak = got;

    char *b64 = base64_encode(data, got, NULL);
    free(data);
    if (!b64) {
        free(ver);
        *err = ferr_os(ENOMEM);
        return NULL;
    }
    JsonValue *obj = json_new_object();
    if (!obj ||
        !json_object_set_str(obj, "data", b64) ||
        !json_object_set_str(obj, "version", ver)) {
        free(b64);
        free(ver);
        json_free(obj);
        *err = ferr_os(ENOMEM);
        return NULL;
    }
    free(b64);
    free(ver);
    return obj;
}

static CursorState *broker_find_cursor(Broker *b, const char *id) {
    if (!id) return NULL;
    for (size_t i = 0; i < b->cursors_len; i++) {
        if (strcmp(b->cursors[i].id, id) == 0) return &b->cursors[i];
    }
    return NULL;
}

static JsonValue *broker_list_start(Broker *b, const char *key, FolderErr *err) {
    if (b->cursors_len >= FOLDER_MAX_CURSORS) {
        *err = ferr_refusal("cursor_limit");
        return NULL;
    }
    Pin pin;
    if (!broker_get_pin_clone(b, key, &pin, err)) return NULL;
    int fd = broker_checked_fd(b, &pin, (uint64_t)(O_RDONLY | O_DIRECTORY), err);
    if (fd < 0) {
        pin_cleanup(&pin);
        return NULL;
    }
    int iter_fd = raw_openat2(fd, ".", (uint64_t)(O_RDONLY | O_DIRECTORY), RESOLVE_BENEATH_MASK, err);
    if (iter_fd < 0) {
        close(fd);
        pin_cleanup(&pin);
        return NULL;
    }
    DIR *dirp = fdopendir(iter_fd);
    if (!dirp) {
        int e = errno;
        close(iter_fd);
        close(fd);
        pin_cleanup(&pin);
        *err = ferr_os(e);
        return NULL;
    }
    struct stat st;
    if (!broker_stat(b, fd, &st, err)) {
        closedir(dirp);
        close(fd);
        pin_cleanup(&pin);
        return NULL;
    }
    char *ver = stat_version(&st);
    char *cid = broker_new_id(b);
    char *cpath = rapier_strdup(pin.path);
    FdRef *fref = fdref_new(fd);
    pin_cleanup(&pin);
    if (!ver || !cid || !cpath || !fref) {
        free(ver);
        free(cid);
        free(cpath);
        closedir(dirp);
        fdref_release(fref);
        *err = ferr_os(ENOMEM);
        return NULL;
    }

    CursorState *cs = &b->cursors[b->cursors_len++];
    cs->id = cid;
    cs->path = cpath;
    cs->fd = fref;
    cs->dirp = dirp;
    cs->version = ver;
    if (b->cursors_len > b->metrics.cursors_peak) b->metrics.cursors_peak = b->cursors_len;
    return json_new_string(cid);
}

static bool broker_list_close(Broker *b, const char *cursor_id) {
    if (!cursor_id) return true;
    for (size_t i = 0; i < b->cursors_len; i++) {
        if (strcmp(b->cursors[i].id, cursor_id) == 0) {
            cursor_state_cleanup(&b->cursors[i]);
            for (size_t j = i + 1; j < b->cursors_len; j++) {
                b->cursors[j - 1] = b->cursors[j];
            }
            b->cursors_len--;
            memset(&b->cursors[b->cursors_len], 0, sizeof(CursorState));
            break;
        }
    }
    return true;
}

static bool broker_check_cursor_current(Broker *b, const char *path, int anchor_fd, const char *expected_ver, FolderErr *err) {
    int fd = broker_checked_cursor_fd(b, path, anchor_fd, (uint64_t)(O_RDONLY | O_DIRECTORY), err);
    if (fd < 0) return false;
    struct stat s;
    bool ok = broker_stat(b, fd, &s, err);
    close(fd);
    if (!ok) return false;
    char *ver = stat_version(&s);
    bool match = ver && strcmp(ver, expected_ver) == 0;
    free(ver);
    if (!match) {
        *err = ferr_refusal("listing_changed");
        return false;
    }
    return true;
}

static JsonValue *broker_list_next(Broker *b, const char *cursor_id, const JsonValue *limit_v, FolderErr *err) {
    int64_t limit = 0;
    if (!strict_i64(limit_v, &limit) || limit < 1 || limit > 128) {
        *err = ferr_refusal("invalid_limit");
        return NULL;
    }
    CursorState *cs = broker_find_cursor(b, cursor_id);
    if (!cs) {
        *err = ferr_refusal("stale_cursor");
        return NULL;
    }

    char *pin_path = rapier_strdup(cs->path);
    FdRef *pin_fd = fdref_retain(cs->fd);
    char *expected_ver = rapier_strdup(cs->version);
    char *cid_copy = rapier_strdup(cursor_id);
    JsonValue *entries = json_new_array();
    if (!pin_path || !expected_ver || !cid_copy || !entries) {
        free(pin_path);
        fdref_release(pin_fd);
        free(expected_ver);
        free(cid_copy);
        json_free(entries);
        *err = ferr_os(ENOMEM);
        return NULL;
    }

    uint64_t skipped = 0;
    bool done = false;
    bool failed = false;

    if (!broker_check_cursor_current(b, pin_path, pin_fd->fd, expected_ver, err)) {
        failed = true;
    }

    for (int64_t step = 0; !failed && step < limit; step++) {
        CursorState *cur = broker_find_cursor(b, cid_copy);
        if (!cur) {
            *err = ferr_refusal("stale_cursor");
            failed = true;
            break;
        }
        struct dirent *de = NULL;
        for (;;) {
            errno = 0;
            de = readdir(cur->dirp);
            if (!de) {
                if (errno != 0) {
                    *err = ferr_os(errno);
                    failed = true;
                } else {
                    done = true;
                }
                break;
            }
            if (strcmp(de->d_name, ".") == 0 || strcmp(de->d_name, "..") == 0) {
                continue;
            }
            break;
        }
        if (failed || done) break;

        size_t name_len = strlen(de->d_name);
        uint64_t entry_ino = (uint64_t)de->d_ino;
        FolderErr item_err = ferr_ok();
        JsonValue *row = NULL;
        if (rapier_utf8_valid((const uint8_t *)de->d_name, name_len, NULL, NULL)) {
            char *child_path = NULL;
            if (pin_path[0] == '\0') {
                child_path = rapier_strdup(de->d_name);
            } else if (name_len == 0) {
                child_path = rapier_strdup(pin_path);
            } else {
                child_path = rapier_fmt("%s/%s", pin_path, de->d_name);
            }
            if (!child_path) {
                *err = ferr_os(ENOMEM);
                failed = true;
                break;
            }
            row = broker_lookup(b, child_path, strlen(child_path), &item_err);
            free(child_path);
        } else {
            item_err = ferr_unicode();
        }

        if (!row) {
            bool skippable =
                item_err.kind == FERR_UNICODE ||
                (item_err.kind == FERR_OS && item_err.os_err == ELOOP) ||
                (item_err.kind == FERR_REFUSAL && item_err.refusal &&
                 (strcmp(item_err.refusal, "unsupported_entry") == 0 ||
                  strcmp(item_err.refusal, "hardlink_refused") == 0 ||
                  strcmp(item_err.refusal, "invalid_path") == 0));
            if (!skippable) {
                *err = item_err;
                failed = true;
                break;
            }
            skipped++;
            continue;
        }

        const char *row_id = json_get_str(row, "id");
        char *row_id_copy = rapier_strdup(row_id ? row_id : "");
        if (!row_id_copy || !json_array_push(entries, row)) {
            if (row_id) broker_release_pin(b, row_id);
            free(row_id_copy);
            json_free(row);
            *err = ferr_os(ENOMEM);
            failed = true;
            break;
        }

        const Pin *pinned = broker_find_pin(b, row_id_copy);
        free(row_id_copy);
        if (!pinned) {
            *err = ferr_refusal("stale_locator");
            failed = true;
            break;
        }
        struct stat pst;
        if (!broker_stat(b, pinned->fd->fd, &pst, err)) {
            failed = true;
            break;
        }
        if ((uint64_t)pst.st_ino != entry_ino) {
            *err = ferr_refusal("listing_changed");
            failed = true;
            break;
        }
        b->metrics.entries++;
    }

    if (!failed && !broker_check_cursor_current(b, pin_path, pin_fd->fd, expected_ver, err)) {
        failed = true;
    }

    free(pin_path);
    fdref_release(pin_fd);
    free(expected_ver);

    if (failed) {
        size_t n = json_array_len(entries);
        for (size_t i = 0; i < n; i++) {
            const JsonValue *r = json_array_get(entries, i);
            broker_release_pin(b, json_get_str(r, "id"));
        }
        json_free(entries);
        broker_list_close(b, cid_copy);
        free(cid_copy);
        return NULL;
    }

    if (done) {
        broker_list_close(b, cid_copy);
    }
    free(cid_copy);

    JsonValue *out = json_new_object();
    if (!out ||
        !json_object_set(out, "entries", entries) ||
        !json_object_set_bool(out, "done", done) ||
        !json_object_set_uint(out, "skipped", skipped)) {
        json_free(out);
        *err = ferr_os(ENOMEM);
        return NULL;
    }
    return out;
}

static WriteState *broker_find_write(Broker *b, const char *token) {
    if (!token) return NULL;
    for (size_t i = 0; i < b->writes_len; i++) {
        if (strcmp(b->writes[i].token, token) == 0) return &b->writes[i];
    }
    return NULL;
}

static JsonValue *broker_write_start(Broker *b, const char *key, const JsonValue *size_v,
                                     const JsonValue *expected_v, const JsonValue *digest_v, FolderErr *err) {
    int64_t size_i64 = 0;
    if (!strict_i64(size_v, &size_i64) || size_i64 < 0 || (uint64_t)size_i64 > FOLDER_MAX_WRITE_BYTES) {
        *err = ferr_refusal("write_limit");
        return NULL;
    }
    uint64_t size = (uint64_t)size_i64;
    if (b->writes_len >= FOLDER_MAX_WRITES) {
        *err = ferr_refusal("write_limit");
        return NULL;
    }
    uint64_t reserved = 0;
    for (size_t i = 0; i < b->writes_len; i++) reserved += b->writes[i].size;
    if (reserved + size > FOLDER_MAX_WRITE_BYTES) {
        *err = ferr_refusal("write_limit");
        return NULL;
    }

    size_t dlen = 0;
    const char *digest = json_as_str(digest_v, &dlen);
    if (!digest || dlen != 64 || !is_lower_hex64(digest)) {
        *err = ferr_refusal("invalid_snapshot");
        return NULL;
    }
    if (!json_is_object(expected_v)) {
        *err = ferr_refusal("invalid_snapshot");
        return NULL;
    }
    int64_t exp_size = 0;
    if (!strict_i64(json_get(expected_v, "size"), &exp_size)) {
        *err = ferr_refusal("invalid_snapshot");
        return NULL;
    }
    size_t ev_len = 0;
    const char *exp_ver = json_as_str(json_get(expected_v, "version"), &ev_len);
    if (!exp_ver || memchr(exp_ver, '\0', ev_len) != NULL || utf8_scalar_count(exp_ver, ev_len) > 256) {
        *err = ferr_refusal("invalid_snapshot");
        return NULL;
    }
    size_t ed_len = 0;
    const char *exp_digest = json_as_str(json_get(expected_v, "digest"), &ed_len);
    if (!exp_digest || ed_len != 64 || !is_lower_hex64(exp_digest)) {
        *err = ferr_refusal("invalid_snapshot");
        return NULL;
    }

    Pin pin;
    if (!broker_get_pin_clone(b, key, &pin, err)) return NULL;
    FdRef *parent_anchor = broker_checked_parent(b, &pin, err);
    if (!parent_anchor) {
        pin_cleanup(&pin);
        return NULL;
    }
    int parent_raw = raw_openat2(parent_anchor->fd, ".", (uint64_t)(O_RDONLY | O_DIRECTORY), RESOLVE_BENEATH_MASK, err);
    fdref_release(parent_anchor);
    if (parent_raw < 0) {
        pin_cleanup(&pin);
        return NULL;
    }

    char rhex[33];
    if (!folder_random_hex(16, rhex, err)) {
        close(parent_raw);
        pin_cleanup(&pin);
        return NULL;
    }
    char *stage_name = rapier_fmt(".rapier-save-%s.tmp", rhex);
    if (!stage_name) {
        close(parent_raw);
        pin_cleanup(&pin);
        *err = ferr_os(ENOMEM);
        return NULL;
    }

    int fd;
    do {
        fd = openat(parent_raw, stage_name, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    } while (fd < 0 && errno == EINTR);
    if (fd < 0) {
        int e = errno;
        free(stage_name);
        close(parent_raw);
        pin_cleanup(&pin);
        *err = ferr_os(e);
        return NULL;
    }

    FdRef *parent_ref = fdref_new(parent_raw);
    FdRef *fd_ref = fdref_new(fd);
    char *token = broker_new_id(b);
    char *exp_ver_copy = rapier_strdup(exp_ver);
    if (!parent_ref || !fd_ref || !token || !exp_ver_copy) {
        if (parent_ref && stage_name) (void)unlinkat(parent_ref->fd, stage_name, 0);
        fdref_release(fd_ref);
        fdref_release(parent_ref);
        free(stage_name);
        free(token);
        free(exp_ver_copy);
        pin_cleanup(&pin);
        *err = ferr_os(ENOMEM);
        return NULL;
    }

    WriteState *ws = &b->writes[b->writes_len++];
    ws->token = token;
    ws->pin = pin;
    ws->parent = parent_ref;
    ws->stage = stage_name;
    ws->fd = fd_ref;
    ws->size = size;
    ws->offset = 0;
    ws->exp_size = exp_size;
    ws->exp_version = exp_ver_copy;
    memcpy(ws->exp_digest, exp_digest, 65);
    memcpy(ws->digest, digest, 65);

    return json_new_string(token);
}

static JsonValue *broker_write_chunk(Broker *b, const char *token, const JsonValue *offset_v,
                                     const JsonValue *data_v, FolderErr *err) {
    WriteState *ws = broker_find_write(b, token);
    if (!ws) {
        *err = ferr_refusal("stale_write");
        return NULL;
    }
    size_t dlen = 0;
    const char *data_str = json_as_str(data_v, &dlen);
    if (!data_str) {
        *err = ferr_os(0);
        return NULL;
    }
    uint8_t *chunk = NULL;
    size_t chunk_len = 0;
    if (!folder_b64_decode(data_str, dlen, &chunk, &chunk_len)) {
        *err = ferr_os(0);
        return NULL;
    }
    int64_t off = 0;
    if (!strict_i64(offset_v, &off) || off < 0 || (uint64_t)off != ws->offset) {
        free(chunk);
        *err = ferr_refusal("invalid_range");
        return NULL;
    }
    if (chunk_len == 0 || chunk_len > FOLDER_MAX_WRITE_CHUNK || ws->offset + (uint64_t)chunk_len > ws->size) {
        free(chunk);
        *err = ferr_refusal("invalid_range");
        return NULL;
    }
    size_t at = 0;
    while (at < chunk_len) {
        ssize_t n;
        do {
            n = write(ws->fd->fd, chunk + at, chunk_len - at);
        } while (n < 0 && errno == EINTR);
        if (n < 0) {
            int e = errno;
            free(chunk);
            *err = ferr_os(e);
            return NULL;
        }
        if (n == 0) {
            free(chunk);
            *err = ferr_refusal("write_incomplete");
            return NULL;
        }
        at += (size_t)n;
    }
    free(chunk);
    ws->offset += (uint64_t)chunk_len;
    return json_new_uint(ws->offset);
}

static JsonValue *broker_write_close(Broker *b, const char *token, FolderErr *err) {
    if (!token) return json_new_bool(true);
    for (size_t i = 0; i < b->writes_len; i++) {
        if (strcmp(b->writes[i].token, token) == 0) {
            WriteState w = b->writes[i];
            for (size_t j = i + 1; j < b->writes_len; j++) {
                b->writes[j - 1] = b->writes[j];
            }
            b->writes_len--;
            memset(&b->writes[b->writes_len], 0, sizeof(WriteState));

            if (w.stage) {
                struct stat stage_st;
                if (fstatat(w.parent->fd, w.stage, &stage_st, AT_SYMLINK_NOFOLLOW) == 0) {
                    struct stat fd_st;
                    if (!broker_stat(b, w.fd->fd, &fd_st, err)) {
                        write_state_cleanup(&w);
                        return NULL;
                    }
                    if (same_identity(&stage_st, &fd_st)) {
                        if (unlinkat(w.parent->fd, w.stage, 0) != 0 && errno != ENOENT) {
                            int e = errno;
                            write_state_cleanup(&w);
                            *err = ferr_os(e);
                            return NULL;
                        }
                    }
                } else if (errno != ENOENT) {
                    int e = errno;
                    write_state_cleanup(&w);
                    *err = ferr_os(e);
                    return NULL;
                }
            }
            write_state_cleanup(&w);
            break;
        }
    }
    return json_new_bool(true);
}

static bool digest_fd(int fd, uint64_t size, char out_hex[65], FolderErr *err) {
    Sha256Ctx ctx;
    sha256_init(&ctx);
    uint8_t *buf = (uint8_t *)malloc(FOLDER_MAX_CHUNK);
    if (!buf) {
        *err = ferr_os(ENOMEM);
        return false;
    }
    uint64_t at = 0;
    while (at < size) {
        size_t want = (size - at) < FOLDER_MAX_CHUNK ? (size_t)(size - at) : FOLDER_MAX_CHUNK;
        ssize_t n = pread_retry(fd, buf, want, at);
        if (n < 0) {
            int e = errno;
            free(buf);
            *err = ferr_os(e);
            return false;
        }
        if ((size_t)n != want) {
            free(buf);
            *err = ferr_refusal("changed_during_read");
            return false;
        }
        sha256_update(&ctx, buf, want);
        at += (uint64_t)want;
    }
    free(buf);
    uint8_t raw[32];
    sha256_final(&ctx, raw);
    hex_encode_bytes(raw, 32, out_hex);
    return true;
}

static bool broker_verify_stage(Broker *b, int parent_fd, const char *stage, int w_fd,
                                uint64_t w_size, const char *intended, FolderErr *err) {
    struct stat current;
    if (fstatat(parent_fd, stage, &current, AT_SYMLINK_NOFOLLOW) != 0) {
        *err = ferr_os(errno);
        return false;
    }
    struct stat fd_st;
    if (!broker_stat(b, w_fd, &fd_st, err)) return false;
    if (!same_identity(&current, &fd_st) || (uint64_t)current.st_size != w_size) {
        *err = ferr_refusal("stage_changed");
        return false;
    }
    char hex[65];
    FolderErr derr = ferr_ok();
    if (!digest_fd(w_fd, w_size, hex, &derr)) {
        *err = derr;
        return false;
    }
    if (strcmp(hex, intended) != 0) {
        *err = ferr_refusal("stage_changed");
        return false;
    }
    return true;
}

static bool check_target_matches_expected(Broker *b, const Pin *pin, int w_fd, int64_t exp_size,
                                          const char *exp_ver, const char *exp_digest) {
    FolderErr ignored = ferr_ok();
    int fd = broker_checked_fd(b, pin, (uint64_t)(O_RDONLY | O_NONBLOCK), &ignored);
    if (fd < 0) return false;
    struct stat before;
    if (!broker_stat(b, fd, &before, &ignored)) {
        close(fd);
        return false;
    }
    bool m = false;
    if (S_ISREG(before.st_mode) && (int64_t)before.st_size == exp_size) {
        char *bver = stat_version(&before);
        bool ver_ok = bver && strcmp(bver, exp_ver) == 0;
        free(bver);
        if (ver_ok) {
            if (fchmod(w_fd, before.st_mode & 0777) != 0 || fsync(w_fd) != 0) {
                close(fd);
                return false;
            }
            char cur_hex[65];
            if (!digest_fd(fd, (uint64_t)before.st_size, cur_hex, &ignored)) {
                close(fd);
                return false;
            }
            if (strcmp(cur_hex, exp_digest) == 0) {
                struct stat after;
                if (!broker_stat(b, fd, &after, &ignored)) {
                    close(fd);
                    return false;
                }
                char *aver = stat_version(&after);
                m = aver && strcmp(aver, exp_ver) == 0;
                free(aver);
            }
        }
    }
    if (m) {
        int pfd = broker_checked_fd(b, pin, (uint64_t)O_PATH, &ignored);
        if (pfd < 0) {
            close(fd);
            return false;
        }
        close(pfd);
        struct stat after2;
        if (!broker_stat(b, fd, &after2, &ignored)) {
            close(fd);
            return false;
        }
        char *aver2 = stat_version(&after2);
        m = aver2 && strcmp(aver2, exp_ver) == 0;
        free(aver2);
    }
    close(fd);
    return m;
}

static JsonValue *broker_write_finish(Broker *b, const char *token, FolderErr *err) {
    if (!token) {
        *err = ferr_refusal("write_incomplete");
        return NULL;
    }
    WriteState *ws_ref = broker_find_write(b, token);
    if (!ws_ref || ws_ref->offset != ws_ref->size) {
        *err = ferr_refusal("write_incomplete");
        return NULL;
    }
    if (!ws_ref->stage) {
        *err = ferr_os(0);
        return NULL;
    }

    Pin pin;
    if (!pin_clone(&ws_ref->pin, &pin)) {
        *err = ferr_os(ENOMEM);
        return NULL;
    }
    FdRef *parent = fdref_retain(ws_ref->parent);
    FdRef *w_fd = fdref_retain(ws_ref->fd);
    char *stage_name = rapier_strdup(ws_ref->stage);
    uint64_t w_size = ws_ref->size;
    int64_t exp_size = ws_ref->exp_size;
    char *exp_ver = rapier_strdup(ws_ref->exp_version);
    char exp_digest[65];
    char intended[65];
    memcpy(exp_digest, ws_ref->exp_digest, 65);
    memcpy(intended, ws_ref->digest, 65);
    if (!stage_name || !exp_ver) {
        free(stage_name);
        free(exp_ver);
        fdref_release(w_fd);
        fdref_release(parent);
        pin_cleanup(&pin);
        *err = ferr_os(ENOMEM);
        return NULL;
    }

    FdRef *checked_p = broker_checked_parent(b, &pin, err);
    if (!checked_p) goto fail;
    struct stat st_cp;
    struct stat st_p;
    bool ok_p = broker_stat(b, checked_p->fd, &st_cp, err) && broker_stat(b, parent->fd, &st_p, err);
    fdref_release(checked_p);
    if (!ok_p) goto fail;
    if (!same_identity(&st_cp, &st_p)) {
        *err = ferr_refusal("stale_locator");
        goto fail;
    }

    if (fsync(w_fd->fd) != 0) {
        *err = ferr_os(errno);
        goto fail;
    }
    if (!broker_verify_stage(b, parent->fd, stage_name, w_fd->fd, w_size, intended, err)) {
        goto fail;
    }

    bool matched = check_target_matches_expected(b, &pin, w_fd->fd, exp_size, exp_ver, exp_digest);

    if (matched && strcmp(intended, exp_digest) == 0 && (int64_t)w_size == exp_size) {
        JsonValue *metadata = broker_validate(b, pin.key, err);
        if (!metadata) goto fail;
        JsonValue *res = json_new_object();
        if (!res ||
            !json_object_set_str(res, "status", "unchanged") ||
            !json_object_set(res, "metadata", metadata)) {
            json_free(res);
            *err = ferr_os(ENOMEM);
            goto fail;
        }
        free(stage_name);
        free(exp_ver);
        fdref_release(w_fd);
        fdref_release(parent);
        pin_cleanup(&pin);
        return res;
    }

    checked_p = broker_checked_parent(b, &pin, err);
    if (!checked_p) goto fail;
    ok_p = broker_stat(b, checked_p->fd, &st_cp, err) && broker_stat(b, parent->fd, &st_p, err);
    fdref_release(checked_p);
    if (!ok_p) goto fail;
    if (!same_identity(&st_cp, &st_p)) {
        *err = ferr_refusal("stale_locator");
        goto fail;
    }
    if (!broker_verify_stage(b, parent->fd, stage_name, w_fd->fd, w_size, intended, err)) {
        goto fail;
    }

    if (matched) {
        FolderErr verr = ferr_ok();
        JsonValue *val = broker_validate(b, pin.key, &verr);
        if (val) {
            const char *v = json_get_str(val, "version");
            matched = (v && strcmp(v, exp_ver) == 0);
            json_free(val);
        } else {
            matched = false;
        }
    }

    char *final_name = rapier_strdup(leaf_name(pin.path));
    if (!final_name) {
        *err = ferr_os(ENOMEM);
        goto fail;
    }

    if (matched) {
        if (renameat(parent->fd, stage_name, parent->fd, final_name) != 0) {
            *err = ferr_os(errno);
            free(final_name);
            goto fail;
        }
    } else {
        size_t stem_len = 0;
        const char *ext = "";
        splitext_name(final_name, &stem_len, &ext);
        char *stem = rapier_strndup(final_name, stem_len);
        char *ext_copy = rapier_strdup(ext);
        free(final_name);
        final_name = NULL;
        if (!stem || !ext_copy) {
            free(stem);
            free(ext_copy);
            *err = ferr_os(ENOMEM);
            goto fail;
        }
        bool linked = false;
        for (int number = 1; number < 1000; number++) {
            char *cand = (number == 1)
                ? rapier_fmt("%s (edited)%s", stem, ext_copy)
                : rapier_fmt("%s (edited %d)%s", stem, number, ext_copy);
            if (!cand) {
                free(stem);
                free(ext_copy);
                *err = ferr_os(ENOMEM);
                goto fail;
            }
            if (linkat(parent->fd, stage_name, parent->fd, cand, 0) == 0) {
                if (unlinkat(parent->fd, stage_name, 0) != 0) {
                    int e = errno;
                    free(cand);
                    free(stem);
                    free(ext_copy);
                    *err = ferr_os(e);
                    goto fail;
                }
                final_name = cand;
                linked = true;
                break;
            }
            if (errno == EEXIST) {
                free(cand);
                continue;
            }
            int e = errno;
            free(cand);
            free(stem);
            free(ext_copy);
            *err = ferr_os(e);
            goto fail;
        }
        free(stem);
        free(ext_copy);
        if (!linked) {
            *err = ferr_refusal("copy_name_limit");
            goto fail;
        }
    }

    WriteState *ws_now = broker_find_write(b, token);
    if (ws_now) {
        free(ws_now->stage);
        ws_now->stage = NULL;
    }

    if (fsync(parent->fd) != 0) {
        *err = ferr_os(errno);
        free(final_name);
        goto fail;
    }
    b->metrics.writes++;

    int vfd = raw_openat2(parent->fd, final_name, (uint64_t)(O_RDONLY | O_NONBLOCK), RESOLVE_BENEATH_MASK, err);
    if (vfd < 0) {
        free(final_name);
        goto fail;
    }
    struct stat vst;
    struct stat wst;
    if (!broker_stat(b, vfd, &vst, err) || !broker_stat(b, w_fd->fd, &wst, err)) {
        close(vfd);
        free(final_name);
        goto fail;
    }
    char vhex[65];
    if (!same_identity(&vst, &wst) || (uint64_t)vst.st_size != w_size) {
        close(vfd);
        free(final_name);
        *err = ferr_refusal("write_unverified");
        goto fail;
    }
    if (!digest_fd(vfd, (uint64_t)vst.st_size, vhex, err)) {
        close(vfd);
        free(final_name);
        goto fail;
    }
    if (strcmp(vhex, intended) != 0) {
        close(vfd);
        free(final_name);
        *err = ferr_refusal("write_unverified");
        goto fail;
    }
    char *vver = stat_version(&vst);
    close(vfd);
    JsonValue *metadata = json_new_object();
    if (!vver || !metadata ||
        !json_object_set_int(metadata, "size", (int64_t)vst.st_size) ||
        !json_object_set_str(metadata, "version", vver)) {
        free(vver);
        json_free(metadata);
        free(final_name);
        *err = ferr_os(ENOMEM);
        goto fail;
    }
    free(vver);

    checked_p = broker_checked_parent(b, &pin, err);
    if (!checked_p) {
        json_free(metadata);
        free(final_name);
        goto fail;
    }
    fdref_release(checked_p);

    if (!matched) {
        json_free(metadata);
        JsonValue *res = json_new_object();
        if (!res ||
            !json_object_set_str(res, "status", "kept-both") ||
            !json_object_set_str(res, "destinationName", final_name)) {
            json_free(res);
            free(final_name);
            *err = ferr_os(ENOMEM);
            goto fail;
        }
        free(final_name);
        free(stage_name);
        free(exp_ver);
        fdref_release(w_fd);
        fdref_release(parent);
        pin_cleanup(&pin);
        return res;
    }

    JsonValue *row = broker_lookup(b, pin.path, strlen(pin.path), err);
    if (!row) {
        json_free(metadata);
        free(final_name);
        goto fail;
    }
    JsonValue *res = json_new_object();
    if (!res ||
        !json_object_set_str(res, "status", "saved") ||
        !json_object_set(res, "row", row) ||
        !json_object_set(res, "metadata", metadata) ||
        !json_object_set_str(res, "destinationName", final_name)) {
        json_free(res);
        free(final_name);
        *err = ferr_os(ENOMEM);
        goto fail;
    }
    free(final_name);
    free(stage_name);
    free(exp_ver);
    fdref_release(w_fd);
    fdref_release(parent);
    pin_cleanup(&pin);
    return res;

fail:
    free(stage_name);
    free(exp_ver);
    fdref_release(w_fd);
    fdref_release(parent);
    pin_cleanup(&pin);
    return NULL;
}

Broker *broker_open(const char *root_path, char **err_code_out) {
    if (err_code_out) *err_code_out = NULL;
    FolderErr err = ferr_ok();
    if (O_PATH == 0) {
        if (err_code_out) *err_code_out = rapier_strdup("openat2_unavailable");
        return NULL;
    }
    char *abs = abspath_lexical(root_path ? root_path : "");
    if (!abs) {
        if (err_code_out) *err_code_out = rapier_strdup("unavailable");
        return NULL;
    }
    int root_fd = raw_openat2(AT_FDCWD, abs, (uint64_t)(O_PATH | O_DIRECTORY), RESOLVE_NO_LINKS_MASK, &err);
    if (root_fd < 0) {
        free(abs);
        if (err_code_out) *err_code_out = rapier_strdup(ferr_to_code(err));
        return NULL;
    }
    if (!require_local_filesystem(root_fd, &err)) {
        close(root_fd);
        free(abs);
        if (err_code_out) *err_code_out = rapier_strdup(ferr_to_code(err));
        return NULL;
    }
    struct stat root_st;
    if (fstat(root_fd, &root_st) != 0) {
        err = ferr_os(errno);
        close(root_fd);
        free(abs);
        if (err_code_out) *err_code_out = rapier_strdup(ferr_to_code(err));
        return NULL;
    }
    int dup_root = fcntl(root_fd, F_DUPFD_CLOEXEC, 0);
    if (dup_root < 0) {
        err = ferr_os(errno);
        close(root_fd);
        free(abs);
        if (err_code_out) *err_code_out = rapier_strdup(ferr_to_code(err));
        return NULL;
    }

    Broker *b = (Broker *)calloc(1, sizeof(Broker));
    FdRef *rref = fdref_new(root_fd);
    if (!b || !rref) {
        fdref_release(rref);
        close(dup_root);
        free(b);
        free(abs);
        if (err_code_out) *err_code_out = rapier_strdup("unavailable");
        return NULL;
    }
    b->root_path = abs;
    b->root_fd = rref;
    b->root_dev = (uint64_t)root_st.st_dev;
    b->root_ino = (uint64_t)root_st.st_ino;

    JsonValue *root_row = broker_pin(b, "", dup_root, &err);
    if (!root_row) {
        broker_free(b);
        if (err_code_out) *err_code_out = rapier_strdup(ferr_to_code(err));
        return NULL;
    }
    const char *rname = "/";
    if (strcmp(b->root_path, "/") != 0) {
        const char *slash = strrchr(b->root_path, '/');
        if (slash && slash[1] != '\0') rname = slash + 1;
    }
    json_object_set_str(root_row, "name", rname);
    b->root = root_row;
    install_sigio_handler();
    return b;
}

const char *broker_root_path(const Broker *b) {
    return (b && b->root_path) ? b->root_path : "";
}

static bool req_key_arg(const JsonValue *args, const char *field, const char **out_key, FolderErr *err) {
    const JsonValue *v = json_get(args, field);
    if (!v) {
        *err = ferr_os(0);
        return false;
    }
    if (v->type == JSON_STRING) {
        if (memchr(v->u.str.ptr, '\0', v->u.str.len) != NULL) {
            *out_key = NULL;
        } else {
            *out_key = v->u.str.ptr;
        }
        return true;
    }
    if (v->type == JSON_NULL || v->type == JSON_BOOL ||
        v->type == JSON_INT || v->type == JSON_UINT || v->type == JSON_DOUBLE) {
        *out_key = NULL;
        return true;
    }
    *err = ferr_os(0);
    return false;
}

static const JsonValue *req_val_arg(const JsonValue *args, const char *field, FolderErr *err) {
    const JsonValue *v = json_get(args, field);
    if (!v) {
        *err = ferr_os(0);
        return NULL;
    }
    return v;
}

static bool req_path_arg(const JsonValue *args, const char *field, const char **out_path, size_t *out_len, FolderErr *err) {
    const JsonValue *v = req_val_arg(args, field, err);
    if (!v) return false;
    if (v->type != JSON_STRING) {
        *err = ferr_refusal("invalid_path");
        return false;
    }
    *out_path = v->u.str.ptr;
    *out_len = v->u.str.len;
    return true;
}

static bool json_truthy(const JsonValue *v) {
    if (!v) return false;
    switch (v->type) {
        case JSON_NULL:
            return false;
        case JSON_BOOL:
            return v->u.b;
        case JSON_INT:
            return v->u.i != 0;
        case JSON_UINT:
            return v->u.u != 0;
        case JSON_DOUBLE:
            return v->u.d != 0.0;
        case JSON_STRING:
            return v->u.str.len > 0;
        case JSON_ARRAY:
            return v->u.arr.len > 0;
        case JSON_OBJECT:
            return v->u.obj.len > 0;
    }
    return false;
}

static size_t u64_digits(uint64_t v) {
    size_t d = 1;
    while (v >= 10) {
        v /= 10;
        d++;
    }
    return d;
}

JsonValue *broker_dispatch(Broker *b, const char *method, const JsonValue *args, char **err_code_out) {
    if (err_code_out) *err_code_out = NULL;
    if (!b) {
        if (err_code_out) *err_code_out = rapier_strdup("unavailable");
        return NULL;
    }
    if (!method) method = "";

    JsonValue null_fallback;
    memset(&null_fallback, 0, sizeof(null_fallback));
    null_fallback.type = JSON_NULL;
    const JsonValue *eff_args = args ? args : &null_fallback;

    size_t args_json_len = 0;
    char *args_json = json_stringify(eff_args, &args_json_len);
    JsonValue *mval = json_new_string(method);
    size_t method_json_len = 0;
    char *method_json = mval ? json_stringify(mval, &method_json_len) : NULL;
    json_free(mval);
    free(args_json);
    free(method_json);

    size_t framed_len = 26 + u64_digits(b->serial + 1) + method_json_len + args_json_len;
    if (framed_len > FOLDER_MAX_REQUEST || args_json_len > FOLDER_MAX_REQUEST) {
        if (err_code_out) *err_code_out = rapier_strdup("request_limit");
        return NULL;
    }

    FolderErr err = ferr_ok();
    JsonValue *res = NULL;

    if (strcmp(method, "hello") == 0) {
        JsonValue *caps = json_new_object();
        JsonValue *root_clone = json_clone(b->root);
        char *plat = platform_string();
        res = json_new_object();
        if (!caps || !root_clone || !plat || !res ||
            !json_object_set_bool(caps, "conditionalCommit", false) ||
            !json_object_set_bool(caps, "checkedSave", true) ||
            !json_object_set_bool(caps, "verifiedWriteBack", true) ||
            !json_object_set_bool(caps, "pinnedIdentity", true) ||
            !json_object_set_bool(caps, "confinedRead", true) ||
            !json_object_set_bool(caps, "coherentRead", true) ||
            !json_object_set_bool(caps, "parentAnchored", true) ||
            !json_object_set_bool(caps, "boundedEnumeration", true) ||
            !json_object_set_str(caps, "provider", "linux") ||
            !json_object_set(res, "root", root_clone) ||
            !json_object_set(res, "capabilities", caps) ||
            !json_object_set_str(res, "platform", plat)) {
            json_free(res);
            res = NULL;
            err = ferr_os(ENOMEM);
        }
        free(plat);
    } else if (strcmp(method, "lookup") == 0) {
        const char *path = NULL;
        size_t plen = 0;
        if (req_path_arg(eff_args, "path", &path, &plen, &err)) {
            res = broker_lookup(b, path, plen, &err);
        }
    } else if (strcmp(method, "relative") == 0) {
        const char *id = NULL;
        const char *path = NULL;
        size_t plen = 0;
        if (req_key_arg(eff_args, "id", &id, &err) &&
            req_path_arg(eff_args, "path", &path, &plen, &err)) {
            res = broker_relative(b, id, path, plen, &err);
        }
    } else if (strcmp(method, "retain") == 0) {
        bool for_save = json_truthy(json_get(eff_args, "forSave"));
        const char *id = NULL;
        if (req_key_arg(eff_args, "id", &id, &err)) {
            res = for_save ? broker_retain_for_save(b, id, &err) : broker_retain(b, id, &err);
        }
    } else if (strcmp(method, "release") == 0) {
        const JsonValue *ids = req_val_arg(eff_args, "ids", &err);
        if (ids) {
            if (!json_is_array(ids)) {
                err = ferr_os(0);
            } else {
                JsonValue *out = json_new_array();
                size_t n = json_array_len(ids);
                bool ok = (out != NULL);
                for (size_t i = 0; ok && i < n; i++) {
                    const JsonValue *item = json_array_get(ids, i);
                    const char *key = NULL;
                    if (item->type == JSON_STRING) {
                        if (memchr(item->u.str.ptr, '\0', item->u.str.len) == NULL) {
                            key = item->u.str.ptr;
                        }
                    } else if (item->type == JSON_ARRAY || item->type == JSON_OBJECT) {
                        err = ferr_os(0);
                        ok = false;
                        break;
                    }
                    JsonValue *bv = json_new_bool(broker_release_pin(b, key));
                    if (!bv || !json_array_push(out, bv)) {
                        json_free(bv);
                        err = ferr_os(ENOMEM);
                        ok = false;
                    }
                }
                if (ok) res = out;
                else json_free(out);
            }
        }
    } else if (strcmp(method, "validate") == 0) {
        const char *id = NULL;
        if (req_key_arg(eff_args, "id", &id, &err)) {
            res = broker_validate(b, id, &err);
        }
    } else if (strcmp(method, "readStart") == 0) {
        const char *id = NULL;
        if (req_key_arg(eff_args, "id", &id, &err)) {
            res = broker_read_start(b, id, &err);
        }
    } else if (strcmp(method, "readChunk") == 0) {
        const char *read_tok = NULL;
        const JsonValue *off_v = NULL;
        const JsonValue *len_v = NULL;
        if (req_key_arg(eff_args, "read", &read_tok, &err) &&
            (off_v = req_val_arg(eff_args, "offset", &err)) != NULL &&
            (len_v = req_val_arg(eff_args, "length", &err)) != NULL) {
            res = broker_read_chunk(b, read_tok, off_v, len_v, &err);
        }
    } else if (strcmp(method, "readClose") == 0) {
        const char *read_tok = NULL;
        if (req_key_arg(eff_args, "read", &read_tok, &err)) {
            res = json_new_bool(broker_read_close(b, read_tok));
        }
    } else if (strcmp(method, "writeStart") == 0) {
        const char *id = NULL;
        const JsonValue *size_v = NULL;
        const JsonValue *exp_v = NULL;
        const JsonValue *dig_v = NULL;
        if (req_key_arg(eff_args, "id", &id, &err) &&
            (size_v = req_val_arg(eff_args, "size", &err)) != NULL &&
            (exp_v = req_val_arg(eff_args, "expected", &err)) != NULL &&
            (dig_v = req_val_arg(eff_args, "digest", &err)) != NULL) {
            res = broker_write_start(b, id, size_v, exp_v, dig_v, &err);
        }
    } else if (strcmp(method, "writeChunk") == 0) {
        const char *write_tok = NULL;
        const JsonValue *off_v = NULL;
        const JsonValue *data_v = NULL;
        if (req_key_arg(eff_args, "write", &write_tok, &err) &&
            (off_v = req_val_arg(eff_args, "offset", &err)) != NULL &&
            (data_v = req_val_arg(eff_args, "data", &err)) != NULL) {
            res = broker_write_chunk(b, write_tok, off_v, data_v, &err);
        }
    } else if (strcmp(method, "writeFinish") == 0) {
        const char *write_tok = NULL;
        if (req_key_arg(eff_args, "write", &write_tok, &err)) {
            res = broker_write_finish(b, write_tok, &err);
        }
    } else if (strcmp(method, "writeClose") == 0) {
        const char *write_tok = NULL;
        if (req_key_arg(eff_args, "write", &write_tok, &err)) {
            res = broker_write_close(b, write_tok, &err);
        }
    } else if (strcmp(method, "listStart") == 0) {
        const char *id = NULL;
        if (req_key_arg(eff_args, "id", &id, &err)) {
            res = broker_list_start(b, id, &err);
        }
    } else if (strcmp(method, "listNext") == 0) {
        const char *cursor = NULL;
        const JsonValue *lim_v = NULL;
        if (req_key_arg(eff_args, "cursor", &cursor, &err) &&
            (lim_v = req_val_arg(eff_args, "limit", &err)) != NULL) {
            res = broker_list_next(b, cursor, lim_v, &err);
        }
    } else if (strcmp(method, "listClose") == 0) {
        const char *cursor = NULL;
        if (req_key_arg(eff_args, "cursor", &cursor, &err)) {
            res = json_new_bool(broker_list_close(b, cursor));
        }
    } else if (strcmp(method, "stats") == 0) {
        res = json_new_object();
        if (!res ||
            !json_object_set_uint(res, "metadata", b->metrics.metadata) ||
            !json_object_set_uint(res, "entries", b->metrics.entries) ||
            !json_object_set_uint(res, "bodyReads", b->metrics.body_reads) ||
            !json_object_set_uint(res, "bodyBytes", b->metrics.body_bytes) ||
            !json_object_set_uint(res, "writes", b->metrics.writes) ||
            !json_object_set_uint(res, "pinsPeak", (uint64_t)b->metrics.pins_peak) ||
            !json_object_set_uint(res, "cursorsPeak", (uint64_t)b->metrics.cursors_peak) ||
            !json_object_set_uint(res, "chunkPeak", (uint64_t)b->metrics.chunk_peak) ||
            !json_object_set_uint(res, "pins", (uint64_t)b->pins_len) ||
            !json_object_set_uint(res, "cursors", (uint64_t)b->cursors_len) ||
            !json_object_set_uint(res, "anchors", (uint64_t)b->anchors) ||
            !json_object_set_uint(res, "reads", (uint64_t)b->reads_len)) {
            json_free(res);
            res = NULL;
            err = ferr_os(ENOMEM);
        }
    } else {
        err = ferr_refusal("unknown_operation");
    }

    if (!res) {
        if (err_code_out) *err_code_out = rapier_strdup(ferr_to_code(err));
        return NULL;
    }
    return res;
}

void broker_close(Broker *b) {
    if (!b) return;
    while (b->writes_len > 0) {
        char *tok = rapier_strdup(b->writes[b->writes_len - 1].token);
        if (!tok) break;
        FolderErr ignored = ferr_ok();
        JsonValue *v = broker_write_close(b, tok, &ignored);
        json_free(v);
        free(tok);
    }
    while (b->reads_len > 0) {
        read_state_cleanup(&b->reads[b->reads_len - 1]);
        b->reads_len--;
    }
    while (b->cursors_len > 0) {
        cursor_state_cleanup(&b->cursors[b->cursors_len - 1]);
        b->cursors_len--;
    }
    while (b->pins_len > 0) {
        b->anchors -= b->pins[b->pins_len - 1].parents_len;
        pin_cleanup(&b->pins[b->pins_len - 1]);
        b->pins_len--;
    }
}

void broker_free(Broker *b) {
    if (!b) return;
    broker_close(b);
    json_free(b->root);
    fdref_release(b->root_fd);
    free(b->root_path);
    free(b);
}
