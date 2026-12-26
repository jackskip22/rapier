#include "files.h"
#include <errno.h>
#include <fcntl.h>
#include <glib/gstdio.h>
#include <string.h>
#include <sys/xattr.h>
#include <unistd.h>

void files_error(GError **error, const char *what) {
    int number = errno;
    g_set_error(error, G_FILE_ERROR, (int)g_file_error_from_errno(number), "%s%s", what, g_strerror(number));
}

char *files_random(void) {
    g_autofree char *uuid = g_uuid_string_random();
    return g_compute_checksum_for_string(G_CHECKSUM_MD5, uuid, -1);
}

char *files_place(const char *name) {
    const char *display = g_getenv("WAYLAND_DISPLAY");
    if (!display || !*display) display = g_getenv("DISPLAY");
    g_autofree char *own = g_strconcat("display-", display ? display : "", NULL);
    g_strcanon(own, G_CSET_a_2_z G_CSET_A_2_Z G_CSET_DIGITS "-.", '_');
    g_autofree char *apart = g_build_filename(g_get_user_data_dir(), "rapier", own, NULL);
    return g_file_test(apart, G_FILE_TEST_IS_DIR) ? g_build_filename(apart, name, NULL)
                                                  : g_build_filename(g_get_user_data_dir(), "rapier", name, NULL);
}

static char *version_of(int fd, GBytes *bytes) {
    struct stat st;
    if (fstat(fd, &st)) return NULL;
    g_autofree char *digest = g_compute_checksum_for_bytes(G_CHECKSUM_SHA256, bytes);
    guint64 changed = (guint64)st.st_mtim.tv_sec * 1000000000u + (guint64)st.st_mtim.tv_nsec;
    return g_strdup_printf("%lx:%lx:%lx:%lx:%s", (gulong)st.st_dev, (gulong)st.st_ino, (gulong)g_bytes_get_size(bytes), (gulong)changed, digest);
}

GBytes *files_read(const char *path, char **version, GError **error) {
    auto_fd fd = open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK);
    struct stat st;
    if (fd < 0 || fstat(fd, &st)) return files_error(error, ""), NULL;
    if (!S_ISREG(st.st_mode)) return g_set_error_literal(error, G_FILE_ERROR, G_FILE_ERROR_FAILED, "not a regular file"), NULL;
    g_autoptr(GByteArray) data = g_byte_array_sized_new((guint)MIN(st.st_size, FILES_LIMIT) + 1);
    guint8 chunk[1 << 16];
    gssize got;
    while ((got = read(fd, chunk, sizeof chunk))) {
        if (got < 0 && errno == EINTR) continue;
        if (got < 0) return files_error(error, ""), NULL;
        g_byte_array_append(data, chunk, (guint)got);
        if (data->len > FILES_LIMIT) return g_set_error_literal(error, G_FILE_ERROR, G_FILE_ERROR_FAILED, "the file is larger than 64 MiB"), NULL;
    }
    GBytes *bytes = g_byte_array_free_to_bytes(g_steal_pointer(&data));
    if (version) *version = version_of(fd, bytes);
    return bytes;
}

char *files_version(const char *path) {
    char *version = NULL;
    g_autoptr(GBytes) bytes = files_read(path, &version, NULL);
    return version ? version : g_strdup("");
}

gboolean files_same_words(const char *a, const char *b) {
    const char *one = strrchr(a, ':'), *two = strrchr(b, ':');
    return !strcmp(one ? one : a, two ? two : b);
}

char *files_authority(const char *path) {
    g_autofree char *digest = g_compute_checksum_for_string(G_CHECKSUM_SHA256, path, -1);
    return g_strconcat("linux:", digest, NULL);
}

static gboolean fill(int fd, GBytes *bytes) {
    gsize left;
    const char *data = g_bytes_get_data(bytes, &left);
    while (left) {
        gssize wrote = write(fd, data, left);
        if (wrote < 0 && errno != EINTR) return FALSE;
        if (wrote > 0) data += wrote, left -= (gsize)wrote;
    }
    return !fsync(fd);
}

static gboolean settle_folder(const char *path) {
    g_autofree char *folder = g_path_get_dirname(path);
    auto_fd fd = open(folder, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    return fd >= 0 && (!fsync(fd) || errno == EINVAL);
}

static gboolean copy_attributes(int from, int to) {
    char names[4096], value[4096];
    gssize length = flistxattr(from, names, sizeof names);
    if (length < 0) return errno == ENOTSUP;
    for (char *name = names; name < names + length; name += strlen(name) + 1) {
        gssize size = fgetxattr(from, name, value, sizeof value);
        if (size < 0 || fsetxattr(to, name, value, (gsize)size, 0)) return FALSE;
    }
    return TRUE;
}

static gboolean holds(const char *path, const char *digest, char **version, GError **error) {
    g_autoptr(GBytes) bytes = files_read(path, version, error);
    if (!bytes) return FALSE;
    g_autofree char *actual = g_compute_checksum_for_bytes(G_CHECKSUM_SHA256, bytes);
    if (!strcmp(actual, digest)) return TRUE;
    g_set_error_literal(error, G_FILE_ERROR, G_FILE_ERROR_FAILED, "the saved file does not match the document");
    return FALSE;
}

static gboolean write_fresh(const char *path, GBytes *bytes, const char *digest, char **version, GError **error) {
    auto_fd fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
    if (fd < 0) return files_error(error, ""), FALSE;
    if (fill(fd, bytes) && settle_folder(path)) return holds(path, digest, version, error);
    files_error(error, "");
    unlink(path);
    return FALSE;
}

gboolean files_write(const char *path, GBytes *bytes, const char *digest, gboolean fresh, char **version, GError **error) {
    if (fresh) return write_fresh(path, bytes, digest, version, error);
    g_autofree char *resolved = realpath(path, NULL), *random = files_random();
    const char *target = resolved ? resolved : path;
    g_autofree char *folder = g_path_get_dirname(target), *name = g_path_get_basename(target);
    g_autofree char *head = g_utf8_substring(name, 0, MIN(g_utf8_strlen(name, -1), 40));
    g_autofree char *leaf = g_strdup_printf(".%s.%.12s.rapier-save", head, random), *staged = g_build_filename(folder, leaf, NULL);
    struct stat st = {.st_mode = 0666};
    auto_fd held = open(target, O_RDONLY | O_CLOEXEC);
    if (held < 0 ? errno != ENOENT : fstat(held, &st)) return files_error(error, ""), FALSE;
    gboolean over = held >= 0 && (st.st_nlink > 1 || st.st_uid != geteuid());
    auto_fd fd = open(staged, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, st.st_mode & 0777);
    if (fd < 0 && held >= 0 && (errno == EACCES || errno == EPERM)) {
        g_autofree char *kept = files_place("pending-saves");
        g_mkdir_with_parents(kept, 0700);
        g_free(staged);
        staged = g_build_filename(kept, leaf, NULL);
        fd = open(staged, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
        over = TRUE;
    }
    if (fd < 0) return files_error(error, ""), FALSE;
    if (held >= 0 && !over && (fchmod(fd, st.st_mode & 07777) || !copy_attributes(held, fd))) over = TRUE;
    if (!fill(fd, bytes) || !settle_folder(staged)) {
        files_error(error, "");
        unlink(staged);
        return FALSE;
    }
    if (!holds(staged, digest, NULL, error)) return unlink(staged), FALSE;
    if (!over) {
        if (rename(staged, target)) {
            files_error(error, "");
            unlink(staged);
            return FALSE;
        }
        settle_folder(target);
        return holds(target, digest, version, error);
    }
    auto_fd out = open(target, O_WRONLY | O_CLOEXEC);
    g_autoptr(GError) failed = NULL;
    if (out < 0 || !fill(out, bytes) || ftruncate(out, (off_t)g_bytes_get_size(bytes)) || fsync(out)) files_error(&failed, "");
    if (!failed && holds(target, digest, version, &failed)) return unlink(staged), TRUE;
    g_set_error(error, failed->domain, failed->code, "%s; the saved text is kept in %s", failed->message, staged);
    return FALSE;
}

gboolean files_same(const char *a, const char *b) {
    struct stat x, y;
    return !strcmp(a, b) || (!stat(a, &x) && !stat(b, &y) && x.st_dev == y.st_dev && x.st_ino == y.st_ino);
}

char *files_documents(void) {
    const char *folder = g_get_user_special_dir(G_USER_DIRECTORY_DOCUMENTS);
    return folder && strcmp(folder, g_get_home_dir()) ? g_strdup(folder) : g_build_filename(g_get_home_dir(), "Documents", NULL);
}

char *files_shown_folder(const char *folder) {
    const char *home = g_get_home_dir();
    if (!g_str_has_prefix(folder, home) || !strcmp(home, "/")) return g_filename_display_name(folder);
    const char *rest = folder + strlen(home);
    if (*rest && *rest != '/') return g_filename_display_name(folder);
    g_autofree char *shown = g_filename_display_name(rest);
    return g_strconcat("~", shown, NULL);
}

char *files_shown_name(const char *path) {
    g_autofree char *base = g_filename_display_basename(path);
    GString *shown = g_string_new(NULL);
    glong count = 0;
    gboolean seen = FALSE;
    for (const char *c = base; *c && count < 400; c = g_utf8_next_char(c), count++) {
        gunichar u = g_utf8_get_char(c);
        GUnicodeType type = g_unichar_type(u);
        gboolean unsafe = u < 0x20 || u == 0x7F || (u < 128 && strchr("\\/<>\"", (int)u)) || type == G_UNICODE_FORMAT ||
                          type == G_UNICODE_LINE_SEPARATOR || type == G_UNICODE_PARAGRAPH_SEPARATOR;
        seen = seen || !g_unichar_isspace(u);
        g_string_append_unichar(shown, unsafe ? '_' : u);
    }
    if (!seen || !strcmp(shown->str, ".") || !strcmp(shown->str, "..")) g_string_assign(shown, "document.md");
    return g_string_free(shown, FALSE);
}

static char *numbered(const char *folder, const char *name, const char *before, const char *after) {
    g_autofree char *base = g_path_get_basename(name), *lower = g_ascii_strdown(base, -1), *path = g_build_filename(folder, base, NULL);
    const char *dot = strrchr(base, '.');
    gsize stem = g_str_has_suffix(lower, ".rapier.html") ? strlen(base) - 12 : dot && dot > base ? (gsize)(dot - base) : strlen(base);
    if (!g_file_test(path, G_FILE_TEST_EXISTS) && !g_file_test(path, G_FILE_TEST_IS_SYMLINK)) return g_strdup(base);
    gsize cut = strlen(after);
    if (cut && (stem < cut || strncmp(base + stem - cut, after, cut))) return g_strdup(base);
    for (guint n = 2;; n++) {
        g_autofree char *next = g_strdup_printf("%.*s (%s%u)%s", (int)(stem - cut), base, before, n, base + stem);
        g_autofree char *there = g_build_filename(folder, next, NULL);
        if (!g_file_test(there, G_FILE_TEST_EXISTS) && !g_file_test(there, G_FILE_TEST_IS_SYMLINK)) return g_steal_pointer(&next);
    }
}

char *files_free_name(const char *folder, const char *name) {
    return numbered(folder, name, "", "");
}

char *files_copy_name(const char *folder, const char *name) {
    return numbered(folder, name, "copy ", " (copy)");
}

static void remove_tree(const char *path) {
    g_autoptr(GDir) names = g_file_test(path, G_FILE_TEST_IS_SYMLINK) ? NULL : g_dir_open(path, 0, NULL);
    for (const char *name; names && (name = g_dir_read_name(names));) {
        g_autofree char *inside = g_build_filename(path, name, NULL);
        remove_tree(inside);
    }
    g_remove(path);
}

void files_clear_cache(void) {
    g_autofree char *cache = g_build_filename(g_get_user_cache_dir(), "rapier", NULL);
    remove_tree(cache);
}
