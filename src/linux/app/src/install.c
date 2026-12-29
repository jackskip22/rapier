#include "install.h"
#include "browser.h"
#include "files.h"
#include <errno.h>
#include <gio/gio.h>
#include <glib/gstdio.h>
#include <string.h>

#define GROUP G_KEY_FILE_DESKTOP_GROUP

static const char *const TYPES[] = {"text/markdown", "text/x-markdown", "application/x-rapier-html"};

#define WINDOW "-rapier.local__rapier.html-Default"

static char *place(const char *name) {
    return g_build_filename(g_get_user_data_dir(), name, NULL);
}

static char *window_name(void) {
    return g_strconcat(browser_window(), WINDOW, NULL);
}

static char *place_entry(const char *name) {
    g_autofree char *flatpak = browser_flatpak(), *window = window_name();
    g_autofree char *whole = flatpak ? g_strconcat(flatpak, ".", name, NULL) : g_strdup(browser_snap() && !strcmp(name, "rapier") ? window : name);
    g_autofree char *file = g_strconcat("applications/", whole, ".desktop", NULL);
    return place(file);
}

static gboolean put(const char *path, const char *data, gsize length, GError **error) {
    g_autofree char *folder = g_path_get_dirname(path), *there = NULL;
    gsize size;
    if (g_file_get_contents(path, &there, &size, NULL) && size == length && !memcmp(there, data, size)) return TRUE;
    g_mkdir_with_parents(folder, 0755);
    return g_file_set_contents(path, data, (gssize)length, error);
}

static gboolean put_resource(const char *name, const char *path, GError **error) {
    g_autofree char *from = g_strconcat("/app/", name, NULL), *to = place(path);
    g_autoptr(GBytes) bytes = g_resources_lookup_data(from, G_RESOURCE_LOOKUP_FLAGS_NONE, error);
    return bytes && put(to, g_bytes_get_data(bytes, NULL), g_bytes_get_size(bytes), error);
}

static gboolean put_entry(GKeyFile *entry, const char *path, GError **error) {
    gsize length;
    g_autofree char *text = g_key_file_to_data(entry, &length, NULL);
    return put(path, text, length, error);
}

static char *own_path(void) {
    return g_file_read_link("/proc/self/exe", NULL);
}

static char *own_command(void) {
    g_autofree char *path = own_path();
    GString *out = g_string_new("\"");
    for (const char *c = path; *c; c++) {
        if (strchr("\"`$\\", *c)) g_string_append_c(out, '\\');
        if (*c == '%') g_string_append_c(out, '%');
        g_string_append_c(out, *c);
    }
    g_string_append_c(out, '"');
    return g_string_free(out, FALSE);
}

gboolean install_entry(const char *path, const char *name, const char *option, GError **error) {
    g_autoptr(GKeyFile) entry = g_key_file_new();
    g_autofree char *command = own_command(), *line = g_strconcat(command, " ", option, NULL);
    g_key_file_set_string(entry, GROUP, "Type", "Application");
    g_key_file_set_string(entry, GROUP, "Name", name);
    g_key_file_set_string(entry, GROUP, "Exec", line);
    g_key_file_set_string(entry, GROUP, "Icon", "rapier");
    g_key_file_set_string(entry, GROUP, "StartupWMClass", "rapier");
    return put_entry(entry, path, error);
}

static GKeyFile *own_entry(const char *window) {
    g_autoptr(GBytes) bytes = g_resources_lookup_data("/app/rapier.desktop", G_RESOURCE_LOOKUP_FLAGS_NONE, NULL);
    GKeyFile *entry = g_key_file_new();
    g_key_file_load_from_bytes(entry, bytes, G_KEY_FILE_KEEP_COMMENTS, NULL);
    g_autofree char *command = own_command();
    g_auto(GStrv) groups = g_key_file_get_groups(entry, NULL);
    for (guint i = 0; groups[i]; i++) {
        g_autofree char *line = g_key_file_get_string(entry, groups[i], "Exec", NULL), *own = g_strconcat(command, line + strlen("rapier"), NULL);
        g_key_file_set_string(entry, groups[i], "Exec", own);
    }
    g_key_file_set_string(entry, GROUP, "StartupWMClass", window);
    if (browser_snap()) g_key_file_remove_key(entry, GROUP, "StartupWMClass", NULL);
    return entry;
}

static gboolean put_window_entry(const char *window, GError **error) {
    g_autoptr(GKeyFile) entry = own_entry(window);
    g_auto(GStrv) groups = g_key_file_get_groups(entry, NULL);
    for (guint i = 0; groups[i]; i++)
        if (strcmp(groups[i], GROUP)) g_key_file_remove_group(entry, groups[i], NULL);
    g_key_file_remove_key(entry, GROUP, "Actions", NULL);
    g_key_file_remove_key(entry, GROUP, "MimeType", NULL);
    g_key_file_set_boolean(entry, GROUP, "NoDisplay", TRUE);
    g_autofree char *path = place_entry(window);
    return put_entry(entry, path, error) && put_resource("rapier.png", "icons/hicolor/512x512/apps/rapier.png", error);
}

static void tell_kde(const char *window, const char *entry) {
    g_autofree char *path = g_build_filename(g_get_user_config_dir(), "taskmanagerrulesrc", NULL), *address = entry ? g_filename_to_uri(entry, NULL, NULL) : NULL;
    g_autoptr(GKeyFile) rules = g_key_file_new();
    gboolean there = g_key_file_load_from_file(rules, path, G_KEY_FILE_KEEP_COMMENTS | G_KEY_FILE_KEEP_TRANSLATIONS, NULL);
    if (!there && (!entry || g_file_test(path, G_FILE_TEST_EXISTS))) return;
    if (entry) g_key_file_set_string(rules, "Mapping", window, address);
    else if (!g_key_file_remove_key(rules, "Mapping", window, NULL)) return;
    g_auto(GStrv) left = g_key_file_get_keys(rules, "Mapping", NULL, NULL);
    if (left && !*left) g_key_file_remove_group(rules, "Mapping", NULL);
    put_entry(rules, path, NULL);
}

void install_window_icon(void) {
    const char *desktop = g_getenv("XDG_CURRENT_DESKTOP");
    if (g_file_test("/usr/share/applications/rapier.desktop", G_FILE_TEST_EXISTS)) return;
    g_autofree char *window = window_name(), *path = place_entry("rapier"), *command = own_command();
    g_autoptr(GKeyFile) there = g_key_file_new();
    g_autofree char *line = g_key_file_load_from_file(there, path, G_KEY_FILE_NONE, NULL) ? g_key_file_get_string(there, GROUP, "Exec", NULL) : NULL;
    gboolean installed = line && g_str_has_prefix(line, command) && !g_key_file_get_boolean(there, GROUP, "NoDisplay", NULL);
    if (installed) {
        g_autoptr(GKeyFile) entry = own_entry(window);
        put_entry(entry, path, NULL);
    }
    g_autofree char *hidden = place_entry(window);
    if (!installed || strcmp(hidden, path)) put_window_entry(window, NULL);
    if (strstr(desktop ? desktop : "", "KDE")) tell_kde(window, installed ? path : hidden);
}

static void refresh(void) {
    static const char *const tools[][2] = {{"update-desktop-database", "applications"}, {"update-mime-database", "mime"}};
    for (guint i = 0; i < G_N_ELEMENTS(tools); i++) {
        g_autofree char *folder = place(tools[i][1]);
        const char *line[] = {tools[i][0], folder, NULL};
        g_spawn_sync(NULL, (char **)line, NULL, G_SPAWN_SEARCH_PATH | G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL, NULL, NULL, NULL, NULL, NULL, NULL);
    }
}

static void set_defaults(gboolean install) {
    g_autofree char *own = place_entry("rapier"), *entry = g_path_get_basename(own), *path = g_build_filename(g_get_user_config_dir(), "mimeapps.list", NULL);
    g_autoptr(GKeyFile) list = g_key_file_new();
    g_autoptr(GError) error = NULL;
    if (!g_key_file_load_from_file(list, path, G_KEY_FILE_KEEP_COMMENTS | G_KEY_FILE_KEEP_TRANSLATIONS, &error) &&
        !g_error_matches(error, G_FILE_ERROR, G_FILE_ERROR_NOENT)) return;
    for (guint i = 0; i < G_N_ELEMENTS(TYPES); i++) {
        g_autofree char *now = g_key_file_get_string(list, "Default Applications", TYPES[i], NULL);
        if (install && !now) g_key_file_set_string(list, "Default Applications", TYPES[i], entry);
        if (!install && now && (g_str_has_prefix(now, "rapier.desktop") || strstr(now, ".rapier.desktop") || strstr(now, WINDOW ".desktop"))) g_key_file_remove_key(list, "Default Applications", TYPES[i], NULL);
    }
    put_entry(list, path, NULL);
}

gboolean install_app(GError **error) {
    g_autofree char *window = window_name(), *path = place_entry("rapier"), *self = own_path();
    g_autoptr(GKeyFile) entry = own_entry(window);
    if (!put_window_entry(window, error) || !put_entry(entry, path, error) || !put_resource("rapier-mime.xml", "mime/packages/rapier.xml", error)) return FALSE;
    refresh();
    set_defaults(TRUE);
    g_print("Rapier is in your app launcher and opens Markdown and .rapier.html files.\n"
            "Keep this file where it is (%s); after moving it, run it again with --install.\n", self);
    return TRUE;
}

void install_remove(void) {
    static const char *const ours[] = {"applications/rapier.desktop", "mime/packages/rapier.xml", "icons/hicolor/512x512/apps/rapier.png"};
    for (guint i = 0; i < G_N_ELEMENTS(ours); i++) {
        g_autofree char *path = place(ours[i]);
        g_unlink(path);
    }
    g_autofree char *folder = place("applications");
    g_autoptr(GDir) entries = g_dir_open(folder, 0, NULL);
    for (const char *name; entries && (name = g_dir_read_name(entries));) {
        g_autofree char *path = g_build_filename(folder, name, NULL);
        if ((g_str_has_prefix(name, "rapier-note-") && g_str_has_suffix(name, ".desktop")) || g_str_has_suffix(name, WINDOW ".desktop") ||
            g_str_has_suffix(name, ".rapier.desktop")) g_unlink(path);
    }
    static const char *const hooks[] = {"theme-set.d", "font-set.d"};
    for (guint i = 0; i < G_N_ELEMENTS(hooks); i++) {
        g_autofree char *path = g_build_filename(g_get_home_dir(), ".config/omarchy/hooks", hooks[i], "rapier", NULL);
        g_unlink(path);
    }
    g_autofree char *window = window_name();
    tell_kde(window, NULL);
    files_clear_cache();
    refresh();
    set_defaults(FALSE);
    g_print("Rapier is removed from your app launcher. Your documents and notes are untouched.\n");
}
