#include "desktop.h"
#include "files.h"
#include "open.h"
#include "outside.h"
#include "recents.h"
#include "save.h"
#include "secret.h"
#include "shortcut.h"
#include "sync.h"
#include "window.h"
#include <string.h>

typedef void (*Request)(Window *w, const char *id, const Json *args);

typedef struct {
    Window *w;
    char *id;
    gboolean compare;
} Asking;

static gboolean owns(const Window *w, const Json *args) {
    return w->bound && !strcmp(w->bound->authority, json_text(args, "documentAuthority"));
}

static void done(Window *w, const char *id, const Json *args) {
    (void)args;
    window_answer(w, id, "{}");
}

static void state(Window *w, const char *id, const Json *args) {
    (void)args;
    g_autofree char *recents = recents_list();
    g_autofree char *answer = json_make(
        "{'platformId':'linux','capabilities':{'documentPicker':true,'saveAs':true,'saveInPlace':true,'artifactExport':true,'openedFileBinding':true,"
        "'currentDocumentRead':true,'fileDetach':true,'externalOpen':true,'windowDocumentState':true,'resources':true,'originalFolder':true,"
        "'exclusiveNewDestination':true,'newWindow':true,'chooseSave':true,'recents':true,'notesAttachmentOpen':true,'notesAttachmentBytes':true,'syncTransport':%b%j},"
        "'recents':%j,'pendingIntake':%b,'currentFileBound':%b,'installation':{'state':'standalone','installed':true},'recoveryAutoResume':true,"
        "'currentFileAuthority':%s,'currentFileGeneration':%s}",
        sync_can(), window_online ? ",\"network\":true" : "", recents, open_waits(w), w->bound != NULL, w->bound ? w->bound->authority : NULL,
        w->bound ? w->bound->version : NULL);
    window_answer(w, id, answer);
    open_next(w);
}

static void ready(Window *w, const char *id, const Json *args) {
    (void)args;
    w->ready = TRUE;
    w->recovering = FALSE;
    window_shown = TRUE;
    window_label(w);
    window_answer(w, id, "{}");
    for (guint i = 0; i < w->receipts->len; i++) window_send(w, "host", w->receipts->pdata[i]);
    open_next(w);
}

static Asking *asking_new(Window *w, const char *id, gboolean compare) {
    Asking *a = g_new(Asking, 1);
    *a = (Asking){w, g_strdup(id), compare};
    return a;
}

static void on_file(const char *path, const GError *error, gpointer data) {
    Asking *a = data;
    if (window_alive(a->w)) {
        g_autoptr(GError) failed = NULL;
        if (path) save_remember_folder(path, FALSE);
        if (error) window_refuse(a->w, a->id, error->message, "no_file_chooser");
        else if (!path || !a->compare) window_answer(a->w, a->id, "{\"cancelled\":true}");
        else if (open_file(a->w, path, "compare", &failed)) window_answer(a->w, a->id, "{\"started\":true}");
        else window_refuse(a->w, a->id, failed->message, NULL);
        if (path && !a->compare) windows_open(item_new(ITEM_FILE, path));
    }
    g_free(a->id);
    g_free(a);
}

static void on_folder(const char *path, const GError *error, gpointer data) {
    Asking *a = data;
    g_autoptr(GError) failed = NULL;
    Folder *folder = path ? folder_new(path, &failed) : NULL;
    if (!window_alive(a->w)) g_clear_pointer(&folder, folder_free);
    else if (folder) {
        save_remember_folder(path, TRUE);
        g_clear_pointer(&a->w->folder, folder_free);
        a->w->folder = folder;
        g_free(a->w->folder_token);
        a->w->folder_token = files_random();
        g_autofree char *hello = folder_hello(folder, a->w->folder_token);
        window_answer(a->w, a->id, hello);
    } else if (error || failed) {
        g_autofree char *answer = json_make("{'status':'unavailable','provider':'linux','reason':%s}", (error ? error : failed)->message);
        window_answer(a->w, a->id, answer);
    } else window_answer(a->w, a->id, "{\"cancelled\":true}");
    g_free(a->id);
    g_free(a);
}

static void file_open(Window *w, const char *id, const Json *args) {
    gboolean compare = !strcmp(json_text(args, "purpose"), "compare");
    g_autofree char *folder = save_start_folder(w, FALSE);
    desktop_choose(CHOOSE_FILE, compare ? "Compare with" : "Open", NULL, folder, on_file, asking_new(w, id, compare));
}

static void folder_choose(Window *w, const char *id, const Json *args) {
    (void)args;
    g_autofree char *folder = save_start_folder(w, FALSE);
    desktop_choose(CHOOSE_FOLDER, "Open", NULL, folder, on_folder, asking_new(w, id, FALSE));
}

static void folder_request(Window *w, const char *id, const Json *args) {
    if (!w->folder || strcmp(w->folder_token, json_text(args, "token"))) return window_answer(w, id, "{\"error\":\"revoked\"}");
    g_autoptr(GError) error = NULL;
    g_autofree char *value = folder_call(w->folder, json_text(args, "method"), json_get(args, "args"), &error);
    g_autofree char *answer = value ? json_make("{'value':%j}", value) : json_make("{'error':%s}", error->message);
    window_answer(w, id, answer);
}

static void folder_close(Window *w, const char *id, const Json *args) {
    if (w->folder && !strcmp(w->folder_token, json_text(args, "token"))) g_clear_pointer(&w->folder, folder_free);
    window_answer(w, id, "true");
}

static void read_current(Window *w, const char *id, const Json *args) {
    if (!owns(w, args)) return window_refuse(w, id, "the current document authority changed", NULL);
    g_autoptr(GError) error = NULL;
    if (open_file(w, w->bound->path, "read-current", &error)) window_answer(w, id, "{\"started\":true}");
    else window_refuse(w, id, error->message, NULL);
}

static void check_external(Window *w, const char *id, const Json *args) {
    if (!owns(w, args)) return window_refuse(w, id, "the document authority changed", NULL);
    g_autofree char *now = files_version(w->bound->path);
    if (*now && !files_same_words(now, w->bound->version)) {
        g_autofree char *detail = json_make("{'path':%s,'documentAuthority':%s,'fileGeneration':%s}", w->bound->path, w->bound->authority, now);
        window_tell(w, "file.changed", detail);
    }
    window_answer(w, id, "{\"checked\":true}");
}

static void accept_opened(Window *w, const char *id, const Json *args) {
    g_autoptr(Bound) offered = NULL;
    const char *authority = json_text(args, "documentAuthority");
    if (!w->offered || json_int(args, "intakeId", -1) != w->offered_id || strcmp(json_text(args, "path"), w->offered->path) || !*authority ||
        strcmp(json_text(args, "nativeDocumentAuthority"), w->offered->authority) || strcmp(json_text(args, "fileGeneration"), w->offered->version))
        return window_refuse(w, id, "opened document does not match native intake authority", NULL);
    offered = g_steal_pointer(&w->offered);
    g_autofree char *now = files_version(offered->path);
    if (!files_same_words(now, offered->version)) window_refuse(w, id, "opened file changed or became unavailable before acceptance", NULL);
    else {
        window_bind(w, bound_new(offered->path, authority, offered->version));
        window_answer(w, id, "{\"bound\":true}");
    }
    open_next(w);
}

static void detach(Window *w, const char *id, const Json *args) {
    if (!*json_text(args, "documentAuthority") || owns(w, args)) window_bind(w, NULL);
    window_answer(w, id, "{}");
}

static void clear(Window *w, const char *id, const Json *args) {
    open_clear(w, json_int(args, "intakeId", 0));
    window_answer(w, id, "{}");
    open_next(w);
}

static void resources(Window *w, const char *id, const Json *args) {
    const char *name = json_text(args, "id");
    g_autofree char *path = g_strconcat("/app/plugins/", name, NULL);
    gboolean held = !strcmp(name, "rapier-pdf") || g_resources_get_info(path, G_RESOURCE_LOOKUP_FLAGS_NONE, NULL, NULL, NULL);
    window_answer(w, id, held ? "{\"status\":\"ready\"}" : "{\"status\":\"error\"}");
}

static void resources_ensure(Window *w, const char *id, const Json *args) {
    g_autofree char *path = g_strconcat("/app/plugins/", json_text(args, "id"), NULL);
    if (!strcmp(json_text(args, "id"), "rapier-pdf") || g_resources_get_info(path, G_RESOURCE_LOOKUP_FLAGS_NONE, NULL, NULL, NULL))
        return window_answer(w, id, "{\"status\":\"ready\"}");
    g_autofree char *why = g_strconcat("this plug-in is not in the installed package: ", json_text(args, "id"), NULL);
    window_refuse(w, id, why, NULL);
}

static void external(Window *w, const char *id, const Json *args) {
    if (outside_open(json_text(args, "url"))) window_answer(w, id, "{}");
    else window_refuse(w, id, "external URL is not allowed", NULL);
}

static void dirty(Window *w, const char *id, const Json *args) {
    gboolean now = json_true(args, "dirty");
    if (!w->asked && now && (!w->dirty || json_true(args, "written"))) windows_quit_cancel();
    if (now != w->dirty) {
        w->dirty = now;
        window_keep(w);
    }
    window_answer(w, id, "{}");
}

static void quit(Window *w, const char *id, const Json *args) {
    (void)args;
    window_answer(w, id, "{}");
    windows_quit(FALSE);
}

static void view(Window *w, const char *id, const Json *args) {
    w->in_view = json_true(args, "open");
    window_answer(w, id, "{}");
}

static void closing(Window *w, const char *id, const Json *args) {
    (void)args;
    window_answer(w, id, "{}");
    window_close_checked(w);
}

static void checkpoint(Window *w, const char *id, const Json *args) {
    window_answer(w, id, "{}");
    window_kept(w, json_int(args, "checkpoint", 0), json_true(args, "kept"));
}

static void new_window(Window *w, const char *id, const Json *args) {
    (void)args;
    windows_open(item_new(ITEM_NEW, NULL));
    window_answer(w, id, "{\"opened\":true}");
}

static void recent_note(Window *w, const char *id, const Json *args) {
    const char *path = json_text(args, "path");
    if (!owns(w, args) || strcmp(w->bound->path, path)) return window_refuse(w, id, "only the bound document can enter the recent files list", NULL);
    recents_add(path);
    window_answer(w, id, "{}");
}

static void recent_open(Window *w, const char *id, const Json *args) {
    const char *path = json_text(args, "path");
    if (!recents_have(path)) return window_refuse(w, id, "the path is not a recorded recent file", NULL);
    windows_open(item_new(ITEM_FILE, path));
    window_answer(w, id, "{}");
}

static void pin(Window *w, const char *id, const Json *args) {
    shortcut_request(w, id, args, SHORTCUT_PIN);
}

static void opened(Window *w, const char *id, const Json *args) {
    shortcut_request(w, id, args, SHORTCUT_RENAME);
}

static void gone(Window *w, const char *id, const Json *args) {
    shortcut_request(w, id, args, SHORTCUT_REMOVE);
}

static const struct {
    const char *name;
    Request run;
} REQUESTS[] = {
    {"platform.state", state}, {"page.ready", ready}, {"file.open", file_open}, {"file.readCurrent", read_current},
    {"file.checkExternal", check_external}, {"document.acceptOpened", accept_opened}, {"document.detach", detach},
    {"document.ackSaveResult", save_acknowledged}, {"document.dirty", dirty}, {"document.title", done}, {"intake.clear", clear},
    {"save.choose", save_choose}, {"transfer.begin", save_begin}, {"transfer.end", save_end}, {"transfer.cancel", save_cancel},
    {"folder.choose", folder_choose}, {"folder.call", folder_request}, {"folder.close", folder_close},
    {"notes.attachment.begin", outside_begin}, {"notes.attachment.open", outside_end}, {"notes.attachment.cancel", outside_cancel},
    {"notes.pinShortcut", pin}, {"notes.opened", opened}, {"notes.gone", gone}, {"resources.status", resources},
    {"resources.ensure", resources_ensure}, {"external.open", external}, {"recent.note", recent_note}, {"recent.open", recent_open},
    {"sync.http.begin", sync_begin}, {"sync.http.write", sync_write}, {"sync.http.send", sync_send}, {"sync.http.read", sync_read},
    {"sync.http.cancel", sync_close}, {"sync.http.close", sync_close}, {"sync.authorize", sync_authorize}, {"sync.key", secret_key}, {"window.view", view}, {"window.closing", closing}, {"window.checkpointCompleted", checkpoint}, {"window.new", new_window},
    {"window.theme", done}, {"app.quit", quit},
};

void request_handle(Window *w, const Json *message) {
    const char *id = json_text(message, "id"), *name = json_text(message, "operation"), *op = json_text(message, "op");
    if (json_get(message, "v")) {
        if (!strcmp(op, "transfer.chunk")) save_chunk(w, message);
        else if (!strcmp(op, "notes.attachment.chunk")) outside_chunk(w, message);
        else window_frame_answer(w, message, NULL, "unsupported operation", NULL);
        return;
    }
    if (!*id || strlen(id) > 160) return;
    for (guint i = 0; i < G_N_ELEMENTS(REQUESTS); i++)
        if (!strcmp(REQUESTS[i].name, name)) return REQUESTS[i].run(w, id, json_get(message, "arguments"));
    window_refuse(w, id, "unsupported operation", NULL);
}
