#define _GNU_SOURCE
#include "app_env.h"
#include "attachment_open.h"
#include "buf.h"
#include "files.h"
#include "folder.h"
#include "host.h"
#include "json.h"
#include "note_shortcuts.h"
#include "payload.h"
#include "portal.h"
#include "profile.h"
#include "sha256.h"
#include "theme.h"
#include "wm.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <linux/openat2.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/un.h>
#include <sys/xattr.h>
#include <time.h>
#include <unistd.h>

#define TEST_ASSERT(cond)                                                                      \
    do {                                                                                       \
        if (!(cond)) {                                                                         \
            fprintf(stderr, "assertion failed at %s:%d: %s\n", __FILE__, __LINE__, #cond);     \
            abort();                                                                           \
        }                                                                                      \
    } while (0)

static const char *test_tmpdir(void) {
    const char *t = getenv("TMPDIR");
    return (t && t[0]) ? t : "/tmp";
}

static char *make_temp_path(const char *prefix) {
    char hex[17];
    rapier_random_hex(8, hex);
    char *p = rapier_fmt("%s/%s-%s", test_tmpdir(), prefix, hex);
    TEST_ASSERT(p != NULL);
    return p;
}

static int rm_rf_cb(const char *fpath, const struct stat *sb, int typeflag, struct FTW *ftwbuf) {
    (void)sb;
    (void)ftwbuf;
    if (typeflag == FTW_DP) {
        rmdir(fpath);
    } else {
        unlink(fpath);
    }
    return 0;
}

static void rm_rf(const char *path) {
    if (!path || !path[0]) return;
    nftw(path, rm_rf_cb, 64, FTW_DEPTH | FTW_PHYS);
}

static void write_bytes_file(const char *path, const void *data, size_t len) {
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    TEST_ASSERT(fd >= 0);
    const uint8_t *p = (const uint8_t *)data;
    size_t off = 0;
    while (off < len) {
        ssize_t n = write(fd, p + off, len - off);
        if (n < 0 && errno == EINTR) continue;
        TEST_ASSERT(n > 0);
        off += (size_t)n;
    }
    TEST_ASSERT(close(fd) == 0);
}

static void write_cstr_file(const char *path, const char *s) {
    write_bytes_file(path, s, strlen(s));
}

static void assert_file_eq(const char *path, const void *expected, size_t expected_len) {
    size_t actual_len = 0;
    uint8_t *actual = rapier_read_file(path, &actual_len);
    TEST_ASSERT(actual != NULL);
    TEST_ASSERT(actual_len == expected_len);
    if (expected_len > 0) {
        TEST_ASSERT(memcmp(actual, expected, expected_len) == 0);
    }
    free(actual);
}

static void assert_file_cstr_eq(const char *path, const char *expected) {
    assert_file_eq(path, expected, strlen(expected));
}

static uint8_t *read_fd_all(int fd, size_t *out_len) {
    Buf b;
    buf_init(&b);
    uint8_t chunk[4096];
    for (;;) {
        ssize_t n = read(fd, chunk, sizeof(chunk));
        if (n < 0 && errno == EINTR) continue;
        TEST_ASSERT(n >= 0);
        if (n == 0) break;
        TEST_ASSERT(buf_push_bytes(&b, chunk, (size_t)n));
    }
    *out_len = b.len;
    return (uint8_t *)buf_detach(&b);
}

static void set_fd_aged(int fd, time_t age_secs) {
    struct timespec now;
    TEST_ASSERT(clock_gettime(CLOCK_REALTIME, &now) == 0);
    struct timespec ts[2];
    ts[0].tv_sec = 0;
    ts[0].tv_nsec = UTIME_OMIT;
    ts[1].tv_sec = now.tv_sec - age_secs;
    ts[1].tv_nsec = now.tv_nsec;
    TEST_ASSERT(futimens(fd, ts) == 0);
}

static void set_path_aged(const char *path, time_t age_secs) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    TEST_ASSERT(fd >= 0);
    set_fd_aged(fd, age_secs);
    TEST_ASSERT(close(fd) == 0);
}

static size_t count_dir_entries(const char *dir_path) {
    DIR *d = opendir(dir_path);
    TEST_ASSERT(d != NULL);
    size_t count = 0;
    struct dirent *de;
    while ((de = readdir(d)) != NULL) {
        if (strcmp(de->d_name, ".") == 0 || strcmp(de->d_name, "..") == 0) continue;
        count++;
    }
    closedir(d);
    return count;
}

static char *attachment_root_new(void) {
    char *path = make_temp_path("rapier-attachment-test");
    char *err = NULL;
    int fd = attachment_private_directory(path, &err);
    free(err);
    TEST_ASSERT(fd >= 0);
    close(fd);
    return path;
}

static char *custody_fixture_new(void) {
    char *root = make_temp_path("rapier-open-custody");
    TEST_ASSERT(mkdir(root, 0700) == 0);
    return root;
}

static AttachmentPending *custody_stage(const char *root) {
    char digest[65];
    sha256_hex("exact", 5, digest);
    char *err = NULL;
    AttachmentPending *p = attachment_begin(
        root, "request", "00000000-0000-4000-8000-000000000001", "report.html", 5, digest, &err);
    free(err);
    TEST_ASSERT(p != NULL);
    err = NULL;
    uint64_t rec = 0;
    bool ok = attachment_append(p, "request", 0, (const uint8_t *)"exact", 5, &rec, &err);
    free(err);
    TEST_ASSERT(ok && rec == 5);
    return p;
}

static char *custody_staged_path(const char *root) {
    DIR *d = opendir(root);
    TEST_ASSERT(d != NULL);
    char *found = NULL;
    struct dirent *de;
    while ((de = readdir(d)) != NULL) {
        if (strcmp(de->d_name, ".") == 0 || strcmp(de->d_name, "..") == 0) continue;
        char *sub = rapier_path_join(root, de->d_name);
        if (rapier_is_dir(sub)) {
            found = rapier_path_join(sub, "report.html");
            free(sub);
            break;
        }
        free(sub);
    }
    closedir(d);
    TEST_ASSERT(found != NULL);
    return found;
}

static void retention_stage(char **out_root, AttachmentPending **out_pending) {
    char *root = make_temp_path("rapier-retention-test");
    char digest[65];
    sha256_hex("x", 1, digest);
    char *err = NULL;
    AttachmentPending *p = attachment_begin(
        root, "request", "00000000-0000-4000-8000-000000000001", "copy.bin", 1, digest, &err);
    free(err);
    TEST_ASSERT(p != NULL);
    uint64_t rec = 0;
    bool ok = attachment_append(p, "request", 0, (const uint8_t *)"x", 1, &rec, &err);
    free(err);
    TEST_ASSERT(ok && rec == 1);
    *out_root = root;
    *out_pending = p;
}

static void path_only_directory(AttachmentPending *p) {
    struct open_how how;
    memset(&how, 0, sizeof(how));
    how.flags = O_PATH | O_DIRECTORY | O_CLOEXEC;
    how.resolve = RESOLVE_NO_MAGICLINKS | RESOLVE_NO_SYMLINKS | RESOLVE_BENEATH | RESOLVE_NO_XDEV;
    int fd = (int)syscall(SYS_openat2, p->root_fd, p->directory_name, &how, sizeof(how));
    TEST_ASSERT(fd >= 0);
    if (p->directory_fd >= 0) close(p->directory_fd);
    p->directory_fd = fd;
}

static void age_pending(const AttachmentPending *p) {
    set_fd_aged(p->directory_fd, (time_t)ATTACHMENT_TTL_SECS + 60);
}

static void test_exact_copy_and_cancel(void) {
    char *root = attachment_root_new();
    const uint8_t bytes[] = {
        '<', 's', 'c', 'r', 'i', 'p', 't', '>', 'w', 'i', 'n', 'd', 'o', 'w', '.',
        'h', 'o', 's', 't', 'i', 'l', 'e', '=', '1', '<', '/', 's', 'c', 'r', 'i',
        'p', 't', '>', 0x00, 0xff
    };
    char digest[65];
    sha256_hex(bytes, sizeof(bytes), digest);
    char *err = NULL;
    AttachmentPending *pending = attachment_begin(
        root, "request", "00000000-0000-4000-8000-000000000001",
        "\xe9\x9b\xaa & report.html", sizeof(bytes), digest, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(pending != NULL);

    uint64_t rec = 0;
    TEST_ASSERT(!attachment_append(pending, "another", 0, bytes, sizeof(bytes), &rec, &err));
    free(err);
    err = NULL;
    TEST_ASSERT(!attachment_append(pending, "request", 1, bytes, sizeof(bytes), &rec, &err));
    free(err);
    err = NULL;
    TEST_ASSERT(attachment_seal(pending, &err) < 0);
    free(err);
    err = NULL;

    TEST_ASSERT(attachment_append(pending, "request", 0, bytes, sizeof(bytes), &rec, &err));
    free(err);
    err = NULL;
    TEST_ASSERT(rec == sizeof(bytes));

    TEST_ASSERT(!attachment_append(pending, "request", 0, bytes, sizeof(bytes), &rec, &err));
    free(err);
    err = NULL;

    int file_fd = attachment_seal(pending, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(file_fd >= 0);

    size_t actual_len = 0;
    uint8_t *actual = read_fd_all(file_fd, &actual_len);
    TEST_ASSERT(actual_len == sizeof(bytes));
    TEST_ASSERT(memcmp(actual, bytes, sizeof(bytes)) == 0);
    free(actual);

    struct stat st;
    TEST_ASSERT(fstat(file_fd, &st) == 0);
    TEST_ASSERT((st.st_mode & 0777) == 0400);

    char *dir_path = rapier_path_join(root, pending->directory_name);
    char *file_path = rapier_path_join(dir_path, pending->name);
    free(dir_path);

    close(file_fd);
    attachment_free(pending);
    TEST_ASSERT(access(file_path, F_OK) != 0);
    free(file_path);
    rm_rf(root);
    free(root);
}

static void test_refuses_paths_wrong_digest_and_oversize(void) {
    char *root = attachment_root_new();
    char digest[65];
    memset(digest, '0', 64);
    digest[64] = '\0';

    const char *bad_names[] = {"../escape", "/absolute", "..", "a/b", "a\\b", "bad\nname"};
    for (size_t i = 0; i < sizeof(bad_names) / sizeof(bad_names[0]); i++) {
        char *err = NULL;
        AttachmentPending *p = attachment_begin(
            root, "id", "00000000-0000-4000-8000-000000000001", bad_names[i], 0, digest, &err);
        free(err);
        TEST_ASSERT(p == NULL);
    }

    char *err = NULL;
    AttachmentPending *over = attachment_begin(
        root, "id", "00000000-0000-4000-8000-000000000001", "x", ATTACHMENT_LIMIT + 1, digest, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(over == NULL);

    AttachmentPending *pending = attachment_begin(
        root, "id", "00000000-0000-4000-8000-000000000001", "x", 1, digest, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(pending != NULL);
    uint64_t rec = 0;
    TEST_ASSERT(attachment_append(pending, "id", 0, (const uint8_t *)"x", 1, &rec, &err));
    free(err);
    err = NULL;
    TEST_ASSERT(attachment_seal(pending, &err) < 0);
    free(err);
    err = NULL;

    char *dir_path = rapier_path_join(root, pending->directory_name);
    char *file_path = rapier_path_join(dir_path, pending->name);
    free(dir_path);
    attachment_free(pending);
    TEST_ASSERT(access(file_path, F_OK) != 0);
    free(file_path);

    char *outside = rapier_path_join(root, "outside");
    char *link_path = rapier_path_join(root, "link");
    TEST_ASSERT(mkdir(outside, 0700) == 0);
    TEST_ASSERT(symlink(outside, link_path) == 0);
    AttachmentPending *linked = attachment_begin(
        link_path, "id", "00000000-0000-4000-8000-000000000001", "x", 0, digest, &err);
    free(err);
    TEST_ASSERT(linked == NULL);

    free(outside);
    free(link_path);
    rm_rf(root);
    free(root);
}

static void test_full_attachment_limit_is_streamed_and_retained(void) {
    char *root = attachment_root_new();
    uint8_t *block = (uint8_t *)malloc(ATTACHMENT_CHUNK);
    TEST_ASSERT(block != NULL);
    memset(block, 0x9d, ATTACHMENT_CHUNK);

    Sha256Ctx ctx;
    sha256_init(&ctx);
    for (uint64_t offset = 0; offset < ATTACHMENT_LIMIT; offset += ATTACHMENT_CHUNK) {
        size_t chunk_len = (ATTACHMENT_LIMIT - offset) < ATTACHMENT_CHUNK
                               ? (size_t)(ATTACHMENT_LIMIT - offset)
                               : ATTACHMENT_CHUNK;
        sha256_update(&ctx, block, chunk_len);
    }
    uint8_t raw_hash[32];
    char digest[65];
    sha256_final(&ctx, raw_hash);
    hex_encode_bytes(raw_hash, 32, digest);

    char *err = NULL;
    AttachmentPending *pending = attachment_begin(
        root, "id", "00000000-0000-4000-8000-000000000001", "full.bin", ATTACHMENT_LIMIT, digest, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(pending != NULL);

    uint64_t seq = 0;
    for (uint64_t offset = 0; offset < ATTACHMENT_LIMIT; offset += ATTACHMENT_CHUNK, seq++) {
        size_t chunk_len = (ATTACHMENT_LIMIT - offset) < ATTACHMENT_CHUNK
                               ? (size_t)(ATTACHMENT_LIMIT - offset)
                               : ATTACHMENT_CHUNK;
        uint64_t rec = 0;
        bool ok = attachment_append(pending, "id", seq, block, chunk_len, &rec, &err);
        free(err);
        err = NULL;
        TEST_ASSERT(ok);
    }
    free(block);

    int file_fd = attachment_seal(pending, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(file_fd >= 0);

    struct stat st;
    TEST_ASSERT(fstat(file_fd, &st) == 0);
    TEST_ASSERT((uint64_t)st.st_size == ATTACHMENT_LIMIT);

    attachment_retain(pending);
    char *dir_path = rapier_path_join(root, pending->directory_name);
    char *file_path = rapier_path_join(dir_path, pending->name);
    free(dir_path);

    close(file_fd);
    attachment_free(pending);
    TEST_ASSERT(rapier_is_file(file_path));

    int rfd = attachment_private_directory(root, &err);
    free(err);
    TEST_ASSERT(rfd >= 0);
    attachment_clean_expired(rfd);
    close(rfd);
    TEST_ASSERT(rapier_is_file(file_path));

    free(file_path);
    rm_rf(root);
    free(root);
}

static void test_cancel_cannot_follow_a_replaced_stage_directory(void) {
    char *root = custody_fixture_new();
    char *outside = custody_fixture_new();
    AttachmentPending *pending = custody_stage(root);
    char *copied = custody_staged_path(root);
    char *original_directory = rapier_path_join(root, pending->directory_name);
    char *moved = rapier_path_join(root, "retained-original");

    TEST_ASSERT(rename(original_directory, moved) == 0);
    char *outside_report = rapier_path_join(outside, "report.html");
    write_cstr_file(outside_report, "user-owned");
    TEST_ASSERT(symlink(outside, original_directory) == 0);

    attachment_free(pending);
    assert_file_cstr_eq(outside_report, "user-owned");

    free(copied);
    free(original_directory);
    free(moved);
    free(outside_report);
    rm_rf(root);
    rm_rf(outside);
    free(root);
    free(outside);
}

static void test_failed_seal_cannot_delete_a_replacement_file(void) {
    char *root = custody_fixture_new();
    AttachmentPending *pending = custody_stage(root);
    char *copied = custody_staged_path(root);
    char *dir_path = rapier_path_join(root, pending->directory_name);
    char *kept = rapier_path_join(dir_path, "original-kept");

    TEST_ASSERT(rename(copied, kept) == 0);
    write_cstr_file(copied, "user-owned replacement");

    char *err = NULL;
    TEST_ASSERT(attachment_seal(pending, &err) < 0);
    free(err);
    attachment_free(pending);
    assert_file_cstr_eq(copied, "user-owned replacement");

    free(copied);
    free(dir_path);
    free(kept);
    rm_rf(root);
    free(root);
}

static void test_expiration_does_not_collect_a_live_transfer(void) {
    char *root = custody_fixture_new();
    AttachmentPending *pending = custody_stage(root);
    char *copied = custody_staged_path(root);
    char *dir_path = rapier_path_join(root, pending->directory_name);
    set_path_aged(dir_path, (time_t)ATTACHMENT_TTL_SECS + 1);

    char empty_digest[65];
    sha256_hex("", 0, empty_digest);
    char *err = NULL;
    AttachmentPending *other = attachment_begin(
        root, "other", "00000000-0000-4000-8000-000000000001", "other.txt", 0, empty_digest, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(other != NULL);

    assert_file_cstr_eq(copied, "exact");
    int sfd = attachment_seal(pending, &err);
    free(err);
    TEST_ASSERT(sfd >= 0);
    close(sfd);

    attachment_free(other);
    attachment_free(pending);
    free(copied);
    free(dir_path);
    rm_rf(root);
    free(root);
}

static void test_expiration_removes_only_unchanged_owned_shapes(void) {
    char *root = custody_fixture_new();
    char *outside = custody_fixture_new();
    AttachmentPending *pending = custody_stage(root);
    char *copied_dir = rapier_path_join(root, pending->directory_name);
    char *copied = rapier_path_join(copied_dir, pending->name);

    char *err = NULL;
    int sfd = attachment_seal(pending, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(sfd >= 0);
    close(sfd);
    attachment_retain(pending);
    attachment_free(pending);
    set_path_aged(copied_dir, (time_t)ATTACHMENT_TTL_SECS + 1);

    char *changed = rapier_path_join(root, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    TEST_ASSERT(mkdir(changed, 0700) == 0);
    char *changed_orig = rapier_path_join(changed, "original");
    char *changed_other = rapier_path_join(changed, "another-file");
    write_cstr_file(changed_orig, "kept");
    write_cstr_file(changed_other, "also kept");
    set_path_aged(changed, (time_t)ATTACHMENT_TTL_SECS + 1);

    char *valuable = rapier_path_join(outside, "valuable");
    write_cstr_file(valuable, "not staging");
    char *link_b = rapier_path_join(root, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    TEST_ASSERT(symlink(outside, link_b) == 0);

    char *partial = rapier_path_join(root, "cccccccccccccccccccccccccccccccc");
    TEST_ASSERT(mkdir(partial, 0700) == 0);
    char *partial_bin = rapier_path_join(partial, "partial.bin");
    write_cstr_file(partial_bin, "partial");
    TEST_ASSERT(chmod(partial_bin, 0600) == 0);
    set_path_aged(partial, (time_t)ATTACHMENT_TTL_SECS + 1);

    char empty_digest[65];
    sha256_hex("", 0, empty_digest);
    AttachmentPending *other = attachment_begin(
        root, "other", "00000000-0000-4000-8000-000000000001", "other.txt", 0, empty_digest, &err);
    free(err);
    TEST_ASSERT(other != NULL);

    TEST_ASSERT(access(copied, F_OK) != 0);
    TEST_ASSERT(access(partial, F_OK) != 0);
    assert_file_cstr_eq(changed_orig, "kept");
    assert_file_cstr_eq(changed_other, "also kept");
    assert_file_cstr_eq(valuable, "not staging");

    attachment_free(other);
    free(copied_dir);
    free(copied);
    free(changed);
    free(changed_orig);
    free(changed_other);
    free(valuable);
    free(link_b);
    free(partial);
    free(partial_bin);
    rm_rf(root);
    rm_rf(outside);
    free(root);
    free(outside);
}

static void test_refuses_handoff_if_guard_cannot_be_durable(void) {
    char *root = NULL;
    AttachmentPending *pending = NULL;
    retention_stage(&root, &pending);
    char *dir_path = rapier_path_join(root, pending->directory_name);
    char *copy = rapier_path_join(dir_path, pending->name);
    path_only_directory(pending);

    char *err = NULL;
    TEST_ASSERT(attachment_seal(pending, &err) < 0);
    free(err);
    attachment_free(pending);
    TEST_ASSERT(access(copy, F_OK) != 0);

    free(dir_path);
    free(copy);
    rm_rf(root);
    free(root);
}

static void test_failed_delivery_timestamp_preserves_an_old_copy(void) {
    char *root = NULL;
    AttachmentPending *pending = NULL;
    retention_stage(&root, &pending);
    char *dir_path = rapier_path_join(root, pending->directory_name);
    char *copy = rapier_path_join(dir_path, pending->name);

    char *err = NULL;
    int sfd = attachment_seal(pending, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(sfd >= 0);
    close(sfd);

    age_pending(pending);
    path_only_directory(pending);
    attachment_retain(pending);
    attachment_free(pending);

    int rfd = attachment_private_directory(root, &err);
    free(err);
    TEST_ASSERT(rfd >= 0);
    attachment_clean_expired(rfd);
    close(rfd);

    assert_file_cstr_eq(copy, "x");

    free(dir_path);
    free(copy);
    rm_rf(root);
    free(root);
}

static void test_unknown_delivery_has_no_inferred_expiry(void) {
    char *root = NULL;
    AttachmentPending *pending = NULL;
    retention_stage(&root, &pending);
    char *dir_path = rapier_path_join(root, pending->directory_name);
    char *copy = rapier_path_join(dir_path, pending->name);

    char *err = NULL;
    int sfd = attachment_seal(pending, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(sfd >= 0);
    close(sfd);

    age_pending(pending);
    attachment_preserve(pending);
    attachment_free(pending);

    int rfd = attachment_private_directory(root, &err);
    free(err);
    TEST_ASSERT(rfd >= 0);
    attachment_clean_expired(rfd);
    close(rfd);

    assert_file_cstr_eq(copy, "x");

    free(dir_path);
    free(copy);
    rm_rf(root);
    free(root);
}

static void test_confirmed_delivery_expires_after_its_fresh_lifetime(void) {
    char *root = NULL;
    AttachmentPending *pending = NULL;
    retention_stage(&root, &pending);
    char *dir_path = rapier_path_join(root, pending->directory_name);
    char *copy = rapier_path_join(dir_path, pending->name);

    char *err = NULL;
    int sfd = attachment_seal(pending, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(sfd >= 0);
    close(sfd);

    age_pending(pending);
    attachment_retain(pending);
    TEST_ASSERT(count_dir_entries(dir_path) == 1);
    attachment_free(pending);

    int rfd = attachment_private_directory(root, &err);
    free(err);
    err = NULL;
    TEST_ASSERT(rfd >= 0);
    attachment_clean_expired(rfd);
    close(rfd);
    TEST_ASSERT(rapier_is_file(copy));

    set_path_aged(dir_path, (time_t)ATTACHMENT_TTL_SECS + 60);
    rfd = attachment_private_directory(root, &err);
    free(err);
    TEST_ASSERT(rfd >= 0);
    attachment_clean_expired(rfd);
    close(rfd);
    TEST_ASSERT(access(copy, F_OK) != 0);

    free(dir_path);
    free(copy);
    rm_rf(root);
    free(root);
}

static void check_saved_note_attrs(const char *path, const uint8_t *bytes, size_t bytes_len) {
    assert_file_eq(path, bytes, bytes_len);
    uint8_t value[32];
    const uint8_t expected_xattr[] = {0x00, 'm', 'e', 't', 'a', 'd', 'a', 't', 'a', 0xff};
    ssize_t xlen = getxattr(path, "user.rapier-test", value, sizeof(value));
    TEST_ASSERT(xlen == (ssize_t)sizeof(expected_xattr));
    TEST_ASSERT(memcmp(value, expected_xattr, sizeof(expected_xattr)) == 0);
    struct stat st;
    TEST_ASSERT(stat(path, &st) == 0);
    TEST_ASSERT((st.st_mode & 0777) == 0640);
}

static void test_saves_keep_attributes_links_and_writable_files_in_read_only_folders(void) {
    struct stat self_st;
    if (stat("/proc/self", &self_st) == 0 && self_st.st_uid == 0) {
        fprintf(stderr, "skipped: running as root, which bypasses read-only folder modes\n");
        return;
    }

    char *root = make_temp_path("rapier-save-cell");
    TEST_ASSERT(mkdir(root, 0755) == 0);
    char *folder = rapier_path_join(root, "documents");
    TEST_ASSERT(mkdir(folder, 0755) == 0);
    char *recovery = rapier_path_join(root, "recovery");
    char *path = rapier_path_join(folder, "note.md");

    const uint8_t bytes[] = {
        '#', ' ', 'S', 'a', 'v', 'e', 'd', '\r', '\n', '\r', '\n',
        'E', 'x', 'a', 'c', 't', ' ', 0xf0, 0x9f, 0x8c, 0xb1, '\r', '\n'
    };
    const uint8_t xattr_val[] = {0x00, 'm', 'e', 't', 'a', 'd', 'a', 't', 'a', 0xff};

    write_cstr_file(path, "old bytes and a longer tail to remove");
    TEST_ASSERT(chmod(path, 0640) == 0);
    TEST_ASSERT(setxattr(path, "user.rapier-test", xattr_val, sizeof(xattr_val), 0) == 0);

    char digest[65];
    files_sha256(bytes, sizeof(bytes), digest);

    char *gen = NULL;
    char *err = NULL;
    int err_no = 0;
    TEST_ASSERT(files_write_verified(path, bytes, sizeof(bytes), digest, recovery, &gen, &err_no, &err));
    free(gen);
    gen = NULL;
    free(err);
    err = NULL;
    check_saved_note_attrs(path, bytes, sizeof(bytes));

    char *alias = rapier_path_join(folder, "alias.md");
    TEST_ASSERT(link(path, alias) == 0);
    struct stat st;
    TEST_ASSERT(stat(path, &st) == 0);
    ino_t inode = st.st_ino;

    write_cstr_file(path, "replace this longer text and its trailing bytes");
    TEST_ASSERT(files_write_verified(path, bytes, sizeof(bytes), digest, recovery, &gen, &err_no, &err));
    free(gen);
    gen = NULL;
    free(err);
    err = NULL;
    check_saved_note_attrs(path, bytes, sizeof(bytes));
    assert_file_eq(alias, bytes, sizeof(bytes));
    TEST_ASSERT(stat(path, &st) == 0 && st.st_ino == inode);
    TEST_ASSERT(unlink(alias) == 0);
    free(alias);

    TEST_ASSERT(chmod(folder, 0555) == 0);
    write_cstr_file(path, "replace this longer text and its trailing bytes");
    bool saved = files_write_verified(path, bytes, sizeof(bytes), digest, recovery, &gen, &err_no, &err);
    TEST_ASSERT(chmod(folder, 0755) == 0);
    free(gen);
    free(err);
    TEST_ASSERT(saved);
    check_saved_note_attrs(path, bytes, sizeof(bytes));
    TEST_ASSERT(stat(path, &st) == 0 && st.st_ino == inode);
    TEST_ASSERT(count_dir_entries(recovery) == 0);

    free(folder);
    free(recovery);
    free(path);
    rm_rf(root);
    free(root);
}

typedef struct {
    const uint8_t *data;
    size_t len;
    size_t pos;
} SliceReader;

static ssize_t slice_read_cb(void *ctx, uint8_t *buf, size_t len, char **err_out) {
    (void)err_out;
    SliceReader *r = (SliceReader *)ctx;
    if (r->pos >= r->len || len == 0) return 0;
    size_t avail = r->len - r->pos;
    size_t n = len < avail ? len : avail;
    memcpy(buf, r->data + r->pos, n);
    r->pos += n;
    return (ssize_t)n;
}

typedef struct {
    uint8_t byte;
    uint64_t remaining;
} RepeatReader;

static ssize_t repeat_read_cb(void *ctx, uint8_t *buf, size_t len, char **err_out) {
    (void)err_out;
    RepeatReader *r = (RepeatReader *)ctx;
    if (r->remaining == 0 || len == 0) return 0;
    size_t n = (uint64_t)len < r->remaining ? len : (size_t)r->remaining;
    memset(buf, r->byte, n);
    r->remaining -= (uint64_t)n;
    return (ssize_t)n;
}

static void test_bounded_documents_keep_every_byte_or_refuse(void) {
    const uint8_t bytes[] = {
        0xef, 0xbb, 0xbf, 'F', 'i', 'r', 's', 't', '\r', '\n', 'L', 'a', 's', 't', 0x00, 0xff
    };
    SliceReader sr = {bytes, sizeof(bytes), 0};
    uint8_t *out = NULL;
    size_t out_len = 0;
    char *err = NULL;
    TEST_ASSERT(files_read_document_cb(slice_read_cb, &sr, &out, &out_len, &err));
    free(err);
    err = NULL;
    TEST_ASSERT(out != NULL && out_len == sizeof(bytes));
    TEST_ASSERT(memcmp(out, bytes, sizeof(bytes)) == 0);
    free(out);
    out = NULL;

    RepeatReader exact_r = {'x', RAPIER_MAX_DOCUMENT};
    TEST_ASSERT(files_read_document_cb(repeat_read_cb, &exact_r, &out, &out_len, &err));
    free(err);
    err = NULL;
    TEST_ASSERT(out != NULL && (uint64_t)out_len == RAPIER_MAX_DOCUMENT);
    for (size_t i = 0; i < out_len; i++) {
        if (out[i] != 'x') TEST_ASSERT(false);
    }
    free(out);
    out = NULL;

    RepeatReader oversized = {'x', RAPIER_MAX_DOCUMENT + 100};
    TEST_ASSERT(!files_read_document_cb(repeat_read_cb, &oversized, &out, &out_len, &err));
    TEST_ASSERT(out == NULL);
    TEST_ASSERT(err != NULL && strcmp(err, "the file is larger than 64 MiB") == 0);
    TEST_ASSERT(oversized.remaining == 99);
    free(err);
}

typedef struct {
    bool sent_prefix;
} BrokenChainReader;

static ssize_t broken_chain_read_cb(void *ctx, uint8_t *buf, size_t len, char **err_out) {
    BrokenChainReader *b = (BrokenChainReader *)ctx;
    if (!b->sent_prefix) {
        TEST_ASSERT(len >= 6);
        memcpy(buf, "prefix", 6);
        b->sent_prefix = true;
        return 6;
    }
    if (err_out) *err_out = rapier_strdup("input interrupted");
    return -1;
}

static void test_failed_read_never_returns_a_prefix(void) {
    BrokenChainReader br = {false};
    uint8_t *out = (uint8_t *)0x1;
    size_t out_len = 123;
    char *err = NULL;
    TEST_ASSERT(!files_read_document_cb(broken_chain_read_cb, &br, &out, &out_len, &err));
    TEST_ASSERT(out == NULL && out_len == 0);
    TEST_ASSERT(err != NULL && strcmp(err, "input interrupted") == 0);
    free(err);
}

static void test_quit_requires_each_current_renderer_and_retries_a_refusal(void) {
    QuitOwner owners[2] = {
        {(char *)"one", 11},
        {(char *)"two", 22}
    };
    QuitCheckpoints quit;
    quit_checkpoints_init(&quit);

    uint64_t refused = quit_checkpoints_begin(&quit, owners, 2);
    TEST_ASSERT(!quit_checkpoints_complete(&quit, refused, "one", true, 11, true));
    TEST_ASSERT(!quit_checkpoints_ready(&quit, refused));
    TEST_ASSERT(!quit_checkpoints_complete(&quit, refused, "one", true, 11, true));
    TEST_ASSERT(!quit_checkpoints_complete(&quit, refused, "two", true, 22, false));
    TEST_ASSERT(!quit_checkpoints_complete(&quit, refused, "two", true, 22, true));
    TEST_ASSERT(!quit_checkpoints_ready(&quit, refused));

    uint64_t retry = quit_checkpoints_begin(&quit, owners, 2);
    TEST_ASSERT(!quit_checkpoints_complete(&quit, refused, "two", true, 22, true));
    TEST_ASSERT(!quit_checkpoints_complete(&quit, retry, "two", true, 21, true));
    TEST_ASSERT(!quit_checkpoints_complete(&quit, retry, "unknown", true, 22, true));
    TEST_ASSERT(!quit_checkpoints_complete(&quit, retry, "one", true, 11, true));
    TEST_ASSERT(!quit_checkpoints_complete(&quit, retry, "one", true, 11, true));
    TEST_ASSERT(!quit_checkpoints_ready(&quit, retry));
    TEST_ASSERT(quit_checkpoints_complete(&quit, retry, "two", true, 22, true));
    TEST_ASSERT(quit_checkpoints_ready(&quit, retry));

    quit_checkpoints_cancel(&quit);
    TEST_ASSERT(!quit_checkpoints_ready(&quit, retry));
    quit_checkpoints_free(&quit);
}

static void test_first_launch_keeps_another_documents_draft_slot(void) {
    KeptSlot kept[2] = {
        {1, "/work/a.md"},
        {3, "/work/c.md"}
    };
    TEST_ASSERT(host_starting_slot(NULL, kept, 2) == 1);
    TEST_ASSERT(host_starting_slot("/work/a.md", kept, 2) == 1);
    TEST_ASSERT(host_starting_slot("/work/c.md", kept, 2) == 3);
    TEST_ASSERT(host_starting_slot("/work/b.md", kept, 2) == 2);
    TEST_ASSERT(host_starting_slot(RAPIER_NEW_DOCUMENT, kept, 2) == 2);
    TEST_ASSERT(host_starting_slot("/work/b.md", NULL, 0) == 1);
    KeptSlot only_second[1] = {{2, "/work/b.md"}};
    TEST_ASSERT(host_starting_slot(NULL, only_second, 1) == 2);
    TEST_ASSERT(host_starting_slot(NULL, NULL, 0) == 1);
}

static char *kept_slot_lookup(uint32_t slot, void *userdata) {
    (void)userdata;
    if (slot == 1) return rapier_strdup("/work/a.md");
    if (slot == 3) return rapier_strdup("/work/c.md");
    return NULL;
}

static char *empty_slot_lookup(uint32_t slot, void *userdata) {
    (void)slot;
    (void)userdata;
    return NULL;
}

static void test_a_reopened_file_takes_its_kept_draft_back(void) {
    const uint32_t open_two[1] = {2};
    const uint32_t open_one_two[2] = {1, 2};
    TEST_ASSERT(host_next_slot("/work/a.md", open_two, 1, kept_slot_lookup, NULL) == 1);
    TEST_ASSERT(host_next_slot("/work/d.md", open_two, 1, kept_slot_lookup, NULL) == 4);
    TEST_ASSERT(host_next_slot(NULL, NULL, 0, empty_slot_lookup, NULL) == 2);
    TEST_ASSERT(host_next_slot("/work/a.md", open_one_two, 2, kept_slot_lookup, NULL) == 4);
}

static void assert_copy_name_eq(const char *folder, const char *asked, const char *expected) {
    char *got = host_free_copy_name(folder, asked);
    TEST_ASSERT(got != NULL && strcmp(got, expected) == 0);
    free(got);
}

static void test_copy_names(void) {
    char *folder = make_temp_path("rapier-copy");
    TEST_ASSERT(rapier_mkdir_p(folder, 0755));

    assert_copy_name_eq(folder, "five (copy).md", "five (copy).md");

    char *p1 = rapier_path_join(folder, "five (copy).md");
    write_cstr_file(p1, "");
    free(p1);
    assert_copy_name_eq(folder, "five (copy).md", "five (copy 2).md");

    char *p2 = rapier_path_join(folder, "five (copy 2).md");
    write_cstr_file(p2, "");
    free(p2);
    assert_copy_name_eq(folder, "five (copy).md", "five (copy 3).md");

    char *p3 = rapier_path_join(folder, "a (copy).rapier.html");
    write_cstr_file(p3, "");
    free(p3);
    assert_copy_name_eq(folder, "a (copy).rapier.html", "a (copy 2).rapier.html");
    assert_copy_name_eq(folder, "plain.md", "plain.md");

    rm_rf(folder);
    free(folder);
}

static void test_where_the_next_document_goes(void) {
    HostHolding states[8];
    memset(states, 0, sizeof(states));
    states[1].file = true;
    states[2].imported = true;
    states[3].unsaved = true;
    states[4].given_text = true;
    states[5].opening = true;
    states[6].others_waiting = true;
    states[7].view_open = true;

    HostPlace places[8] = {
        HOST_PLACE_THIS_WINDOW,
        HOST_PLACE_OWN_WINDOW,
        HOST_PLACE_OWN_WINDOW,
        HOST_PLACE_OWN_WINDOW,
        HOST_PLACE_OWN_WINDOW,
        HOST_PLACE_OWN_WINDOW,
        HOST_PLACE_OWN_WINDOW,
        HOST_PLACE_OWN_WINDOW
    };
    HostRoute routes[2] = {HOST_ROUTE_FILE, HOST_ROUTE_NEW_DOCUMENT};

    for (size_t i = 0; i < 8; i++) {
        for (size_t r = 0; r < 2; r++) {
            TEST_ASSERT(host_goes_to(states[i], routes[r]) == places[i]);
        }
    }
}

static void test_views(void) {
    const char *views_list[4] = {"notes", "draw", "paint", "jxl"};
    for (size_t i = 0; i < 4; i++) {
        char *path = rapier_fmt("%s%s", RAPIER_VIEW_PREFIX, views_list[i]);
        const char *got = rapier_view_of(path);
        TEST_ASSERT(got != NULL && strcmp(got, views_list[i]) == 0);
        free(path);
    }
    TEST_ASSERT(rapier_view_of("rapier:view:settings") == NULL);
    TEST_ASSERT(rapier_view_of("notes") == NULL);

    char *f1 = rapier_launch_fragment("rapier:note:abc:123");
    TEST_ASSERT(f1 != NULL && strcmp(f1, "n/abc:123") == 0);
    free(f1);

    char *f2 = rapier_launch_fragment("rapier:note:../escape");
    TEST_ASSERT(f2 == NULL);

    char *f3 = rapier_launch_fragment("rapier:view:notes");
    TEST_ASSERT(f3 != NULL && strcmp(f3, "v/notes") == 0);
    free(f3);
}

static void test_identity_and_names_cannot_add_launch_commands(void) {
    const char *bad_ids[] = {"", "../note", "x;y", "x%f", "x\ny"};
    for (size_t i = 0; i < sizeof(bad_ids) / sizeof(bad_ids[0]); i++) {
        TEST_ASSERT(!note_shortcuts_valid_id(bad_ids[i]));
    }

    const char *bad_names[] = {"../note.md", "name\nExec=bad.md", "a\\b.md", "a\"b.md", ".."};
    for (size_t i = 0; i < sizeof(bad_names) / sizeof(bad_names[0]); i++) {
        char *err = NULL;
        char *res = note_shortcuts_entry("/opt/rapier", bad_names[i], "abc:123", &err);
        free(err);
        TEST_ASSERT(res == NULL);
    }

    char *err = NULL;
    char *text = note_shortcuts_entry(
        "/opt/a % $ \" \\ ` bin/rapier", "Caf\xc3\xa9 & tea.md", "abc:123", &err);
    free(err);
    TEST_ASSERT(text != NULL);
    TEST_ASSERT(strstr(text, "Name=Caf\xc3\xa9 & tea\n") != NULL);

    size_t exec_lines = 0;
    const char *p = text;
    while (*p) {
        if (strncmp(p, "Exec=", 5) == 0) exec_lines++;
        const char *nl = strchr(p, '\n');
        if (!nl) break;
        p = nl + 1;
    }
    TEST_ASSERT(exec_lines == 1);
    TEST_ASSERT(strstr(text, "%%") != NULL);
    const char *tail = "StartupWMClass=rapier\n";
    size_t text_len = strlen(text);
    size_t tail_len = strlen(tail);
    TEST_ASSERT(text_len >= tail_len && strcmp(text + text_len - tail_len, tail) == 0);
    free(text);
}

static void test_pin_updates_only_its_identity_and_open_does_not_pin(void) {
    char *data = make_temp_path("rapier-note-shortcuts");
    TEST_ASSERT(rapier_mkdir_p(data, 0755));
    const char *exe = "/opt/Rapier/rapier-linux";

    char *err = NULL;
    bool written = true;
    TEST_ASSERT(note_shortcuts_write(data, exe, "One.md", "abc:1", true, &written, &err));
    free(err);
    err = NULL;
    TEST_ASSERT(!written);

    TEST_ASSERT(note_shortcuts_write(data, exe, "One.md", "abc:1", false, &written, &err));
    free(err);
    err = NULL;
    TEST_ASSERT(written);

    TEST_ASSERT(note_shortcuts_write(data, exe, "Two.md", "abc:2", false, &written, &err));
    free(err);
    err = NULL;
    TEST_ASSERT(written);

    TEST_ASSERT(note_shortcuts_write(data, exe, "Renamed.md", "abc:1", true, &written, &err));
    free(err);
    err = NULL;
    TEST_ASSERT(written);

    char *p1 = note_shortcuts_path(data, "abc:1", &err);
    free(err);
    err = NULL;
    TEST_ASSERT(p1 != NULL);
    size_t c1_len = 0;
    char *c1 = (char *)rapier_read_file(p1, &c1_len);
    TEST_ASSERT(c1 != NULL && strstr(c1, "Name=Renamed\n") != NULL);
    free(c1);

    char *p2 = note_shortcuts_path(data, "abc:2", &err);
    free(err);
    err = NULL;
    TEST_ASSERT(p2 != NULL);
    size_t c2_len = 0;
    char *c2 = (char *)rapier_read_file(p2, &c2_len);
    TEST_ASSERT(c2 != NULL && strstr(c2, "Name=Two\n") != NULL);
    free(c2);

    char *apps_dir = rapier_path_join(data, "applications");
    TEST_ASSERT(count_dir_entries(apps_dir) == 2);

    char *unrelated = rapier_path_join(apps_dir, "keep.desktop");
    write_cstr_file(unrelated, "keep");
    note_shortcuts_uninstall(data);

    TEST_ASSERT(access(p1, F_OK) != 0);
    TEST_ASSERT(access(p2, F_OK) != 0);
    assert_file_cstr_eq(unrelated, "keep");

    free(p1);
    free(p2);
    free(apps_dir);
    free(unrelated);
    rm_rf(data);
    free(data);
}

static void assert_readlink_eq(const char *path, const char *expected) {
    char buf[512];
    ssize_t n = readlink(path, buf, sizeof(buf) - 1);
    TEST_ASSERT(n >= 0);
    buf[n] = '\0';
    TEST_ASSERT(strcmp(buf, expected) == 0);
}

static int bind_unix_listener(const char *socket_path) {
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    TEST_ASSERT(fd >= 0);
    struct sockaddr_un addr;
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    TEST_ASSERT(strlen(socket_path) < sizeof(addr.sun_path));
    strcpy(addr.sun_path, socket_path);
    TEST_ASSERT(bind(fd, (struct sockaddr *)&addr, sizeof(addr)) == 0);
    TEST_ASSERT(listen(fd, 4) == 0);
    return fd;
}

static void test_unfamiliar_lock_shapes_leave_startup_to_chromium(void) {
    char *dir = make_temp_path("rapier-ps");
    TEST_ASSERT(mkdir(dir, 0755) == 0);
    char *lock = rapier_path_join(dir, "SingletonLock");
    char *sock = rapier_path_join(dir, "SingletonSocket");

    write_cstr_file(lock, "remote-host-1234");
    bool released = true;
    TEST_ASSERT(profile_release_for_host(dir, "local", &released) && !released);
    assert_file_cstr_eq(lock, "remote-host-1234");
    TEST_ASSERT(unlink(lock) == 0);

    TEST_ASSERT(mkdir(lock, 0755) == 0);
    TEST_ASSERT(profile_release_for_host(dir, "local", &released) && !released);
    TEST_ASSERT(rapier_is_dir(lock));
    TEST_ASSERT(rmdir(lock) == 0);

    TEST_ASSERT(symlink("remote-host-1234", lock) == 0);
    TEST_ASSERT(symlink(sock, sock) == 0);
    TEST_ASSERT(profile_release_for_host(dir, "local", &released) && !released);
    assert_readlink_eq(lock, "remote-host-1234");

    free(lock);
    free(sock);
    rm_rf(dir);
    free(dir);
}

static void test_only_a_foreign_lock_without_an_answering_browser_is_released(void) {
    char *dir = make_temp_path("rapier-pl");
    TEST_ASSERT(mkdir(dir, 0755) == 0);
    char *lock = rapier_path_join(dir, "SingletonLock");
    char *sock = rapier_path_join(dir, "SingletonSocket");
    char *kept_doc = rapier_path_join(dir, "kept-document");
    write_cstr_file(kept_doc, "exact\r\n");

    bool released = true;
    TEST_ASSERT(profile_release_for_host(dir, "local", &released) && !released);

    const char *targets[3] = {"local-1234", "remote-no-pid", "remote-0"};
    for (size_t i = 0; i < 3; i++) {
        TEST_ASSERT(symlink(targets[i], lock) == 0);
        TEST_ASSERT(profile_release_for_host(dir, "local", &released) && !released);
        assert_readlink_eq(lock, targets[i]);
        TEST_ASSERT(unlink(lock) == 0);
    }

    TEST_ASSERT(symlink("remote-host-1234", lock) == 0);
    int listener = bind_unix_listener(sock);
    TEST_ASSERT(profile_release_for_host(dir, "local", &released) && !released);
    close(listener);
    TEST_ASSERT(profile_release_for_host(dir, "local", &released) && released);
    TEST_ASSERT(unlink(sock) == 0);

    TEST_ASSERT(symlink("remote-host-1234", lock) == 0);
    TEST_ASSERT(profile_release_for_host(dir, "local", &released) && released);
    assert_file_cstr_eq(kept_doc, "exact\r\n");

    Buf lb;
    buf_init(&lb);
    for (int i = 0; i < 20; i++) buf_push_str(&lb, "profile-");
    char *long_sub = buf_detach(&lb);
    char *long_dir = rapier_path_join(dir, long_sub);
    free(long_sub);
    TEST_ASSERT(mkdir(long_dir, 0755) == 0);

    char *long_lock = rapier_path_join(long_dir, "SingletonLock");
    char *long_sock = rapier_path_join(long_dir, "SingletonSocket");
    TEST_ASSERT(symlink("remote-host-1234", long_lock) == 0);
    TEST_ASSERT(profile_release_for_host(long_dir, "local", &released) && released);

    TEST_ASSERT(symlink("remote-host-1234", long_lock) == 0);
    listener = bind_unix_listener(sock);
    TEST_ASSERT(symlink(sock, long_sock) == 0);
    TEST_ASSERT(profile_release_for_host(long_dir, "local", &released) && !released);
    close(listener);
    TEST_ASSERT(profile_release_for_host(long_dir, "local", &released) && released);

    free(long_lock);
    free(long_sock);
    free(long_dir);
    free(lock);
    free(sock);
    free(kept_doc);
    rm_rf(dir);
    free(dir);
}

static void test_tiling_names(void) {
    const char *first_group[] = {
        "bspwm", "i3", "Hyprland", "qtile", "LG3D xmonad", "awesome v4.3", "river"
    };
    for (size_t i = 0; i < sizeof(first_group) / sizeof(first_group[0]); i++) {
        bool expected = strncmp(first_group[i], "LG3D", 4) != 0;
        TEST_ASSERT(wm_named_tiling(first_group[i]) == expected);
    }
    const char *second_group[] = {"GNOME", "xfwm4", "KWin", "Openbox", "ubuntu:GNOME"};
    for (size_t i = 0; i < sizeof(second_group) / sizeof(second_group[0]); i++) {
        TEST_ASSERT(!wm_named_tiling(second_group[i]));
    }
}

typedef struct {
    char *base;
    char *root;
} FolderFixture;

static atomic_uint folder_fixture_seq = 0;

static FolderFixture folder_fixture_new(void) {
    unsigned int seq = atomic_fetch_add(&folder_fixture_seq, 1);
    FolderFixture f;
    f.base = rapier_fmt("%s/rapier-folder-%d-%u", test_tmpdir(), (int)getpid(), seq);
    TEST_ASSERT(f.base != NULL);
    rm_rf(f.base);
    TEST_ASSERT(mkdir(f.base, 0755) == 0);
    f.root = rapier_path_join(f.base, "selected");
    TEST_ASSERT(mkdir(f.root, 0755) == 0);
    char *note = rapier_path_join(f.root, "note.md");
    char *outside = rapier_path_join(f.base, "outside.md");
    write_cstr_file(note, "original\n");
    write_cstr_file(outside, "outside\n");
    free(note);
    free(outside);
    return f;
}

static void folder_fixture_free(FolderFixture *f) {
    rm_rf(f->base);
    free(f->root);
    free(f->base);
    f->root = NULL;
    f->base = NULL;
}

static Broker *folder_fixture_broker(const FolderFixture *f) {
    char *err = NULL;
    Broker *b = broker_open(f->root, &err);
    free(err);
    TEST_ASSERT(b != NULL);
    return b;
}

static JsonValue *folder_row(Broker *b, const char *path) {
    JsonValue *args = json_new_object();
    json_object_set_str(args, "path", path);
    char *err = NULL;
    JsonValue *res = broker_dispatch(b, "lookup", args, &err);
    json_free(args);
    free(err);
    TEST_ASSERT(res != NULL);
    return res;
}

static JsonValue *folder_start(Broker *b, const JsonValue *row, const void *bytes, size_t len) {
    char digest[65];
    char orig_digest[65];
    sha256_hex(bytes, len, digest);
    sha256_hex("original\n", 9, orig_digest);

    JsonValue *expected = json_new_object();
    json_object_set_uint(expected, "size", 9);
    json_object_set(expected, "version", json_clone(json_get(row, "version")));
    json_object_set_str(expected, "digest", orig_digest);

    JsonValue *args = json_new_object();
    json_object_set(args, "id", json_clone(json_get(row, "id")));
    json_object_set_uint(args, "size", (uint64_t)len);
    json_object_set_str(args, "digest", digest);
    json_object_set(args, "expected", expected);

    char *err = NULL;
    JsonValue *token = broker_dispatch(b, "writeStart", args, &err);
    json_free(args);
    free(err);
    TEST_ASSERT(token != NULL);
    return token;
}

static void folder_chunk(Broker *b, const JsonValue *token, const void *bytes, size_t len) {
    char *b64 = base64_encode((const uint8_t *)bytes, len, NULL);
    TEST_ASSERT(b64 != NULL);
    JsonValue *args = json_new_object();
    json_object_set(args, "write", json_clone(token));
    json_object_set_uint(args, "offset", 0);
    json_object_set_str(args, "data", b64);
    free(b64);

    char *err = NULL;
    JsonValue *res = broker_dispatch(b, "writeChunk", args, &err);
    json_free(args);
    free(err);
    TEST_ASSERT(res != NULL);
    json_free(res);
}

static size_t folder_staging_scan(const char *root, char **out_last_path) {
    if (out_last_path) *out_last_path = NULL;
    DIR *d = opendir(root);
    TEST_ASSERT(d != NULL);
    size_t count = 0;
    struct dirent *de;
    while ((de = readdir(d)) != NULL) {
        if (strncmp(de->d_name, ".rapier-save-", 13) == 0) {
            count++;
            if (out_last_path) {
                free(*out_last_path);
                *out_last_path = rapier_path_join(root, de->d_name);
            }
        }
    }
    closedir(d);
    return count;
}

static void assert_dispatch_err(Broker *b, const char *method, JsonValue *args_owned, const char *expected_code) {
    char *err = NULL;
    JsonValue *res = broker_dispatch(b, method, args_owned, &err);
    json_free(args_owned);
    TEST_ASSERT(res == NULL);
    TEST_ASSERT(err != NULL && strcmp(err, expected_code) == 0);
    free(err);
}

static void test_confined_paths_and_links_never_admit_outside_bytes(void) {
    FolderFixture f = folder_fixture_new();
    char *link_md = rapier_path_join(f.root, "link.md");
    char *root_link = rapier_path_join(f.base, "root-link");
    char *outside_md = rapier_path_join(f.base, "outside.md");
    char *hard_md = rapier_path_join(f.root, "hard.md");

    TEST_ASSERT(symlink("../outside.md", link_md) == 0);
    TEST_ASSERT(symlink(f.root, root_link) == 0);
    TEST_ASSERT(link(outside_md, hard_md) == 0);

    char *err = NULL;
    Broker *bad_root = broker_open(root_link, &err);
    TEST_ASSERT(bad_root == NULL);
    TEST_ASSERT(err != NULL && strcmp(err, "symlink_refused") == 0);
    free(err);

    Broker *b = folder_fixture_broker(&f);
    const char *bad_paths[] = {
        "../outside.md", "/etc/passwd", "a/../note.md", "a\\b", "a//b", "."
    };
    for (size_t i = 0; i < sizeof(bad_paths) / sizeof(bad_paths[0]); i++) {
        JsonValue *args = json_new_object();
        json_object_set_str(args, "path", bad_paths[i]);
        assert_dispatch_err(b, "lookup", args, "invalid_path");
    }

    JsonValue *a_link = json_new_object();
    json_object_set_str(a_link, "path", "link.md");
    assert_dispatch_err(b, "lookup", a_link, "symlink_refused");

    JsonValue *a_hard = json_new_object();
    json_object_set_str(a_hard, "path", "hard.md");
    assert_dispatch_err(b, "lookup", a_hard, "hardlink_refused");

    assert_file_cstr_eq(outside_md, "outside\n");

    broker_free(b);
    free(link_md);
    free(root_link);
    free(outside_md);
    free(hard_md);
    folder_fixture_free(&f);
}

static void test_incomplete_and_dropped_writes_preserve_the_original_and_clean_owned_staging(void) {
    FolderFixture f = folder_fixture_new();
    char *note_path = rapier_path_join(f.root, "note.md");

    Broker *b = folder_fixture_broker(&f);
    JsonValue *r = folder_row(b, "note.md");
    JsonValue *token = folder_start(b, r, "replacement\n", 12);
    folder_chunk(b, token, "partial", 7);

    JsonValue *fin_args = json_new_object();
    json_object_set(fin_args, "write", json_clone(token));
    assert_dispatch_err(b, "writeFinish", fin_args, "write_incomplete");

    assert_file_cstr_eq(note_path, "original\n");
    TEST_ASSERT(folder_staging_scan(f.root, NULL) == 1);

    json_free(token);
    json_free(r);
    broker_free(b);

    TEST_ASSERT(folder_staging_scan(f.root, NULL) == 0);
    assert_file_cstr_eq(note_path, "original\n");

    free(note_path);
    folder_fixture_free(&f);
}

static void test_concurrent_edit_is_kept_and_draft_gets_an_exclusive_verified_sibling(void) {
    FolderFixture f = folder_fixture_new();
    Broker *b = folder_fixture_broker(&f);
    JsonValue *r = folder_row(b, "note.md");
    JsonValue *token = folder_start(b, r, "draft\n", 6);
    folder_chunk(b, token, "draft\n", 6);

    char *note_path = rapier_path_join(f.root, "note.md");
    char *edited1 = rapier_path_join(f.root, "note (edited).md");
    char *edited2 = rapier_path_join(f.root, "note (edited 2).md");
    write_cstr_file(note_path, "other editor\n");
    write_cstr_file(edited1, "existing copy\n");

    JsonValue *fin_args = json_new_object();
    json_object_set(fin_args, "write", json_clone(token));
    char *err = NULL;
    JsonValue *reply = broker_dispatch(b, "writeFinish", fin_args, &err);
    json_free(fin_args);
    free(err);
    TEST_ASSERT(reply != NULL);

    const char *status = json_get_str(reply, "status");
    const char *dest = json_get_str(reply, "destinationName");
    TEST_ASSERT(status != NULL && strcmp(status, "kept-both") == 0);
    TEST_ASSERT(dest != NULL && strcmp(dest, "note (edited 2).md") == 0);

    assert_file_cstr_eq(note_path, "other editor\n");
    assert_file_cstr_eq(edited1, "existing copy\n");
    assert_file_cstr_eq(edited2, "draft\n");

    json_free(reply);
    json_free(token);
    json_free(r);
    broker_free(b);
    free(note_path);
    free(edited1);
    free(edited2);
    folder_fixture_free(&f);
}

static void test_checked_save_reopens_exact_bytes_and_unchanged_save_keeps_identity(void) {
    FolderFixture f = folder_fixture_new();
    Broker *b = folder_fixture_broker(&f);
    JsonValue *r = folder_row(b, "note.md");

    JsonValue *same = folder_start(b, r, "original\n", 9);
    folder_chunk(b, same, "original\n", 9);

    JsonValue *fin_same_args = json_new_object();
    json_object_set(fin_same_args, "write", json_clone(same));
    char *err = NULL;
    JsonValue *fin_same = broker_dispatch(b, "writeFinish", fin_same_args, &err);
    json_free(fin_same_args);
    free(err);
    err = NULL;
    TEST_ASSERT(fin_same != NULL);
    const char *st_same = json_get_str(fin_same, "status");
    TEST_ASSERT(st_same != NULL && strcmp(st_same, "unchanged") == 0);
    json_free(fin_same);

    JsonValue *close_same_args = json_new_object();
    json_object_set(close_same_args, "write", json_clone(same));
    JsonValue *close_same = broker_dispatch(b, "writeClose", close_same_args, &err);
    json_free(close_same_args);
    free(err);
    err = NULL;
    TEST_ASSERT(close_same != NULL);
    json_free(close_same);
    json_free(same);

    JsonValue *val_args = json_new_object();
    json_object_set(val_args, "id", json_clone(json_get(r, "id")));
    JsonValue *val_res = broker_dispatch(b, "validate", val_args, &err);
    json_free(val_args);
    free(err);
    err = NULL;
    TEST_ASSERT(val_res != NULL);
    TEST_ASSERT(json_equals(json_get(val_res, "version"), json_get(r, "version")));
    json_free(val_res);

    JsonValue *token = folder_start(b, r, "draft\n", 6);
    folder_chunk(b, token, "draft\n", 6);
    JsonValue *fin_args = json_new_object();
    json_object_set(fin_args, "write", json_clone(token));
    JsonValue *fin_res = broker_dispatch(b, "writeFinish", fin_args, &err);
    json_free(fin_args);
    free(err);
    err = NULL;
    TEST_ASSERT(fin_res != NULL);
    const char *st_saved = json_get_str(fin_res, "status");
    TEST_ASSERT(st_saved != NULL && strcmp(st_saved, "saved") == 0);
    json_free(fin_res);
    json_free(token);
    json_free(r);
    broker_free(b);

    Broker *reopened = folder_fixture_broker(&f);
    JsonValue *r2 = folder_row(reopened, "note.md");
    JsonValue *rs_args = json_new_object();
    json_object_set(rs_args, "id", json_clone(json_get(r2, "id")));
    JsonValue *read_obj = broker_dispatch(reopened, "readStart", rs_args, &err);
    json_free(rs_args);
    free(err);
    err = NULL;
    TEST_ASSERT(read_obj != NULL);

    JsonValue *rc_args = json_new_object();
    json_object_set(rc_args, "read", json_clone(json_get(read_obj, "read")));
    json_object_set_uint(rc_args, "offset", 0);
    json_object_set_uint(rc_args, "length", 65536);
    JsonValue *bytes_obj = broker_dispatch(reopened, "readChunk", rc_args, &err);
    json_free(rc_args);
    free(err);
    err = NULL;
    TEST_ASSERT(bytes_obj != NULL);
    const char *b64_data = json_get_str(bytes_obj, "data");
    TEST_ASSERT(b64_data != NULL && strcmp(b64_data, "ZHJhZnQK") == 0);
    json_free(bytes_obj);

    JsonValue *rclose_args = json_new_object();
    json_object_set(rclose_args, "read", json_clone(json_get(read_obj, "read")));
    JsonValue *rclose_res = broker_dispatch(reopened, "readClose", rclose_args, &err);
    json_free(rclose_args);
    free(err);
    TEST_ASSERT(rclose_res != NULL);
    json_free(rclose_res);
    json_free(read_obj);
    json_free(r2);

    TEST_ASSERT(folder_staging_scan(f.root, NULL) == 0);
    broker_free(reopened);
    folder_fixture_free(&f);
}

static void test_swapped_stage_is_refused_and_cleanup_does_not_unlink_the_replacement(void) {
    FolderFixture f = folder_fixture_new();
    Broker *b = folder_fixture_broker(&f);
    JsonValue *r = folder_row(b, "note.md");
    JsonValue *token = folder_start(b, r, "draft\n", 6);
    folder_chunk(b, token, "draft\n", 6);

    char *stage = NULL;
    TEST_ASSERT(folder_staging_scan(f.root, &stage) == 1 && stage != NULL);
    char *held_tmp = rapier_path_join(f.root, "held.tmp");
    TEST_ASSERT(rename(stage, held_tmp) == 0);
    write_cstr_file(stage, "someone else's file");

    JsonValue *fin_args = json_new_object();
    json_object_set(fin_args, "write", json_clone(token));
    assert_dispatch_err(b, "writeFinish", fin_args, "stage_changed");

    json_free(token);
    json_free(r);
    broker_free(b);

    char *note_path = rapier_path_join(f.root, "note.md");
    assert_file_cstr_eq(stage, "someone else's file");
    assert_file_cstr_eq(note_path, "original\n");

    free(stage);
    free(held_tmp);
    free(note_path);
    folder_fixture_free(&f);
}

static void test_replacing_a_parent_or_root_revokes_the_saved_authority(void) {
    FolderFixture f = folder_fixture_new();
    char *notes_dir = rapier_path_join(f.root, "notes");
    char *note_root = rapier_path_join(f.root, "note.md");
    char *notes_note = rapier_path_join(notes_dir, "note.md");
    char *held_dir = rapier_path_join(f.root, "held");
    char *held_note = rapier_path_join(held_dir, "note.md");
    char *held_root = rapier_path_join(f.base, "held-root");

    TEST_ASSERT(mkdir(notes_dir, 0755) == 0);
    TEST_ASSERT(rename(note_root, notes_note) == 0);

    Broker *b = folder_fixture_broker(&f);
    JsonValue *r = folder_row(b, "notes/note.md");
    JsonValue *token = folder_start(b, r, "draft\n", 6);
    folder_chunk(b, token, "draft\n", 6);

    TEST_ASSERT(rename(notes_dir, held_dir) == 0);
    TEST_ASSERT(mkdir(notes_dir, 0755) == 0);
    write_cstr_file(notes_note, "decoy\n");

    JsonValue *fin_args = json_new_object();
    json_object_set(fin_args, "write", json_clone(token));
    assert_dispatch_err(b, "writeFinish", fin_args, "stale_locator");

    json_free(token);
    json_free(r);
    broker_free(b);

    assert_file_cstr_eq(notes_note, "decoy\n");
    assert_file_cstr_eq(held_note, "original\n");

    Broker *b2 = folder_fixture_broker(&f);
    TEST_ASSERT(rename(f.root, held_root) == 0);
    TEST_ASSERT(mkdir(f.root, 0755) == 0);

    JsonValue *lk_args = json_new_object();
    json_object_set_str(lk_args, "path", "");
    assert_dispatch_err(b2, "lookup", lk_args, "stale_root");
    broker_free(b2);

    free(notes_dir);
    free(note_root);
    free(notes_note);
    free(held_dir);
    free(held_note);
    free(held_root);
    folder_fixture_free(&f);
}

static void test_oversized_request_refuses_without_losing_other_authority(void) {
    FolderFixture f = folder_fixture_new();
    Broker *b = folder_fixture_broker(&f);
    JsonValue *r = folder_row(b, "note.md");

    char *big = (char *)malloc(16385);
    TEST_ASSERT(big != NULL);
    memset(big, 'x', 16384);
    big[16384] = '\0';

    JsonValue *lk_args = json_new_object();
    json_object_set_str(lk_args, "path", big);
    free(big);
    assert_dispatch_err(b, "lookup", lk_args, "request_limit");

    JsonValue *val_args = json_new_object();
    json_object_set(val_args, "id", json_clone(json_get(r, "id")));
    char *err = NULL;
    JsonValue *val_res = broker_dispatch(b, "validate", val_args, &err);
    json_free(val_args);
    free(err);
    TEST_ASSERT(val_res != NULL);

    json_free(val_res);
    json_free(r);
    broker_free(b);
    folder_fixture_free(&f);
}

typedef struct {
    const char *name;
    void (*fn)(void);
} TestCase;

int main(int argc, char **argv) {
    const TestCase tests[32] = {
        {"exact_copy_and_cancel", test_exact_copy_and_cancel},
        {"refuses_paths_wrong_digest_and_oversize", test_refuses_paths_wrong_digest_and_oversize},
        {"full_attachment_limit_is_streamed_and_retained", test_full_attachment_limit_is_streamed_and_retained},
        {"cancel_cannot_follow_a_replaced_stage_directory", test_cancel_cannot_follow_a_replaced_stage_directory},
        {"failed_seal_cannot_delete_a_replacement_file", test_failed_seal_cannot_delete_a_replacement_file},
        {"expiration_does_not_collect_a_live_transfer", test_expiration_does_not_collect_a_live_transfer},
        {"expiration_removes_only_unchanged_owned_shapes", test_expiration_removes_only_unchanged_owned_shapes},
        {"refuses_handoff_if_guard_cannot_be_durable", test_refuses_handoff_if_guard_cannot_be_durable},
        {"failed_delivery_timestamp_preserves_an_old_copy", test_failed_delivery_timestamp_preserves_an_old_copy},
        {"unknown_delivery_has_no_inferred_expiry", test_unknown_delivery_has_no_inferred_expiry},
        {"confirmed_delivery_expires_after_its_fresh_lifetime", test_confirmed_delivery_expires_after_its_fresh_lifetime},
        {"saves_keep_attributes_links_and_writable_files_in_read_only_folders", test_saves_keep_attributes_links_and_writable_files_in_read_only_folders},
        {"bounded_documents_keep_every_byte_or_refuse", test_bounded_documents_keep_every_byte_or_refuse},
        {"failed_read_never_returns_a_prefix", test_failed_read_never_returns_a_prefix},
        {"quit_requires_each_current_renderer_and_retries_a_refusal", test_quit_requires_each_current_renderer_and_retries_a_refusal},
        {"first_launch_keeps_another_documents_draft_slot", test_first_launch_keeps_another_documents_draft_slot},
        {"a_reopened_file_takes_its_kept_draft_back", test_a_reopened_file_takes_its_kept_draft_back},
        {"copy_names", test_copy_names},
        {"where_the_next_document_goes", test_where_the_next_document_goes},
        {"views", test_views},
        {"identity_and_names_cannot_add_launch_commands", test_identity_and_names_cannot_add_launch_commands},
        {"pin_updates_only_its_identity_and_open_does_not_pin", test_pin_updates_only_its_identity_and_open_does_not_pin},
        {"unfamiliar_lock_shapes_leave_startup_to_chromium", test_unfamiliar_lock_shapes_leave_startup_to_chromium},
        {"only_a_foreign_lock_without_an_answering_browser_is_released", test_only_a_foreign_lock_without_an_answering_browser_is_released},
        {"tiling_names", test_tiling_names},
        {"confined_paths_and_links_never_admit_outside_bytes", test_confined_paths_and_links_never_admit_outside_bytes},
        {"incomplete_and_dropped_writes_preserve_the_original_and_clean_owned_staging", test_incomplete_and_dropped_writes_preserve_the_original_and_clean_owned_staging},
        {"concurrent_edit_is_kept_and_draft_gets_an_exclusive_verified_sibling", test_concurrent_edit_is_kept_and_draft_gets_an_exclusive_verified_sibling},
        {"checked_save_reopens_exact_bytes_and_unchanged_save_keeps_identity", test_checked_save_reopens_exact_bytes_and_unchanged_save_keeps_identity},
        {"swapped_stage_is_refused_and_cleanup_does_not_unlink_the_replacement", test_swapped_stage_is_refused_and_cleanup_does_not_unlink_the_replacement},
        {"replacing_a_parent_or_root_revokes_the_saved_authority", test_replacing_a_parent_or_root_revokes_the_saved_authority},
        {"oversized_request_refuses_without_losing_other_authority", test_oversized_request_refuses_without_losing_other_authority}
    };

    const char *filter = (argc > 1 && argv[1][0]) ? argv[1] : NULL;
    int passed = 0;
    for (size_t i = 0; i < 32; i++) {
        if (filter && strstr(tests[i].name, filter) == NULL) continue;
        tests[i].fn();
        printf("test %s ... ok\n", tests[i].name);
        fflush(stdout);
        passed++;
    }
    printf("\ntest result: ok. %d passed; 0 failed\n", passed);
    return 0;
}
