#include "theme.h"
#include "desktop.h"
#include "json.h"
#include <string.h>

char *theme_colors, *theme_media;
gboolean theme_dark;
static void (*on_changed)(void);

static char *omarchy(const char *name) {
    static const char *const places[] = {".local/state/omarchy/current/theme", ".config/omarchy/current/theme"};
    for (guint i = 0; i < G_N_ELEMENTS(places); i++) {
        g_autofree char *path = g_build_filename(g_get_home_dir(), places[i], name, NULL);
        if (g_file_test(path, G_FILE_TEST_EXISTS)) return g_steal_pointer(&path);
    }
    return NULL;
}

static char *value_of(char **lines, const char *names) {
    g_auto(GStrv) wanted = g_strsplit(names, " ", -1);
    for (guint n = 0; wanted[n]; n++)
        for (guint i = 0; lines[i]; i++) {
            g_auto(GStrv) pair = g_strsplit(lines[i], "=", 2);
            if (!pair[0] || !pair[1] || strcmp(g_strstrip(pair[0]), wanted[n])) continue;
            char *value = g_strstrip(pair[1]);
            value += strspn(value, "\"'");
            return g_ascii_strdown(value, (gssize)strcspn(value, "\"' \t"));
        }
    return NULL;
}

static char *color_of(char **lines, const char *names) {
    char *color = value_of(lines, names);
    if (color && strlen(color) == 7 && *color == '#' && strspn(color + 1, "0123456789abcdef") == 6) return color;
    g_free(color);
    return NULL;
}

static char *read_font(void) {
    g_autofree char *config = g_build_filename(g_get_user_config_dir(), "fontconfig/fonts.conf", NULL), *family = NULL;
    const char *line[] = {"fc-match", "monospace", "-f", "%{family[0]}", NULL};
    if (!g_file_test(config, G_FILE_TEST_EXISTS) ||
        !g_spawn_sync(NULL, (char **)line, NULL, G_SPAWN_SEARCH_PATH | G_SPAWN_STDERR_TO_DEV_NULL, NULL, NULL, &family, NULL, NULL, NULL))
        return NULL;
    for (const char *c = family; *c; c++)
        if (!g_ascii_isalnum(*c) && !strchr(" ._-", *c)) return NULL;
    return *family ? g_steal_pointer(&family) : NULL;
}

static void read_theme(void) {
    g_autofree char *path = omarchy("colors.toml"), *text = NULL, *day = omarchy("light.mode"), *font = read_font(), *mode = NULL;
    g_autofree char *paper = NULL, *ink = NULL, *bright = NULL, *accent = NULL, *selection = NULL;
    if (path && g_file_get_contents(path, &text, NULL, NULL)) {
        g_auto(GStrv) lines = g_strsplit(text, "\n", -1);
        paper = color_of(lines, "background bg color0");
        ink = color_of(lines, "foreground fg color7");
        bright = color_of(lines, "bright_foreground");
        accent = color_of(lines, "accent");
        selection = color_of(lines, "selection selection_background color8");
        mode = value_of(lines, "mode theme_type");
    }
    gboolean themed = paper && ink;
    if (themed && g_strcmp0(mode, "light") && g_strcmp0(mode, "dark")) {
        guint sum = 0;
        for (int i = 1; i < 7; i++) sum += (guint)g_ascii_xdigit_value(paper[i]) * (i % 2 ? 16 : 1);
        g_free(mode);
        mode = g_strdup(day || sum > 382 ? "light" : "dark");
    }
    gint64 scheme = desktop_setting("color-scheme");
    theme_dark = themed ? !strcmp(mode, "dark") : scheme == 1;
    g_free(theme_colors);
    theme_colors = json_make("{'mode':%s,'paper':%s,'ink':%s,'bright':%s,'accent':%s,'selection':%s,'font':%s}", themed ? mode : NULL, paper,
                             ink, bright, accent, selection, font);
    gboolean contrast = desktop_setting("contrast") == 1;
    g_free(theme_media);
    theme_media = json_make("{'features':[{'name':'prefers-color-scheme','value':%s},{'name':'forced-colors','value':%s},"
                            "{'name':'prefers-contrast','value':%s}]}", themed || scheme ? theme_dark ? "dark" : "light" : "",
                            contrast ? "active" : "", contrast ? "more" : "");
}

static void soon(void);

static void on_file(GFileMonitor *monitor, GFile *file, GFile *other, GFileMonitorEvent event, gpointer data) {
    (void)monitor, (void)file, (void)other, (void)event, (void)data;
    soon();
}

static GFileMonitor *watch(const char *path) {
    g_autoptr(GFile) folder = g_file_new_for_path(path);
    if (!g_file_query_exists(folder, NULL)) return NULL;
    GFileMonitor *monitor = g_file_monitor_directory(folder, G_FILE_MONITOR_WATCH_MOVES, NULL, NULL);
    if (monitor) g_signal_connect(monitor, "changed", G_CALLBACK(on_file), NULL);
    return monitor;
}

static void watch_theme(void) {
    static GFileMonitor *inside;
    g_autofree char *colors = omarchy("colors.toml"), *folder = colors ? g_path_get_dirname(colors) : NULL;
    g_clear_object(&inside);
    if (folder) inside = watch(folder);
}

static gboolean settle(gpointer source) {
    *(guint *)source = 0;
    watch_theme();
    read_theme();
    on_changed();
    return G_SOURCE_REMOVE;
}

static void soon(void) {
    static guint source;
    if (source) g_source_remove(source);
    source = g_timeout_add(200, settle, &source);
}

void theme_start(void (*changed)(void)) {
    on_changed = changed;
    watch_theme();
    read_theme();
    desktop_watch(soon);
    static const char *const folders[] = {".local/state/omarchy/current", ".config/omarchy/current", ".config/fontconfig"};
    for (guint i = 0; i < G_N_ELEMENTS(folders); i++) {
        g_autofree char *folder = g_build_filename(g_get_home_dir(), folders[i], NULL);
        watch(folder);
    }
}
