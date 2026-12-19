#define _GNU_SOURCE

#include "attachment_open.h"
#include "app_env.h"
#include "buf.h"
#include "sha256.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/openat2.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

#define RESOLVE_NO_LINKS_MASK ((uint64_t)(RESOLVE_NO_MAGICLINKS | RESOLVE_NO_SYMLINKS))
#define RESOLVE_BENEATH_MASK  ((uint64_t)(RESOLVE_NO_MAGICLINKS | RESOLVE_NO_SYMLINKS | RESOLVE_BENEATH | RESOLVE_NO_XDEV))
#define DIRECTORY_OPEN_FLAGS  ((uint64_t)(O_RDONLY | O_DIRECTORY | O_CLOEXEC))

static int sys_openat2(int dirfd, const char *path, uint64_t flags, uint64_t mode, uint64_t resolve) {
    struct open_how how;
    memset(&how, 0, sizeof(how));
    how.flags = flags;
    how.mode = mode;
    how.resolve = resolve;
    int fd;
    do {
        fd = (int)syscall(SYS_openat2, dirfd, path, &how, sizeof(how));
    } while (fd < 0 && errno == EINTR);
    return fd;
}

static bool is_private_stat(const struct stat *st) {
    return S_ISDIR(st->st_mode) && st->st_uid == geteuid() && (st->st_mode & 0077) == 0;
}

static bool same_entry(int parent_fd, const char *name, int file_fd) {
    if (parent_fd < 0 || file_fd < 0 || !name || !name[0]) return false;
    struct stat current;
    struct stat held;
    if (fstatat(parent_fd, name, &current, AT_SYMLINK_NOFOLLOW) != 0) return false;
    if (fstat(file_fd, &held) != 0) return false;
    return current.st_dev == held.st_dev && current.st_ino == held.st_ino;
}

static bool split_staging_path(const char *path, char **out_parent, char **out_name) {
    *out_parent = NULL;
    *out_name = NULL;
    if (!path || !path[0]) return false;

    size_t len = strlen(path);
    while (len > 1 && path[len - 1] == '/') len--;
    if (len == 1 && path[0] == '/') return false;

    const char *slash = NULL;
    for (size_t i = 0; i < len; i++) {
        if (path[i] == '/') slash = path + i;
    }

    char *parent = NULL;
    char *name = NULL;
    if (!slash) {
        parent = rapier_strdup(".");
        name = rapier_strndup(path, len);
    } else if (slash == path) {
        parent = rapier_strdup("/");
        name = rapier_strndup(path + 1, len - 1);
    } else {
        parent = rapier_strndup(path, (size_t)(slash - path));
        name = rapier_strndup(slash + 1, len - (size_t)(slash - path) - 1);
    }

    if (!parent || !name || !name[0] || strcmp(name, ".") == 0 || strcmp(name, "..") == 0) {
        free(parent);
        free(name);
        return false;
    }
    *out_parent = parent;
    *out_name = name;
    return true;
}

int attachment_private_directory(const char *path, char **err_out) {
    if (err_out) *err_out = NULL;
    char *parent = NULL;
    char *name = NULL;
    if (!split_staging_path(path, &parent, &name)) {
        if (err_out) *err_out = rapier_strdup("invalid attachment staging folder");
        return -1;
    }

    int parent_fd = sys_openat2(AT_FDCWD, parent, DIRECTORY_OPEN_FLAGS, 0, RESOLVE_NO_LINKS_MASK);
    if (parent_fd < 0) {
        int e = errno;
        free(parent);
        free(name);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }

    if (mkdirat(parent_fd, name, 0700) != 0 && errno != EEXIST) {
        int e = errno;
        close(parent_fd);
        free(parent);
        free(name);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }

    int dir_fd = sys_openat2(parent_fd, name, DIRECTORY_OPEN_FLAGS, 0, RESOLVE_BENEATH_MASK);
    int open_err = errno;
    close(parent_fd);
    free(parent);
    free(name);

    if (dir_fd < 0) {
        if (err_out) *err_out = rapier_strdup(strerror(open_err));
        return -1;
    }

    struct stat st;
    if (fstat(dir_fd, &st) != 0) {
        int e = errno;
        close(dir_fd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }
    if (!is_private_stat(&st)) {
        close(dir_fd);
        if (err_out) *err_out = rapier_strdup("the attachment staging folder is not private");
        return -1;
    }
    return dir_fd;
}

static bool is_ascii_hex(unsigned char c) {
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

static bool is_hex32_name(const char *s) {
    if (!s || strlen(s) != 32) return false;
    for (size_t i = 0; i < 32; i++) {
        if (!is_ascii_hex((unsigned char)s[i])) return false;
    }
    return true;
}

void attachment_clean_expired(int root_fd) {
    if (root_fd < 0) return;
    int rdup = fcntl(root_fd, F_DUPFD_CLOEXEC, 0);
    if (rdup < 0) return;
    if (lseek(rdup, 0, SEEK_SET) == (off_t)-1) {
        close(rdup);
        return;
    }
    DIR *rdir = fdopendir(rdup);
    if (!rdir) {
        close(rdup);
        return;
    }

    struct timespec now;
    if (clock_gettime(CLOCK_REALTIME, &now) != 0) {
        closedir(rdir);
        return;
    }
    __int128 now_ns = (__int128)now.tv_sec * 1000000000 + (__int128)now.tv_nsec;
    __int128 ttl_ns = (__int128)ATTACHMENT_TTL_SECS * 1000000000;

    struct dirent *de;
    while ((de = readdir(rdir)) != NULL) {
        const char *dname = de->d_name;
        if (!is_hex32_name(dname)) continue;

        int dir_fd = sys_openat2(root_fd, dname, DIRECTORY_OPEN_FLAGS, 0, RESOLVE_BENEATH_MASK);
        if (dir_fd < 0) continue;

        if (flock(dir_fd, LOCK_EX | LOCK_NB) != 0) {
            close(dir_fd);
            continue;
        }

        struct stat dst;
        if (fstat(dir_fd, &dst) != 0 || !is_private_stat(&dst)) {
            close(dir_fd);
            continue;
        }

        __int128 mod_ns = (__int128)dst.st_mtim.tv_sec * 1000000000 + (__int128)dst.st_mtim.tv_nsec;
        if (now_ns <= mod_ns || (now_ns - mod_ns) <= ttl_ns) {
            close(dir_fd);
            continue;
        }

        int cdup = fcntl(dir_fd, F_DUPFD_CLOEXEC, 0);
        if (cdup < 0) {
            close(dir_fd);
            continue;
        }
        if (lseek(cdup, 0, SEEK_SET) == (off_t)-1) {
            close(cdup);
            close(dir_fd);
            continue;
        }
        DIR *cdir = fdopendir(cdup);
        if (!cdir) {
            close(cdup);
            close(dir_fd);
            continue;
        }

        size_t child_count = 0;
        char child_name[256];
        child_name[0] = '\0';
        bool read_err = false;

        for (;;) {
            errno = 0;
            struct dirent *cde = readdir(cdir);
            if (!cde) {
                if (errno != 0) read_err = true;
                break;
            }
            if (strcmp(cde->d_name, ".") == 0 || strcmp(cde->d_name, "..") == 0) continue;
            if (child_count == 0) {
                size_t cl = strlen(cde->d_name);
                if (cl >= sizeof(child_name)) {
                    read_err = true;
                    break;
                }
                memcpy(child_name, cde->d_name, cl + 1);
            }
            child_count++;
            if (child_count >= 2) break;
        }
        closedir(cdir);

        if (read_err) {
            close(dir_fd);
            continue;
        }

        if (child_count == 0) {
            if (same_entry(root_fd, dname, dir_fd)) {
                unlinkat(root_fd, dname, AT_REMOVEDIR);
            }
            close(dir_fd);
            continue;
        }

        if (child_count != 1) {
            close(dir_fd);
            continue;
        }

        int ffd = sys_openat2(dir_fd, child_name, O_RDONLY | O_NONBLOCK | O_CLOEXEC, 0, RESOLVE_BENEATH_MASK);
        if (ffd < 0) {
            close(dir_fd);
            continue;
        }

        struct stat fst;
        mode_t perms = 0;
        bool cleanable = (fstat(ffd, &fst) == 0) &&
                         S_ISREG(fst.st_mode) &&
                         fst.st_uid == geteuid() &&
                         fst.st_nlink == 1 &&
                         ((perms = (fst.st_mode & 0777)) == 0400 || perms == 0600) &&
                         (uint64_t)fst.st_size <= ATTACHMENT_LIMIT;

        if (!cleanable) {
            close(ffd);
            close(dir_fd);
            continue;
        }

        if (same_entry(dir_fd, child_name, ffd)) {
            unlinkat(dir_fd, child_name, 0);
        }
        close(ffd);

        if (same_entry(root_fd, dname, dir_fd)) {
            unlinkat(root_fd, dname, AT_REMOVEDIR);
        }
        close(dir_fd);
    }

    closedir(rdir);
}

static bool valid_generation_uuid(const char *g) {
    if (!g || strlen(g) != 36) return false;
    for (size_t i = 0; i < 36; i++) {
        unsigned char c = (unsigned char)g[i];
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (c != '-') return false;
        } else {
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
        }
    }
    return true;
}

static bool utf8_next_cp(const uint8_t *s, size_t len, size_t *pos, uint32_t *cp_out) {
    size_t i = *pos;
    if (i >= len) return false;
    uint8_t c = s[i];
    if (c < 0x80U) {
        *cp_out = c;
        *pos = i + 1;
        return true;
    }
    size_t need = 0;
    uint32_t cp = 0;
    uint32_t min_cp = 0;
    if ((c & 0xE0U) == 0xC0U) {
        need = 2;
        cp = c & 0x1FU;
        min_cp = 0x80U;
    } else if ((c & 0xF0U) == 0xE0U) {
        need = 3;
        cp = c & 0x0FU;
        min_cp = 0x800U;
    } else if ((c & 0xF8U) == 0xF0U) {
        need = 4;
        cp = c & 0x07U;
        min_cp = 0x10000U;
    } else {
        return false;
    }
    if (i + need > len) return false;
    for (size_t k = 1; k < need; k++) {
        if ((s[i + k] & 0xC0U) != 0x80U) return false;
        cp = (cp << 6) | (uint32_t)(s[i + k] & 0x3FU);
    }
    if (cp < min_cp || cp > 0x10FFFFU || (cp >= 0xD800U && cp <= 0xDFFFU)) return false;
    *cp_out = cp;
    *pos = i + need;
    return true;
}

static bool valid_attachment_name(const char *name) {
    if (!name) return false;
    size_t len = strlen(name);
    if (len == 0 || len > 255) return false;
    if (strcmp(name, ".") == 0 || strcmp(name, "..") == 0) return false;
    size_t pos = 0;
    while (pos < len) {
        uint32_t cp = 0;
        if (!utf8_next_cp((const uint8_t *)name, len, &pos, &cp)) return false;
        if (cp <= 0x1FU || (cp >= 0x7FU && cp <= 0x9FU) || cp == '/' || cp == '\\') {
            return false;
        }
    }
    return true;
}

static bool valid_hex64(const char *digest, char out_lower[65]) {
    if (!digest || strlen(digest) != 64) return false;
    for (size_t i = 0; i < 64; i++) {
        unsigned char c = (unsigned char)digest[i];
        if (!is_ascii_hex(c)) return false;
        if (c >= 'A' && c <= 'F') c = (unsigned char)(c + ('a' - 'A'));
        out_lower[i] = (char)c;
    }
    out_lower[64] = '\0';
    return true;
}

AttachmentPending *attachment_begin(const char *root_path, const char *id, const char *generation,
                                    const char *name, uint64_t length, const char *digest, char **err_out) {
    if (err_out) *err_out = NULL;
    char lower_digest[65];
    size_t id_len = id ? strlen(id) : 0;

    if (!root_path ||
        !valid_generation_uuid(generation) ||
        !id || id_len == 0 || id_len > 160 ||
        !rapier_utf8_valid((const uint8_t *)id, id_len, NULL, NULL) ||
        !valid_attachment_name(name) ||
        length > ATTACHMENT_LIMIT ||
        !valid_hex64(digest, lower_digest)) {
        if (err_out) *err_out = rapier_strdup("invalid attachment transfer");
        return NULL;
    }

    int root_fd = attachment_private_directory(root_path, err_out);
    if (root_fd < 0) return NULL;

    attachment_clean_expired(root_fd);

    char dir_name[33];
    rapier_random_hex(16, dir_name);
    if (mkdirat(root_fd, dir_name, 0700) != 0) {
        int e = errno;
        close(root_fd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return NULL;
    }

    int directory_fd = sys_openat2(root_fd, dir_name, DIRECTORY_OPEN_FLAGS, 0, RESOLVE_BENEATH_MASK);
    if (directory_fd < 0) {
        int e = errno;
        close(root_fd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return NULL;
    }

    if (flock(directory_fd, LOCK_EX | LOCK_NB) != 0) {
        int e = errno;
        if (same_entry(root_fd, dir_name, directory_fd)) {
            unlinkat(root_fd, dir_name, AT_REMOVEDIR);
        }
        close(directory_fd);
        close(root_fd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return NULL;
    }

    int file_fd = sys_openat2(directory_fd, name,
                              O_RDWR | O_CREAT | O_EXCL | O_CLOEXEC,
                              0600, RESOLVE_BENEATH_MASK);
    if (file_fd < 0) {
        int e = errno;
        if (same_entry(root_fd, dir_name, directory_fd)) {
            unlinkat(root_fd, dir_name, AT_REMOVEDIR);
        }
        close(directory_fd);
        close(root_fd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return NULL;
    }

    AttachmentPending *p = (AttachmentPending *)calloc(1, sizeof(AttachmentPending));
    if (!p) {
        unlinkat(directory_fd, name, 0);
        unlinkat(root_fd, dir_name, AT_REMOVEDIR);
        close(file_fd);
        close(directory_fd);
        close(root_fd);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return NULL;
    }

    p->id = rapier_strdup(id);
    p->generation = rapier_strdup(generation);
    p->root_fd = root_fd;
    p->directory_fd = directory_fd;
    p->directory_name = rapier_strdup(dir_name);
    p->name = rapier_strdup(name);
    p->file_fd = file_fd;
    p->length = length;
    memcpy(p->digest, lower_digest, 65);
    p->received = 0;
    p->sequence = 0;
    p->sealed = false;
    p->retained = false;
    p->guard_name = NULL;
    p->guard_fd = -1;

    if (!p->id || !p->generation || !p->directory_name || !p->name) {
        attachment_free(p);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return NULL;
    }
    return p;
}

bool attachment_append(AttachmentPending *p, const char *id, uint64_t sequence,
                       const uint8_t *bytes, size_t bytes_len, uint64_t *received_out, char **err_out) {
    if (received_out) *received_out = 0;
    if (err_out) *err_out = NULL;

    if (!p || p->sealed || !id || strcmp(id, p->id) != 0 ||
        sequence != p->sequence || !bytes || bytes_len == 0 ||
        bytes_len > ATTACHMENT_CHUNK ||
        p->received + (uint64_t)bytes_len > p->length) {
        if (err_out) *err_out = rapier_strdup("invalid attachment chunk");
        return false;
    }

    size_t done = 0;
    while (done < bytes_len) {
        ssize_t n = write(p->file_fd, bytes + done, bytes_len - done);
        if (n < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            if (err_out) *err_out = rapier_strdup(strerror(e));
            return false;
        }
        done += (size_t)n;
    }

    p->received += (uint64_t)bytes_len;
    p->sequence += 1;
    if (received_out) *received_out = p->received;
    return true;
}

int attachment_seal(AttachmentPending *p, char **err_out) {
    if (err_out) *err_out = NULL;
    if (!p || p->sealed) {
        if (err_out) *err_out = rapier_strdup("attachment transfer is closed");
        return -1;
    }
    if (p->received != p->length) {
        if (err_out) *err_out = rapier_strdup("the attachment transfer is incomplete");
        return -1;
    }

    if (fsync(p->file_fd) != 0) {
        int e = errno;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }
    if (lseek(p->file_fd, 0, SEEK_SET) == (off_t)-1) {
        int e = errno;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }

    uint8_t *buffer = (uint8_t *)malloc(ATTACHMENT_CHUNK);
    if (!buffer) {
        if (err_out) *err_out = rapier_strdup("out of memory");
        return -1;
    }

    Sha256Ctx ctx;
    sha256_init(&ctx);
    uint64_t total = 0;
    for (;;) {
        ssize_t n = read(p->file_fd, buffer, ATTACHMENT_CHUNK);
        if (n < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            free(buffer);
            if (err_out) *err_out = rapier_strdup(strerror(e));
            return -1;
        }
        if (n == 0) break;
        total += (uint64_t)n;
        if (total > p->length) {
            free(buffer);
            if (err_out) *err_out = rapier_strdup("the attachment changed");
            return -1;
        }
        sha256_update(&ctx, buffer, (size_t)n);
    }
    free(buffer);

    uint8_t raw_digest[32];
    char hex_digest[65];
    sha256_final(&ctx, raw_digest);
    hex_encode_bytes(raw_digest, 32, hex_digest);

    if (total != p->length || strcmp(hex_digest, p->digest) != 0) {
        if (err_out) *err_out = rapier_strdup("the copied attachment does not match its bytes");
        return -1;
    }

    struct stat metadata;
    if (fstat(p->file_fd, &metadata) != 0) {
        int e = errno;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }
    if (!S_ISREG(metadata.st_mode) || metadata.st_nlink != 1 || !same_entry(p->directory_fd, p->name, p->file_fd)) {
        if (err_out) *err_out = rapier_strdup("the attachment changed");
        return -1;
    }

    if (fchmod(p->file_fd, 0400) != 0) {
        int e = errno;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }

    int read_fd = sys_openat2(p->directory_fd, p->name, O_RDONLY | O_CLOEXEC, 0, RESOLVE_BENEATH_MASK);
    if (read_fd < 0) {
        int e = errno;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }

    struct stat after;
    if (fstat(read_fd, &after) != 0) {
        int e = errno;
        close(read_fd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }
    if (metadata.st_dev != after.st_dev || metadata.st_ino != after.st_ino || after.st_nlink != 1) {
        close(read_fd);
        if (err_out) *err_out = rapier_strdup("the attachment changed");
        return -1;
    }

    int cloned = fcntl(read_fd, F_DUPFD_CLOEXEC, 0);
    if (cloned < 0) {
        int e = errno;
        close(read_fd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }
    close(p->file_fd);
    p->file_fd = cloned;

    if (p->guard_fd < 0 || !p->guard_name) {
        char ghex[33];
        rapier_random_hex(16, ghex);
        char *gname = rapier_fmt(".retain-%s", ghex);
        if (!gname) {
            close(read_fd);
            if (err_out) *err_out = rapier_strdup("out of memory");
            return -1;
        }
        int gfd = sys_openat2(p->directory_fd, gname,
                              O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC,
                              0600, RESOLVE_BENEATH_MASK);
        if (gfd < 0) {
            int e = errno;
            free(gname);
            close(read_fd);
            if (err_out) *err_out = rapier_strdup(strerror(e));
            return -1;
        }
        free(p->guard_name);
        if (p->guard_fd >= 0) close(p->guard_fd);
        p->guard_name = gname;
        p->guard_fd = gfd;
    }

    if (fsync(p->guard_fd) != 0) {
        int e = errno;
        close(read_fd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }
    if (fsync(p->directory_fd) != 0) {
        int e = errno;
        close(read_fd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return -1;
    }

    p->sealed = true;
    return read_fd;
}

static void remove_retention_guard(const AttachmentPending *p) {
    if (p->guard_name && p->guard_fd >= 0) {
        if (same_entry(p->directory_fd, p->guard_name, p->guard_fd)) {
            unlinkat(p->directory_fd, p->guard_name, 0);
        }
    }
}

void attachment_retain(AttachmentPending *p) {
    if (!p || !p->sealed) return;
    p->retained = true;
    struct timespec ts[2];
    ts[0].tv_sec = 0;
    ts[0].tv_nsec = UTIME_OMIT;
    if (clock_gettime(CLOCK_REALTIME, &ts[1]) == 0 &&
        futimens(p->directory_fd, ts) == 0 &&
        fsync(p->directory_fd) == 0) {
        remove_retention_guard(p);
    }
}

void attachment_preserve(AttachmentPending *p) {
    if (p && p->sealed) {
        p->retained = true;
    }
}

void attachment_free(AttachmentPending *p) {
    if (!p) return;
    if (!p->retained) {
        remove_retention_guard(p);
        if (p->name && p->file_fd >= 0 && same_entry(p->directory_fd, p->name, p->file_fd)) {
            unlinkat(p->directory_fd, p->name, 0);
        }
        if (p->directory_name && p->directory_fd >= 0 && same_entry(p->root_fd, p->directory_name, p->directory_fd)) {
            unlinkat(p->root_fd, p->directory_name, AT_REMOVEDIR);
        }
    }
    if (p->guard_fd >= 0) close(p->guard_fd);
    if (p->file_fd >= 0) close(p->file_fd);
    if (p->directory_fd >= 0) close(p->directory_fd);
    if (p->root_fd >= 0) close(p->root_fd);
    free(p->guard_name);
    free(p->name);
    free(p->directory_name);
    free(p->generation);
    free(p->id);
    free(p);
}
