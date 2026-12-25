#include "shortcut.h"
#include "install.h"
#include <errno.h>
#include <glib/gstdio.h>
#include <string.h>

gboolean shortcut_valid(const char *note) {
    return g_regex_match_simple("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:[1-9][0-9]{0,15}$", note, G_REGEX_DOLLAR_ENDONLY, 0);
}

void shortcut_request(Window *w, const char *id, const Json *args, ShortcutKind kind) {
    const char *note = json_text(args, "id");
    if (!shortcut_valid(note)) return window_refuse(w, id, "invalid note identity", NULL);
    g_autofree char *leaf = g_strdup_printf("rapier-note-%s.desktop", note), *path = g_build_filename(g_get_user_data_dir(), "applications", leaf, NULL);
    if (kind == SHORTCUT_REMOVE) {
        if (g_unlink(path) && errno != ENOENT) return window_refuse(w, id, g_strerror(errno), NULL);
        return window_answer(w, id, "{}");
    }
    if (kind == SHORTCUT_RENAME && !g_file_test(path, G_FILE_TEST_EXISTS)) return window_answer(w, id, "{\"requested\":false}");
    g_autofree char *name = g_strdup(json_text(args, "file")), *lower = g_ascii_strdown(name, -1), *option = g_strconcat("--note=", note, NULL);
    if (!*name || strlen(name) > 512 || strpbrk(name, "/\\<>:\"|?*")) return window_refuse(w, id, "invalid note shortcut", NULL);
    if (g_str_has_suffix(lower, ".md") && strlen(name) > 3) name[strlen(name) - 3] = 0;
    g_autoptr(GError) error = NULL;
    if (install_entry(path, name, option, &error)) window_answer(w, id, "{\"requested\":true}");
    else window_refuse(w, id, error->message, NULL);
}
