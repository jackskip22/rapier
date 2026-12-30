#include "browser.h"
#include "desktop.h"
#include "files.h"
#include <errno.h>
#include <fcntl.h>
#include <gio/gio.h>
#include <glib-unix.h>
#include <string.h>
#include <unistd.h>

static const char *const COMMANDS[] = {"chromium", "google-chrome-stable", "google-chrome", "brave", "brave-browser", "microsoft-edge-stable",
                                       "vivaldi-stable", "helium-browser", "/snap/bin/chromium", "chromium-browser"};
static const char *const FLATPAKS[] = {"com.google.Chrome", "org.chromium.Chromium", "com.brave.Browser", "com.microsoft.Edge"};

typedef struct {
    BrowserAnswer answer;
    gpointer data;
} Waiting;

static struct {
    GPtrArray *arguments;
    GSubprocess *process;
    int out;
    GString *in;
    gsize scanned;
    gint64 last;
    GHashTable *waiting;
    GQueue addresses;
    BrowserEvent on_event;
    void (*on_gone)(void);
    gboolean leaving;
    char *notes_text;
    Json *notes;
} browser = {.out = -1, .addresses = G_QUEUE_INIT};

static char *profile_for(const char *path, const char *folder) {
    gboolean snap = strstr(path, "/snap/bin/") != NULL, flatpak = strstr(path, "/flatpak/exports/bin/") != NULL;
    if (!snap && !flatpak) return g_build_filename(folder, "browser", NULL);
    g_autofree char *app = g_path_get_basename(path), *own = g_path_get_basename(folder);
    g_autofree char *name = g_strconcat("rapier-browser", g_str_has_prefix(own, "display-") ? "-" : NULL, own, NULL);
    return g_build_filename(g_get_home_dir(), snap ? "snap" : ".var/app", app, snap ? "common" : "data", name, NULL);
}

static char *find(void) {
    if (g_getenv("RAPIER_BROWSER")) return g_strdup(g_getenv("RAPIER_BROWSER"));
    g_autofree char *own = g_build_filename(g_get_user_data_dir(), "flatpak", NULL), *folder = files_place("");
    const char *const places[] = {own, "/var/lib/flatpak"};
    char *first = NULL;
    for (guint i = 0; i < G_N_ELEMENTS(COMMANDS) + 2 * G_N_ELEMENTS(FLATPAKS); i++) {
        guint flat = i - G_N_ELEMENTS(COMMANDS);
        g_autofree char *path = i < G_N_ELEMENTS(COMMANDS) ? g_find_program_in_path(COMMANDS[i])
                                                           : g_build_filename(places[flat % 2], "exports/bin", FLATPAKS[flat / 2], NULL);
        if (!path || !g_file_test(path, G_FILE_TEST_IS_EXECUTABLE)) continue;
        g_autofree char *profile = profile_for(path, folder);
        if (g_file_test(profile, G_FILE_TEST_IS_DIR)) return g_free(first), g_steal_pointer(&path);
        if (!first) first = g_steal_pointer(&path);
    }
    return first;
}

const char *browser_window(void) {
    static const char *const names[][2] = {{"brave", "brave"}, {"edge", "msedge"}, {"vivaldi", "vivaldi"}, {"helium", "helium"}};
    g_autofree char *path = find(), *base = path ? g_path_get_basename(path) : g_strdup(""), *name = g_ascii_strdown(base, -1);
    for (guint i = 0; i < G_N_ELEMENTS(names); i++)
        if (strstr(name, names[i][0])) return names[i][1];
    return "chrome";
}

char *browser_flatpak(void) {
    g_autofree char *path = find();
    return path && strstr(path, "/flatpak/exports/bin/") ? g_path_get_basename(path) : NULL;
}

gboolean browser_snap(void) {
    g_autofree char *path = find();
    return path && strstr(path, "/snap/bin/");
}

char *browser_missing(void) {
    g_autofree char *path = find();
    if (path) return NULL;
    g_autofree char *id = g_get_os_info(G_OS_INFO_KEY_ID), *like = g_get_os_info("ID_LIKE");
    g_autofree char *system = g_strconcat(" ", id ? id : "", " ", like ? like : "", " ", NULL);
    static const char *const hints[][2] = {
        {" ubuntu ", "sudo snap install chromium"}, {" debian ", "sudo apt install chromium"},
        {" arch ", "sudo pacman -S chromium"}, {" fedora ", "sudo dnf install chromium"},
        {"suse ", "sudo zypper install chromium"},
    };
    const char *hint = NULL;
    for (guint i = 0; !hint && i < G_N_ELEMENTS(hints); i++)
        if (strstr(system, hints[i][0])) hint = hints[i][1];
    return g_strdup_printf("no Chromium-based browser found; Rapier opens its window in one. Install Chromium%s%s%s, or Chrome, "
                           "Brave, Edge, Vivaldi or Helium, then open Rapier again.",
                           hint ? " (" : "", hint ? hint : "", hint ? ")" : "");
}

static void *copy_text(const void *text, void *data) {
    (void)data;
    return g_strdup(text);
}

static void send_text(const char *text) {
    gsize length = strlen(text) + 1;
    while (browser.out >= 0 && length) {
        gssize sent = write(browser.out, text, length);
        if (sent < 0 && errno != EINTR) return;
        if (sent > 0) text += sent, length -= (gsize)sent;
    }
}

void browser_ask(const char *session, const char *method, const char *params, BrowserAnswer answer, gpointer data) {
    gint64 id = ++browser.last;
    if (answer) {
        Waiting *waiting = g_new(Waiting, 1);
        *waiting = (Waiting){answer, data};
        g_hash_table_insert(browser.waiting, GSIZE_TO_POINTER((gsize)id), waiting);
    }
    g_autofree char *to = session ? json_make(",'sessionId':%s", session) : g_strdup("");
    g_autofree char *text = json_make("{'id':%i,'method':%s,'params':%j%j}", id, method, params ? params : "{}", to);
    send_text(text);
}

void browser_call(const char *session, const char *method, const char *params) {
    browser_ask(session, method, params, NULL, NULL);
}

static void on_message(const char *text, gsize length) {
    g_autoptr(Json) message = json_parse(text, length);
    const char *method = json_string(message, "method");
    if (method) {
        browser.on_event(json_string(message, "sessionId"), method, json_get(message, "params"));
        return;
    }
    gpointer key = GSIZE_TO_POINTER((gsize)json_int(message, "id", 0)), waiting;
    if (!g_hash_table_steal_extended(browser.waiting, key, NULL, &waiting)) return;
    Waiting *w = waiting;
    w->answer(json_get(message, "result"), json_string(message, "error.message"), w->data);
    g_free(w);
}

const Json *browser_last_place(void) {
    return json_get(browser.notes, "browser.app_window_placement.rapier.local_/rapier.html");
}

static void on_exited(GObject *process, GAsyncResult *result, gpointer data) {
    (void)data;
    g_subprocess_wait_finish(G_SUBPROCESS(process), result, NULL);
    browser.on_gone();
}

static gboolean on_bytes(int fd, GIOCondition condition, gpointer data) {
    (void)condition, (void)data;
    static char chunk[1 << 18];
    gssize got = read(fd, chunk, sizeof chunk);
    if (got < 0 && (errno == EINTR || errno == EAGAIN)) return G_SOURCE_CONTINUE;
    if (got <= 0) {
        close(fd);
        close(browser.out);
        browser.out = -1;
        browser.leaving = TRUE;
        g_subprocess_wait_async(browser.process, NULL, on_exited, NULL);
        return G_SOURCE_REMOVE;
    }
    g_string_append_len(browser.in, chunk, got);
    gsize start = 0;
    for (;;) {
        gsize from = MAX(start, browser.scanned);
        char *end = memchr(browser.in->str + from, 0, browser.in->len - from);
        if (!end) break;
        gsize stop = (gsize)(end - browser.in->str);
        on_message(browser.in->str + start, stop - start);
        start = browser.scanned = stop + 1;
    }
    g_string_erase(browser.in, 0, (gssize)start);
    browser.scanned = browser.in->len;
    return G_SOURCE_CONTINUE;
}

static void drop_old_lock(const char *profile) {
    g_autofree char *lock = g_build_filename(profile, "SingletonLock", NULL);
    g_autofree char *holder = g_file_read_link(lock, NULL);
    char *dash = holder ? strrchr(holder, '-') : NULL;
    if (!dash) return;
    *dash = 0;
    if (strcmp(holder, g_get_host_name())) unlink(lock);
}

gboolean browser_start(gboolean online, const char *folder, BrowserEvent on_event, void (*on_gone)(void), GError **error) {
    g_autofree char *path = find(), *missing = path ? NULL : browser_missing(), *profile = path ? profile_for(path, folder) : NULL;
    const char *platform = desktop_platform(error);
    if (!platform) return FALSE;
    if (missing) return g_set_error_literal(error, G_IO_ERROR, G_IO_ERROR_NOT_FOUND, missing), FALSE;
    browser.arguments = g_ptr_array_new_with_free_func(g_free);
    g_ptr_array_add(browser.arguments, g_strdup(path));
    if (g_mkdir_with_parents(profile, 0700))
        return g_set_error(error, G_IO_ERROR, G_IO_ERROR_FAILED, "cannot create %s: %s.", profile, g_strerror(errno)), FALSE;
    drop_old_lock(profile);
    g_ptr_array_add(browser.arguments, g_strconcat("--user-data-dir=", profile, NULL));
    g_ptr_array_add(browser.arguments, g_strconcat("--ozone-platform=", platform, NULL));
    g_autofree char *notes = g_build_filename(profile, "Default", "Preferences", NULL);
    gsize length;
    if (g_file_get_contents(notes, &browser.notes_text, &length, NULL)) browser.notes = json_parse(browser.notes_text, length);
    const Json *last = browser_last_place();
    gint64 width = json_int(last, "right", 0) - json_int(last, "left", 0), height = json_int(last, "bottom", 0) - json_int(last, "top", 0);
    if (width > 0 && height > 0)
        g_ptr_array_add(browser.arguments, g_strdup_printf("--window-size=%" G_GINT64_FORMAT ",%" G_GINT64_FORMAT, width, height));
    static const char *const always[] = {
        "--class=rapier", "--no-first-run", "--no-default-browser-check", "--hide-crash-restore-bubble", "--password-store=basic",
        "--disable-sync", "--disable-component-update", "--ignore-gpu-blocklist", "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--allow-pre-commit-input",
        "--disable-features=NetworkTimeServiceQuerying,AutofillServerCommunication", "--google-base-url=http://127.0.0.1:9/",
    };
    static const char *const offline[] = {
        "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=rapier.website", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-background-networking",
    };
    for (guint i = 0; i < G_N_ELEMENTS(always); i++) g_ptr_array_add(browser.arguments, g_strdup(always[i]));
    for (guint i = 0; !online && i < G_N_ELEMENTS(offline); i++) g_ptr_array_add(browser.arguments, g_strdup(offline[i]));

    int commands[2], events[2];
    if (!g_unix_open_pipe(commands, FD_CLOEXEC, error) || !g_unix_open_pipe(events, FD_CLOEXEC, error)) return FALSE;
    g_autoptr(GPtrArray) line = g_ptr_array_copy(browser.arguments, copy_text, NULL);
    g_ptr_array_add(line, g_strdup("--remote-debugging-pipe"));
    g_ptr_array_add(line, g_strdup("--no-startup-window"));
    g_ptr_array_add(line, NULL);
    gboolean log = g_getenv("RAPIER_BROWSER_LOG") != NULL;
    g_autoptr(GSubprocessLauncher) launcher =
        g_subprocess_launcher_new(log ? G_SUBPROCESS_FLAGS_NONE : G_SUBPROCESS_FLAGS_STDOUT_SILENCE | G_SUBPROCESS_FLAGS_STDERR_SILENCE);
    g_subprocess_launcher_take_fd(launcher, commands[0], 3);
    g_subprocess_launcher_take_fd(launcher, events[1], 4);
    browser.process = g_subprocess_launcher_spawnv(launcher, (const char *const *)line->pdata, error);
    if (!browser.process) return FALSE;
    browser.out = commands[1];
    browser.in = g_string_new(NULL);
    browser.waiting = g_hash_table_new(NULL, NULL);
    browser.on_event = on_event;
    browser.on_gone = on_gone;
    g_unix_set_fd_nonblocking(events[0], TRUE, NULL);
    g_unix_fd_add(events[0], G_IO_IN | G_IO_HUP | G_IO_ERR, on_bytes, NULL);
    return TRUE;
}

static void open_first(void);

static void on_handed_over(GObject *process, GAsyncResult *result, gpointer data) {
    (void)data;
    g_subprocess_wait_finish(G_SUBPROCESS(process), result, NULL);
    g_free(g_queue_pop_head(&browser.addresses));
    open_first();
}

static void open_first(void) {
    if (g_queue_is_empty(&browser.addresses)) return;
    g_autoptr(GPtrArray) line = g_ptr_array_copy(browser.arguments, copy_text, NULL);
    g_ptr_array_add(line, g_strconcat("--app=", browser.addresses.head->data, NULL));
    g_ptr_array_add(line, NULL);
    g_autoptr(GError) error = NULL;
    g_autoptr(GSubprocess) process = g_subprocess_newv(
        (const char *const *)line->pdata, G_SUBPROCESS_FLAGS_STDOUT_SILENCE | G_SUBPROCESS_FLAGS_STDERR_SILENCE, &error);
    if (process) g_subprocess_wait_async(process, NULL, on_handed_over, NULL);
    else g_printerr("Rapier: %s\n", error->message);
}

void browser_open(const char *address) {
    g_queue_push_tail(&browser.addresses, g_strdup(address));
    if (browser.addresses.length == 1) open_first();
}

static gboolean on_too_slow(gpointer data) {
    g_subprocess_force_exit(browser.process);
    (void)data;
    return G_SOURCE_REMOVE;
}

gboolean browser_leaving(void) {
    return browser.leaving;
}

void browser_stop(void) {
    if (browser.out < 0) return;
    browser.leaving = TRUE;
    browser_call(NULL, "Browser.close", NULL);
    g_timeout_add_seconds(4, on_too_slow, NULL);
}
