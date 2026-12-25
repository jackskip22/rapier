#include "secret.h"
#include <string.h>
#include <sys/random.h>

#define KEYRING "org.freedesktop.secrets"
#define PLACE "/org/freedesktop/secrets"
#define SERVICE "org.freedesktop.Secret.Service"

static GVariant *ask(GDBusConnection *bus, const char *path, const char *interface, const char *method, GVariant *values) {
    return g_dbus_connection_call_sync(bus, KEYRING, path, interface, method, values, NULL, G_DBUS_CALL_FLAGS_NONE, 30000, NULL, NULL);
}

typedef struct {
    GMainLoop *loop;
    gboolean allowed;
} Prompt;

static void on_completed(GDBusConnection *bus, const char *sender, const char *path, const char *interface, const char *signal, GVariant *values, gpointer data) {
    (void)bus, (void)sender, (void)path, (void)interface, (void)signal;
    Prompt *prompt = data;
    gboolean dismissed;
    g_variant_get_child(values, 0, "b", &dismissed);
    prompt->allowed = !dismissed;
    g_main_loop_quit(prompt->loop);
}

static gboolean allowed(GDBusConnection *bus, GVariant *answer) {
    if (!answer) return FALSE;
    g_autofree char *path = NULL;
    g_variant_get_child(answer, 1, "o", &path);
    if (!strcmp(path, "/")) return TRUE;
    Prompt prompt = {g_main_loop_new(g_main_context_get_thread_default(), FALSE), FALSE};
    guint listening = g_dbus_connection_signal_subscribe(bus, KEYRING, "org.freedesktop.Secret.Prompt", "Completed", path, NULL, G_DBUS_SIGNAL_FLAGS_NONE,
                                                         on_completed, &prompt, NULL);
    g_autoptr(GVariant) shown = ask(bus, path, "org.freedesktop.Secret.Prompt", "Prompt", g_variant_new("(s)", ""));
    if (shown) g_main_loop_run(prompt.loop);
    g_dbus_connection_signal_unsubscribe(bus, listening);
    g_main_loop_unref(prompt.loop);
    return prompt.allowed;
}

static gboolean unlock(GDBusConnection *bus, const char *path) {
    const char *const paths[] = {path, NULL};
    g_autoptr(GVariant) answer = ask(bus, PLACE, SERVICE, "Unlock", g_variant_new("(^ao)", paths));
    return allowed(bus, answer);
}

static char *read_key(GDBusConnection *bus, const char *session, const char *item) {
    const char *const paths[] = {item, NULL};
    g_autoptr(GVariant) answer = ask(bus, PLACE, SERVICE, "GetSecrets", g_variant_new("(^aoo)", paths, session));
    g_autoptr(GVariant) secret = NULL, value = NULL;
    if (!answer) return NULL;
    g_autoptr(GVariant) secrets = g_variant_get_child_value(answer, 0);
    if (!g_variant_lookup(secrets, item, "@(oayays)", &secret)) return NULL;
    value = g_variant_get_child_value(secret, 2);
    gsize length;
    const char *bytes = g_variant_get_fixed_array(value, &length, 1);
    return g_strndup(bytes, length);
}

static char *make_key(GDBusConnection *bus, const char *session) {
    guchar random[32];
    if (getrandom(random, sizeof random, 0) != sizeof random) return NULL;
    g_autoptr(GVariant) alias = ask(bus, PLACE, SERVICE, "ReadAlias", g_variant_new("(s)", "default"));
    g_autofree char *collection = NULL, *key = NULL;
    if (alias) g_variant_get(alias, "(o)", &collection);
    if (!collection || !strcmp(collection, "/") || !unlock(bus, collection)) return NULL;
    key = g_base64_encode(random, sizeof random);
    GVariantBuilder about, words;
    g_variant_builder_init(&words, G_VARIANT_TYPE("a{ss}"));
    g_variant_builder_add(&words, "{ss}", "application", "rapier");
    g_variant_builder_init(&about, G_VARIANT_TYPE("a{sv}"));
    g_variant_builder_add(&about, "{sv}", "org.freedesktop.Secret.Item.Label", g_variant_new_string("Rapier Sync"));
    g_variant_builder_add(&about, "{sv}", "org.freedesktop.Secret.Item.Attributes", g_variant_builder_end(&words));
    GVariant *secret = g_variant_new("(o@ay@ays)", session, g_variant_new_fixed_array(G_VARIANT_TYPE_BYTE, "", 0, 1),
                                     g_variant_new_fixed_array(G_VARIANT_TYPE_BYTE, key, strlen(key), 1), "text/plain");
    g_autoptr(GVariant) made = ask(bus, collection, "org.freedesktop.Secret.Collection", "CreateItem", g_variant_new("(a{sv}@(oayays)b)", &about, secret, TRUE));
    return allowed(bus, made) ? g_steal_pointer(&key) : NULL;
}

static GVariant *open_session(GDBusConnection *bus) {
    return ask(bus, PLACE, SERVICE, "OpenSession", g_variant_new("(sv)", "plain", g_variant_new_string("")));
}

static GVariant *open_wallet(GDBusConnection *bus) {
    g_autoptr(GVariant) started = g_dbus_connection_call_sync(bus, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "StartServiceByName",
                                                              g_variant_new("(su)", "org.kde.kwalletd6", 0), NULL, G_DBUS_CALL_FLAGS_NONE, 30000, NULL, NULL);
    GVariant *opened = NULL;
    for (guint i = 0; started && !opened && i < 20; i++) {
        if (i) g_usleep(100000);
        opened = open_session(bus);
    }
    return opened;
}

static void find_key(GTask *task, gpointer source, gpointer data, GCancellable *cancellable) {
    (void)source, (void)data, (void)cancellable;
    g_autoptr(GMainContext) context = g_main_context_new();
    g_main_context_push_thread_default(context);
    g_autoptr(GDBusConnection) bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
    g_autoptr(GVariant) opened = bus ? open_session(bus) : NULL;
    if (bus && !opened) opened = open_wallet(bus);
    char *key = NULL;
    if (opened) {
        g_autofree char *session = NULL;
        g_variant_get_child(opened, 1, "o", &session);
        g_auto(GVariantBuilder) words = G_VARIANT_BUILDER_INIT(G_VARIANT_TYPE("a{ss}"));
        g_variant_builder_add(&words, "{ss}", "application", "rapier");
        g_autoptr(GVariant) found = ask(bus, PLACE, SERVICE, "SearchItems", g_variant_new("(a{ss})", &words));
        g_auto(GStrv) open = NULL, locked = NULL;
        if (found) g_variant_get(found, "(^ao^ao)", &open, &locked);
        if (open && *open) key = read_key(bus, session, *open);
        else if (locked && *locked) key = unlock(bus, *locked) ? read_key(bus, session, *locked) : NULL;
        else if (found) key = make_key(bus, session);
    }
    g_main_context_pop_thread_default(context);
    g_task_return_pointer(task, key, g_free);
}

typedef struct {
    Window *w;
    char *id;
} Asking;

static void on_key(GObject *source, GAsyncResult *result, gpointer data) {
    (void)source;
    Asking *asking = data;
    g_autofree char *key = g_task_propagate_pointer(G_TASK(result), NULL), *answer = json_make("{'key':%s}", key);
    if (window_alive(asking->w)) window_answer(asking->w, asking->id, answer);
    g_free(asking->id);
    g_free(asking);
}

void secret_key(Window *w, const char *id, const Json *args) {
    (void)args;
    Asking *asking = g_new(Asking, 1);
    *asking = (Asking){w, g_strdup(id)};
    g_autoptr(GTask) task = g_task_new(NULL, NULL, on_key, asking);
    g_task_run_in_thread(task, find_key);
}
