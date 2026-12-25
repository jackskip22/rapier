#include "recents.h"
#include "files.h"
#include "json.h"
#include <string.h>

#define MOST 24

static GPtrArray *read_paths(void) {
    GPtrArray *paths = g_ptr_array_new_with_free_func(g_free);
    g_autofree char *file = files_place("recents.json"), *text = NULL;
    gsize length;
    if (!g_file_get_contents(file, &text, &length, NULL)) return paths;
    g_autoptr(Json) list = json_parse(text, length);
    for (guint i = 0; list && list->type == JSON_ARRAY && i < list->items->len; i++) {
        const char *path = json_text(list->items->pdata[i], NULL);
        if (*path == '/') g_ptr_array_add(paths, g_strdup(path));
    }
    return paths;
}

char *recents_list(void) {
    g_autoptr(GPtrArray) paths = read_paths();
    GString *out = g_string_new("[");
    for (guint i = 0; i < paths->len; i++) {
        const char *path = paths->pdata[i];
        g_autofree char *name = g_path_get_basename(path), *authority = files_authority(path);
        g_autofree char *item = json_make("{'name':%s,'path':%s,'documentAuthority':%s,'key':%s}", name, path, authority, path);
        g_string_append_printf(out, "%s%s", i ? "," : "", item);
    }
    g_string_append_c(out, ']');
    return g_string_free(out, FALSE);
}

gboolean recents_have(const char *path) {
    g_autoptr(GPtrArray) paths = read_paths();
    return g_ptr_array_find_with_equal_func(paths, path, g_str_equal, NULL);
}

void recents_add(const char *path) {
    g_autoptr(GPtrArray) paths = read_paths();
    guint at;
    if (g_ptr_array_find_with_equal_func(paths, path, g_str_equal, &at)) g_ptr_array_remove_index(paths, at);
    g_ptr_array_insert(paths, 0, g_strdup(path));
    g_autoptr(GString) out = g_string_new("[");
    for (guint i = 0; i < MIN(paths->len, MOST); i++) {
        g_autofree char *quoted = json_quote(paths->pdata[i]);
        g_string_append_printf(out, "%s%s", i ? "," : "", quoted);
    }
    g_string_append_c(out, ']');
    g_autofree char *file = files_place("recents.json");
    g_file_set_contents(file, out->str, -1, NULL);
}
