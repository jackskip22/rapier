#define _GNU_SOURCE

#include "files.h"
#include "app_env.h"
#include "buf.h"
#include "sha256.h"
#include <errno.h>
#include <fcntl.h>
#include <linux/openat2.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/xattr.h>
#include <unistd.h>

static const int64_t LOCAL_FILESYSTEMS[5] = {
    0xEF53LL,
    0x58465342LL,
    0x9123683ELL,
    0x01021994LL,
    0x794C7630LL
};

bool files_is_local_fs_magic(int64_t f_type) {
    for (size_t i = 0; i < 5; i++) {
        if (LOCAL_FILESYSTEMS[i] == f_type) return true;
    }
    return false;
}

bool files_read_document_cb(FilesReadFn fn, void *ctx, uint8_t **out_data, size_t *out_len, char **err_out) {
    if (out_data) *out_data = NULL;
    if (out_len) *out_len = 0;
    if (err_out) *err_out = NULL;
    if (!fn) {
        if (err_out) *err_out = rapier_strdup("invalid reader");
        return false;
    }

    Buf b;
    buf_init(&b);
    size_t limit = (size_t)(RAPIER_MAX_DOCUMENT + 1ULL);
    uint8_t chunk[65536];

    while (b.len < limit) {
        size_t rem = limit - b.len;
        size_t want = rem < sizeof(chunk) ? rem : sizeof(chunk);
        char *cb_err = NULL;
        ssize_t n = fn(ctx, chunk, want, &cb_err);
        if (n < 0) {
            int e = errno ? errno : EIO;
            buf_free(&b);
            if (err_out) {
                *err_out = cb_err ? cb_err : rapier_strdup(strerror(e));
            } else {
                free(cb_err);
            }
            return false;
        }
        free(cb_err);
        if (n == 0) break;
        size_t got = (size_t)n;
        if (got > want) got = want;
        if (!buf_push_bytes(&b, chunk, got)) {
            buf_free(&b);
            if (err_out) *err_out = rapier_strdup("out of memory");
            return false;
        }
    }

    if ((uint64_t)b.len > RAPIER_MAX_DOCUMENT) {
        buf_free(&b);
        if (err_out) *err_out = rapier_strdup("the file is larger than 64 MiB");
        return false;
    }

    size_t final_len = b.len;
    uint8_t *detached = (uint8_t *)buf_detach(&b);
    if (!detached) {
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }
    if (out_data) *out_data = detached;
    else free(detached);
    if (out_len) *out_len = final_len;
    return true;
}

static ssize_t fd_reader_cb(void *ctx, uint8_t *buf, size_t len, char **err_out) {
    int fd = *(const int *)ctx;
    for (;;) {
        ssize_t n = read(fd, buf, len);
        if (n < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            if (err_out) *err_out = rapier_strdup(strerror(e));
            errno = e;
            return -1;
        }
        return n;
    }
}

bool files_read_document_fd(int fd, uint8_t **out_data, size_t *out_len, char **err_out) {
    int fd_copy = fd;
    return files_read_document_cb(fd_reader_cb, &fd_copy, out_data, out_len, err_out);
}

void files_sha256(const uint8_t *data, size_t len, char out_hex[65]) {
    sha256_hex(data ? (const void *)data : (const void *)"", len, out_hex);
}

typedef struct {
    const char *ptr;
    size_t len;
} Slice;

char *files_normalize(const char *path) {
    if (!path) return rapier_strdup("/");
    Slice *stack = NULL;
    size_t depth = 0;
    size_t cap = 0;

    size_t i = 0;
    size_t n = strlen(path);
    while (i < n) {
        while (i < n && path[i] == '/') i++;
        if (i >= n) break;
        size_t start = i;
        while (i < n && path[i] != '/') i++;
        size_t slen = i - start;
        const char *seg = path + start;

        if (slen == 1 && seg[0] == '.') {
            continue;
        }
        if (slen == 2 && seg[0] == '.' && seg[1] == '.') {
            if (depth > 0) depth--;
            continue;
        }
        if (depth == cap) {
            size_t ncap = cap ? cap * 2 : 16;
            Slice *ns = (Slice *)realloc(stack, ncap * sizeof(Slice));
            if (!ns) {
                free(stack);
                return NULL;
            }
            stack = ns;
            cap = ncap;
        }
        stack[depth].ptr = seg;
        stack[depth].len = slen;
        depth++;
    }

    if (depth == 0) {
        free(stack);
        return rapier_strdup("/");
    }

    Buf out;
    buf_init(&out);
    for (size_t k = 0; k < depth; k++) {
        if (!buf_push_char(&out, '/') || !buf_push_bytes(&out, stack[k].ptr, stack[k].len)) {
            buf_free(&out);
            free(stack);
            return NULL;
        }
    }
    free(stack);
    return buf_detach(&out);
}

static void u128_to_hex(__uint128_t v, char out[33]) {
    static const char HEX[] = "0123456789abcdef";
    if (v == 0) {
        out[0] = '0';
        out[1] = '\0';
        return;
    }
    char tmp[32];
    int idx = 0;
    while (v > 0) {
        tmp[idx++] = HEX[(unsigned)(v & 0xFU)];
        v >>= 4;
    }
    for (int i = 0; i < idx; i++) {
        out[i] = tmp[idx - 1 - i];
    }
    out[idx] = '\0';
}

static char *format_generation(const struct stat *st, size_t length, const char *digest) {
    __int128 sec = (__int128)st->st_mtim.tv_sec;
    __int128 nsec = (__int128)st->st_mtim.tv_nsec;
    __int128 mtime_ns = sec * (__int128)1000000000 + nsec;
    char mhex[33];
    u128_to_hex((__uint128_t)mtime_ns, mhex);
    return rapier_fmt("%llx:%llx:%zx:%s:%s",
                      (unsigned long long)st->st_dev,
                      (unsigned long long)st->st_ino,
                      length,
                      mhex,
                      digest ? digest : "");
}

bool files_read_snapshot(const char *path, uint8_t **out_data, size_t *out_len, char **out_generation, char **err_out) {
    if (out_data) *out_data = NULL;
    if (out_len) *out_len = 0;
    if (out_generation) *out_generation = NULL;
    if (err_out) *err_out = NULL;
    if (!path) {
        if (err_out) *err_out = rapier_strdup("invalid path");
        return false;
    }

    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        int e = errno;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }

    struct stat st;
    if (fstat(fd, &st) != 0) {
        int e = errno;
        close(fd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }
    if (!S_ISREG(st.st_mode)) {
        close(fd);
        if (err_out) *err_out = rapier_strdup("not a regular file");
        return false;
    }
    if ((uint64_t)st.st_size > RAPIER_MAX_DOCUMENT) {
        close(fd);
        if (err_out) *err_out = rapier_strdup("the file is larger than 64 MiB");
        return false;
    }

    uint8_t *data = NULL;
    size_t len = 0;
    if (!files_read_document_fd(fd, &data, &len, err_out)) {
        close(fd);
        return false;
    }
    close(fd);

    char digest[65];
    files_sha256(data, len, digest);
    char *gen = format_generation(&st, len, digest);
    if (!gen) {
        free(data);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    if (out_data) *out_data = data;
    else free(data);
    if (out_len) *out_len = len;
    if (out_generation) *out_generation = gen;
    else free(gen);
    return true;
}

char *files_generation_of(const char *path) {
    char *gen = NULL;
    if (files_read_snapshot(path, NULL, NULL, &gen, NULL) && gen) {
        return gen;
    }
    free(gen);
    return rapier_strdup("");
}

char *files_authority_for(const char *path) {
    const char *s = path ? path : "";
    char digest[65];
    files_sha256((const uint8_t *)s, strlen(s), digest);
    return rapier_fmt("linux:%s", digest);
}

static bool fsync_dir_path(const char *dir, int *err_out) {
    int fd = open(dir, O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        if (err_out) *err_out = errno;
        return false;
    }
    if (fsync(fd) != 0) {
        int e = errno;
        close(fd);
        if (err_out) *err_out = e;
        return false;
    }
    close(fd);
    return true;
}

static bool write_all_fd(int fd, const uint8_t *data, size_t len, int *err_out) {
    size_t done = 0;
    while (done < len) {
        ssize_t n = write(fd, data + done, len - done);
        if (n < 0) {
            if (errno == EINTR) continue;
            if (err_out) *err_out = errno;
            return false;
        }
        done += (size_t)n;
    }
    return true;
}

static bool copy_attributes(int src_fd, int dst_fd) {
    char *names = (char *)malloc(65536);
    uint8_t *val = (uint8_t *)malloc(65536);
    if (!names || !val) {
        free(names);
        free(val);
        return false;
    }
    ssize_t size = flistxattr(src_fd, names, 65536);
    if (size < 0) {
        bool ok = (errno == ENOTSUP || errno == EOPNOTSUPP);
        free(names);
        free(val);
        return ok;
    }
    size_t pos = 0;
    size_t total = (size_t)size;
    while (pos < total) {
        const char *name = names + pos;
        size_t rem = total - pos;
        const char *nul = (const char *)memchr(name, '\0', rem);
        size_t nlen = nul ? (size_t)(nul - name) : rem;
        if (!nul) {
            free(names);
            free(val);
            return false;
        }
        pos += nlen + 1;
        if (nlen == 0) continue;
        ssize_t vlen = fgetxattr(src_fd, name, val, 65536);
        if (vlen < 0) {
            free(names);
            free(val);
            return false;
        }
        if (fsetxattr(dst_fd, name, val, (size_t)vlen, 0) != 0) {
            free(names);
            free(val);
            return false;
        }
    }
    free(names);
    free(val);
    return true;
}

static size_t utf8_prefix_limit(const char *s, size_t max_bytes) {
    size_t len = strlen(s);
    size_t i = 0;
    while (i < len) {
        uint8_t c = (uint8_t)s[i];
        size_t step = 0;
        if (c < 0x80U) step = 1;
        else if ((c & 0xE0U) == 0xC0U) step = 2;
        else if ((c & 0xF0U) == 0xE0U) step = 3;
        else if ((c & 0xF8U) == 0xF0U) step = 4;
        else break;
        if (i + step > len || i + step > max_bytes) break;
        bool valid_cont = true;
        for (size_t k = 1; k < step; k++) {
            if (((uint8_t)s[i + k] & 0xC0U) != 0x80U) {
                valid_cont = false;
                break;
            }
        }
        if (!valid_cont) break;
        i += step;
    }
    return i;
}

static void split_parent_and_leaf(const char *target, char **out_folder, char **out_name) {
    size_t len = strlen(target);
    while (len > 1 && target[len - 1] == '/') len--;
    if (len == 1 && target[0] == '/') {
        *out_folder = rapier_strdup("/");
        *out_name = rapier_strdup("");
        return;
    }
    const char *slash = NULL;
    for (size_t i = 0; i < len; i++) {
        if (target[i] == '/') slash = target + i;
    }
    if (!slash) {
        *out_folder = rapier_strdup(".");
        *out_name = rapier_strndup(target, len);
    } else if (slash == target) {
        *out_folder = rapier_strdup("/");
        *out_name = rapier_strndup(target + 1, len - 1);
    } else {
        *out_folder = rapier_strndup(target, (size_t)(slash - target));
        *out_name = rapier_strndup(slash + 1, len - (size_t)(slash - target) - 1);
    }
}

bool files_write_verified(const char *path, const uint8_t *data, size_t len, const char *digest,
                          const char *recovery_dir, char **out_generation, int *err_no_out, char **err_out) {
    if (out_generation) *out_generation = NULL;
    if (err_no_out) *err_no_out = 0;
    if (err_out) *err_out = NULL;

    if (!path || !digest) {
        if (err_out) *err_out = rapier_strdup("invalid arguments");
        return false;
    }

    char *resolved = realpath(path, NULL);
    char *target = resolved ? resolved : rapier_strdup(path);
    if (!target) {
        if (err_no_out) *err_no_out = ENOMEM;
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    char *folder = NULL;
    char *name = NULL;
    split_parent_and_leaf(target, &folder, &name);
    if (!folder || !name) {
        free(folder);
        free(name);
        free(target);
        if (err_no_out) *err_no_out = ENOMEM;
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    int orig_fd = open(target, O_RDONLY | O_CLOEXEC);
    bool has_orig = false;
    struct stat orig_st;
    memset(&orig_st, 0, sizeof(orig_st));
    bool has_mode = false;
    mode_t orig_mode = 0666;

    if (orig_fd >= 0) {
        has_orig = true;
        if (fstat(orig_fd, &orig_st) != 0) {
            int e = errno;
            close(orig_fd);
            free(folder);
            free(name);
            free(target);
            if (err_no_out) *err_no_out = e;
            if (err_out) *err_out = rapier_strdup(strerror(e));
            return false;
        }
        has_mode = true;
        orig_mode = orig_st.st_mode & 07777;
    } else if (errno != ENOENT) {
        int e = errno;
        free(folder);
        free(name);
        free(target);
        if (err_no_out) *err_no_out = e;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }

    size_t short_len = utf8_prefix_limit(name, 100);
    char hex6[13];
    rapier_random_hex(6, hex6);
    char *staged_name = rapier_fmt(".%.*s.%s.rapier-save", (int)short_len, name, hex6);
    char *staged = staged_name ? rapier_path_join(folder, staged_name) : NULL;
    char *staged_parent = rapier_strdup(folder);

    if (!staged_name || !staged || !staged_parent) {
        if (orig_fd >= 0) close(orig_fd);
        free(staged_name);
        free(staged);
        free(staged_parent);
        free(folder);
        free(name);
        free(target);
        if (err_no_out) *err_no_out = ENOMEM;
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    bool in_place = (has_orig && orig_st.st_nlink > 1);
    bool keep_staged = false;
    bool staged_created = false;
    int fail_errno = 0;
    char *fail_msg = NULL;

    int sfd = open(staged, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, has_mode ? orig_mode : 0666);
    if (sfd < 0) {
        int oe = errno;
        if ((oe == EACCES || oe == EPERM) && has_orig && recovery_dir && recovery_dir[0]) {
            if (!rapier_mkdir_p(recovery_dir, 0700)) {
                fail_errno = errno ? errno : EACCES;
                fail_msg = rapier_strdup(strerror(fail_errno));
            } else {
                struct stat rec_st;
                if (lstat(recovery_dir, &rec_st) != 0) {
                    fail_errno = errno;
                    fail_msg = rapier_strdup(strerror(fail_errno));
                } else if (!S_ISDIR(rec_st.st_mode) || rec_st.st_uid != geteuid() || (rec_st.st_mode & 0077) != 0) {
                    fail_errno = 0;
                    fail_msg = rapier_strdup("the save recovery folder is not private");
                } else {
                    char *new_staged = rapier_path_join(recovery_dir, staged_name);
                    char *new_parent = rapier_strdup(recovery_dir);
                    if (!new_staged || !new_parent) {
                        free(new_staged);
                        free(new_parent);
                        fail_errno = ENOMEM;
                        fail_msg = rapier_strdup("out of memory");
                    } else {
                        free(staged);
                        free(staged_parent);
                        staged = new_staged;
                        staged_parent = new_parent;
                        in_place = true;
                        sfd = open(staged, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
                        if (sfd < 0) {
                            fail_errno = errno;
                            fail_msg = rapier_strdup(strerror(fail_errno));
                        } else {
                            staged_created = true;
                        }
                    }
                }
            }
        } else {
            fail_errno = oe;
            fail_msg = rapier_strdup(strerror(oe));
        }
    } else {
        staged_created = true;
    }

    if (sfd >= 0) {
        int we = 0;
        if (!write_all_fd(sfd, data, len, &we)) {
            fail_errno = we;
            fail_msg = rapier_strdup(strerror(we));
            close(sfd);
            sfd = -1;
        }
    }

    if (sfd >= 0 && !in_place) {
        if (has_mode && fchmod(sfd, orig_mode) != 0) {
            fail_errno = errno;
            fail_msg = rapier_strdup(strerror(fail_errno));
            close(sfd);
            sfd = -1;
        } else if (has_orig) {
            if (!copy_attributes(orig_fd, sfd)) {
                in_place = true;
            }
        }
    }

    if (sfd >= 0) {
        if (fsync(sfd) != 0) {
            fail_errno = errno;
            fail_msg = rapier_strdup(strerror(fail_errno));
        }
        close(sfd);
        sfd = -1;
    }

    if (!fail_msg) {
        size_t rlen = 0;
        uint8_t *rbuf = rapier_read_file(staged, &rlen);
        if (!rbuf) {
            fail_errno = errno ? errno : EIO;
            fail_msg = rapier_strdup(strerror(fail_errno));
        } else {
            char shex[65];
            files_sha256(rbuf, rlen, shex);
            free(rbuf);
            if (strcmp(shex, digest) != 0) {
                fail_errno = 0;
                fail_msg = rapier_strdup("the staged bytes do not match the document");
            }
        }
    }

    if (!fail_msg) {
        if (in_place) {
            int de = 0;
            if (!fsync_dir_path(staged_parent, &de)) {
                fail_errno = de;
                fail_msg = rapier_strdup(strerror(de));
            } else {
                int in_err = 0;
                char *in_msg = NULL;
                int tfd = open(target, O_WRONLY | O_CLOEXEC);
                if (tfd < 0) {
                    in_err = errno;
                    in_msg = rapier_strdup(strerror(in_err));
                } else {
                    struct stat held;
                    if (fstat(tfd, &held) != 0) {
                        in_err = errno;
                        in_msg = rapier_strdup(strerror(in_err));
                    } else if (!has_orig || orig_st.st_dev != held.st_dev || orig_st.st_ino != held.st_ino) {
                        in_err = 0;
                        in_msg = rapier_strdup("the file changed before writing");
                    } else if (!write_all_fd(tfd, data, len, &in_err)) {
                        in_msg = rapier_strdup(strerror(in_err));
                    } else if (ftruncate(tfd, (off_t)len) != 0) {
                        in_err = errno;
                        in_msg = rapier_strdup(strerror(in_err));
                    } else if (fsync(tfd) != 0) {
                        in_err = errno;
                        in_msg = rapier_strdup(strerror(in_err));
                    }
                    close(tfd);
                    if (!in_msg) {
                        uint8_t *actual = NULL;
                        size_t actual_len = 0;
                        char *snap_err = NULL;
                        if (!files_read_snapshot(target, &actual, &actual_len, NULL, &snap_err)) {
                            in_err = errno;
                            in_msg = snap_err ? snap_err : rapier_strdup("read failed");
                        } else {
                            char ahex[65];
                            files_sha256(actual, actual_len, ahex);
                            free(actual);
                            if (strcmp(ahex, digest) != 0) {
                                in_err = 0;
                                in_msg = rapier_strdup("the saved file does not match the document");
                            }
                        }
                    }
                }

                if (in_msg) {
                    keep_staged = true;
                    fail_errno = in_err;
                    fail_msg = rapier_fmt("%s; the saved text is kept in %s", in_msg, staged);
                    free(in_msg);
                } else {
                    if (unlink(staged) != 0) {
                        fail_errno = errno;
                        fail_msg = rapier_strdup(strerror(fail_errno));
                    } else {
                        staged_created = false;
                        if (!fsync_dir_path(staged_parent, &de)) {
                            fail_errno = de;
                            fail_msg = rapier_strdup(strerror(de));
                        }
                    }
                }
            }
        } else {
            if (rename(staged, target) != 0) {
                fail_errno = errno;
                fail_msg = rapier_strdup(strerror(fail_errno));
            } else {
                staged_created = false;
            }
        }
    }

    if (orig_fd >= 0) close(orig_fd);

    if (fail_msg) {
        if (staged_created && !keep_staged) {
            unlink(staged);
        }
        free(staged_name);
        free(staged);
        free(staged_parent);
        free(folder);
        free(name);
        free(target);
        if (err_no_out) *err_no_out = fail_errno;
        if (err_out) *err_out = fail_msg;
        else free(fail_msg);
        return false;
    }

    free(staged_name);
    free(staged);
    free(staged_parent);
    free(name);

    int fde = 0;
    if (!fsync_dir_path(folder, &fde)) {
        free(folder);
        free(target);
        if (err_no_out) *err_no_out = fde;
        if (err_out) *err_out = rapier_strdup(strerror(fde));
        return false;
    }
    free(folder);

    uint8_t *written = NULL;
    size_t written_len = 0;
    char *gen = NULL;
    char *snap_err = NULL;
    if (!files_read_snapshot(target, &written, &written_len, &gen, &snap_err)) {
        int se = errno;
        free(target);
        if (err_no_out) *err_no_out = se;
        if (err_out) *err_out = snap_err ? snap_err : rapier_strdup("read failed");
        else free(snap_err);
        return false;
    }
    free(target);

    char whex[65];
    files_sha256(written, written_len, whex);
    free(written);
    if (strcmp(whex, digest) != 0) {
        free(gen);
        if (err_out) *err_out = rapier_strdup("the saved file does not match the document");
        return false;
    }

    if (out_generation) *out_generation = gen;
    else free(gen);
    return true;
}

static int sys_openat2_dir(const char *path) {
    struct open_how how;
    memset(&how, 0, sizeof(how));
    how.flags = O_RDONLY | O_DIRECTORY | O_CLOEXEC;
    how.resolve = RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS;
    int fd;
    do {
        fd = (int)syscall(SYS_openat2, AT_FDCWD, path, &how, sizeof(how));
    } while (fd < 0 && errno == EINTR);
    return fd;
}

bool files_write_new_copy(const char *path, const uint8_t *data, size_t len, const char *digest,
                          char **out_generation, int *err_no_out, char **err_out) {
    if (out_generation) *out_generation = NULL;
    if (err_no_out) *err_no_out = 0;
    if (err_out) *err_out = NULL;

    if (!path || !digest) {
        if (err_out) *err_out = rapier_strdup("invalid arguments");
        return false;
    }

    char *absolute = files_normalize(path);
    if (!absolute) {
        if (err_no_out) *err_no_out = ENOMEM;
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }
    if (strcmp(absolute, "/") == 0) {
        free(absolute);
        if (err_out) *err_out = rapier_strdup("no file name");
        return false;
    }

    char *slash = strrchr(absolute, '/');
    const char *name = slash ? (slash + 1) : absolute;
    if (!name[0]) {
        free(absolute);
        if (err_out) *err_out = rapier_strdup("no file name");
        return false;
    }

    char *parent_path = (slash == absolute) ? rapier_strdup("/") : rapier_strndup(absolute, (size_t)(slash - absolute));
    if (!parent_path) {
        free(absolute);
        if (err_no_out) *err_no_out = ENOMEM;
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    int parent_fd = sys_openat2_dir(parent_path);
    if (parent_fd < 0) {
        int e = errno;
        free(parent_path);
        free(absolute);
        if (err_no_out) *err_no_out = e;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }
    free(parent_path);

    struct statfs sfs;
    if (fstatfs(parent_fd, &sfs) != 0) {
        int e = errno;
        close(parent_fd);
        free(absolute);
        if (err_no_out) *err_no_out = e;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }
    if (!files_is_local_fs_magic((int64_t)sfs.f_type)) {
        close(parent_fd);
        free(absolute);
        if (err_out) *err_out = rapier_strdup("filesystem_guarantee_unavailable");
        return false;
    }

    int fd;
    do {
        fd = openat(parent_fd, name, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    } while (fd < 0 && errno == EINTR);

    if (fd < 0) {
        int e = errno;
        close(parent_fd);
        free(absolute);
        if (err_no_out) *err_no_out = e;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }

    int we = 0;
    if (!write_all_fd(fd, data, len, &we) || fsync(fd) != 0 || fsync(parent_fd) != 0) {
        int e = we ? we : errno;
        close(fd);
        close(parent_fd);
        free(absolute);
        if (err_no_out) *err_no_out = e;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }

    size_t want = len + 1;
    uint8_t *actual = (uint8_t *)malloc(want);
    if (!actual) {
        close(fd);
        close(parent_fd);
        free(absolute);
        if (err_no_out) *err_no_out = ENOMEM;
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    size_t got = 0;
    while (got < want) {
        ssize_t n = pread(fd, actual + got, want - got, (off_t)got);
        if (n < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            free(actual);
            close(fd);
            close(parent_fd);
            free(absolute);
            if (err_no_out) *err_no_out = e;
            if (err_out) *err_out = rapier_strdup(strerror(e));
            return false;
        }
        if (n == 0) break;
        got += (size_t)n;
    }

    struct stat held;
    struct stat named;
    if (fstat(fd, &held) != 0 || fstatat(parent_fd, name, &named, AT_SYMLINK_NOFOLLOW) != 0) {
        int e = errno;
        free(actual);
        close(fd);
        close(parent_fd);
        free(absolute);
        if (err_no_out) *err_no_out = e;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }

    close(fd);
    close(parent_fd);
    free(absolute);

    char ahex[65];
    files_sha256(actual, got, ahex);
    free(actual);

    if (held.st_dev != named.st_dev || held.st_ino != named.st_ino || strcmp(ahex, digest) != 0) {
        if (err_out) *err_out = rapier_strdup("copy_changed_during_write");
        return false;
    }

    char *gen = format_generation(&held, got, digest);
    if (!gen) {
        if (err_no_out) *err_no_out = ENOMEM;
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }
    if (out_generation) *out_generation = gen;
    else free(gen);
    return true;
}

static bool is_ws_char(unsigned char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f';
}

static bool paths_same_trimmed(const char *a, const char *b) {
    size_t la = strlen(a);
    size_t lb = strlen(b);
    while (la > 1 && a[la - 1] == '/') la--;
    while (lb > 1 && b[lb - 1] == '/') lb--;
    return la == lb && memcmp(a, b, la) == 0;
}

char *files_documents_dir(void) {
    char *home = rapier_home();
    if (!home) return NULL;

    const char *xdg = getenv("XDG_CONFIG_HOME");
    char *config = (xdg && xdg[0]) ? rapier_strdup(xdg) : rapier_path_join(home, ".config");
    char *ud_path = config ? rapier_path_join(config, "user-dirs.dirs") : NULL;
    free(config);

    char *found = NULL;
    if (ud_path) {
        size_t flen = 0;
        uint8_t *raw = rapier_read_file(ud_path, &flen);
        free(ud_path);
        if (raw && rapier_utf8_valid(raw, flen, NULL, NULL) && strlen((const char *)raw) == flen) {
            const char *text = (const char *)raw;
            size_t pos = 0;
            while (pos < flen) {
                size_t nl = pos;
                while (nl < flen && text[nl] != '\n') nl++;
                size_t lend = nl;
                if (lend > pos && text[lend - 1] == '\r') lend--;

                size_t s = pos;
                while (s < lend && is_ws_char((unsigned char)text[s])) s++;
                size_t e = lend;
                while (e > s && is_ws_char((unsigned char)text[e - 1])) e--;

                pos = (nl < flen) ? (nl + 1) : flen;

                const char *pfx = "XDG_DOCUMENTS_DIR=";
                size_t plen = strlen(pfx);
                if (e - s >= plen && memcmp(text + s, pfx, plen) == 0) {
                    size_t vs = s + plen;
                    while (vs < e && is_ws_char((unsigned char)text[vs])) vs++;
                    size_t ve = e;
                    while (ve > vs && is_ws_char((unsigned char)text[ve - 1])) ve--;
                    while (vs < ve && text[vs] == '"') vs++;
                    while (ve > vs && text[ve - 1] == '"') ve--;

                    size_t vlen = ve - vs;
                    const char *val = text + vs;
                    char *cand = NULL;
                    if (vlen >= 5 && memcmp(val, "$HOME", 5) == 0) {
                        size_t rs = 5;
                        while (rs < vlen && val[rs] == '/') rs++;
                        char *rest = rapier_strndup(val + rs, vlen - rs);
                        if (rest) {
                            cand = rapier_path_join(home, rest);
                            free(rest);
                        }
                    } else {
                        cand = rapier_strndup(val, vlen);
                    }
                    if (cand) {
                        if (cand[0] == '/' && !paths_same_trimmed(cand, home)) {
                            found = cand;
                            break;
                        }
                        free(cand);
                    }
                }
            }
        }
        free(raw);
    }

    if (found) {
        free(home);
        return found;
    }
    char *def_dir = rapier_path_join(home, "Documents");
    free(home);
    return def_dir;
}

char *files_shown(const char *folder) {
    if (!folder) return rapier_strdup("");
    char *home = rapier_home();
    if (!home) return rapier_strdup(folder);

    size_t hlen = strlen(home);
    while (hlen > 1 && home[hlen - 1] == '/') hlen--;
    if (hlen == 0 || (hlen == 1 && home[0] == '/')) {
        free(home);
        return rapier_strdup(folder);
    }

    if (strncmp(folder, home, hlen) == 0) {
        const char *rest = folder + hlen;
        if (rest[0] == '\0') {
            free(home);
            return rapier_strdup("~");
        }
        if (rest[0] == '/') {
            while (*rest == '/') rest++;
            free(home);
            if (*rest == '\0') return rapier_strdup("~");
            return rapier_fmt("~/%s", rest);
        }
    }

    free(home);
    return rapier_strdup(folder);
}

static char *extract_clean_file_name(const char *name) {
    if (!name || !name[0]) return rapier_strdup("document.md");
    const char *last_ptr = NULL;
    size_t last_len = 0;
    size_t i = 0;
    size_t n = strlen(name);
    while (i < n) {
        while (i < n && name[i] == '/') i++;
        if (i >= n) break;
        size_t start = i;
        while (i < n && name[i] != '/') i++;
        size_t slen = i - start;
        if (slen == 1 && name[start] == '.') continue;
        last_ptr = name + start;
        last_len = slen;
    }
    if (!last_ptr || last_len == 0 ||
        (last_len == 1 && last_ptr[0] == '.') ||
        (last_len == 2 && last_ptr[0] == '.' && last_ptr[1] == '.')) {
        return rapier_strdup("document.md");
    }
    return rapier_strndup(last_ptr, last_len);
}

static bool ends_with_rapier_html_ci(const char *s, size_t len) {
    const char *sfx = ".rapier.html";
    size_t slen = 12;
    if (len < slen) return false;
    const char *tail = s + (len - slen);
    for (size_t i = 0; i < slen; i++) {
        unsigned char c = (unsigned char)tail[i];
        if (c >= 'A' && c <= 'Z') c = (unsigned char)(c + ('a' - 'A'));
        if (c != (unsigned char)sfx[i]) return false;
    }
    return true;
}

char *files_unused_name(const char *folder, const char *name) {
    const char *base_folder = folder ? folder : ".";
    char *clean = extract_clean_file_name(name);
    if (!clean) return NULL;

    char *first = rapier_path_join(base_folder, clean);
    if (!first) {
        free(clean);
        return NULL;
    }
    struct stat st;
    if (lstat(first, &st) != 0) {
        free(clean);
        return first;
    }
    free(first);

    size_t clen = strlen(clean);
    size_t split = clen;
    if (ends_with_rapier_html_ci(clean, clen)) {
        split = clen - 12;
    } else {
        const char *dot = strrchr(clean, '.');
        if (dot && dot > clean) {
            split = (size_t)(dot - clean);
        }
    }

    for (uint64_t n = 2;; n++) {
        char *cand_leaf = rapier_fmt("%.*s (%llu)%s",
                                     (int)split, clean,
                                     (unsigned long long)n,
                                     clean + split);
        if (!cand_leaf) {
            free(clean);
            return NULL;
        }
        char *cand = rapier_path_join(base_folder, cand_leaf);
        free(cand_leaf);
        if (!cand) {
            free(clean);
            return NULL;
        }
        if (lstat(cand, &st) != 0) {
            free(clean);
            return cand;
        }
        free(cand);
    }
}
