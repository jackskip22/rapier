#include "folder.h"
#include "files.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/openat2.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/vfs.h>
#include <unistd.h>

#define PART (64 << 10)
#define WRITES 4
#define READS 8

typedef struct {
    char *path;
    dev_t device;
    ino_t node, parent;
} Entry;

typedef struct {
    int fd;
    Entry *entry;
    char *version;
} Read;

typedef struct {
    DIR *names;
    Entry *entry;
    char *version;
} List;

typedef struct {
    int parent, fd;
    char *stage, *expected, *expected_digest, *digest, *name;
    Entry *entry;
    gint64 expected_size;
    gsize size, done;
} Write;

struct Folder {
    char *path;
    int root;
    dev_t device;
    ino_t node;
    guint last, written;
    GHashTable *entries, *reads, *lists, *writes;
};

static void *refuse(GError **error, const char *code) {
    g_set_error_literal(error, G_IO_ERROR, G_IO_ERROR_FAILED, code);
    return NULL;
}

static void *refuse_errno(GError **error) {
    int number = errno;
    return refuse(error, number == ENOENT ? "missing" : number == ENOTDIR ? "stale_locator" : number == ELOOP ? "symlink_refused" :
                  number == EXDEV ? "escape_refused" : number == EAGAIN ? "resolution_race" : number == ENOSPC ? "disk_full" : "unavailable");
}

static gboolean is_code(const GError *error, const char *code) {
    return error && !strcmp(error->message, code);
}

static int open_beneath(int from, const char *path, int flags) {
    struct open_how how = {.flags = (guint64)(flags | O_CLOEXEC), .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_XDEV};
    int fd;
    do fd = (int)syscall(SYS_openat2, from, *path ? path : ".", &how, sizeof how);
    while (fd < 0 && errno == EINTR);
    return fd;
}

static char *version_of(const struct stat *st) {
    return g_strdup_printf("%lu:%lu:%ld:%ld%09ld:%ld%09ld:%lu", (gulong)st->st_dev, (gulong)st->st_ino, (glong)st->st_size, (glong)st->st_mtim.tv_sec,
                           st->st_mtim.tv_nsec, (glong)st->st_ctim.tv_sec, st->st_ctim.tv_nsec, (gulong)st->st_nlink);
}

static Entry *entry_new(const char *path, const struct stat *st, ino_t parent) {
    Entry *entry = g_new(Entry, 1);
    *entry = (Entry){g_strdup(path), st->st_dev, st->st_ino, parent};
    return entry;
}

static void entry_free(Entry *entry) {
    g_free(entry->path);
    g_free(entry);
}

static Entry *entry_copy(const Entry *entry) {
    struct stat st = {.st_dev = entry->device, .st_ino = entry->node};
    return entry_new(entry->path, &st, entry->parent);
}

static void read_free(Read *read) {
    close(read->fd);
    entry_free(read->entry);
    g_free(read->version);
    g_free(read);
}

static void list_free(List *list) {
    closedir(list->names);
    entry_free(list->entry);
    g_free(list->version);
    g_free(list);
}

static void write_free(Write *write) {
    if (write->stage) unlinkat(write->parent, write->stage, 0);
    close(write->fd);
    close(write->parent);
    entry_free(write->entry);
    g_free(write->stage);
    g_free(write->expected);
    g_free(write->expected_digest);
    g_free(write->digest);
    g_free(write->name);
    g_free(write);
}

static gboolean on_local_disk(int fd) {
    static const long kinds[] = {0xEF53, 0x58465342, 0x9123683E, 0x01021994, 0x794C7630};
    struct statfs disk;
    for (guint i = 0; !fstatfs(fd, &disk) && i < G_N_ELEMENTS(kinds); i++)
        if ((long)disk.f_type == kinds[i]) return TRUE;
    return FALSE;
}

Folder *folder_new(const char *path, GError **error) {
    g_autofree char *real = realpath(path, NULL);
    auto_fd root = real ? open(real, O_PATH | O_DIRECTORY | O_CLOEXEC) : -1;
    struct stat st;
    if (root < 0 || fstat(root, &st)) return refuse_errno(error);
    if (!on_local_disk(root)) return refuse(error, "filesystem_guarantee_unavailable");
    Folder *f = g_new0(Folder, 1);
    *f = (Folder){g_strdup(real), g_steal_fd(&root), st.st_dev, st.st_ino, 0, 0,
                  g_hash_table_new_full(g_str_hash, g_str_equal, g_free, (GDestroyNotify)entry_free),
                  g_hash_table_new_full(g_str_hash, g_str_equal, g_free, (GDestroyNotify)read_free),
                  g_hash_table_new_full(g_str_hash, g_str_equal, g_free, (GDestroyNotify)list_free),
                  g_hash_table_new_full(g_str_hash, g_str_equal, g_free, (GDestroyNotify)write_free)};
    return f;
}

void folder_free(Folder *f) {
    g_hash_table_unref(f->writes);
    g_hash_table_unref(f->reads);
    g_hash_table_unref(f->lists);
    g_hash_table_unref(f->entries);
    close(f->root);
    g_free(f->path);
    g_free(f);
}

const char *folder_root(const Folder *f) {
    return g_file_test(f->path, G_FILE_TEST_IS_DIR) ? f->path : NULL;
}

static char *add(Folder *f, GHashTable *table, gpointer value) {
    char *id = g_strdup_printf("%u", ++f->last);
    g_hash_table_insert(table, g_strdup(id), value);
    return id;
}

static gboolean valid_path(const char *path) {
    if (strlen(path) > 8192 || strchr(path, '\\')) return FALSE;
    g_auto(GStrv) parts = g_strsplit(path, "/", -1);
    for (guint i = 0; parts[i]; i++)
        if (!*parts[i] || strlen(parts[i]) > 255 || !strcmp(parts[i], ".") || !strcmp(parts[i], "..") || i >= 64) return FALSE;
    return TRUE;
}

static int open_path(Folder *f, const char *path, int flags, struct stat *st, GError **error) {
    struct stat now;
    if (stat(f->path, &now) || now.st_dev != f->device || now.st_ino != f->node) return refuse(error, "stale_root"), -1;
    if (!valid_path(path)) return refuse(error, "invalid_path"), -1;
    int fd = open_beneath(f->root, path, flags);
    if (fd < 0 || fstat(fd, st)) return refuse_errno(error), -1;
    const char *why = S_ISREG(st->st_mode) ? st->st_nlink == 1 ? NULL : "hardlink_refused" : S_ISDIR(st->st_mode) ? NULL : "unsupported_entry";
    if (!why) return fd;
    close(fd);
    return refuse(error, why), -1;
}

static ino_t parent_node(const Folder *f, const char *path) {
    struct stat st;
    g_autofree char *parent = g_path_get_dirname(path);
    auto_fd fd = *path ? open_beneath(f->root, parent, O_PATH) : -1;
    return fd < 0 || fstat(fd, &st) ? 0 : st.st_ino;
}

static int open_entry(Folder *f, const Entry *entry, int flags, struct stat *st, GError **error) {
    int fd = open_path(f, entry->path, flags, st, error);
    if (fd < 0 || (st->st_dev == entry->device && st->st_ino == entry->node && parent_node(f, entry->path) == entry->parent)) return fd;
    close(fd);
    return refuse(error, "stale_locator"), -1;
}

static const Entry *entry_of(Folder *f, const Json *args, GError **error) {
    const char *id = json_string(args, "id");
    const Entry *entry = id ? g_hash_table_lookup(f->entries, id) : NULL;
    return entry ? entry : refuse(error, "stale_locator");
}

static char *metadata_of(const struct stat *st) {
    g_autofree char *version = version_of(st);
    return json_make("{'size':%i,'version':%s}", (gint64)st->st_size, version);
}

static char *hold(Folder *f, const char *path, const struct stat *st, ino_t parent) {
    g_autofree char *id = add(f, f->entries, entry_new(path, st, parent)), *version = version_of(st);
    g_autofree char *name = g_path_get_basename(*path ? path : f->path);
    return json_make("{'id':%s,'name':%s,'displayPath':%s,'kind':%s,'size':%i,'version':%s}", id, name, path, S_ISDIR(st->st_mode) ? "directory" : "file",
                     (gint64)st->st_size, version);
}

static char *look_up(Folder *f, const char *path, GError **error) {
    struct stat st;
    auto_fd fd = open_path(f, path, O_PATH, &st, error);
    return fd < 0 ? NULL : hold(f, path, &st, parent_node(f, path));
}

static char *do_lookup(Folder *f, const Json *args, GError **error) {
    return look_up(f, json_text(args, "path"), error);
}

static char *do_relative(Folder *f, const Json *args, GError **error) {
    const Entry *from = entry_of(f, args, error);
    struct stat st;
    auto_fd fd = from ? open_entry(f, from, O_PATH, &st, error) : -1;
    return fd < 0 ? NULL : look_up(f, json_text(args, "path"), error);
}

static char *do_retain(Folder *f, const Json *args, GError **error) {
    const Entry *entry = entry_of(f, args, error);
    if (!entry) return NULL;
    struct stat st = {.st_mode = S_IFREG};
    g_autoptr(GError) gone = NULL;
    auto_fd fd = open_entry(f, entry, O_PATH, &st, &gone);
    if (fd < 0 && !json_true(args, "forSave")) return g_propagate_error(error, g_steal_pointer(&gone)), NULL;
    st.st_dev = entry->device;
    st.st_ino = entry->node;
    return hold(f, entry->path, &st, entry->parent);
}

static char *do_release(Folder *f, const Json *args, GError **error) {
    (void)error;
    const Json *ids = json_get(args, "ids");
    GString *out = g_string_new("[");
    for (guint i = 0; ids && ids->type == JSON_ARRAY && i < ids->items->len; i++) {
        const Json *id = ids->items->pdata[i];
        if (id->type == JSON_STRING) g_hash_table_remove(f->entries, id->string);
        g_string_append(out, i ? ",true" : "true");
    }
    g_string_append_c(out, ']');
    return g_string_free(out, FALSE);
}

static char *do_validate(Folder *f, const Json *args, GError **error) {
    const Entry *entry = entry_of(f, args, error);
    struct stat st;
    auto_fd fd = entry ? open_entry(f, entry, O_PATH, &st, error) : -1;
    return fd < 0 ? NULL : metadata_of(&st);
}

static void on_nudge(int number) {
    (void)number;
}

static gboolean written_elsewhere(int fd) {
    signal(SIGIO, on_nudge);
    gboolean busy = fcntl(fd, F_SETLEASE, F_RDLCK) && errno == EAGAIN;
    fcntl(fd, F_SETLEASE, F_UNLCK);
    return busy;
}

static char *do_read_start(Folder *f, const Json *args, GError **error) {
    const Entry *entry = entry_of(f, args, error);
    if (!entry) return NULL;
    if (g_hash_table_size(f->reads) >= READS) return refuse(error, "read_limit");
    struct stat st;
    auto_fd fd = open_entry(f, entry, O_RDONLY | O_NONBLOCK, &st, error);
    if (fd < 0) return NULL;
    if (!S_ISREG(st.st_mode)) return refuse(error, "not_file");
    if (written_elsewhere(fd)) return refuse(error, "changed_during_read");
    Read *read = g_new(Read, 1);
    *read = (Read){g_steal_fd(&fd), entry_copy(entry), version_of(&st)};
    g_autofree char *id = add(f, f->reads, read);
    return json_make("{'read':%s,'size':%i,'version':%s,'modified':%i}", id, (gint64)st.st_size, read->version, (gint64)st.st_mtim.tv_sec * 1000 + st.st_mtim.tv_nsec / 1000000);
}

static gboolean unchanged(Folder *f, const Entry *entry, const char *version, GError **error) {
    struct stat st;
    auto_fd fd = open_entry(f, entry, O_PATH, &st, error);
    if (fd < 0) return FALSE;
    g_autofree char *now = version_of(&st);
    return !strcmp(now, version);
}

static char *do_read_chunk(Folder *f, const Json *args, GError **error) {
    const Read *read = g_hash_table_lookup(f->reads, json_text(args, "read"));
    gint64 offset = json_int(args, "offset", -1), length = json_int(args, "length", -1);
    if (!read) return refuse(error, "stale_read");
    if (offset < 0 || length < 0 || length > PART) return refuse(error, "invalid_range");
    guchar data[PART];
    gssize got = pread(read->fd, data, (gsize)length, offset);
    if (got < 0) return refuse_errno(error);
    if (written_elsewhere(read->fd) || !unchanged(f, read->entry, read->version, error)) return error && *error ? NULL : refuse(error, "changed_during_read");
    g_autofree char *encoded = g_base64_encode(data, (gsize)got);
    return json_make("{'data':%s,'version':%s}", encoded, read->version);
}

static char *do_read_close(Folder *f, const Json *args, GError **error) {
    (void)error;
    g_hash_table_remove(f->reads, json_text(args, "read"));
    return g_strdup("true");
}

static char *do_list_start(Folder *f, const Json *args, GError **error) {
    const Entry *entry = entry_of(f, args, error);
    struct stat st;
    auto_fd fd = entry ? open_entry(f, entry, O_RDONLY | O_DIRECTORY, &st, error) : -1;
    if (fd < 0) return NULL;
    DIR *names = fdopendir(fd);
    if (!names) return refuse_errno(error);
    (void)g_steal_fd(&fd);
    List *list = g_new(List, 1);
    *list = (List){names, entry_copy(entry), version_of(&st)};
    g_autofree char *id = add(f, f->lists, list);
    return json_quote(id);
}

static char *do_list_next(Folder *f, const Json *args, GError **error) {
    const char *id = json_text(args, "cursor");
    List *list = g_hash_table_lookup(f->lists, id);
    gint64 limit = json_int(args, "limit", 0), skipped = 0;
    if (!list) return refuse(error, "stale_cursor");
    if (limit < 1 || limit > 128) return refuse(error, "invalid_limit");
    g_autoptr(GString) rows = g_string_new(NULL);
    gboolean done = FALSE;
    for (gint64 i = 0; i < limit; i++) {
        const struct dirent *name = readdir(list->names);
        if ((done = !name)) break;
        if (!strcmp(name->d_name, ".") || !strcmp(name->d_name, "..")) {
            i--;
            continue;
        }
        g_autofree char *path = *list->entry->path ? g_strconcat(list->entry->path, "/", name->d_name, NULL) : g_strdup(name->d_name);
        g_autoptr(GError) why = NULL;
        g_autofree char *row = g_utf8_validate(path, -1, NULL) ? look_up(f, path, &why) : NULL;
        if (why && !is_code(why, "symlink_refused") && !is_code(why, "unsupported_entry") && !is_code(why, "hardlink_refused") &&
            !is_code(why, "invalid_path") && !is_code(why, "missing")) {
            g_propagate_error(error, g_steal_pointer(&why));
            break;
        }
        if (row) g_string_append_printf(rows, "%s%s", rows->len ? "," : "", row);
        else skipped++;
    }
    gboolean same = !(error && *error) && unchanged(f, list->entry, list->version, error);
    if (done || !same) g_hash_table_remove(f->lists, id);
    if (!same) return error && *error ? NULL : refuse(error, "listing_changed");
    return json_make("{'entries':[%j],'done':%b,'skipped':%i}", rows->str, done, skipped);
}

static char *do_list_close(Folder *f, const Json *args, GError **error) {
    (void)error;
    g_hash_table_remove(f->lists, json_text(args, "cursor"));
    return g_strdup("true");
}

static int open_parent(Folder *f, const char *path, GError **error) {
    g_autofree char *parent = g_path_get_dirname(path);
    struct stat st;
    return open_path(f, strcmp(parent, ".") ? parent : "", O_RDONLY | O_DIRECTORY, &st, error);
}

static char *stage(Folder *f, int parent, const Entry *entry, const char *name, const Json *args, GError **error) {
    auto_fd folder = parent;
    gint64 size = json_int(args, "size", -1);
    if (folder < 0) return NULL;
    if (size < 0 || size > FILES_LIMIT || g_hash_table_size(f->writes) >= WRITES) return refuse(error, "write_limit");
    if (strlen(json_text(args, "digest")) != 64) return refuse(error, "invalid_snapshot");
    g_autofree char *random = files_random(), *stage = g_strdup_printf(".rapier-save-%s.tmp", random);
    int fd = openat(folder, stage, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0) return refuse_errno(error);
    Write *write = g_new(Write, 1);
    *write = (Write){g_steal_fd(&folder), fd, g_steal_pointer(&stage), g_strdup(json_string(args, "expected.version")),
                     g_strdup(json_string(args, "expected.digest")), g_strdup(json_text(args, "digest")), g_strdup(name), entry_copy(entry),
                     json_int(args, "expected.size", -1), (gsize)size, 0};
    g_autofree char *id = add(f, f->writes, write);
    return json_quote(id);
}

static char *do_write_start(Folder *f, const Json *args, GError **error) {
    const Entry *entry = entry_of(f, args, error);
    if (!entry) return NULL;
    if (strlen(json_text(args, "expected.digest")) != 64 || !json_string(args, "expected.version")) return refuse(error, "invalid_snapshot");
    return stage(f, open_parent(f, entry->path, error), entry, NULL, args, error);
}

static char *do_write_chunk(Folder *f, const Json *args, GError **error) {
    Write *w = g_hash_table_lookup(f->writes, json_text(args, "write"));
    if (!w) return refuse(error, "stale_write");
    gsize length;
    g_autofree guchar *data = g_base64_decode(json_text(args, "data"), &length);
    if (json_int(args, "offset", -1) != (gint64)w->done || !length || w->done + length > w->size) return refuse(error, "invalid_range");
    for (gsize at = 0; at < length;) {
        gssize wrote = write(w->fd, data + at, length - at);
        if (wrote < 0 && errno != EINTR) return refuse_errno(error);
        if (wrote > 0) at += (gsize)wrote;
    }
    w->done += length;
    return json_make("%i", (gint64)w->done);
}

static char *digest_of(int fd) {
    g_autoptr(GChecksum) sum = g_checksum_new(G_CHECKSUM_SHA256);
    guchar data[PART];
    gssize got;
    for (off_t at = 0; (got = pread(fd, data, sizeof data, at)) > 0; at += got) g_checksum_update(sum, data, got);
    return got ? NULL : g_strdup(g_checksum_get_string(sum));
}

static gboolean still_expected(Folder *f, const Write *w) {
    struct stat st;
    auto_fd fd = open_entry(f, w->entry, O_RDONLY | O_NONBLOCK, &st, NULL);
    if (fd < 0 || fchmod(w->fd, st.st_mode & 0777) || st.st_size != w->expected_size) return FALSE;
    g_autofree char *version = version_of(&st), *digest = digest_of(fd);
    return !strcmp(version, w->expected) && !g_strcmp0(digest, w->expected_digest) && unchanged(f, w->entry, w->expected, NULL);
}

static char *do_write_finish(Folder *f, const Json *args, GError **error) {
    Write *w = g_hash_table_lookup(f->writes, json_text(args, "write"));
    if (!w || !w->stage || w->name || w->done != w->size) return refuse(error, "write_incomplete");
    struct stat st, there;
    auto_fd parent = open_parent(f, w->entry->path, error);
    if (parent < 0) return NULL;
    if (fstat(parent, &st) || fstat(w->parent, &there) || st.st_ino != there.st_ino) return refuse(error, "stale_locator");
    gboolean same = still_expected(f, w);
    if (fsync(w->fd)) return refuse_errno(error);
    g_autofree char *staged = digest_of(w->fd), *name = g_path_get_basename(w->entry->path);
    if (g_strcmp0(staged, w->digest)) return refuse(error, "stage_changed");
    if (same && !strcmp(w->digest, w->expected_digest)) {
        auto_fd fd = open_entry(f, w->entry, O_PATH, &st, error);
        g_autofree char *metadata = fd < 0 ? NULL : metadata_of(&st);
        return metadata ? json_make("{'status':'unchanged','metadata':%j}", metadata) : NULL;
    }
    if (same) {
        if (renameat(parent, w->stage, parent, name)) return refuse_errno(error);
        g_clear_pointer(&w->stage, g_free);
    }
    const char *dot = strrchr(name, '.');
    int stem = dot && dot > name ? (int)(dot - name) : (int)strlen(name);
    for (guint n = 1; w->stage; n++) {
        g_autofree char *number = n > 1 ? g_strdup_printf(" %u", n) : g_strdup(""), *copy = g_strdup_printf("%.*s (edited%s)%s", stem, name, number, name + stem);
        if (linkat(parent, w->stage, parent, copy, 0)) {
            if (errno == EEXIST) continue;
            return refuse_errno(error);
        }
        unlinkat(parent, w->stage, 0);
        g_clear_pointer(&w->stage, g_free);
        g_free(name);
        name = g_steal_pointer(&copy);
    }
    f->written++;
    if (fsync(parent) || fstat(w->fd, &st)) return refuse_errno(error);
    auto_fd kept = open_beneath(parent, name, O_RDONLY);
    g_autofree char *written = kept < 0 || fstat(kept, &there) || there.st_ino != st.st_ino ? NULL : digest_of(kept);
    if (g_strcmp0(written, w->digest)) return refuse(error, "write_unverified");
    if (!same) return json_make("{'status':'kept-both','destinationName':%s}", name);
    g_autofree char *metadata = metadata_of(&there), *row = look_up(f, w->entry->path, error);
    return row ? json_make("{'status':'saved','row':%j,'metadata':%j,'destinationName':%s}", row, metadata, name) : NULL;
}

static char *do_write_close(Folder *f, const Json *args, GError **error) {
    (void)error;
    g_hash_table_remove(f->writes, json_text(args, "write"));
    return g_strdup("true");
}

static int open_named(Folder *f, const Json *args, char **path, GError **error) {
    const Entry *entry = entry_of(f, args, error);
    const char *name = json_text(args, "name");
    struct stat st;
    if (!entry) return -1;
    if (!valid_path(name) || strchr(name, '/')) return refuse(error, "invalid_name"), -1;
    *path = *entry->path ? g_strconcat(entry->path, "/", name, NULL) : g_strdup(name);
    return open_entry(f, entry, O_RDONLY | O_DIRECTORY, &st, error);
}

static char *do_create(Folder *f, const Json *args, GError **error) {
    g_autofree char *path = NULL;
    auto_fd parent = open_named(f, args, &path, error);
    if (parent < 0) return NULL;
    auto_fd fd = openat(parent, json_text(args, "name"), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0666);
    if (fd < 0) return errno == EEXIST ? refuse(error, "destination_exists") : refuse_errno(error);
    fsync(parent);
    return look_up(f, path, error);
}

static char *do_make_folder(Folder *f, const Json *args, GError **error) {
    g_autofree char *path = NULL;
    auto_fd parent = open_named(f, args, &path, error);
    if (parent < 0) return NULL;
    if (mkdirat(parent, json_text(args, "name"), 0777) && errno != EEXIST) return refuse_errno(error);
    fsync(parent);
    return look_up(f, path, error);
}

static char *do_put_start(Folder *f, const Json *args, GError **error) {
    g_autofree char *path = NULL;
    int parent = open_named(f, args, &path, error);
    return parent < 0 ? NULL : stage(f, parent, entry_of(f, args, NULL), json_text(args, "name"), args, error);
}

static char *do_put_finish(Folder *f, const Json *args, GError **error) {
    Write *w = g_hash_table_lookup(f->writes, json_text(args, "write"));
    if (!w || !w->stage || !w->name || w->done != w->size) return refuse(error, "write_incomplete");
    struct stat st;
    gboolean replaces = !fstatat(w->parent, w->name, &st, AT_SYMLINK_NOFOLLOW);
    if (replaces && !S_ISREG(st.st_mode)) return refuse(error, "not_file");
    mode_t kept = umask(0);
    umask(kept);
    g_autofree char *staged = fsync(w->fd) || fchmod(w->fd, replaces ? st.st_mode & 0777 : 0666 & ~kept) ? NULL : digest_of(w->fd);
    if (g_strcmp0(staged, w->digest)) return refuse(error, "stage_changed");
    if (renameat(w->parent, w->stage, w->parent, w->name) || fsync(w->parent)) return refuse_errno(error);
    g_clear_pointer(&w->stage, g_free);
    f->written++;
    g_autofree char *path = *w->entry->path ? g_strconcat(w->entry->path, "/", w->name, NULL) : g_strdup(w->name);
    return look_up(f, path, error);
}

static char *do_remove(Folder *f, const Json *args, GError **error) {
    g_autofree char *path = NULL;
    auto_fd parent = open_named(f, args, &path, error);
    if (parent < 0) return NULL;
    if (unlinkat(parent, json_text(args, "name"), 0)) return errno == ENOENT ? g_strdup("false") : refuse_errno(error);
    fsync(parent);
    return g_strdup("true");
}

static char *do_rename(Folder *f, const Json *args, GError **error) {
    const Entry *entry = entry_of(f, args, error);
    const char *name = json_text(args, "name"), *version = json_text(args, "expected.version");
    if (!entry) return NULL;
    if (!valid_path(name) || strchr(name, '/')) return refuse(error, "invalid_name");
    if (!unchanged(f, entry, version, error)) return error && *error ? NULL : refuse(error, "changed_during_read");
    auto_fd parent = open_parent(f, entry->path, error);
    if (parent < 0) return NULL;
    g_autofree char *old = g_path_get_basename(entry->path), *folder = g_path_get_dirname(entry->path);
    g_autofree char *path = strcmp(folder, ".") ? g_strconcat(folder, "/", name, NULL) : g_strdup(name);
    if (renameat2(parent, old, parent, name, RENAME_NOREPLACE)) return errno == EEXIST ? refuse(error, "destination_exists") : refuse_errno(error);
    fsync(parent);
    return look_up(f, path, error);
}

static char *do_stats(Folder *f, const Json *args, GError **error) {
    (void)args, (void)error;
    return json_make("{'pins':%i,'reads':%i,'cursors':%i,'writes':%i}", (gint64)g_hash_table_size(f->entries), (gint64)g_hash_table_size(f->reads),
                     (gint64)g_hash_table_size(f->lists), (gint64)f->written);
}

char *folder_hello(Folder *f, const char *token) {
    g_autofree char *root = look_up(f, "", NULL);
    return json_make("{'token':%s,'root':%j,'platform':'linux','capabilities':{'provider':'linux','conditionalCommit':false,'checkedSave':true,"
                     "'verifiedWriteBack':true,'pinnedIdentity':true,'confinedRead':true,'coherentRead':true,'parentAnchored':true,"
                     "'boundedEnumeration':true}}", token, root ? root : "null");
}

char *folder_call(Folder *f, const char *method, const Json *args, GError **error) {
    static const struct {
        const char *name;
        char *(*run)(Folder *, const Json *, GError **);
    } methods[] = {
        {"lookup", do_lookup}, {"relative", do_relative}, {"retain", do_retain}, {"release", do_release}, {"validate", do_validate},
        {"readStart", do_read_start}, {"readChunk", do_read_chunk}, {"readClose", do_read_close}, {"listStart", do_list_start},
        {"listNext", do_list_next}, {"listClose", do_list_close}, {"writeStart", do_write_start}, {"writeChunk", do_write_chunk},
        {"writeFinish", do_write_finish}, {"writeClose", do_write_close}, {"create", do_create}, {"rename", do_rename},
        {"mkdir", do_make_folder}, {"putStart", do_put_start}, {"putFinish", do_put_finish}, {"remove", do_remove}, {"stats", do_stats},
    };
    for (guint i = 0; i < G_N_ELEMENTS(methods); i++)
        if (!strcmp(methods[i].name, method)) return methods[i].run(f, args, error);
    return refuse(error, "unknown_operation");
}
