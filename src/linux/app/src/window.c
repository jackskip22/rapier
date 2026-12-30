#include "window.h"
#include "browser.h"
#include "desktop.h"
#include "files.h"
#include "open.h"
#include "save.h"
#include "outside.h"
#include "theme.h"
#include <glib/gstdio.h>
#include <string.h>

#define SITE "https://rapier.website/"
#define CLOSING 9000000000000
#define PATIENCE (20 * G_TIME_SPAN_SECOND)
#define MESSAGE_LIMIT (512 << 10)

GPtrArray *windows;
static GQueue coming = G_QUEUE_INIT;
static GHashTable *popups;
static gint64 quit_number, quit_by;
static gboolean started, quitting, ending;
static guint attached;

Item *item_new(ItemKind kind, const char *path) {
    Item *item = g_new0(Item, 1);
    item->kind = kind;
    item->path = g_strdup(path);
    return item;
}

void item_free(Item *item) {
    g_free(item->path);
    g_free(item->folder);
    g_clear_pointer(&item->text, g_bytes_unref);
    g_free(item);
}

Bound *bound_new(const char *path, const char *authority, const char *version) {
    Bound *bound = g_new(Bound, 1);
    *bound = (Bound){g_strdup(path), g_strdup(authority), g_strdup(version)};
    return bound;
}

void bound_free(Bound *bound) {
    if (!bound) return;
    g_free(bound->path);
    g_free(bound->authority);
    g_free(bound->version);
    g_free(bound);
}

static void window_reset(Window *w) {
    w->ready = w->listening = FALSE;
    w->context = 0;
    g_clear_pointer(&w->folder, folder_free);
    g_clear_pointer(&w->outside, outside_free);
}

static void window_free(Window *w) {
    window_reset(w);
    g_queue_clear_full(&w->items, (GDestroyNotify)item_free);
    open_drop(w);
    save_drop(w);
    bound_free(w->bound);
    g_ptr_array_unref(w->receipts);
    g_free(w->folder_token);
    g_free(w->beside);
    g_free(w->put_in);
    g_free(w->target);
    g_free(w->wanted);
    g_free(w->session);
    g_free(w);
}

static Window *window_find(const char *session, const char *target) {
    for (guint i = 0; i < windows->len; i++) {
        Window *w = windows->pdata[i];
        if (session ? !strcmp(w->session, session) : !g_strcmp0(w->target, target)) return w;
    }
    return NULL;
}

gboolean window_alive(const Window *w) {
    return g_ptr_array_find(windows, w, NULL);
}

void window_run(Window *w, const char *script) {
    if (!w->context) return;
    g_autofree char *params = json_make("{'expression':%s,'contextId':%i}", script, w->context);
    browser_call(w->session, "Runtime.evaluate", params);
}

void window_send(Window *w, const char *channel, const char *text) {
    g_autofree char *quoted = json_quote(text), *script = g_strdup_printf("__rapierLinuxHost.deliver('%s',%s)", channel, quoted);
    window_run(w, script);
}

void window_tell(Window *w, const char *event, const char *detail) {
    g_autofree char *text = json_make("{'type':'event','event':%s,'detail':%j}", event, detail);
    window_send(w, "host", text);
}

void window_answer(Window *w, const char *id, const char *result) {
    g_autofree char *text = json_make("{'type':'response','id':%s,'ok':true,'result':%j}", id, result);
    window_send(w, "host", text);
}

void window_refuse(Window *w, const char *id, const char *message, const char *code) {
    g_autofree char *text = json_make("{'type':'response','id':%s,'ok':false,'error':%s,'code':%s}", id, message, code);
    window_send(w, "host", text);
}

void window_label(Window *w) {
    const Bound *file = w->bound ? w->bound : w->offered;
    g_autofree char *folder = w->beside ? files_shown_folder(w->beside) : g_strdup(""), *shown = file ? files_shown_name(file->path) : g_strdup("");
    g_autofree char *real = file ? g_filename_display_basename(file->path) : g_strdup("");
    g_autofree char *names = json_make("%s,%s,%s", folder, shown, real), *script = g_strdup_printf("__rapierLinuxHost.label(%s)", names);
    window_run(w, script);
}

static char *kept_file(guint slot) {
    g_autofree char *name = g_strdup_printf("window-%u.json", slot);
    return files_place(name);
}

static Json *kept_read(guint slot) {
    g_autofree char *file = kept_file(slot);
    static char *text;
    gsize length;
    g_clear_pointer(&text, g_free);
    return g_file_get_contents(file, &text, &length, NULL) ? json_parse(text, length) : NULL;
}

void window_keep(Window *w) {
    g_autofree char *file = kept_file(w->slot);
    if (!w->bound && !w->dirty) {
        g_unlink(file);
        return;
    }
    g_autofree char *text = json_make("{'path':%s,'authority':%s,'generation':%s,'dirty':%b,'origin':%s,'untitled':%i}",
        w->bound ? w->bound->path : "", w->bound ? w->bound->authority : "", w->bound ? w->bound->version : "", w->dirty, w->beside, (gint64)w->untitled);
    g_file_set_contents_full(file, text, -1, G_FILE_SET_CONTENTS_CONSISTENT, 0600, NULL);
}

void window_bind(Window *w, Bound *bound) {
    bound_free(w->bound);
    w->bound = bound;
    if (bound) {
        g_free(w->beside);
        w->beside = g_path_get_dirname(bound->path);
        w->untitled = 0;
    }
    window_keep(w);
    window_label(w);
}

static void window_restore(Window *w) {
    g_autoptr(Json) kept = kept_read(w->slot);
    const char *path = json_text(kept, "path"), *folder = json_text(kept, "origin");
    w->dirty = json_true(kept, "dirty");
    w->untitled = (guint)json_int(kept, "untitled", 0);
    if (g_file_test(folder, G_FILE_TEST_IS_DIR)) w->beside = g_strdup(folder);
    if (*json_text(kept, "authority") && g_file_test(path, G_FILE_TEST_IS_REGULAR))
        w->bound = bound_new(path, json_text(kept, "authority"), json_text(kept, "generation"));
}

static int by_number(const void *a, const void *b) {
    return *(const guint *)a < *(const guint *)b ? -1 : 1;
}

static GArray *unsaved_slots(void) {
    GArray *slots = g_array_new(FALSE, FALSE, sizeof(guint));
    g_autofree char *folder = files_place("");
    g_autoptr(GDir) entries = g_dir_open(folder, 0, NULL);
    for (const char *name; entries && (name = g_dir_read_name(entries));) {
        char *end;
        guint slot = g_str_has_prefix(name, "window-") ? (guint)g_ascii_strtoull(name + strlen("window-"), &end, 10) : 0;
        if (!slot || strcmp(end, ".json")) continue;
        g_autoptr(Json) kept = kept_read(slot);
        if (json_true(kept, "dirty")) g_array_append_val(slots, slot);
    }
    g_array_sort(slots, by_number);
    return slots;
}

static gboolean slot_open(guint slot) {
    for (guint i = 0; i < windows->len; i++)
        if (((Window *)windows->pdata[i])->slot == slot) return TRUE;
    return FALSE;
}

static guint slot_for(const Item *item) {
    if (item->slot && !slot_open(item->slot)) return item->slot;
    g_autoptr(GArray) unsaved = unsaved_slots();
    for (guint i = 0; i < unsaved->len; i++) {
        guint slot = g_array_index(unsaved, guint, i);
        if (slot_open(slot)) continue;
        g_autoptr(Json) kept = kept_read(slot);
        if (item->kind == ITEM_FILE && files_same(json_text(kept, "path"), item->path)) return slot;
    }
    for (guint slot = 1;; slot++) {
        g_autoptr(Json) kept = item->kind == ITEM_VIEW ? kept_read(slot) : NULL;
        gboolean taken = slot_open(slot) || kept;
        for (guint i = 0; i < unsaved->len; i++) taken = taken || g_array_index(unsaved, guint, i) == slot;
        if (!taken) return slot;
    }
}

static char *address_of(const Item *item) {
    return item->kind == ITEM_VIEW ? g_strconcat(WINDOW_PAGE, "#", item->path, NULL) : g_strdup(WINDOW_PAGE);
}

static void window_create(Item *item) {
    g_queue_push_tail(&coming, item);
    g_autofree char *address = address_of(item);
    if (started) browser_open(address);
}

static Item *coming_take(const char *address) {
    for (GList *l = coming.head; l; l = l->next) {
        g_autofree char *wanted = address_of(l->data);
        if (strcmp(wanted, address)) continue;
        Item *item = l->data;
        g_queue_delete_link(&coming, l);
        return item;
    }
    return NULL;
}

static gboolean window_free_to_use(const Window *w) {
    return !w->bound && !w->beside && !w->dirty && !w->has_text && !w->in_view && !w->offered && !w->opening && !w->closing && !w->leaving && !open_waits(w);
}

static void window_activate(const Window *w) {
    g_autofree char *params = json_make("{'targetId':%s}", w->target);
    browser_call(NULL, "Target.activateTarget", params);
}

void windows_front(void) {
    if (windows->len) window_activate(windows->pdata[windows->len - 1]);
}

static void on_still_here(const Json *result, const char *error, gpointer slot) {
    (void)result;
    for (guint i = 0; !error && i < windows->len; i++) {
        Window *w = windows->pdata[i];
        if (w->slot == GPOINTER_TO_UINT(slot)) g_clear_pointer(&w->wanted, g_free);
    }
}

static void hand_over(Window *w, const char *path) {
    w->closing = 0;
    g_free(w->wanted);
    w->wanted = g_strdup(path);
    browser_ask(w->session, "Runtime.evaluate", "{\"expression\":\"0\"}", on_still_here, GUINT_TO_POINTER(w->slot));
}

void windows_open(Item *item) {
    if (ending) {
        item_free(item);
        return;
    }
    windows_quit_cancel();
    if (item->kind == ITEM_FILE) {
        for (GList *l = coming.head; l; l = l->next) {
            const Item *other = l->data;
            if (other->kind == ITEM_FILE && files_same(other->path, item->path)) {
                item_free(item);
                return;
            }
        }
        for (guint i = 0; i < windows->len; i++)
            if (!((Window *)windows->pdata[i])->leaving && open_holds(windows->pdata[i], item->path)) {
                hand_over(windows->pdata[i], item->path);
                window_activate(windows->pdata[i]);
                window_tell(windows->pdata[i], "document.show", "{}");
                item_free(item);
                return;
            }
    }
    for (guint i = windows->len; i-- && item->kind != ITEM_VIEW && item->kind != ITEM_WINDOW;) {
        Window *w = windows->pdata[i];
        if (!window_free_to_use(w)) continue;
        if (item->kind == ITEM_FILE) hand_over(w, item->path);
        g_queue_push_tail(&w->items, item);
        open_next(w);
        return;
    }
    window_create(item);
}

static void window_dress(Window *w) {
    browser_call(w->session, "Emulation.setEmulatedMedia", theme_media);
    if (theme_dark) browser_call(w->session, "Emulation.setDefaultBackgroundColorOverride", "{\"color\":{\"r\":0,\"g\":0,\"b\":0,\"a\":1}}");
    else browser_call(w->session, "Emulation.setDefaultBackgroundColorOverride", NULL);
    g_autofree char *script = g_strdup_printf("__rapierLinuxHost.theme(%s)", theme_colors);
    window_run(w, script);
}

static void on_theme(void) {
    g_ptr_array_foreach(windows, (GFunc)(void (*)(void))window_dress, NULL);
}

static void set_bounds(gint64 window, const char *bounds) {
    g_autofree char *params = json_make("{'windowId':%i,'bounds':%j}", window, bounds);
    browser_call(NULL, "Browser.setWindowBounds", params);
}

static void on_screens(const Json *result, const char *error, gpointer window) {
    (void)error;
    const Json *last = browser_last_place(), *screens = json_get(result, "screenInfos");
    gint64 left = json_int(last, "left", 0), top = json_int(last, "top", 0), middle = (left + json_int(last, "right", 0)) / 2;
    for (guint i = 0; screens && screens->items && i < screens->items->len; i++) {
        const Json *screen = screens->items->pdata[i];
        gint64 x = middle - json_int(screen, "left", 0), y = top - json_int(screen, "top", 0);
        if (x < 0 || y < 0 || x >= json_int(screen, "width", 0) || y >= json_int(screen, "height", 0)) continue;
        g_autofree char *bounds = json_make("{'left':%i,'top':%i}", left, top);
        set_bounds(GPOINTER_TO_INT(window), bounds);
        return;
    }
}

static void on_first_bounds(const Json *result, const char *error, gpointer data) {
    (void)error, (void)data;
    const Json *last = browser_last_place();
    gint64 height = json_int(result, "bounds.height", 0), window = json_int(result, "windowId", 0);
    if (json_true(last, "maximized")) set_bounds(window, "{\"windowState\":\"maximized\"}");
    else if (last && windows->len && !strcmp(desktop_platform(NULL), "x11"))
        browser_ask(((Window *)windows->pdata[0])->session, "Emulation.getScreenInfos", NULL, on_screens, GINT_TO_POINTER(window));
    else if (!last && height && !g_strcmp0(json_string(result, "bounds.windowState"), "normal")) {
        g_autofree char *bounds = json_make("{'height':%i}", height * 85 / 100);
        set_bounds(window, bounds);
    }
}

static char *carried_parts(void) {
    g_auto(GStrv) names = g_resources_enumerate_children("/app/parts", G_RESOURCE_LOOKUP_FLAGS_NONE, NULL);
    GString *list = g_string_new("[");
    for (guint i = 0; names[i]; i++)
        g_string_append_printf(list, "%s\"%.*s\"", i ? "," : "", (int)(strlen(names[i]) - strlen("rapier--0123456789abcdef.txt")), names[i] + strlen("rapier-"));
    return g_string_free(g_string_append_c(list, ']'), FALSE);
}

static void on_attached(const Json *params) {
    const char *session = json_text(params, "sessionId"), *target = json_text(params, "targetInfo.targetId");
    Item *item = coming_take(json_text(params, "targetInfo.url"));
    if (!item) {
        g_hash_table_add(popups, g_strdup(target));
        browser_call(session, "Runtime.runIfWaitingForDebugger", NULL);
        return;
    }
    Window *w = g_new0(Window, 1);
    w->session = g_strdup(session);
    w->target = g_strdup(target);
    w->receipts = g_ptr_array_new_with_free_func(g_free);
    w->slot = slot_for(item);
    window_restore(w);
    if (item->kind == ITEM_NEW || item->kind == ITEM_TEXT || item->kind == ITEM_FILE) g_queue_push_tail(&w->items, item);
    else item_free(item);
    g_ptr_array_add(windows, w);
    if (++attached == 1) {
        g_autofree char *which = json_make("{'targetId':%s}", target);
        browser_ask(NULL, "Browser.getWindowForTarget", which, on_first_bounds, NULL);
    }
    g_autoptr(GBytes) source = g_resources_lookup_data("/host/page.js", G_RESOURCE_LOOKUP_FLAGS_NONE, NULL);
    g_autofree char *parts = carried_parts(), *script = g_strdup_printf("%.*s(%u,%s,%s)", (int)g_bytes_get_size(source),
        (const char *)g_bytes_get_data(source, NULL), w->slot, theme_colors, parts);
    g_autofree char *script_params = json_make("{'source':%s}", script);
    browser_call(session, "Page.enable", NULL);
    browser_call(session, "Runtime.enable", NULL);
    browser_call(session, "Inspector.enable", NULL);
    browser_call(session, "Runtime.addBinding", "{\"name\":\"__rapierLinux\"}");
    browser_call(session, "Page.addScriptToEvaluateOnNewDocument", script_params);
    window_dress(w);
    browser_call(session, "Runtime.runIfWaitingForDebugger", NULL);
}

static const char *type_of(const char *name) {
    static const char *const types[][2] = {
        {".html", "text/html; charset=utf-8"}, {".txt", "text/plain; charset=utf-8"}, {".js", "text/javascript"}, {".mjs", "text/javascript"},
        {".json", "application/json"}, {".wasm", "application/wasm"}, {".png", "image/png"}, {".woff2", "font/woff2"},
    };
    for (guint i = 0; i < G_N_ELEMENTS(types); i++)
        if (g_str_has_suffix(name, types[i][0])) return types[i][1];
    return "application/octet-stream";
}

static void on_request_paused(const Json *params) {
    const char *address = json_text(params, "request.url"), *id = json_text(params, "requestId"), *frame = json_text(params, "frameId");
    g_autofree char *answer = NULL;
    if (!g_str_has_prefix(address, WINDOW_ORIGIN "/")) {
        gboolean popup = g_hash_table_remove(popups, frame);
        if (!popup && !window_online && g_str_has_prefix(address, SITE) && !g_str_has_prefix(address, SITE "plugins/") &&
            !g_str_has_prefix(address, SITE "fonts/") && !g_str_has_prefix(address, SITE "shell/fonts/")) {
            answer = json_make("{'requestId':%s,'errorReason':'InternetDisconnected'}", id);
            browser_call(NULL, "Fetch.failRequest", answer);
            return;
        }
        answer = popup ? json_make("{'targetId':%s}", frame) : json_make("{'requestId':%s}", id);
        browser_call(NULL, popup ? "Target.closeTarget" : "Fetch.continueRequest", answer);
        if (popup) outside_open(address);
        return;
    }
    const char *name = address + strlen(WINDOW_ORIGIN "/");
    g_autofree char *path = g_strdup_printf("/app/%.*s", (int)strcspn(name, "?#"), name);
    if (g_str_has_prefix(path, "/app/icon-")) {
        g_free(path);
        path = g_strdup("/app/rapier.png");
    }
    g_autoptr(GBytes) body = g_resources_lookup_data(path, G_RESOURCE_LOOKUP_FLAGS_NONE, NULL);
    g_autofree char *encoded = body ? g_base64_encode(g_bytes_get_data(body, NULL), g_bytes_get_size(body)) : g_strdup("");
    answer = json_make("{'requestId':%s,'responseCode':%i,'responseHeaders':[{'name':'Content-Type','value':%s},{'name':'Cache-Control','value':'no-store'}],"
                       "'body':'%j'}", id, (gint64)(body ? 200 : 404), type_of(path), encoded);
    browser_call(NULL, "Fetch.fulfillRequest", answer);
}

void windows_quit_cancel(void) {
    if (!ending) quitting = FALSE;
}

gboolean windows_leaving(void) {
    return ending || browser_leaving();
}

static void close_all(void) {
    for (guint i = 0; i < windows->len; i++) window_run(windows->pdata[i], "__rapierLinuxHost.allowClose()");
    browser_stop();
}

static void quit_when_kept(void) {
    if (!quitting) return;
    for (guint i = 0; i < windows->len; i++)
        if (((Window *)windows->pdata[i])->asked) return;
    close_all();
}

static gboolean on_no_time(gpointer data) {
    (void)data;
    close_all();
    return G_SOURCE_REMOVE;
}

static void ask_to_keep(Window *w, gint64 checkpoint) {
    w->unheard = TRUE;
    g_autofree char *detail = json_make("{'checkpoint':%i}", checkpoint);
    window_tell(w, "window.checkpointRequested", detail);
}

void windows_quit(gboolean now) {
    if (now && !ending) {
        ending = TRUE;
        g_timeout_add_seconds(3, on_no_time, NULL);
    } else if (quitting) return;
    for (guint i = 0; !now && i < windows->len; i++)
        if (!((Window *)windows->pdata[i])->ready) return;
    quitting = TRUE;
    quit_by = g_get_monotonic_time() + PATIENCE;
    quit_number++;
    for (guint i = 0; i < windows->len; i++) {
        Window *w = windows->pdata[i];
        if ((w->asked = w->ready)) ask_to_keep(w, quit_number);
    }
    quit_when_kept();
}

static gboolean ask_again(gpointer slot) {
    for (guint i = 0; i < windows->len; i++) {
        Window *w = windows->pdata[i];
        if (w->slot != GPOINTER_TO_UINT(slot)) continue;
        w->again = FALSE;
        if (w->closing) ask_to_keep(w, CLOSING + w->slot);
        else if (quitting && w->asked) ask_to_keep(w, quit_number);
    }
    return G_SOURCE_REMOVE;
}

static void ask_soon(Window *w) {
    if (w->again) return;
    w->again = TRUE;
    g_timeout_add(200, ask_again, GUINT_TO_POINTER(w->slot));
}

static gboolean ask_until_answered(gpointer slot) {
    for (guint i = 0; i < windows->len; i++) {
        Window *w = windows->pdata[i];
        if (w->slot != GPOINTER_TO_UINT(slot) || !w->closing) continue;
        if (w->unheard) ask_to_keep(w, CLOSING + w->slot);
        return G_SOURCE_CONTINUE;
    }
    return G_SOURCE_REMOVE;
}

void window_close_checked(Window *w) {
    if (w->wanted) return;
    if (w->closing) return;
    w->closing = g_get_monotonic_time() + PATIENCE;
    ask_to_keep(w, CLOSING + w->slot);
    g_timeout_add_seconds(1, ask_until_answered, GUINT_TO_POINTER(w->slot));
}

void window_kept(Window *w, gint64 checkpoint, gboolean kept) {
    w->unheard = FALSE;
    if (w->closing && checkpoint == CLOSING + w->slot) {
        if (!kept && g_get_monotonic_time() < w->closing) return ask_soon(w);
        w->closing = 0;
        if (!kept && w->ready && w->dirty) return;
        w->leaving = TRUE;
        window_run(w, "__rapierLinuxHost.allowClose()");
        browser_call(w->session, "Page.close", NULL);
    } else if (quitting && w->asked && checkpoint == quit_number) {
        if (!kept && g_get_monotonic_time() < quit_by) return ask_soon(w);
        w->asked = FALSE;
        if (!kept) windows_quit_cancel();
        quit_when_kept();
    }
}

static void on_detached(const char *session) {
    Window *w = window_find(session, NULL);
    if (!w) return;
    windows_quit_cancel();
    g_autofree char *wanted = g_steal_pointer(&w->wanted);
    g_ptr_array_remove(windows, w);
    if (wanted && !ending) window_create(item_new(ITEM_FILE, wanted));
    else if (!windows->len && g_queue_is_empty(&coming)) browser_stop();
    else quit_when_kept();
}

static void on_crashed(Window *w) {
    if (w->recovering) return;
    windows_quit_cancel();
    window_reset(w);
    w->recovering = TRUE;
    save_drop(w);
    open_again(w);
    browser_call(w->session, "Page.reload", NULL);
}

static void on_binding(Window *w, const Json *params) {
    const Json *payload = json_get(params, "payload");
    if (!payload || !payload->string || json_int(params, "executionContextId", 0) != w->context || payload->raw_length > MESSAGE_LIMIT * 2) return;
    g_autoptr(Json) outer = json_parse(payload->string, strlen(payload->string));
    const char *text = json_text(outer, "payload");
    g_autoptr(Json) message = json_parse(text, strlen(text));
    if (!message) return;
    if (!strcmp(json_text(outer, "channel"), "intake")) open_message(w, message);
    else request_handle(w, message);
}

void window_event(const char *session, const char *method, const Json *params) {
    if (!strcmp(method, "Fetch.requestPaused")) on_request_paused(params);
    else if (!strcmp(method, "Target.attachedToTarget")) on_attached(params);
    else if (!strcmp(method, "Target.detachedFromTarget")) on_detached(json_text(params, "sessionId"));
    Window *w = session ? window_find(session, NULL) : NULL;
    if (!w) return;
    if (!strcmp(method, "Runtime.bindingCalled")) on_binding(w, params);
    else if (!strcmp(method, "Inspector.targetCrashed")) on_crashed(w);
    else if (!strcmp(method, "Runtime.executionContextsCleared")) {
        windows_quit_cancel();
        window_reset(w);
        open_again(w);
    } else if (!strcmp(method, "Runtime.executionContextCreated")) {
        if (!json_true(params, "context.auxData.isDefault") || strcmp(json_text(params, "context.auxData.frameId"), w->target) ||
            strcmp(json_text(params, "context.origin"), WINDOW_ORIGIN)) return;
        windows_quit_cancel();
        window_reset(w);
        w->context = json_int(params, "context.id", 0);
        window_dress(w);
    } else if (!strcmp(method, "Page.javascriptDialogOpening")) {
        gboolean leaving = !strcmp(json_text(params, "type"), "beforeunload");
        browser_call(w->session, "Page.handleJavaScriptDialog", leaving ? "{\"accept\":false}" : "{\"accept\":true}");
        if (leaving) window_close_checked(w);
    }
}

static void on_attaching(const Json *result, const char *error, gpointer data) {
    (void)result, (void)data;
    if (error) g_printerr("Rapier: %s\n", error);
    started = TRUE;
    for (GList *l = coming.head; l; l = l->next) {
        g_autofree char *address = address_of(l->data);
        browser_open(address);
    }
}

void windows_start(GQueue *items) {
    windows = g_ptr_array_new_with_free_func((GDestroyNotify)window_free);
    popups = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
    theme_start(on_theme);
    g_autoptr(GArray) unsaved = unsaved_slots();
    for (guint i = 0; i < unsaved->len; i++) {
        guint slot = g_array_index(unsaved, guint, i);
        g_autoptr(Json) kept = kept_read(slot);
        Item *asked = NULL;
        for (GList *l = items->head; l && !asked; l = l->next) {
            Item *item = l->data;
            if (!item->slot && (item->kind == ITEM_WINDOW || (item->kind == ITEM_FILE && files_same(json_text(kept, "path"), item->path)))) asked = item;
        }
        if (!asked) g_queue_push_tail(&coming, asked = item_new(ITEM_WINDOW, NULL));
        asked->slot = slot;
    }
    for (Item *item; (item = g_queue_pop_head(items));) g_queue_push_tail(&coming, item);
    browser_call(NULL, "Browser.setDownloadBehavior", "{\"behavior\":\"deny\"}");
    browser_call(NULL, "Fetch.enable", "{\"patterns\":[{\"urlPattern\":\"*\"}]}");
    browser_ask(NULL, "Target.setAutoAttach", "{\"autoAttach\":true,\"waitForDebuggerOnStart\":true,\"flatten\":true,\"filter\":[{\"type\":\"page\"}]}",
                on_attaching, NULL);
}
