#define _GNU_SOURCE

#include "payload.h"
#include "app_env.h"
#include "buf.h"
#include "json.h"
#include "note_shortcuts.h"
#include "sha256.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include <zlib.h>

#ifndef RAPIER_VERSION
#define RAPIER_VERSION "0.0.0"
#endif

#ifdef RAPIER_PAYLOAD
__asm__(
    ".pushsection .rodata\n"
    ".global rapier_payload_start\n"
    "rapier_payload_start:\n"
    ".incbin \"" RAPIER_PAYLOAD "\"\n"
    ".global rapier_payload_end\n"
    "rapier_payload_end:\n"
    ".global rapier_contents_start\n"
    "rapier_contents_start:\n"
    ".incbin \"" RAPIER_CONTENTS "\"\n"
    ".global rapier_contents_end\n"
    "rapier_contents_end:\n"
    ".popsection\n"
);

extern const uint8_t rapier_payload_start[];
extern const uint8_t rapier_payload_end[];
extern const uint8_t rapier_contents_start[];
extern const uint8_t rapier_contents_end[];
#endif

char *payload_version_line(void) {
#ifdef RAPIER_BUILD
    const char *build = RAPIER_BUILD;
    if (build && build[0]) {
        return rapier_fmt("%s (%s)", RAPIER_VERSION, build);
    }
#endif
    return rapier_strdup(RAPIER_VERSION);
}

static char *cache_root_now(void) {
    const char *xdg = getenv("XDG_CACHE_HOME");
    char *wanted = NULL;
    if (xdg && xdg[0]) {
        wanted = rapier_strdup(xdg);
    } else {
        char *home = rapier_home();
        wanted = home ? rapier_path_join(home, ".cache") : NULL;
        free(home);
    }
    if (!wanted) return NULL;
    char *base = rapier_writable_or_fallback(wanted, "cache");
    free(wanted);
    if (!base) return NULL;
    char *root = rapier_path_join(base, "rapier");
    free(base);
    return root;
}

static void rm_rf(const char *path) {
    if (!path || !path[0]) return;
    struct stat st;
    if (lstat(path, &st) != 0) return;
    if (!S_ISDIR(st.st_mode)) {
        unlink(path);
        return;
    }
    DIR *dir = opendir(path);
    if (dir) {
        struct dirent *de;
        while ((de = readdir(dir)) != NULL) {
            if (strcmp(de->d_name, ".") == 0 || strcmp(de->d_name, "..") == 0) continue;
            char *child = rapier_path_join(path, de->d_name);
            if (child) {
                rm_rf(child);
                free(child);
            }
        }
        closedir(dir);
    }
    rmdir(path);
}

static bool write_file_bytes(const char *path, const void *data, size_t len, mode_t mode, char **err_out) {
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, mode);
    if (fd < 0) {
        int e = errno;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }
    const uint8_t *p = (const uint8_t *)data;
    size_t done = 0;
    while (done < len) {
        ssize_t n = write(fd, p + done, len - done);
        if (n < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            close(fd);
            if (err_out) *err_out = rapier_strdup(strerror(e));
            return false;
        }
        done += (size_t)n;
    }
    close(fd);
    return true;
}

static bool copy_file_exact(const char *src, const char *dst, char **err_out) {
    int sfd = open(src, O_RDONLY | O_CLOEXEC);
    if (sfd < 0) {
        int e = errno;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }
    struct stat st;
    if (fstat(sfd, &st) != 0) {
        int e = errno;
        close(sfd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }
    mode_t mode = (st.st_mode & 07777) ? (st.st_mode & 07777) : 0644;
    int dfd = open(dst, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, mode);
    if (dfd < 0) {
        int e = errno;
        close(sfd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }
    uint8_t buf[65536];
    for (;;) {
        ssize_t r = read(sfd, buf, sizeof(buf));
        if (r < 0) {
            if (errno == EINTR) continue;
            int e = errno;
            close(sfd);
            close(dfd);
            if (err_out) *err_out = rapier_strdup(strerror(e));
            return false;
        }
        if (r == 0) break;
        size_t done = 0;
        while (done < (size_t)r) {
            ssize_t w = write(dfd, buf + done, (size_t)r - done);
            if (w < 0) {
                if (errno == EINTR) continue;
                int e = errno;
                close(sfd);
                close(dfd);
                if (err_out) *err_out = rapier_strdup(strerror(e));
                return false;
            }
            done += (size_t)w;
        }
    }
    if (fchmod(dfd, mode) != 0) {
        int e = errno;
        close(sfd);
        close(dfd);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }
    close(sfd);
    close(dfd);
    return true;
}

static bool valid_normal_relpath(const char *name) {
    if (!name || !name[0]) return false;
    size_t len = strlen(name);
    if (!rapier_utf8_valid((const uint8_t *)name, len, NULL, NULL)) return false;
    if (name[0] == '/') return false;

    size_t count = 0;
    size_t i = 0;
    while (i < len) {
        while (i < len && name[i] == '/') i++;
        if (i >= len) break;
        size_t start = i;
        while (i < len && name[i] != '/') i++;
        size_t clen = i - start;
        if (clen == 1 && name[start] == '.') {
            if (count == 0) return false;
            continue;
        }
        if (clen == 2 && name[start] == '.' && name[start + 1] == '.') {
            return false;
        }
        count++;
    }
    return count > 0;
}

static bool verified_inventory(const char *target, const uint8_t *contents_json, size_t contents_len) {
    if (!target || !contents_json || contents_len == 0) return false;
    JsonValue *records = json_parse((const char *)contents_json, contents_len, NULL);
    if (!json_is_array(records)) {
        json_free(records);
        return false;
    }
    size_t n = json_array_len(records);
    if (n == 0) {
        json_free(records);
        return false;
    }

    uint8_t *buf = (uint8_t *)malloc(65536);
    if (!buf) {
        json_free(records);
        return false;
    }

    for (size_t idx = 0; idx < n; idx++) {
        const JsonValue *rec = json_array_get(records, idx);
        if (!json_is_array(rec) || json_array_len(rec) != 3) {
            free(buf);
            json_free(records);
            return false;
        }
        size_t name_len = 0;
        const char *name = json_as_str(json_array_get(rec, 0), &name_len);
        uint64_t expected_size = 0;
        bool ok_size = json_as_u64(json_array_get(rec, 1), &expected_size);
        size_t digest_len = 0;
        const char *digest = json_as_str(json_array_get(rec, 2), &digest_len);

        if (!name || strlen(name) != name_len || !ok_size ||
            !digest || digest_len != 64 || strlen(digest) != 64 ||
            !valid_normal_relpath(name)) {
            free(buf);
            json_free(records);
            return false;
        }

        char *current = rapier_strdup(target);
        if (!current) {
            free(buf);
            json_free(records);
            return false;
        }

        bool walk_ok = true;
        size_t i = 0;
        while (i < name_len) {
            while (i < name_len && name[i] == '/') i++;
            if (i >= name_len) break;
            size_t start = i;
            while (i < name_len && name[i] != '/') i++;
            size_t clen = i - start;
            if (clen == 1 && name[start] == '.') continue;
            char *part = rapier_strndup(name + start, clen);
            char *next = part ? rapier_path_join(current, part) : NULL;
            free(part);
            free(current);
            current = next;
            if (!current) {
                walk_ok = false;
                break;
            }
            struct stat lst;
            if (lstat(current, &lst) != 0 || S_ISLNK(lst.st_mode)) {
                walk_ok = false;
                break;
            }
        }

        if (!walk_ok || !current) {
            free(current);
            free(buf);
            json_free(records);
            return false;
        }

        int fd = open(current, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
        free(current);
        if (fd < 0) {
            free(buf);
            json_free(records);
            return false;
        }

        struct stat fst;
        if (fstat(fd, &fst) != 0 || !S_ISREG(fst.st_mode) || (uint64_t)fst.st_size != expected_size) {
            close(fd);
            free(buf);
            json_free(records);
            return false;
        }

        Sha256Ctx ctx;
        sha256_init(&ctx);
        bool read_ok = true;
        for (;;) {
            ssize_t r = read(fd, buf, 65536);
            if (r < 0) {
                if (errno == EINTR) continue;
                read_ok = false;
                break;
            }
            if (r == 0) break;
            sha256_update(&ctx, buf, (size_t)r);
        }
        close(fd);
        if (!read_ok) {
            free(buf);
            json_free(records);
            return false;
        }

        uint8_t raw_hash[32];
        char hex_hash[65];
        sha256_final(&ctx, raw_hash);
        hex_encode_bytes(raw_hash, 32, hex_hash);
        if (strcmp(hex_hash, digest) != 0) {
            free(buf);
            json_free(records);
            return false;
        }
    }

    free(buf);
    json_free(records);
    return true;
}

typedef struct {
    z_stream zs;
    const uint8_t *src;
    size_t src_len;
    size_t src_pos;
    uint8_t out_buf[65536];
    size_t out_pos;
    size_t out_end;
    bool finished;
    bool init_ok;
} GzReader;

static bool gz_reader_init(GzReader *g, const uint8_t *src, size_t src_len, char **err_out) {
    memset(g, 0, sizeof(*g));
    g->src = src;
    g->src_len = src_len;
    if (inflateInit2(&g->zs, 16 + MAX_WBITS) != Z_OK) {
        if (err_out) *err_out = rapier_strdup("failed to initialize gzip decoder");
        return false;
    }
    g->init_ok = true;
    return true;
}

static void gz_reader_close(GzReader *g) {
    if (g->init_ok) {
        inflateEnd(&g->zs);
        g->init_ok = false;
    }
}

static ssize_t gz_reader_read(GzReader *g, uint8_t *dst, size_t want, char **err_out) {
    size_t total = 0;
    while (total < want) {
        if (g->out_pos < g->out_end) {
            size_t avail = g->out_end - g->out_pos;
            size_t take = (want - total < avail) ? (want - total) : avail;
            memcpy(dst + total, g->out_buf + g->out_pos, take);
            g->out_pos += take;
            total += take;
            continue;
        }
        if (g->finished) break;

        if (g->zs.avail_in == 0 && g->src_pos < g->src_len) {
            size_t rem = g->src_len - g->src_pos;
            unsigned chunk = rem > 65536U ? 65536U : (unsigned)rem;
            g->zs.next_in = (Bytef *)(uintptr_t)(g->src + g->src_pos);
            g->zs.avail_in = chunk;
            g->src_pos += chunk;
        }

        g->zs.next_out = g->out_buf;
        g->zs.avail_out = (unsigned)sizeof(g->out_buf);
        int rc = inflate(&g->zs, Z_NO_FLUSH);
        size_t produced = sizeof(g->out_buf) - (size_t)g->zs.avail_out;
        g->out_pos = 0;
        g->out_end = produced;

        if (rc == Z_STREAM_END) {
            if (g->zs.avail_in == 0 && g->src_pos >= g->src_len) {
                g->finished = true;
            } else {
                if (inflateReset(&g->zs) != Z_OK) {
                    if (err_out) *err_out = rapier_strdup("corrupt gzip stream");
                    return -1;
                }
            }
            continue;
        }
        if (rc != Z_OK) {
            if (err_out) *err_out = rapier_strdup(g->zs.msg ? g->zs.msg : "corrupt gzip stream");
            return -1;
        }
        if (produced == 0 && g->zs.avail_in == 0 && g->src_pos >= g->src_len) {
            if (err_out) *err_out = rapier_strdup("truncated gzip stream");
            return -1;
        }
    }
    return (ssize_t)total;
}

static bool gz_reader_skip(GzReader *g, uint64_t bytes, char **err_out) {
    uint8_t sink[8192];
    uint64_t rem = bytes;
    while (rem > 0) {
        size_t want = rem > sizeof(sink) ? sizeof(sink) : (size_t)rem;
        ssize_t got = gz_reader_read(g, sink, want, err_out);
        if (got < 0) return false;
        if ((size_t)got != want) {
            if (err_out) *err_out = rapier_strdup("truncated tar archive");
            return false;
        }
        rem -= (uint64_t)got;
    }
    return true;
}

static bool gz_reader_drain_to_end(GzReader *g, char **err_out) {
    uint8_t sink[8192];
    for (;;) {
        ssize_t got = gz_reader_read(g, sink, sizeof(sink), err_out);
        if (got < 0) return false;
        if (got == 0) break;
    }
    if (!g->finished) {
        if (err_out) *err_out = rapier_strdup("truncated gzip stream");
        return false;
    }
    return true;
}

static bool is_zero_block(const uint8_t blk[512]) {
    for (size_t i = 0; i < 512; i++) {
        if (blk[i] != 0) return false;
    }
    return true;
}

static bool parse_tar_num(const uint8_t *field, size_t len, uint64_t *out) {
    *out = 0;
    if (len == 0) return false;
    if ((field[0] & 0x80U) != 0) {
        if ((field[0] & 0x40U) != 0) return false;
        uint64_t v = field[0] & 0x7FU;
        for (size_t i = 1; i < len; i++) {
            if (v > (UINT64_MAX >> 8)) return false;
            v = (v << 8) | field[i];
        }
        *out = v;
        return true;
    }
    size_t i = 0;
    while (i < len && (field[i] == ' ' || field[i] == '\0')) i++;
    if (i == len) {
        *out = 0;
        return true;
    }
    uint64_t v = 0;
    bool any = false;
    while (i < len && field[i] >= '0' && field[i] <= '7') {
        any = true;
        if (v > (UINT64_MAX >> 3)) return false;
        v = (v << 3) | (uint64_t)(field[i] - '0');
        i++;
    }
    while (i < len && (field[i] == ' ' || field[i] == '\0')) i++;
    if (!any || i != len) return false;
    *out = v;
    return true;
}

static bool verify_tar_checksum(const uint8_t hdr[512]) {
    size_t i = 0;
    while (i < 8 && (hdr[148 + i] == ' ' || hdr[148 + i] == '\0')) i++;
    if (i == 8) return false;
    uint64_t expected = 0;
    bool any = false;
    while (i < 8 && hdr[148 + i] >= '0' && hdr[148 + i] <= '7') {
        any = true;
        expected = (expected << 3) | (uint64_t)(hdr[148 + i] - '0');
        i++;
    }
    if (!any) return false;

    uint32_t usum = 0;
    int32_t ssum = 0;
    for (size_t k = 0; k < 512; k++) {
        uint8_t b = (k >= 148 && k < 156) ? (uint8_t)' ' : hdr[k];
        usum += (uint32_t)b;
        ssum += (int32_t)(int8_t)b;
    }
    return expected == (uint64_t)usum || (ssum >= 0 && expected == (uint64_t)ssum);
}

static void parse_pax_records(const uint8_t *data, size_t len, char **pax_path, bool *has_pax_size, uint64_t *pax_size) {
    size_t pos = 0;
    while (pos < len) {
        size_t sp = pos;
        uint64_t rlen = 0;
        while (sp < len && data[sp] >= '0' && data[sp] <= '9') {
            rlen = rlen * 10 + (uint64_t)(data[sp] - '0');
            if (rlen > len) return;
            sp++;
        }
        if (sp == pos || sp >= len || data[sp] != ' ' || rlen < (uint64_t)(sp - pos + 2) || pos + (size_t)rlen > len) {
            return;
        }
        size_t rec_end = pos + (size_t)rlen;
        if (data[rec_end - 1] != '\n') return;
        const char *kv = (const char *)(data + sp + 1);
        size_t kv_len = (rec_end - 1) - (sp + 1);
        const char *eq = (const char *)memchr(kv, '=', kv_len);
        if (eq) {
            size_t klen = (size_t)(eq - kv);
            const char *val = eq + 1;
            size_t vlen = kv_len - klen - 1;
            if (klen == 4 && memcmp(kv, "path", 4) == 0) {
                free(*pax_path);
                *pax_path = rapier_strndup(val, vlen);
            } else if (klen == 4 && memcmp(kv, "size", 4) == 0) {
                uint64_t sz = 0;
                bool ok = (vlen > 0);
                for (size_t j = 0; j < vlen && ok; j++) {
                    if (val[j] < '0' || val[j] > '9') ok = false;
                    else sz = sz * 10 + (uint64_t)(val[j] - '0');
                }
                if (ok) {
                    *has_pax_size = true;
                    *pax_size = sz;
                }
            }
        }
        pos = rec_end;
    }
}

static bool extract_tar_gz_into(const uint8_t *tar_gz, size_t tar_gz_len, const char *staging, char **err_out) {
    GzReader gz;
    if (!gz_reader_init(&gz, tar_gz, tar_gz_len, err_out)) return false;

    char *long_name = NULL;
    char *pax_path = NULL;
    bool has_pax_size = false;
    uint64_t pax_size = 0;
    bool ok = true;

    for (;;) {
        uint8_t hdr[512];
        ssize_t n = gz_reader_read(&gz, hdr, 512, err_out);
        if (n < 0) {
            ok = false;
            break;
        }
        if (n == 0) break;
        if (n != 512) {
            if (err_out) *err_out = rapier_strdup("truncated tar header");
            ok = false;
            break;
        }
        if (is_zero_block(hdr)) {
            if (!gz_reader_drain_to_end(&gz, err_out)) {
                ok = false;
            }
            break;
        }
        if (!verify_tar_checksum(hdr)) {
            if (err_out) *err_out = rapier_strdup("damaged tar header");
            ok = false;
            break;
        }

        uint64_t entry_size = 0;
        if (!parse_tar_num(hdr + 124, 12, &entry_size)) {
            if (err_out) *err_out = rapier_strdup("damaged tar size");
            ok = false;
            break;
        }
        uint64_t pad = (512ULL - (entry_size % 512ULL)) % 512ULL;
        char typeflag = (char)hdr[156];

        if (typeflag == 'L') {
            if (entry_size > 65536ULL) {
                if (err_out) *err_out = rapier_strdup("tar long path too large");
                ok = false;
                break;
            }
            char *ln = (char *)malloc((size_t)entry_size + 1);
            if (!ln) {
                if (err_out) *err_out = rapier_strdup("out of memory");
                ok = false;
                break;
            }
            ssize_t got = gz_reader_read(&gz, (uint8_t *)ln, (size_t)entry_size, err_out);
            if (got < 0 || (uint64_t)got != entry_size) {
                if (got >= 0 && err_out) *err_out = rapier_strdup("truncated tar archive");
                free(ln);
                ok = false;
                break;
            }
            ln[entry_size] = '\0';
            if (!gz_reader_skip(&gz, pad, err_out)) {
                free(ln);
                ok = false;
                break;
            }
            free(long_name);
            long_name = ln;
            continue;
        }

        if (typeflag == 'x' || typeflag == 'g') {
            if (entry_size > 1048576ULL) {
                if (err_out) *err_out = rapier_strdup("tar pax header too large");
                ok = false;
                break;
            }
            uint8_t *pbuf = (uint8_t *)malloc((size_t)entry_size + 1);
            if (!pbuf) {
                if (err_out) *err_out = rapier_strdup("out of memory");
                ok = false;
                break;
            }
            ssize_t got = gz_reader_read(&gz, pbuf, (size_t)entry_size, err_out);
            if (got < 0 || (uint64_t)got != entry_size) {
                if (got >= 0 && err_out) *err_out = rapier_strdup("truncated tar archive");
                free(pbuf);
                ok = false;
                break;
            }
            if (!gz_reader_skip(&gz, pad, err_out)) {
                free(pbuf);
                ok = false;
                break;
            }
            if (typeflag == 'x') {
                parse_pax_records(pbuf, (size_t)entry_size, &pax_path, &has_pax_size, &pax_size);
            }
            free(pbuf);
            continue;
        }

        if (has_pax_size) {
            entry_size = pax_size;
            pad = (512ULL - (entry_size % 512ULL)) % 512ULL;
            has_pax_size = false;
        }

        char *name = NULL;
        if (pax_path) {
            name = pax_path;
            pax_path = NULL;
            free(long_name);
            long_name = NULL;
        } else if (long_name) {
            name = long_name;
            long_name = NULL;
        } else {
            char base[101];
            memcpy(base, hdr, 100);
            base[100] = '\0';
            if (memcmp(hdr + 257, "ustar", 5) == 0 && hdr[345] != '\0') {
                char pfx[156];
                memcpy(pfx, hdr + 345, 155);
                pfx[155] = '\0';
                name = rapier_fmt("%s/%s", pfx, base);
            } else {
                name = rapier_strdup(base);
            }
        }

        if (typeflag == '5') {
            free(name);
            if (!gz_reader_skip(&gz, entry_size + pad, err_out)) {
                ok = false;
                break;
            }
            continue;
        }

        if (typeflag != '0' && typeflag != '\0') {
            free(name);
            if (err_out) {
                *err_out = rapier_strdup("this file is damaged (an entry is not a plain file). Download it again.");
            }
            ok = false;
            break;
        }

        if (!name || !valid_normal_relpath(name)) {
            free(name);
            if (err_out) {
                *err_out = rapier_strdup("this file is damaged (an entry points outside it). Download it again.");
            }
            ok = false;
            break;
        }

        char *dest = rapier_path_join(staging, name);
        free(name);
        if (!dest) {
            if (err_out) *err_out = rapier_strdup("out of memory");
            ok = false;
            break;
        }

        const char *slash = strrchr(dest, '/');
        if (slash && slash > dest) {
            char *parent = rapier_strndup(dest, (size_t)(slash - dest));
            bool mk = parent && rapier_mkdir_p(parent, 0777);
            int me = errno ? errno : EIO;
            free(parent);
            if (!mk) {
                free(dest);
                if (err_out) *err_out = rapier_strdup(strerror(me));
                ok = false;
                break;
            }
        }

        int fd = open(dest, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_CLOEXEC, 0666);
        int oe = errno;
        free(dest);
        if (fd < 0) {
            if (err_out) *err_out = rapier_strdup(strerror(oe));
            ok = false;
            break;
        }

        uint8_t chunk[32768];
        uint64_t rem = entry_size;
        while (rem > 0) {
            size_t want = rem > sizeof(chunk) ? sizeof(chunk) : (size_t)rem;
            ssize_t got = gz_reader_read(&gz, chunk, want, err_out);
            if (got < 0 || (size_t)got != want) {
                if (got >= 0 && err_out) *err_out = rapier_strdup("truncated tar entry");
                ok = false;
                break;
            }
            size_t done = 0;
            while (done < want) {
                ssize_t w = write(fd, chunk + done, want - done);
                if (w < 0) {
                    if (errno == EINTR) continue;
                    int we = errno;
                    if (err_out) *err_out = rapier_strdup(strerror(we));
                    ok = false;
                    break;
                }
                done += (size_t)w;
            }
            if (!ok) break;
            rem -= (uint64_t)want;
        }
        close(fd);
        if (!ok) break;

        if (!gz_reader_skip(&gz, pad, err_out)) {
            ok = false;
            break;
        }
    }

    if (ok && !gz.finished) {
        if (!gz_reader_drain_to_end(&gz, err_out)) {
            ok = false;
        }
    }

    free(long_name);
    free(pax_path);
    gz_reader_close(&gz);
    return ok;
}

bool payload_unpack_bytes(const uint8_t *tar_gz, size_t tar_gz_len,
                          const uint8_t *contents_json, size_t contents_len,
                          const char *cache_root_dir, char **out_target_dir, char **err_out) {
    if (out_target_dir) *out_target_dir = NULL;
    if (err_out) *err_out = NULL;

    if ((!tar_gz && tar_gz_len > 0) || (!contents_json && contents_len > 0) || !cache_root_dir) {
        if (err_out) *err_out = rapier_strdup("invalid payload arguments");
        return false;
    }

    char stamp[65];
    sha256_hex(tar_gz ? (const void *)tar_gz : (const void *)"", tar_gz_len, stamp);

    char *target = rapier_path_join(cache_root_dir, stamp);
    char *complete = target ? rapier_path_join(target, ".complete") : NULL;
    if (!target || !complete) {
        free(target);
        free(complete);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    if (rapier_is_file(complete) && verified_inventory(target, contents_json, contents_len)) {
        free(complete);
        if (out_target_dir) *out_target_dir = target;
        else free(target);
        return true;
    }
    free(complete);

    if (!rapier_mkdir_p(cache_root_dir, 0777)) {
        int e = errno ? errno : EIO;
        free(target);
        if (err_out) *err_out = rapier_fmt("cannot create %s: %s", cache_root_dir, strerror(e));
        return false;
    }

    char rhex[17];
    rapier_random_hex(8, rhex);
    char *stage_leaf = rapier_fmt("%s.part-%s", stamp, rhex);
    char *staging = stage_leaf ? rapier_path_join(cache_root_dir, stage_leaf) : NULL;
    free(stage_leaf);
    if (!staging) {
        free(target);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    if (mkdir(staging, 0777) != 0) {
        int e = errno;
        free(staging);
        free(target);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }

    if (!extract_tar_gz_into(tar_gz, tar_gz_len, staging, err_out)) {
        rm_rf(staging);
        free(staging);
        free(target);
        return false;
    }

    if (!verified_inventory(staging, contents_json, contents_len)) {
        rm_rf(staging);
        free(staging);
        free(target);
        if (err_out) *err_out = rapier_strdup("the embedded app inventory does not match its files");
        return false;
    }

    char *stage_complete = rapier_path_join(staging, ".complete");
    if (!stage_complete || !write_file_bytes(stage_complete, stamp, strlen(stamp), 0666, err_out)) {
        free(stage_complete);
        rm_rf(staging);
        free(staging);
        free(target);
        return false;
    }
    free(stage_complete);

    struct stat tst;
    if (lstat(target, &tst) == 0) {
        rm_rf(target);
    }

    if (rename(staging, target) != 0) {
        int e = errno;
        rm_rf(staging);
        free(staging);
        free(target);
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }

    free(staging);
    if (out_target_dir) *out_target_dir = target;
    else free(target);
    return true;
}

char *payload_unpacked(char **err_out) {
    if (err_out) *err_out = NULL;
#ifdef RAPIER_PAYLOAD
    char *root = cache_root_now();
    if (!root) {
        if (err_out) *err_out = rapier_strdup("out of memory");
        return NULL;
    }
    size_t plen = (size_t)(rapier_payload_end - rapier_payload_start);
    size_t clen = (size_t)(rapier_contents_end - rapier_contents_start);
    char *target = NULL;
    bool ok = payload_unpack_bytes(rapier_payload_start, plen,
                                   rapier_contents_start, clen,
                                   root, &target, err_out);
    free(root);
    return ok ? target : NULL;
#else
    if (err_out) *err_out = rapier_strdup("no embedded payload");
    return NULL;
#endif
}

static void refresh_desktop(const char *data_dir) {
    static const char *const TOOLS[2][2] = {
        {"update-desktop-database", "applications"},
        {"update-mime-database", "mime"}
    };
    for (size_t i = 0; i < 2; i++) {
        char *tool_path = rapier_which(TOOLS[i][0]);
        if (!tool_path) continue;
        char *arg = rapier_path_join(data_dir, TOOLS[i][1]);
        if (arg) {
            pid_t pid = fork();
            if (pid == 0) {
                int devnull = open("/dev/null", O_RDWR);
                if (devnull >= 0) {
                    dup2(devnull, STDOUT_FILENO);
                    dup2(devnull, STDERR_FILENO);
                    if (devnull > 2) close(devnull);
                }
                execl(tool_path, tool_path, arg, (char *)NULL);
                _exit(127);
            } else if (pid > 0) {
                int status = 0;
                while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
            }
            free(arg);
        }
        free(tool_path);
    }
}

static bool get_places(const char *data_dir, char *out[4]) {
    out[0] = rapier_path_join(data_dir, "applications/rapier.desktop");
    char *apps = rapier_path_join(data_dir, "applications");
    out[1] = apps ? rapier_path_join(apps, PAYLOAD_WAYLAND_ENTRY) : NULL;
    free(apps);
    out[2] = rapier_path_join(data_dir, "mime/packages/rapier.xml");
    out[3] = rapier_path_join(data_dir, "icons/hicolor/512x512/apps/rapier.png");
    for (int i = 0; i < 4; i++) {
        if (!out[i]) {
            for (int j = 0; j < 4; j++) {
                free(out[j]);
                out[j] = NULL;
            }
            return false;
        }
    }
    return true;
}

static bool ensure_parent_dir(const char *file_path, char **err_out) {
    const char *slash = strrchr(file_path, '/');
    if (!slash || slash == file_path) return true;
    char *parent = rapier_strndup(file_path, (size_t)(slash - file_path));
    if (!parent) {
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }
    bool ok = rapier_mkdir_p(parent, 0777);
    int e = errno ? errno : EIO;
    free(parent);
    if (!ok && err_out) *err_out = rapier_strdup(strerror(e));
    return ok;
}

static bool is_ws_byte(unsigned char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f';
}

static void trim_bounds(const char *s, size_t *out_s, size_t *out_e) {
    size_t len = strlen(s);
    size_t a = 0;
    while (a < len && is_ws_byte((unsigned char)s[a])) a++;
    size_t b = len;
    while (b > a && is_ws_byte((unsigned char)s[b - 1])) b--;
    *out_s = a;
    *out_e = b;
}

static char **split_lines(const char *text, size_t text_len, size_t *out_count) {
    *out_count = 0;
    if (!text || text_len == 0) return NULL;
    char **lines = NULL;
    size_t count = 0;
    size_t cap = 0;
    size_t pos = 0;
    while (pos < text_len) {
        size_t nl = pos;
        while (nl < text_len && text[nl] != '\n') nl++;
        size_t lend = nl;
        if (lend > pos && text[lend - 1] == '\r') lend--;
        char *line = rapier_strndup(text + pos, lend - pos);
        if (!line) {
            for (size_t i = 0; i < count; i++) free(lines[i]);
            free(lines);
            return NULL;
        }
        if (count == cap) {
            size_t ncap = cap ? cap * 2 : 16;
            char **nl_arr = (char **)realloc(lines, ncap * sizeof(char *));
            if (!nl_arr) {
                free(line);
                for (size_t i = 0; i < count; i++) free(lines[i]);
                free(lines);
                return NULL;
            }
            lines = nl_arr;
            cap = ncap;
        }
        lines[count++] = line;
        pos = (nl < text_len) ? (nl + 1) : text_len;
    }
    *out_count = count;
    return lines;
}

static bool line_trimmed_eq(const char *line, const char *target) {
    size_t s = 0, e = 0;
    trim_bounds(line, &s, &e);
    size_t tlen = strlen(target);
    return (e - s) == tlen && memcmp(line + s, target, tlen) == 0;
}

static bool in_defaults_section(char *const *lines, size_t count, size_t at, const char *key) {
    size_t klen = strlen(key);
    for (size_t i = at + 1; i < count; i++) {
        const char *l = lines[i];
        size_t s = 0;
        while (l[s] && is_ws_byte((unsigned char)l[s])) s++;
        if (l[s] == '[') break;
        const char *eq = strchr(l, '=');
        if (!eq) continue;
        size_t ks = 0;
        size_t raw_klen = (size_t)(eq - l);
        while (ks < raw_klen && is_ws_byte((unsigned char)l[ks])) ks++;
        size_t ke = raw_klen;
        while (ke > ks && is_ws_byte((unsigned char)l[ke - 1])) ke--;
        if ((ke - ks) == klen && memcmp(l + ks, key, klen) == 0) {
            return true;
        }
    }
    return false;
}

static void update_defaults(bool install) {
    static const char *const TYPES[3] = {
        "text/markdown",
        "text/x-markdown",
        "application/x-rapier-html"
    };

    const char *xdg = getenv("XDG_CONFIG_HOME");
    char *config = NULL;
    if (xdg && xdg[0]) {
        config = rapier_strdup(xdg);
    } else {
        char *home = rapier_home();
        config = home ? rapier_path_join(home, ".config") : NULL;
        free(home);
    }
    if (!config) return;

    char *path = rapier_path_join(config, "mimeapps.list");
    if (!path) {
        free(config);
        return;
    }

    size_t raw_len = 0;
    uint8_t *raw = rapier_read_file(path, &raw_len);
    size_t count = 0;
    char **lines = NULL;
    if (raw && rapier_utf8_valid(raw, raw_len, NULL, NULL) && strlen((const char *)raw) == raw_len) {
        lines = split_lines((const char *)raw, raw_len, &count);
    }
    free(raw);

    if (install) {
        size_t at = SIZE_MAX;
        for (size_t i = 0; i < count; i++) {
            if (line_trimmed_eq(lines[i], "[Default Applications]")) {
                at = i;
                break;
            }
        }

        if (at == SIZE_MAX) {
            bool need_blank = false;
            if (count > 0) {
                size_t s = 0, e = 0;
                trim_bounds(lines[count - 1], &s, &e);
                if (e > s) need_blank = true;
            }
            size_t add = need_blank ? 2 : 1;
            char **nl_arr = (char **)realloc(lines, (count + add + 3) * sizeof(char *));
            if (!nl_arr) {
                for (size_t i = 0; i < count; i++) free(lines[i]);
                free(lines);
                free(path);
                free(config);
                return;
            }
            lines = nl_arr;
            if (need_blank) lines[count++] = rapier_strdup("");
            lines[count++] = rapier_strdup("[Default Applications]");
            at = count - 1;
        }

        char *missing[3];
        size_t missing_len = 0;
        for (size_t i = 0; i < 3; i++) {
            if (!in_defaults_section(lines, count, at, TYPES[i])) {
                missing[missing_len++] = rapier_fmt("%s=rapier.desktop", TYPES[i]);
            }
        }

        if (missing_len == 0) {
            for (size_t i = 0; i < count; i++) free(lines[i]);
            free(lines);
            free(path);
            free(config);
            return;
        }

        char **nl_arr = (char **)realloc(lines, (count + missing_len) * sizeof(char *));
        if (!nl_arr) {
            for (size_t i = 0; i < missing_len; i++) free(missing[i]);
            for (size_t i = 0; i < count; i++) free(lines[i]);
            free(lines);
            free(path);
            free(config);
            return;
        }
        lines = nl_arr;
        size_t tail = count - (at + 1);
        if (tail > 0) {
            memmove(&lines[at + 1 + missing_len], &lines[at + 1], tail * sizeof(char *));
        }
        for (size_t i = 0; i < missing_len; i++) {
            lines[at + 1 + i] = missing[i];
        }
        count += missing_len;
    } else {
        size_t before = count;
        size_t w = 0;
        for (size_t i = 0; i < count; i++) {
            bool drop = false;
            for (size_t t = 0; t < 3; t++) {
                char *entry_str = rapier_fmt("%s=rapier.desktop", TYPES[t]);
                if (entry_str && line_trimmed_eq(lines[i], entry_str)) {
                    drop = true;
                }
                free(entry_str);
                if (drop) break;
            }
            if (drop) {
                free(lines[i]);
            } else {
                lines[w++] = lines[i];
            }
        }
        count = w;
        if (count == before) {
            for (size_t i = 0; i < count; i++) free(lines[i]);
            free(lines);
            free(path);
            free(config);
            return;
        }
    }

    Buf out;
    buf_init(&out);
    for (size_t i = 0; i < count; i++) {
        if (i > 0) buf_push_char(&out, '\n');
        buf_push_str(&out, lines[i]);
        free(lines[i]);
    }
    free(lines);
    buf_push_char(&out, '\n');

    rapier_mkdir_p(config, 0777);
    if (out.data) {
        write_file_bytes(path, out.data, out.len, 0666, NULL);
    }
    buf_free(&out);
    free(path);
    free(config);
}

void payload_omarchy_hooks(char **out_theme_hook, char **out_font_hook) {
    if (out_theme_hook) *out_theme_hook = NULL;
    if (out_font_hook) *out_font_hook = NULL;
    char *home = rapier_home();
    if (!home) return;
    char *hooks = rapier_path_join(home, ".config/omarchy/hooks");
    free(home);
    if (!hooks) return;
    if (out_theme_hook) *out_theme_hook = rapier_path_join(hooks, "theme-set.d/rapier");
    if (out_font_hook) *out_font_hook = rapier_path_join(hooks, "font-set.d/rapier");
    free(hooks);
}

bool payload_install(const char *app_dir, char **err_out) {
    if (err_out) *err_out = NULL;
    if (!app_dir) {
        if (err_out) *err_out = rapier_strdup("invalid app directory");
        return false;
    }

    char *me_raw = rapier_current_exe();
    if (!me_raw) {
        int e = errno ? errno : ENOENT;
        if (err_out) *err_out = rapier_strdup(strerror(e));
        return false;
    }
    char *me_real = realpath(me_raw, NULL);
    char *me = me_real ? me_real : me_raw;
    if (me_real) free(me_raw);

    char *data = rapier_data_dir();
    char *places[4] = {NULL, NULL, NULL, NULL};
    if (!data || !get_places(data, places)) {
        free(data);
        free(me);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    const int mkdir_indices[3] = {0, 2, 3};
    for (int i = 0; i < 3; i++) {
        if (!ensure_parent_dir(places[mkdir_indices[i]], err_out)) {
            for (int j = 0; j < 4; j++) free(places[j]);
            free(data);
            free(me);
            return false;
        }
    }

    char *src_mime = rapier_path_join(app_dir, "rapier-mime.xml");
    char *src_icon = rapier_path_join(app_dir, "rapier.png");
    char *src_desktop = rapier_path_join(app_dir, "rapier.desktop");
    if (!src_mime || !src_icon || !src_desktop) {
        free(src_mime);
        free(src_icon);
        free(src_desktop);
        for (int j = 0; j < 4; j++) free(places[j]);
        free(data);
        free(me);
        if (err_out) *err_out = rapier_strdup("out of memory");
        return false;
    }

    if (!copy_file_exact(src_mime, places[2], err_out) ||
        !copy_file_exact(src_icon, places[3], err_out)) {
        free(src_mime);
        free(src_icon);
        free(src_desktop);
        for (int j = 0; j < 4; j++) free(places[j]);
        free(data);
        free(me);
        return false;
    }
    free(src_mime);
    free(src_icon);

    Buf qbuf;
    buf_init(&qbuf);
    buf_push_char(&qbuf, '"');
    for (size_t i = 0; me[i]; i++) {
        char c = me[i];
        if (c == '\\') buf_push_str(&qbuf, "\\\\");
        else if (c == '"') buf_push_str(&qbuf, "\\\"");
        else if (c == '`') buf_push_str(&qbuf, "\\`");
        else if (c == '$') buf_push_str(&qbuf, "\\$");
        else buf_push_char(&qbuf, c);
    }
    buf_push_char(&qbuf, '"');
    char *quoted = buf_detach(&qbuf);

    size_t dlen = 0;
    uint8_t *draw = rapier_read_file(src_desktop, &dlen);
    int read_err = errno ? errno : ENOENT;
    free(src_desktop);
    if (!draw || !rapier_utf8_valid(draw, dlen, NULL, NULL) || !quoted) {
        free(draw);
        free(quoted);
        for (int j = 0; j < 4; j++) free(places[j]);
        free(data);
        free(me);
        if (err_out) *err_out = rapier_strdup(!draw ? strerror(read_err) : "invalid desktop file");
        return false;
    }

    size_t lcount = 0;
    char **dlines = split_lines((const char *)draw, dlen, &lcount);
    free(draw);

    Buf entry;
    buf_init(&entry);
    for (size_t i = 0; i < lcount; i++) {
        if (strncmp(dlines[i], "Exec=rapier ", 12) == 0) {
            buf_printf(&entry, "Exec=%s %s\n", quoted, dlines[i] + 12);
        } else {
            buf_printf(&entry, "%s\n", dlines[i]);
        }
        free(dlines[i]);
    }
    free(dlines);

    if (!entry.data || !write_file_bytes(places[0], entry.data, entry.len, 0666, err_out)) {
        buf_free(&entry);
        free(quoted);
        for (int j = 0; j < 4; j++) free(places[j]);
        free(data);
        free(me);
        return false;
    }

    size_t ecount = 0;
    char **elines = split_lines(entry.data, entry.len, &ecount);
    buf_free(&entry);

    Buf hidden;
    buf_init(&hidden);
    for (size_t i = 0; i < ecount; i++) {
        if (strncmp(elines[i], "[Desktop Action", 15) == 0) {
            for (size_t k = i; k < ecount; k++) free(elines[k]);
            break;
        }
        if (strncmp(elines[i], "MimeType=", 9) != 0 &&
            strncmp(elines[i], "Actions=", 8) != 0 &&
            elines[i][0] != '\0') {
            buf_printf(&hidden, "%s\n", elines[i]);
        }
        free(elines[i]);
    }
    free(elines);
    buf_push_str(&hidden, "NoDisplay=true\n");

    if (!hidden.data || !write_file_bytes(places[1], hidden.data, hidden.len, 0666, err_out)) {
        buf_free(&hidden);
        free(quoted);
        for (int j = 0; j < 4; j++) free(places[j]);
        free(data);
        free(me);
        return false;
    }
    buf_free(&hidden);

    for (int j = 0; j < 4; j++) free(places[j]);

    refresh_desktop(data);
    free(data);
    update_defaults(true);

    char *home = rapier_home();
    char *omarchy_dir = home ? rapier_path_join(home, ".config/omarchy") : NULL;
    free(home);
    bool is_omarchy = omarchy_dir && rapier_is_dir(omarchy_dir);
    free(omarchy_dir);

    if (is_omarchy) {
        char *hooks[2] = {NULL, NULL};
        payload_omarchy_hooks(&hooks[0], &hooks[1]);
        char *script = rapier_fmt(
            "#!/bin/bash\n"
            "# Written by rapier --install: a running rapier follows the new theme.\n"
            "exec %s --theme-changed\n",
            quoted
        );
        if (!hooks[0] || !hooks[1] || !script) {
            free(hooks[0]);
            free(hooks[1]);
            free(script);
            free(quoted);
            free(me);
            if (err_out) *err_out = rapier_strdup("out of memory");
            return false;
        }
        for (int i = 0; i < 2; i++) {
            if (!ensure_parent_dir(hooks[i], err_out) ||
                !write_file_bytes(hooks[i], script, strlen(script), 0666, err_out)) {
                free(hooks[0]);
                free(hooks[1]);
                free(script);
                free(quoted);
                free(me);
                return false;
            }
        }
        free(hooks[0]);
        free(hooks[1]);
        free(script);
    }
    free(quoted);

    printf("Rapier is in your app launcher and opens Markdown and .rapier.html files.\n");
    if (is_omarchy) {
        printf("On Omarchy, `sudo pacman -S perl-file-mimeinfo` lets `xdg-open file.md` open Rapier too.\n");
    }
    printf("Keep this file where it is (%s); after moving it, run it again with --install.\n", me);
    fflush(stdout);

    free(me);
    return true;
}

void payload_uninstall(void) {
    char *data = rapier_data_dir();
    if (data) {
        char *places[4] = {NULL, NULL, NULL, NULL};
        if (get_places(data, places)) {
            for (int i = 0; i < 4; i++) {
                unlink(places[i]);
                free(places[i]);
            }
        }
        note_shortcuts_uninstall(data);
        char *croot = cache_root_now();
        if (croot) {
            rm_rf(croot);
            free(croot);
        }
        refresh_desktop(data);
        free(data);
    } else {
        char *croot = cache_root_now();
        if (croot) {
            rm_rf(croot);
            free(croot);
        }
    }

    update_defaults(false);

    char *h0 = NULL;
    char *h1 = NULL;
    payload_omarchy_hooks(&h0, &h1);
    if (h0) { unlink(h0); free(h0); }
    if (h1) { unlink(h1); free(h1); }

    printf("Rapier is removed from your app launcher. Your documents and notes are untouched.\n");
    fflush(stdout);
}
