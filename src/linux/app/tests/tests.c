#include "../src/browser.c"
#include "../src/save.h"
#include "../src/open.h"
#include "../src/outside.h"
#include "../src/desktop.h"
#include "../src/files.h"
#include "../src/hosts.h"
#include "../src/install.h"
#include "../src/shortcut.h"
#include "../src/sync.h"
#include <dlfcn.h>
#include <glib/gstdio.h>
#include <sys/xattr.h>

static char *root, *answer, *refusal, *sent, *told;
static const char *choice;
static gboolean chooser = TRUE;
GPtrArray *windows;

const char *desktop_platform(GError **error) {
    (void)error;
    return "wayland";
}

void window_answer(Window *w, const char *id, const char *result) {
    (void)w, (void)id;
    g_free(answer);
    answer = g_strdup(result);
    g_clear_pointer(&refusal, g_free);
}

void window_refuse(Window *w, const char *id, const char *message, const char *code) {
    (void)w, (void)id, (void)code;
    g_free(refusal);
    refusal = g_strdup(message);
}

void window_send(Window *w, const char *channel, const char *text) {
    (void)w, (void)channel;
    g_free(sent);
    sent = g_strdup(text);
}

void window_tell(Window *w, const char *event, const char *detail) {
    (void)w;
    g_free(told);
    told = g_strconcat(event, " ", detail, NULL);
}

void window_bind(Window *w, Bound *bound) {
    w->bound = bound;
}

Bound *bound_new(const char *path, const char *authority, const char *version) {
    Bound *bound = g_new(Bound, 1);
    *bound = (Bound){g_strdup(path), g_strdup(authority), g_strdup(version)};
    return bound;
}

void windows_front(void) {
}

void *__real_dlopen(const char *name, int how);
void *__wrap_dlopen(const char *name, int how) {
    return g_getenv("RAPIER_NO_CURL") && name && g_str_has_prefix(name, "libcurl") ? NULL : __real_dlopen(name, how);
}

gboolean window_alive(const Window *w) {
    return w != NULL;
}

gboolean open_waits(const Window *w) {
    (void)w;
    return FALSE;
}

void desktop_choose(ChooseKind kind, const char *title, const char *name, const char *folder, Chosen chosen, gpointer data) {
    (void)kind, (void)title, (void)name, (void)folder;
    g_autoptr(GError) error = chooser ? NULL : g_error_new_literal(G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED, "no file chooser");
    chosen(chooser ? choice : NULL, error, data);
}

static char *at(const char *name) {
    return g_build_filename(root, name, NULL);
}

static void put_text(const char *path, const char *text) {
    g_assert_true(g_file_set_contents_full(path, text, -1, G_FILE_SET_CONTENTS_NONE, 0644, NULL));
}

static void holds(const char *path, const char *text) {
    g_autofree char *there = NULL;
    g_assert_true(g_file_get_contents(path, &there, NULL, NULL));
    g_assert_cmpstr(there, ==, text);
}

static guint count(const char *folder) {
    guint n = 0;
    g_autoptr(GDir) names = g_dir_open(folder, 0, NULL);
    while (names && g_dir_read_name(names)) n++;
    return n;
}

static gboolean save(const char *path, const char *text, gboolean fresh, GError **error) {
    g_autoptr(GBytes) bytes = g_bytes_new(text, strlen(text));
    g_autofree char *digest = g_compute_checksum_for_bytes(G_CHECKSUM_SHA256, bytes), *version = NULL;
    if (!files_write(path, bytes, digest, fresh, &version, error)) return FALSE;
    g_autofree char *now = files_version(path);
    g_assert_cmpstr(version, ==, now);
    return TRUE;
}

static void test_save_keeps_the_file(void) {
    const char *text = "# Saved\r\n\r\nExact 🌱\r\n";
    const char mark[] = {0, 'm', 'a', 'r', 'k', (char)0xff};
    char there[sizeof mark];
    g_autofree char *folder = at("documents"), *path = at("documents/note.md"), *alias = at("documents/alias.md"), *link = at("link.md"), *kept = files_place("pending-saves");
    g_assert_cmpint(g_mkdir(folder, 0755), ==, 0);
    put_text(path, "old bytes and a longer tail to remove");
    g_assert_cmpint(g_chmod(path, 0640), ==, 0);
    gboolean marks = !setxattr(path, "user.rapier-test", mark, sizeof mark, 0);
    struct stat before, after;

    g_assert_true(save(path, text, FALSE, NULL));
    holds(path, text);
    g_assert_cmpint(stat(path, &before), ==, 0);
    g_assert_cmpint(before.st_mode & 0777, ==, 0640);
    if (marks) {
        g_assert_cmpint(getxattr(path, "user.rapier-test", there, sizeof there), ==, sizeof mark);
        g_assert_cmpmem(there, sizeof there, mark, sizeof mark);
    }

    g_assert_cmpint(symlink(path, link), ==, 0);
    g_assert_true(save(link, "through the link", FALSE, NULL));
    holds(path, "through the link");
    g_assert_true(g_file_test(link, G_FILE_TEST_IS_SYMLINK));

    g_assert_cmpint(stat(path, &before) || linkat(AT_FDCWD, path, AT_FDCWD, alias, 0), ==, 0);
    g_assert_true(save(path, text, FALSE, NULL));
    holds(alias, text);
    g_assert_cmpint(stat(path, &after), ==, 0);
    g_assert_cmpuint(before.st_ino, ==, after.st_ino);
    g_assert_cmpint(g_unlink(alias), ==, 0);

    if (geteuid()) {
        g_assert_cmpint(g_chmod(folder, 0555), ==, 0);
        gboolean saved = save(path, "in a folder nobody may write in", FALSE, NULL);
        g_assert_cmpint(g_chmod(folder, 0755), ==, 0);
        g_assert_true(saved);
        holds(path, "in a folder nobody may write in");
        g_assert_cmpuint(count(kept), ==, 0);
    } else g_test_message("as root a read-only folder is not read-only: that part did not run");
    g_assert_cmpuint(count(folder), ==, 1);
}

static void test_save_refuses(void) {
    g_autoptr(GError) error = NULL;
    g_autofree char *path = at("there.md"), *link = at("dangling.md"), *gone = at("gone.md");
    g_autoptr(GBytes) bytes = g_bytes_new("new", 3);
    g_autofree char *wrong = g_strnfill(64, '0');
    put_text(path, "mine");
    guint before = count(root);
    g_assert_false(files_write(path, bytes, wrong, FALSE, NULL, NULL));
    holds(path, "mine");
    g_assert_false(save(path, "new", TRUE, &error));
    g_assert_error(error, G_FILE_ERROR, G_FILE_ERROR_EXIST);
    holds(path, "mine");
    g_assert_cmpint(symlink(gone, link), ==, 0);
    g_assert_false(save(link, "new", TRUE, NULL));
    g_assert_false(g_file_test(gone, G_FILE_TEST_EXISTS));
    g_assert_cmpuint(count(root), ==, before + 1);
}

static void test_read_whole_or_not(void) {
    static const guint8 text[] = {0xef, 0xbb, 0xbf, 'F', 'i', 'r', 's', 't', '\r', '\n', 'L', 'a', 's', 't', 0, 0xff};
    g_autofree char *path = at("read.md"), *version = NULL, *later = NULL;
    g_assert_true(g_file_set_contents(path, (const char *)text, sizeof text, NULL));
    g_autoptr(GBytes) bytes = files_read(path, &version, NULL);
    g_assert_cmpmem(g_bytes_get_data(bytes, NULL), g_bytes_get_size(bytes), text, sizeof text);
    put_text(path, "changed");
    later = files_version(path);
    g_assert_cmpstr(version, !=, later);
    g_assert_false(files_same_words(version, later));
    g_autofree char *again = NULL, *gone = files_version("/nowhere/at/all.md");
    put_text(path, "other words");
    put_text(path, "changed");
    again = files_version(path);
    g_assert_true(files_same_words(later, again));
    g_assert_false(files_same_words(again, gone));

    g_assert_cmpint(truncate(path, FILES_LIMIT), ==, 0);
    g_autoptr(GBytes) full = files_read(path, NULL, NULL);
    g_assert_cmpuint(g_bytes_get_size(full), ==, FILES_LIMIT);
    g_assert_cmpint(truncate(path, FILES_LIMIT + 1), ==, 0);
    g_autoptr(GError) error = NULL;
    g_assert_null(files_read(path, NULL, &error));
    g_assert_cmpstr(error->message, ==, "the file is larger than 64 MiB");
    g_assert_null(files_read(root, NULL, NULL));
}

static void copy_is(const char *name, const char *expected) {
    g_autofree char *folder = at("copies"), *got = files_copy_name(folder, name);
    g_assert_cmpstr(got, ==, expected);
}

static void test_copy_names(void) {
    const char *there[] = {"copies/five (copy).md", "copies/five (copy 2).md", "copies/a (copy).rapier.html"};
    g_autofree char *folder = at("copies");
    g_assert_cmpint(g_mkdir(folder, 0755), ==, 0);
    copy_is("five (copy).md", "five (copy).md");
    for (guint i = 0; i < G_N_ELEMENTS(there); i++) {
        g_autofree char *path = at(there[i]);
        put_text(path, "");
        if (i < 2) copy_is("five (copy).md", i ? "five (copy 3).md" : "five (copy 2).md");
    }
    copy_is("a (copy).rapier.html", "a (copy 2).rapier.html");
    copy_is("plain.md", "plain.md");
}

static void test_shown_names(void) {
    const char *const names[][2] = {{"/a/Café & tea.md", "Café & tea.md"}, {"/a/x<y>.md", "x_y_.md"}, {"/a/line\nbreak.md", "line_break.md"},
                                    {"/a/\u202Egnp.md", "_gnp.md"}, {"/a/   ", "document.md"}};
    for (guint i = 0; i < G_N_ELEMENTS(names); i++) {
        g_autofree char *shown = files_shown_name(names[i][0]);
        g_assert_cmpstr(shown, ==, names[i][1]);
    }
}

static void ask_shortcut(ShortcutKind kind, const char *note, const char *file) {
    g_autofree char *text = json_make("{'id':%s,'file':%s}", note, file);
    g_autoptr(Json) args = json_parse(text, strlen(text));
    shortcut_request(NULL, "1", args, kind);
}

static void entry_is(const char *path, const char *name, const char *option) {
    g_autoptr(GKeyFile) entry = g_key_file_new();
    g_autofree char *text = NULL;
    g_assert_true(g_file_get_contents(path, &text, NULL, NULL) && g_key_file_load_from_data(entry, text, -1, G_KEY_FILE_NONE, NULL));
    g_autofree char *own = g_file_read_link("/proc/self/exe", NULL), *line = g_strdup_printf("\"%s\" %s", own, option);
    g_autofree char *shown = g_key_file_get_string(entry, G_KEY_FILE_DESKTOP_GROUP, "Name", NULL), *run = g_key_file_get_string(entry, G_KEY_FILE_DESKTOP_GROUP, "Exec", NULL);
    g_auto(GStrv) commands = g_strsplit(text, "\nExec=", -1);
    g_assert_cmpstr(shown, ==, name);
    g_assert_cmpstr(run, ==, line);
    g_assert_cmpuint(g_strv_length(commands), ==, 2);
}

static void test_note_shortcuts(void) {
    const char *const bad_notes[] = {"", "../note", "x;y", "x%f", "x\ny", "abc:123\n", "abc:0"};
    for (guint i = 0; i < G_N_ELEMENTS(bad_notes); i++) g_assert_false(shortcut_valid(bad_notes[i]));
    const char *const bad_names[] = {"", "../note.md", "a\\b.md", "a\"b.md"};
    for (guint i = 0; i < G_N_ELEMENTS(bad_names); i++) {
        ask_shortcut(SHORTCUT_PIN, "abc:123", bad_names[i]);
        g_assert_nonnull(refusal);
    }
    g_autofree char *folder = g_build_filename(g_get_user_data_dir(), "applications", NULL);
    g_autofree char *first = g_build_filename(folder, "rapier-note-abc:1.desktop", NULL), *second = g_build_filename(folder, "rapier-note-abc:2.desktop", NULL);
    guint others = count(folder);
    ask_shortcut(SHORTCUT_RENAME, "abc:1", "One.md");
    g_assert_cmpstr(answer, ==, "{\"requested\":false}");
    ask_shortcut(SHORTCUT_PIN, "abc:1", "One\nExec=bad.md");
    entry_is(first, "One\nExec=bad", "--note=abc:1");
    ask_shortcut(SHORTCUT_PIN, "abc:2", "Café & tea.md");
    g_assert_cmpstr(answer, ==, "{\"requested\":true}");
    ask_shortcut(SHORTCUT_RENAME, "abc:1", "Renamed.md");
    entry_is(first, "Renamed", "--note=abc:1");
    entry_is(second, "Café & tea", "--note=abc:2");
    g_assert_cmpuint(count(folder), ==, others + 2);
    ask_shortcut(SHORTCUT_REMOVE, "abc:1", "");
    ask_shortcut(SHORTCUT_REMOVE, "abc:1", "");
    g_assert_null(refusal);
    g_assert_cmpuint(count(folder), ==, others + 1);
}

static const Json *page_saves(Window *w, const char *purpose, const char *text, const char *more) {
    static Json *result;
    g_autofree char *digest = g_compute_checksum_for_string(G_CHECKSUM_SHA256, text, -1), *data = g_base64_encode((const guchar *)text, strlen(text));
    g_autofree char *begin = json_make("{'requestId':'r','purpose':%s,'name':'note.md','documentAuthority':'doc','payloadLength':%i,'payloadDigest':%s%j}",
                                       purpose, (gint64)strlen(text), digest, more);
    g_autoptr(Json) args = json_parse(begin, strlen(begin));
    save_begin(w, "1", args);
    g_autoptr(Json) accepted = json_parse(answer, strlen(answer));
    g_autofree char *part = json_make("{'v':1,'op':'x','requestId':'q','generation':%s,'meta':{'requestId':'r','sequence':0},'bytes':%s}",
                                      json_text(accepted, "generation"), data);
    g_autoptr(Json) frame = json_parse(part, strlen(part));
    save_chunk(w, frame);
    save_end(w, "2", args);
    json_free(result);
    result = json_parse(sent, strlen(sent));
    return json_get(result, "detail");
}

static void result_is(const Json *result, const char *status, const char *code, const char *name) {
    g_assert_cmpstr(json_text(result, "status"), ==, status);
    g_assert_cmpstr(json_text(result, "errorCode"), ==, code);
    if (name) g_assert_cmpstr(json_text(result, "destinationName"), ==, name);
}

static void test_page_saves(void) {
    Window w = {.receipts = g_ptr_array_new_with_free_func(g_free)};
    windows = g_ptr_array_new();
    g_ptr_array_add(windows, &w);
    g_autofree char *folder = at("home/Documents"), *path = at("home/Documents/note.md"), *beside = at("home/Documents/note (2).md"), *third = at("home/Documents/note (3).md");
    g_mkdir(folder, 0755);
    choice = NULL;
    result_is(page_saves(&w, "saveAs", "first", ""), "cancelled", "", NULL);
    g_assert_null(w.bound);

    choice = path;
    const Json *result = page_saves(&w, "saveAs", "first", "");
    result_is(result, "confirmed", "", "note.md");
    g_assert_true(json_true(result, "verified") && json_true(result, "bindingPublished") && !json_true(result, "noChooser"));
    g_assert_cmpstr(json_text(result, "savedWhere"), ==, "~/Documents");
    holds(path, "first");
    result_is(page_saves(&w, "saveInPlace", "second", ""), "confirmed", "", "note.md");
    holds(path, "second");

    put_text(path, "another program wrote this");
    result_is(page_saves(&w, "saveInPlace", "third", ""), "failed", "external_file_changed", "note.md");
    holds(path, "another program wrote this");
    g_assert_true(g_str_has_prefix(told, "file.changed ") && strstr(told, "\"fileGeneration\""));
    g_unlink(path);
    result_is(page_saves(&w, "saveInPlace", "third", ""), "failed", "external_file_changed", "note.md");
    g_assert_true(strstr(told, "\"missing\":true") && !g_file_test(path, G_FILE_TEST_EXISTS));

    put_text(path, "mine");
    result_is(page_saves(&w, "saveAs", "x", ",\"exclusiveNewDestination\":true"), "failed", "external_file_changed", NULL);
    result_is(page_saves(&w, "export", "x", ",\"exclusiveNewDestination\":true"), "failed", "destination_exists", NULL);
    holds(path, "mine");
    g_chmod(path, 0444);
    result_is(page_saves(&w, "saveAs", "x", ""), "failed", "read_only", NULL);
    g_chmod(path, 0644);
    holds(path, "mine");

    chooser = FALSE;
    result = page_saves(&w, "export", "put beside", "");
    result_is(result, "confirmed", "", "note (2).md");
    g_assert_true(json_true(result, "noChooser") && !json_true(result, "bindingPublished"));
    holds(beside, "put beside");
    result_is(page_saves(&w, "saveAs", "and bound", ""), "confirmed", "", "note (3).md");
    holds(third, "and bound");
    g_assert_cmpstr(w.bound->path, ==, third);
    holds(path, "mine");
    chooser = TRUE;
}

static char *on_folder(Folder *f, const char *method, char *args) {
    g_autofree char *text = args;
    g_autoptr(Json) parsed = json_parse(text, strlen(text));
    g_autoptr(GError) error = NULL;
    char *answer = folder_call(f, method, parsed, &error);
    return answer ? answer : g_strconcat("refused: ", error->message, NULL);
}

static void put_in(Folder *f, const char *id, const char *name, const char *text, const char *expected) {
    g_autofree char *digest = g_compute_checksum_for_string(G_CHECKSUM_SHA256, text, -1), *bytes = g_base64_encode((const guchar *)text, strlen(text));
    g_autofree char *write = on_folder(f, "putStart", json_make("{'id':%s,'name':%s,'size':%i,'digest':%s}", id, name, (gint64)strlen(text), digest));
    if (g_str_has_prefix(write, "refused")) {
        g_assert_cmpstr(write, ==, expected);
        return;
    }
    g_autofree char *wrote = on_folder(f, "writeChunk", json_make("{'write':%j,'offset':%i,'data':%s}", write, (gint64)0, bytes));
    g_autofree char *put = on_folder(f, "putFinish", json_make("{'write':%j}", write)), *closed = on_folder(f, "writeClose", json_make("{'write':%j}", write));
    if (expected) g_assert_cmpstr(put, ==, expected);
    else g_assert_false(g_str_has_prefix(put, "refused"));
}

static void test_folder_sync(void) {
    g_autofree char *path = at("shared"), *cards = g_build_filename(path, "Cards", NULL), *note = g_build_filename(cards, "note.md", NULL);
    g_mkdir(path, 0755);
    g_autoptr(GError) error = NULL;
    Folder *f = folder_new(path, &error);
    g_assert_no_error(error);
    g_autofree char *hello = folder_hello(f, "t");
    g_autoptr(Json) told = json_parse(hello, strlen(hello));
    g_autofree char *made = on_folder(f, "mkdir", json_make("{'id':%s,'name':'Cards'}", json_text(told, "root.id"))),
                    *again = on_folder(f, "mkdir", json_make("{'id':%s,'name':'Cards'}", json_text(told, "root.id"))),
                    *out = on_folder(f, "mkdir", json_make("{'id':%s,'name':'../out'}", json_text(told, "root.id")));
    g_autoptr(Json) row = json_parse(made, strlen(made));
    const char *id = json_text(row, "id");
    g_assert_true(g_file_test(cards, G_FILE_TEST_IS_DIR) && !g_str_has_prefix(again, "refused"));
    g_assert_cmpstr(out, ==, "refused: invalid_name");
    put_in(f, id, "note.md", "one", NULL);
    holds(note, "one");
    g_chmod(note, 0600);
    put_in(f, id, "note.md", "two", NULL);
    holds(note, "two");
    struct stat st;
    g_assert_cmpint(stat(note, &st) || (st.st_mode & 0777) != 0600, ==, 0);
    for (guint i = 0; i < 40; i++) {
        g_autofree char *from = on_folder(f, "lookup", g_strdup("{\"path\":\"Cards/note.md\"}"));
        g_autoptr(Json) file = json_parse(from, strlen(from));
        g_autofree char *read = on_folder(f, "readStart", json_make("{'id':%s}", json_text(file, "id")));
        g_autofree char *leaf = g_strdup_printf("%u.md", i), *digest = g_strnfill(64, '0');
        g_autofree char *write = on_folder(f, "putStart", json_make("{'id':%s,'name':%s,'size':1,'digest':%s}", id, leaf, digest));
        g_assert_false(g_str_has_prefix(read, "refused") || g_str_has_prefix(write, "refused"));
    }
    put_in(f, json_text(told, "root.id"), "Cards", "three", "refused: not_file");
    put_in(f, id, "../note.md", "three", "refused: invalid_name");
    g_autofree char *gone = on_folder(f, "remove", json_make("{'id':%s,'name':'note.md'}", id)), *not = on_folder(f, "remove", json_make("{'id':%s,'name':'note.md'}", id));
    g_assert_cmpstr(gone, ==, "true");
    g_assert_cmpstr(not, ==, "false");
    folder_free(f);
    g_autoptr(GDir) left = g_dir_open(cards, 0, NULL);
    g_assert_null(g_dir_read_name(left));
}

static void test_browser_choice(void) {
    g_autofree char *bin = at("bin"), *home = at("home");
    g_mkdir(bin, 0755);
    const char *const order[] = {"chromium-browser", "microsoft-edge-stable", "brave-browser", "google-chrome", "chromium"};
    const char *const windows_are[] = {"chrome", "msedge", "brave", "chrome", "chrome"};
    g_autofree char *path = g_strdup(g_getenv("PATH"));
    g_unsetenv("RAPIER_BROWSER");
    g_setenv("PATH", bin, TRUE);
    for (guint i = 0; i < G_N_ELEMENTS(order); i++) {
        g_autofree char *command = g_build_filename(bin, order[i], NULL);
        put_text(command, "#!/bin/sh\n");
        g_chmod(command, 0755);
        g_autofree char *found = find();
        g_assert_cmpstr(found, ==, command);
        g_assert_cmpstr(browser_window(), ==, windows_are[i]);
    }
    g_autofree char *exports = at("data/flatpak/exports/bin"), *flatpak = g_build_filename(exports, "com.brave.Browser", NULL);
    g_autofree char *left = g_strdup_printf("rm '%s'/*", bin), *sandboxed = g_build_filename(g_get_home_dir(), ".var/app/com.brave.Browser/data/rapier-browser", NULL);
    g_setenv("PATH", path, TRUE);
    g_assert_cmpint(system(left), ==, 0);
    g_setenv("PATH", bin, TRUE);
    g_mkdir_with_parents(exports, 0755);
    put_text(flatpak, "#!/bin/sh\n");
    g_chmod(flatpak, 0755);
    g_autofree char *found = find(), *profile = profile_for(found, "/data/rapier");
    g_assert_cmpstr(found, ==, flatpak);
    g_assert_cmpstr(profile, ==, sandboxed);
    g_assert_cmpstr(browser_window(), ==, "brave");
    g_autofree char *named = browser_flatpak(), *command = g_build_filename(bin, "chromium", NULL);
    g_assert_cmpstr(named, ==, "com.brave.Browser");
    put_text(command, "#!/bin/sh\n");
    g_chmod(command, 0755);
    g_autofree char *newer = find();
    g_assert_cmpstr(newer, ==, command);
    g_mkdir_with_parents(sandboxed, 0755);
    g_autofree char *kept = find();
    g_assert_cmpstr(kept, ==, flatpak);
    g_rmdir(sandboxed);
    g_setenv("PATH", path, TRUE);
    g_setenv("RAPIER_BROWSER", "/snap/bin/chromium", TRUE);
    gboolean of_snap = browser_snap();
    g_unsetenv("RAPIER_BROWSER");
    g_assert_true(of_snap);
    g_assert_false(browser_snap());
    g_autofree char *snap = profile_for("/snap/bin/chromium", "/data/rapier"), *apart = profile_for("/snap/bin/chromium", "/data/rapier/display-_1");
    g_autofree char *plain = profile_for("/usr/bin/chromium", "/data/rapier"), *place = g_build_filename(g_get_home_dir(), "snap/chromium/common/rapier-browser", NULL);
    g_autofree char *place_apart = g_strconcat(place, "-display-_1", NULL);
    g_assert_cmpstr(snap, ==, place);
    g_assert_cmpstr(apart, ==, place_apart);
    g_assert_cmpstr(plain, ==, "/data/rapier/browser");
}

static void test_profile_lock(void) {
    g_autofree char *lock = at("SingletonLock"), *here = g_strdup_printf("%s-%d", g_get_host_name(), getpid());
    const char *const left[] = {here, "nodash"};
    for (guint i = 0; i < G_N_ELEMENTS(left); i++) {
        g_assert_cmpint(symlink(left[i], lock), ==, 0);
        drop_old_lock(root);
        g_assert_true(g_file_test(lock, G_FILE_TEST_IS_SYMLINK));
        g_unlink(lock);
    }
    g_assert_cmpint(symlink("another-computer-12", lock), ==, 0);
    drop_old_lock(root);
    g_assert_false(g_file_test(lock, G_FILE_TEST_IS_SYMLINK));
    put_text(lock, "a plain file is not ours to judge");
    drop_old_lock(root);
    g_assert_true(g_file_test(lock, G_FILE_TEST_EXISTS));
}

static void asks_sync(Window *w, void (*call)(Window *, const char *, const Json *), char *args) {
    g_autofree char *text = args;
    g_autoptr(Json) parsed = json_parse(text, strlen(text));
    g_clear_pointer(&answer, g_free);
    g_clear_pointer(&refusal, g_free);
    call(w, "1", parsed);
}

static char *a_request(const char *headers) {
    return json_make("{'url':%s,'storage':'','method':'GET','size':0,'headers':%j}", "https://api.github.com/user", headers);
}

static void test_sync_requests(void) {
    Window w = {0};
    if (g_test_subprocess()) {
        asks_sync(&w, sync_begin, a_request("{}"));
        g_assert_cmpstr(refusal, ==, "sync:fault");
        return;
    }
    asks_sync(&w, sync_begin, a_request("[\"x\"]"));
    g_assert_cmpstr(refusal, ==, "sync:fault");

    asks_sync(&w, sync_begin, a_request("{\"Accept\":\"*\"}"));
    g_autoptr(Json) begun = json_parse(answer, strlen(answer));
    const char *name = json_text(begun, "transfer");
    asks_sync(&w, sync_read, json_make("{'transfer':%s,'offset':%i,'size':%i}", name, (gint64)0, (gint64)0));
    g_assert_cmpstr(refusal, ==, "sync:fault");
    asks_sync(&w, sync_close, json_make("{'transfer':%s}", name));

    g_setenv("RAPIER_NO_CURL", "1", TRUE);
    g_test_trap_subprocess(NULL, 0, G_TEST_SUBPROCESS_DEFAULT);
    g_unsetenv("RAPIER_NO_CURL");
    g_test_trap_assert_passed();
}

static void test_hosts(void) {
    const char *const open[] = {"https://rapier.website/sync/github", "https://mcp.rapier.website/x", "https://api.github.com/user", "https://graph.microsoft.com:443/v1.0/me",
                                "https://contoso-my.sharepoint.com/a", "https://sn3302.up.1drv.com/up/1"};
    const char *const shut[] = {"https://www.google.com/", "https://clients2.google.com/time/1/current", "https://content-autofill.googleapis.com/v1/pages", "https://redirector.gvt1.com/edgedl",
                                "https://example.com/", "http://api.github.com/", "https://api.github.com.example.com/", "https://evilrapier.website/", "https://rapier.website@example.com/",
                                "https://rapier.website\\@example.com/", "https://api.github.com:8443/", "https://api.github.com./", "https:///x", "https://.sharepoint.com/", "", "https://[::1]/"};
    for (guint i = 0; i < G_N_ELEMENTS(open); i++) g_assert_true(hosts_reach(open[i], ""));
    for (guint i = 0; i < G_N_ELEMENTS(shut); i++) g_assert_false(hosts_reach(shut[i], ""));
    g_assert_true(hosts_reach("https://dav.example.com/notes/a.md", "https://dav.example.com/notes/"));
    g_assert_true(hosts_reach("https://notes.s3.eu-west-1.amazonaws.com/a", "https://s3.eu-west-1.amazonaws.com"));
    g_assert_true(hosts_reach("https://dav.example.com:8443/a", "https://dav.example.com:8443/"));
    g_assert_true(hosts_reach("https://storage.googleapis.com/bucket", "https://storage.googleapis.com"));
    g_assert_false(hosts_reach("https://dav.example.com:8443/a", "https://dav.example.com/"));
    g_assert_false(hosts_reach("https://example.com/a", "https://dav.example.com/"));
    g_assert_false(hosts_reach("https://notdav.example.com/a", "https://dav.example.com/"));
    g_assert_false(hosts_reach("https://www.google.com/a", "https://www.google.com/"));
    g_assert_true(hosts_sign_in("https://github.com/login/oauth/authorize?state=1"));
    g_assert_false(hosts_sign_in("https://example.com/authorize?state=1"));
}

static void test_json(void) {
    const char *text = "{\"a\":{\"b\":[1,\"\\ud83c\\udf31\\n\\\"\",true,null]},\"n\":-12.5e1,\"big\":9007199254740991}";
    g_autoptr(Json) value = json_parse(text, strlen(text));
    g_assert_cmpint(json_int(value, "big", 0), ==, 9007199254740991);
    const Json *list = json_get(value, "a.b");
    g_assert_cmpstr(((const Json *)list->items->pdata[1])->string, ==, "🌱\n\"");
    g_autofree char *quoted = json_quote("a\"\\\n\x01é"), *made = json_make("{'x':%s,'y':%i,'z':%b,'w':%j}", "it's", (gint64)-3, TRUE, "[1]");
    g_autoptr(Json) back = json_parse(quoted, strlen(quoted));
    g_assert_cmpstr(back->string, ==, "a\"\\\n\x01é");
    g_assert_cmpstr(made, ==, "{\"x\":\"it's\",\"y\":-3,\"z\":true,\"w\":[1]}");
    g_autoptr(Json) half = json_parse("\"\\ud800\"", 8);
    g_assert_cmpstr(half->string, ==, "\uFFFD");
    const char *const bad[] = {"", "{", "{\"a\":}", "[1,]", "\"\\x\"", "1 2", "{\"a\":1", "nul"};
    for (guint i = 0; i < G_N_ELEMENTS(bad); i++) {
        g_autoptr(Json) no = json_parse(bad[i], strlen(bad[i]));
        g_assert_null(no);
    }
    g_autofree char *deep = g_strnfill(100000, '[');
    g_autoptr(Json) no = json_parse(deep, 100000);
    g_assert_null(no);
}

static void put_viewer(void) {
    g_autofree char *entry = at("data/applications/viewer.desktop"), *list = at("home/.config/mimeapps.list"), *seen = at("seen"), *mode = at("mode"), *viewer = at("viewer");
    g_autofree char *folder = g_path_get_dirname(entry), *config = g_path_get_dirname(list);
    g_autofree char *script = g_strdup_printf("#!/bin/sh\nstat -c %%a \"$1\" > '%s'\nbasename \"$1\" > '%s.new'\ncat \"$1\" >> '%s.new'\nmv '%s.new' '%s'\n", mode, seen, seen, seen, seen);
    g_mkdir_with_parents(folder, 0755);
    g_mkdir_with_parents(config, 0755);
    put_text(viewer, script);
    g_chmod(viewer, 0755);
    g_autofree char *text = g_strdup_printf("[Desktop Entry]\nType=Application\nName=Viewer\nExec=%s %%f\nMimeType=text/plain;\n", viewer);
    put_text(entry, text);
    put_text(list, "[Default Applications]\ntext/plain=viewer.desktop\n");
}

static gboolean on_late(gpointer data) {
    (void)data;
    g_assert_not_reached();
}

static void test_attachment(void) {
    g_autofree char *seen = at("seen"), *mode = at("mode"), *kept = at("home/.cache/rapier/attachments");
    Window w = {0};
    const char *digests[] = {"", "0000000000000000000000000000000000000000000000000000000000000000"};
    for (guint i = 0; i < 2; i++) {
        g_autofree char *right = g_compute_checksum_for_string(G_CHECKSUM_SHA256, "two parts", -1);
        g_autofree char *begin = json_make("{'requestId':'r','generation':'g','name':'../plan (1).txt','payloadLength':9,'payloadDigest':%s}", i ? digests[i] : right);
        g_autoptr(Json) args = json_parse(begin, strlen(begin));
        outside_begin(&w, "1", args);
        g_assert_null(refusal);
        const char *const parts[] = {"two ", "parts"};
        for (guint n = 0; n < 2; n++) {
            g_autofree char *data = g_base64_encode((const guchar *)parts[n], strlen(parts[n]));
            g_autofree char *part = json_make("{'generation':'g','meta':{'requestId':'r','sequence':%i},'bytes':%s}", (gint64)n, data);
            g_autoptr(Json) frame = json_parse(part, strlen(part));
            outside_chunk(&w, frame);
            g_assert_nonnull(strstr(sent, "\"ok\":true"));
        }
        g_clear_pointer(&answer, g_free);
        outside_end(&w, "2", args);
        if (i) break;
        guint late = g_timeout_add_seconds(10, on_late, NULL);
        while (!answer || !g_file_test(seen, G_FILE_TEST_EXISTS)) {
            g_main_context_iteration(NULL, !answer);
            g_assert_cmpstr(refusal, ==, NULL);
        }
        g_source_remove(late);
        g_assert_cmpstr(answer, ==, "{\"opened\":true,\"cancelled\":false}");
        holds(seen, "plan (1).txt\ntwo parts");
        holds(mode, "400\n");
    }
    g_assert_nonnull(refusal);
    g_assert_cmpuint(count(kept), ==, 2);
    outside_cancel(&w, "3", NULL);
    files_clear_cache();
    g_assert_false(g_file_test(kept, G_FILE_TEST_EXISTS));
    g_assert_false(outside_open("file:///etc/passwd") || outside_open("javascript:1") || outside_open("nonsense"));
}

int main(int argc, char **argv) {
    root = g_dir_make_tmp("rapier-tests-XXXXXX", NULL);
    g_autofree char *data = at("data"), *home = at("home");
    g_mkdir(home, 0755);
    g_setenv("XDG_DATA_HOME", data, TRUE);
    g_setenv("HOME", home, TRUE);
    g_unsetenv("DBUS_SESSION_BUS_ADDRESS");
    put_viewer();
    g_test_init(&argc, &argv, NULL);
    g_test_add_func("/save/keeps the file", test_save_keeps_the_file);
    g_test_add_func("/save/refuses", test_save_refuses);
    g_test_add_func("/save/from the page", test_page_saves);
    g_test_add_func("/read/whole or not at all", test_read_whole_or_not);
    g_test_add_func("/names/copies", test_copy_names);
    g_test_add_func("/names/shown", test_shown_names);
    g_test_add_func("/shortcuts", test_note_shortcuts);
    g_test_add_func("/folder/sync", test_folder_sync);
    g_test_add_func("/browser/choice", test_browser_choice);
    g_test_add_func("/browser/lock", test_profile_lock);
    g_test_add_func("/attachment", test_attachment);
    g_test_add_func("/hosts", test_hosts);
    g_test_add_func("/sync/requests", test_sync_requests);
    g_test_add_func("/json", test_json);
    int failed = g_test_run();
    g_autofree char *left = g_strdup_printf("rm -rf '%s'", root);
    return system(left) || failed;
}
