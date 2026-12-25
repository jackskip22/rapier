#include "desktop.h"
#include <gio/gunixsocketaddress.h>
#include <string.h>

#define PORTAL "org.freedesktop.portal.Desktop"
#define PORTAL_PATH "/org/freedesktop/portal/desktop"
#define SETTINGS "org.freedesktop.portal.Settings"

static GDBusConnection *bus(void) {
    static GDBusConnection *connection;
    if (!connection) connection = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    return connection;
}

const char *desktop_platform(GError **error) {
    const char *wayland = g_getenv("WAYLAND_DISPLAY"), *x11 = g_getenv("DISPLAY");
    if (wayland && *wayland) {
        g_autofree char *path = g_canonicalize_filename(wayland, g_get_user_runtime_dir());
        g_autoptr(GSocketAddress) address = g_unix_socket_address_new(path);
        g_autoptr(GSocketClient) client = g_socket_client_new();
        g_autoptr(GSocketConnection) answers = g_socket_client_connect(client, G_SOCKET_CONNECTABLE(address), NULL, NULL);
        if (answers) return "wayland";
    }
    if (x11 && *x11) return "x11";
    g_set_error_literal(error, G_IO_ERROR, G_IO_ERROR_NOT_FOUND,
                        "no desktop display to open the window on. Start Rapier from your desktop session.");
    return NULL;
}

typedef struct {
    Chosen chosen;
    gpointer data;
    guint subscription;
} Choice;

static void choice_end(Choice *choice, const char *path, const GError *error) {
    if (choice->subscription) g_dbus_connection_signal_unsubscribe(bus(), choice->subscription);
    choice->chosen(path, error, choice->data);
    g_free(choice);
}

static void choice_fail(Choice *choice, gboolean none) {
    g_autoptr(GError) error = g_error_new_literal(G_IO_ERROR, none ? G_IO_ERROR_NOT_SUPPORTED : G_IO_ERROR_FAILED, none
        ? "No file chooser is available. Open a file from your file manager or run rapier-linux with its path, or install "
          "xdg-desktop-portal and its backend for your desktop."
        : "File chooser did not answer");
    choice_end(choice, NULL, error);
}

static void on_response(GDBusConnection *connection, const char *sender, const char *path, const char *interface, const char *signal,
                        GVariant *values, gpointer data) {
    (void)connection, (void)sender, (void)path, (void)interface, (void)signal;
    guint32 answer;
    g_autoptr(GVariant) results = NULL;
    g_autofree const char **uris = NULL;
    g_variant_get(values, "(u@a{sv})", &answer, &results);
    g_autofree char *chosen = !answer && g_variant_lookup(results, "uris", "^a&s", &uris) && uris[0]
        ? g_filename_from_uri(uris[0], NULL, NULL) : NULL;
    g_autoptr(GError) error = chosen && !g_utf8_validate(chosen, -1, NULL)
        ? g_error_new_literal(G_IO_ERROR, G_IO_ERROR_INVALID_FILENAME, "The name is not valid UTF-8. Rename the file, then open it again.") : NULL;
    if (chosen || answer == 1) choice_end(data, error ? NULL : chosen, error);
    else choice_fail(data, FALSE);
}

static void on_asked(GObject *source, GAsyncResult *result, gpointer data) {
    g_autoptr(GError) error = NULL;
    g_autoptr(GVariant) handle = g_dbus_connection_call_finish(G_DBUS_CONNECTION(source), result, &error);
    if (!error) return;
    static const int absent[] = {G_DBUS_ERROR_SERVICE_UNKNOWN, G_DBUS_ERROR_NAME_HAS_NO_OWNER, G_DBUS_ERROR_UNKNOWN_METHOD,
                                 G_DBUS_ERROR_UNKNOWN_INTERFACE};
    gboolean none = FALSE;
    for (guint i = 0; i < G_N_ELEMENTS(absent); i++) none = none || g_error_matches(error, G_DBUS_ERROR, absent[i]);
    choice_fail(data, none);
}

void desktop_choose(ChooseKind kind, const char *title, const char *name, const char *folder, Chosen chosen, gpointer data) {
    Choice *choice = g_new0(Choice, 1);
    *choice = (Choice){chosen, data, 0};
    if (!bus()) {
        choice_fail(choice, TRUE);
        return;
    }
    static guint last;
    g_autofree char *token = g_strdup_printf("rapier%u", ++last);
    g_autofree char *sender = g_strdelimit(g_strdup(g_dbus_connection_get_unique_name(bus()) + 1), ".", '_');
    g_autofree char *request = g_strdup_printf(PORTAL_PATH "/request/%s/%s", sender, token);
    choice->subscription = g_dbus_connection_signal_subscribe(bus(), PORTAL, "org.freedesktop.portal.Request", "Response", request, NULL,
                                                              G_DBUS_SIGNAL_FLAGS_NONE, on_response, choice, NULL);
    GVariantBuilder options;
    g_variant_builder_init(&options, G_VARIANT_TYPE_VARDICT);
    g_variant_builder_add(&options, "{sv}", "handle_token", g_variant_new_string(token));
    if (kind == CHOOSE_FOLDER) g_variant_builder_add(&options, "{sv}", "directory", g_variant_new_boolean(TRUE));
    if (kind == CHOOSE_SAVE) g_variant_builder_add(&options, "{sv}", "current_name", g_variant_new_string(name));
    if (folder) g_variant_builder_add(&options, "{sv}", "current_folder", g_variant_new_bytestring(folder));
    g_dbus_connection_call(bus(), PORTAL, PORTAL_PATH, "org.freedesktop.portal.FileChooser", kind == CHOOSE_SAVE ? "SaveFile" : "OpenFile",
                           g_variant_new("(ssa{sv})", "", title, &options), NULL, G_DBUS_CALL_FLAGS_NONE, G_MAXINT, NULL, on_asked, choice);
}

void desktop_tell(const char *summary, const char *body) {
    g_autoptr(GVariant) told = bus() ? g_dbus_connection_call_sync(bus(), "org.freedesktop.Notifications", "/org/freedesktop/Notifications",
        "org.freedesktop.Notifications", "Notify",
        g_variant_new("(susssasa{sv}i)", "Rapier", 0, "rapier", summary, body, NULL, NULL, -1),
        NULL, G_DBUS_CALL_FLAGS_NONE, 3000, NULL, NULL) : NULL;
    if (told) return;
    g_autofree char *text = g_strconcat(summary, "\n\n", body, NULL);
    const char *const ways[][5] = {
        {"zenity", "--error", "--no-markup", "--text", text}, {"kdialog", "--title", "Rapier", "--error", text}, {"xmessage", "-center", text},
    };
    for (guint i = 0; i < G_N_ELEMENTS(ways); i++) {
        const char *line[6] = {NULL};
        memcpy(line, ways[i], sizeof ways[i]);
        if (g_spawn_async(NULL, (char **)line, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, NULL)) return;
    }
}

gint64 desktop_setting(const char *name) {
    g_autoptr(GVariant) answer = bus() ? g_dbus_connection_call_sync(bus(), PORTAL, PORTAL_PATH, SETTINGS, "Read",
        g_variant_new("(ss)", "org.freedesktop.appearance", name), G_VARIANT_TYPE("(v)"), G_DBUS_CALL_FLAGS_NONE, 1000, NULL, NULL) : NULL;
    if (!answer) return 0;
    g_autoptr(GVariant) value = g_variant_get_child_value(answer, 0);
    while (g_variant_is_of_type(value, G_VARIANT_TYPE_VARIANT)) {
        GVariant *inner = g_variant_get_variant(value);
        g_variant_unref(value);
        value = inner;
    }
    return g_variant_is_of_type(value, G_VARIANT_TYPE_UINT32) ? g_variant_get_uint32(value) : 0;
}

static void on_setting(GDBusConnection *connection, const char *sender, const char *path, const char *interface, const char *signal,
                       GVariant *values, gpointer changed) {
    (void)connection, (void)sender, (void)path, (void)interface, (void)signal, (void)values;
    ((void (*)(void))changed)();
}

void desktop_watch(void (*changed)(void)) {
    if (bus()) g_dbus_connection_signal_subscribe(bus(), PORTAL, SETTINGS, "SettingChanged", PORTAL_PATH, "org.freedesktop.appearance",
                                                  G_DBUS_SIGNAL_FLAGS_NONE, on_setting, (gpointer)changed, NULL);
}
