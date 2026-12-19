#define _GNU_SOURCE

#include "profile.h"
#include "buf.h"
#include "files.h"
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/un.h>
#include <unistd.h>

static char *read_link_alloc(const char *path, size_t *out_len, int *out_err) {
    if (out_len) *out_len = 0;
    if (out_err) *out_err = 0;
    size_t cap = 256;
    while (cap <= 65536) {
        char *buf = (char *)malloc(cap + 1);
        if (!buf) {
            if (out_err) *out_err = ENOMEM;
            return NULL;
        }
        ssize_t n = readlink(path, buf, cap);
        if (n < 0) {
            int e = errno;
            free(buf);
            if (out_err) *out_err = e;
            return NULL;
        }
        if ((size_t)n < cap) {
            buf[n] = '\0';
            if (out_len) *out_len = (size_t)n;
            return buf;
        }
        free(buf);
        cap *= 2;
    }
    if (out_err) *out_err = ENAMETOOLONG;
    return NULL;
}

static bool parse_positive_pid(const char *s) {
    if (!s || !s[0]) return false;
    size_t i = 0;
    if (s[0] == '+') {
        i = 1;
        if (!s[1]) return false;
    }
    uint64_t val = 0;
    for (; s[i]; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c < '0' || c > '9') return false;
        val = val * 10 + (uint64_t)(c - '0');
        if (val > UINT32_MAX) return false;
    }
    return val > 0;
}

static int connect_unix_path(const char *address, int *err_out) {
    *err_out = 0;
    struct sockaddr_un su;
    memset(&su, 0, sizeof(su));
    su.sun_family = AF_UNIX;

    int parent_fd = -1;
    size_t alen = strlen(address);
    if (alen < sizeof(su.sun_path)) {
        memcpy(su.sun_path, address, alen + 1);
    } else {
        const char *slash = strrchr(address, '/');
        if (!slash) {
            *err_out = ENAMETOOLONG;
            return -1;
        }
        const char *leaf = slash + 1;
        if (!leaf[0]) {
            *err_out = EINVAL;
            return -1;
        }
        char *parent = (slash == address) ? rapier_strdup("/") : rapier_strndup(address, (size_t)(slash - address));
        if (!parent) {
            *err_out = ENOMEM;
            return -1;
        }
        parent_fd = open(parent, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
        int oe = errno;
        free(parent);
        if (parent_fd < 0) {
            *err_out = oe;
            return -1;
        }
        int n = snprintf(su.sun_path, sizeof(su.sun_path), "/proc/self/fd/%d/%s", parent_fd, leaf);
        if (n < 0 || (size_t)n >= sizeof(su.sun_path)) {
            close(parent_fd);
            *err_out = ENAMETOOLONG;
            return -1;
        }
    }

    int sock = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (sock < 0) {
        int se = errno;
        if (parent_fd >= 0) close(parent_fd);
        *err_out = se;
        return -1;
    }

    int rc;
    do {
        rc = connect(sock, (const struct sockaddr *)&su, sizeof(su));
    } while (rc < 0 && errno == EINTR);

    int ce = (rc < 0) ? errno : 0;
    close(sock);
    if (parent_fd >= 0) close(parent_fd);
    *err_out = ce;
    return rc;
}

static bool try_release_for_host(const char *profile_dir, const char *hostname) {
    if (!profile_dir || !hostname) return false;

    int dir_fd = open(profile_dir, O_RDONLY | O_CLOEXEC);
    if (dir_fd < 0) return false;

    struct statfs sfs;
    if (fstatfs(dir_fd, &sfs) != 0) {
        close(dir_fd);
        return false;
    }
    close(dir_fd);

    if (!files_is_local_fs_magic((int64_t)sfs.f_type)) {
        return false;
    }

    char *lock_path = rapier_path_join(profile_dir, "SingletonLock");
    if (!lock_path) return false;

    size_t target_len = 0;
    int lock_err = 0;
    char *target = read_link_alloc(lock_path, &target_len, &lock_err);
    if (!target) {
        free(lock_path);
        return false;
    }

    if (strlen(target) != target_len ||
        !rapier_utf8_valid((const uint8_t *)target, target_len, NULL, NULL)) {
        free(target);
        free(lock_path);
        return false;
    }

    const char *dash = strrchr(target, '-');
    if (!dash) {
        free(target);
        free(lock_path);
        return false;
    }

    size_t host_len = (size_t)(dash - target);
    const char *pid_str = dash + 1;
    if (host_len == 0 ||
        (strlen(hostname) == host_len && memcmp(target, hostname, host_len) == 0) ||
        !parse_positive_pid(pid_str)) {
        free(target);
        free(lock_path);
        return false;
    }

    struct stat identity;
    if (lstat(lock_path, &identity) != 0) {
        free(target);
        free(lock_path);
        return false;
    }

    char *socket_path = rapier_path_join(profile_dir, "SingletonSocket");
    if (!socket_path) {
        free(target);
        free(lock_path);
        return false;
    }

    size_t sock_target_len = 0;
    int sock_err = 0;
    char *sock_target = read_link_alloc(socket_path, &sock_target_len, &sock_err);
    char *address = NULL;
    if (sock_target) {
        if (sock_target[0] == '/') {
            address = sock_target;
        } else {
            address = rapier_path_join(profile_dir, sock_target);
            free(sock_target);
        }
        if (!address) {
            free(socket_path);
            free(target);
            free(lock_path);
            return false;
        }
    } else if (sock_err == ENOENT) {
        address = NULL;
    } else if (sock_err == EINVAL) {
        address = rapier_strdup(socket_path);
        if (!address) {
            free(socket_path);
            free(target);
            free(lock_path);
            return false;
        }
    } else {
        free(socket_path);
        free(target);
        free(lock_path);
        return false;
    }
    free(socket_path);

    if (address) {
        int conn_err = 0;
        int rc = connect_unix_path(address, &conn_err);
        free(address);
        if (rc == 0) {
            free(target);
            free(lock_path);
            return false;
        }
        if (conn_err != ENOENT && conn_err != ECONNREFUSED) {
            free(target);
            free(lock_path);
            return false;
        }
    }

    struct stat current;
    if (lstat(lock_path, &current) != 0) {
        free(target);
        free(lock_path);
        return false;
    }

    size_t cur_len = 0;
    char *cur_target = read_link_alloc(lock_path, &cur_len, NULL);
    if (!cur_target ||
        current.st_ino != identity.st_ino ||
        current.st_dev != identity.st_dev ||
        cur_len != target_len ||
        memcmp(cur_target, target, target_len) != 0) {
        free(cur_target);
        free(target);
        free(lock_path);
        return false;
    }
    free(cur_target);
    free(target);

    bool unlinked = (unlink(lock_path) == 0);
    free(lock_path);
    return unlinked;
}

bool profile_release_for_host(const char *profile_dir, const char *hostname, bool *released_out) {
    bool released = try_release_for_host(profile_dir, hostname);
    if (released_out) *released_out = released;
    return true;
}

bool profile_release_foreign_lock(const char *profile_dir, bool *released_out, int *err_no_out) {
    if (released_out) *released_out = false;
    if (err_no_out) *err_no_out = 0;
    char name[257];
    memset(name, 0, sizeof(name));
    if (gethostname(name, 256) != 0) {
        return true;
    }
    name[256] = '\0';
    return profile_release_for_host(profile_dir, name, released_out);
}
