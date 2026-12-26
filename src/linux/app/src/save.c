#include "save.h"
#include "desktop.h"
#include "files.h"
#include "folder.h"
#include "open.h"
#include <errno.h>
#include <glib/gstdio.h>
#include <string.h>

#define CHUNK (128 << 10)

struct Saving {
    char *request, *purpose, *name, *authority, *digest, *frame, *token, *version, *document_generation, *document_revision;
    gboolean exclusive, original;
    gsize length;
    gint64 sequence;
    GByteArray *bytes;
};

typedef struct {
    char *path;
    gboolean unasked;
} Place;

typedef struct {
    Window *w;
    char *id, *name;
    gboolean original;
    Saving *saving;
} Asking;

static GHashTable *places;

static void saving_free(Saving *s) {
    char *texts[] = {s->request, s->purpose, s->name, s->authority, s->digest, s->frame, s->token, s->version, s->document_generation, s->document_revision};
    for (guint i = 0; i < G_N_ELEMENTS(texts); i++) g_free(texts[i]);
    g_byte_array_unref(s->bytes);
    g_free(s);
}
G_DEFINE_AUTOPTR_CLEANUP_FUNC(Saving, saving_free)

void save_drop(Window *w) {
    g_clear_pointer(&w->saving, saving_free);
}

static char *beside(const Window *w) {
    return w->beside && g_file_test(w->beside, G_FILE_TEST_IS_DIR) ? g_strdup(w->beside) : NULL;
}

char *save_start_folder(const Window *w, gboolean original) {
    const char *root = original && w->folder ? folder_root(w->folder) : NULL;
    if (root) return g_strdup(root);
    char *near = beside(w);
    if (near) return near;
    g_autofree char *file = files_place("last-folder"), *last = NULL, *documents = files_documents();
    if (g_file_get_contents(file, &last, NULL, NULL) && g_file_test(g_strchomp(last), G_FILE_TEST_IS_DIR)) return g_steal_pointer(&last);
    return g_strdup(g_file_test(documents, G_FILE_TEST_IS_DIR) ? documents : g_get_home_dir());
}

void save_remember_folder(const char *path, gboolean is_folder) {
    g_autofree char *file = files_place("last-folder"), *folder = is_folder ? g_strdup(path) : g_path_get_dirname(path);
    g_file_set_contents(file, folder, -1, NULL);
}

static char *place_without_chooser(Window *w, gboolean original, const char *name) {
    const char *root = original && w->folder ? folder_root(w->folder) : NULL;
    g_autofree char *folder = root ? g_strdup(root) : beside(w);
    if (!folder) folder = files_documents();
    if (g_mkdir_with_parents(folder, 0777)) return NULL;
    g_free(w->put_in);
    w->put_in = files_shown_folder(folder);
    g_autofree char *free_name = files_free_name(folder, name);
    return g_build_filename(folder, free_name, NULL);
}

static void report(Window *w, const Saving *s, const char *status, const char *path, const char *version, gboolean published, gboolean chosen,
                   const char *error, const char *code) {
    gboolean saved = !strcmp(status, "confirmed");
    GString *more = g_string_new(NULL);
    g_autofree char *put_in = g_steal_pointer(&w->put_in);
    if (saved) {
        g_autofree char *folder = g_path_get_dirname(path), *where = files_shown_folder(folder), *text = json_make(",'savedWhere':%s", where);
        g_string_append(more, text);
        if (put_in) g_string_append(more, ",\"noChooser\":true");
    }
    const char *const optional[][2] = {{"errorCode", code}, {"error", error}, {"path", path}, {"fileGeneration", version}};
    for (guint i = 0; i < G_N_ELEMENTS(optional); i++) {
        g_autofree char *text = optional[i][1] ? json_make(",%s:%s", optional[i][0], optional[i][1]) : NULL;
        if (text) g_string_append(more, text);
    }
    g_autofree char *name = path ? files_shown_name(path) : g_strdup(""), *text = json_make(
        "{'type':'event','event':'document.saveResult','detail':{'requestId':%s,'purpose':%s,'documentAuthority':%s,'documentGeneration':%j,"
        "'documentRevision':%j,'payloadLength':%i,'payloadDigest':%s,'status':%s,'ok':%b,'verified':%b,'bindingPublished':%b,"
        "'destinationName':%s,'destinationSelected':%b%j}}",
        s->request, s->purpose, s->authority, s->document_generation, s->document_revision, (gint64)s->length, s->digest, status, saved, saved,
        published, name, chosen, more->str);
    g_string_free(more, TRUE);
    g_ptr_array_add(w->receipts, g_strdup(text));
    window_send(w, "host", text);
}

static void tell_linked(const Window *from, const char *path, const char *version) {
    for (guint i = 0; i < windows->len; i++) {
        Window *w = windows->pdata[i];
        if (w == from || !w->bound || files_same_words(w->bound->version, version) || !files_same(w->bound->path, path)) continue;
        g_autofree char *detail = json_make("{'path':%s,'documentAuthority':%s,'fileGeneration':%s}", w->bound->path, w->bound->authority, version);
        window_tell(w, "file.changed", detail);
    }
}

static gboolean read_only(const char *path) {
    struct stat st;
    return !g_stat(path, &st) && !(st.st_mode & 0222);
}

static void finish(Window *w, Saving *saving, const char *path, gboolean unasked) {
    g_autoptr(Saving) s = saving;
    gboolean chosen = path != NULL;
    if (!chosen && (!w->bound || strcmp(w->bound->authority, s->authority))) {
        report(w, s, "failed", NULL, NULL, FALSE, FALSE, "no verified overwrite authority exists", NULL);
        return;
    }
    g_autofree char *to = g_canonicalize_filename(chosen ? path : w->bound->path, "/"), *folder = g_path_get_dirname(to);
    g_autoptr(GBytes) bytes = g_byte_array_free_to_bytes(g_steal_pointer(&s->bytes));
    s->bytes = g_byte_array_new();
    g_autofree char *digest = g_compute_checksum_for_bytes(G_CHECKSUM_SHA256, bytes), *version = NULL;
    gboolean fresh = unasked || s->exclusive;
    const char *why = NULL, *code = NULL;
    if (g_bytes_get_size(bytes) != s->length || strcmp(digest, s->digest)) why = "transferred bytes do not match the intended document";
    else if (!fresh && read_only(to)) why = "the file is read-only", code = "read_only";
    else if (!g_file_test(to, G_FILE_TEST_EXISTS) && read_only(folder)) why = "the folder is read-only", code = s->exclusive ? "copy_not_created" : "read_only_folder";
    else if (s->exclusive && !strcmp(s->purpose, "saveInPlace")) why = "exclusive copy cannot replace an in-place save", code = "copy_not_created";
    if (!why && !chosen) {
        g_autofree char *now = files_version(to);
        if (!files_same_words(now, w->bound->version) || (s->version && *s->version && !files_same_words(s->version, now))) {
            g_autofree char *state = *now ? json_make("'fileGeneration':%s", now) : json_make("'missing':true");
            g_autofree char *detail = json_make("{'path':%s,'documentAuthority':%s,%j}", to, s->authority, state);
            window_tell(w, "file.changed", detail);
            why = *now ? "the file changed outside Rapier" : "could not verify the source; retry when it is available";
            code = "external_file_changed";
        }
    }
    if (why) {
        report(w, s, "failed", to, NULL, FALSE, chosen, why, code);
        return;
    }
    g_autoptr(GError) error = NULL;
    if (g_mkdir_with_parents(folder, 0777)) files_error(&error, "");
    if (error || !files_write(to, bytes, s->digest, fresh, &version, &error)) {
        gboolean exists = g_error_matches(error, G_FILE_ERROR, G_FILE_ERROR_EXIST);
        if (s->exclusive) code = !exists ? "copy_not_created" : !strcmp(s->purpose, "saveAs") ? "external_file_changed" : "destination_exists";
        else if (g_error_matches(error, G_FILE_ERROR, G_FILE_ERROR_ACCES) || g_error_matches(error, G_FILE_ERROR, G_FILE_ERROR_PERM) ||
                 g_error_matches(error, G_FILE_ERROR, G_FILE_ERROR_ROFS)) code = "read_only";
        else if (g_error_matches(error, G_FILE_ERROR, G_FILE_ERROR_NOSPC)) code = "disk_full";
        report(w, s, "failed", to, NULL, FALSE, chosen, error->message, code);
        return;
    }
    gboolean published = FALSE;
    if (strcmp(s->purpose, "export")) {
        g_autofree char *own = files_authority(to);
        published = *s->authority != 0;
        window_bind(w, bound_new(to, *s->authority ? s->authority : own, version));
    } else if (w->bound && !strcmp(w->bound->path, to)) window_bind(w, bound_new(to, w->bound->authority, version));
    report(w, s, "confirmed", to, version, published, chosen, NULL, NULL);
    tell_linked(w, to, version);
}

static Asking *asking_new(Window *w, const char *id, const char *name, gboolean original, Saving *saving) {
    Asking *a = g_new(Asking, 1);
    *a = (Asking){w, g_strdup(id), g_strdup(name), original, saving};
    return a;
}

static void asking_free(Asking *a) {
    if (a->saving) saving_free(a->saving);
    g_free(a->id);
    g_free(a->name);
    g_free(a);
}
G_DEFINE_AUTOPTR_CLEANUP_FUNC(Asking, asking_free)

static gboolean no_chooser(const GError *error) {
    return g_error_matches(error, G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED);
}

static void on_saved_where(const char *path, const GError *error, gpointer data) {
    g_autoptr(Asking) a = data;
    if (!window_alive(a->w)) return;
    g_autofree char *put = no_chooser(error) ? place_without_chooser(a->w, a->original, a->name) : NULL;
    if (path || put) {
        if (path) save_remember_folder(path, FALSE);
        finish(a->w, g_steal_pointer(&a->saving), path ? path : put, put != NULL);
    } else report(a->w, a->saving, error ? "failed" : "cancelled", NULL, NULL, FALSE, FALSE, error ? error->message : NULL, no_chooser(error) ? "no_file_chooser" : NULL);
}

static void ask_where(Window *w, const char *name, gboolean original, Chosen chosen, Asking *asking) {
    g_autofree char *folder = save_start_folder(w, original), *suggested = files_copy_name(folder, name);
    desktop_choose(CHOOSE_SAVE, "Save as", suggested, folder, chosen, asking);
}

static void place_free(Place *place) {
    g_free(place->path);
    g_free(place);
}

static void on_place_chosen(const char *path, const GError *error, gpointer data) {
    g_autoptr(Asking) a = data;
    if (!window_alive(a->w)) return;
    g_autofree char *put = no_chooser(error) ? place_without_chooser(a->w, a->original, a->name) : NULL;
    if (!path && !put) {
        if (error) window_refuse(a->w, a->id, error->message, no_chooser(error) ? "no_file_chooser" : NULL);
        else window_answer(a->w, a->id, "{\"cancelled\":true}");
        return;
    }
    if (path) save_remember_folder(path, FALSE);
    Place *place = g_new(Place, 1);
    *place = (Place){g_strdup(path ? path : put), put != NULL};
    char *token = files_random();
    if (!places) places = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, (GDestroyNotify)place_free);
    g_hash_table_insert(places, token, place);
    g_autofree char *name = files_shown_name(place->path), *result = json_make("{'token':%s,'name':%s}", token, name);
    window_answer(a->w, a->id, result);
}

void save_choose(Window *w, const char *id, const Json *args) {
    if (open_waits(w)) return window_refuse(w, id, "a document is still opening", NULL);
    gboolean original = json_true(args, "originalFolder");
    const char *name = json_text(args, "name");
    ask_where(w, name, original, on_place_chosen, asking_new(w, id, name, original, NULL));
}

void save_begin(Window *w, const char *id, const Json *args) {
    const char *purpose = json_text(args, "purpose"), *digest = json_text(args, "payloadDigest"), *request = json_text(args, "requestId");
    const char *const purposes[] = {"saveAs", "saveInPlace", "export", NULL};
    gint64 length = json_int(args, "payloadLength", -1);
    if (open_waits(w)) return window_refuse(w, id, "a document is still opening", NULL);
    if (w->saving) return window_refuse(w, id, "another transfer is active", NULL);
    if (length < 0 || length > FILES_LIMIT || !g_strv_contains(purposes, purpose) || strlen(digest) != 64 || !*request)
        return window_refuse(w, id, "unsupported transfer", NULL);
    Saving *s = w->saving = g_new0(Saving, 1);
    const char *name = json_text(args, "name");
    s->request = g_strdup(request);
    s->purpose = g_strdup(purpose);
    s->name = *name ? g_path_get_basename(name) : g_strdup("document.md");
    s->authority = g_strdup(json_text(args, "documentAuthority"));
    s->digest = g_ascii_strdown(digest, -1);
    s->token = g_strdup(json_string(args, "chosenDestination"));
    s->version = g_strdup(json_string(args, "fileGeneration"));
    s->document_generation = json_raw(args, "documentGeneration", "0");
    s->document_revision = json_raw(args, "documentRevision", "0");
    s->exclusive = json_true(args, "exclusiveNewDestination");
    s->original = json_true(args, "originalFolder");
    s->length = (gsize)length;
    s->bytes = g_byte_array_sized_new((guint)length);
    s->frame = files_random();
    g_autofree char *result = json_make("{'chunkBytes':%i,'generation':%s}", (gint64)CHUNK, s->frame);
    window_answer(w, id, result);
}

void window_frame_answer(Window *w, const Json *frame, const char *result, const char *error, const char *refused) {
    g_autofree char *op = json_raw(frame, "op", "null"), *request = json_raw(frame, "requestId", "null"), *generation = json_raw(frame, "generation", "null");
    g_autofree char *why = refused ? json_make(",'refused':%s", refused) : g_strdup("");
    g_autofree char *meta = error ? json_make("{'ok':false,'error':%s%j}", error, why) : json_make("{'ok':true,'result':%j}", result);
    g_autofree char *text = json_make("{'v':1,'op':%j,'requestId':%j,'generation':%j,'meta':%j}", op, request, generation, meta);
    window_send(w, "host", text);
}

void save_chunk(Window *w, const Json *frame) {
    Saving *s = w->saving;
    if (!s || strcmp(s->frame, json_text(frame, "generation")))
        return window_frame_answer(w, frame, NULL, "The native frame was refused: generation", "generation");
    gsize length;
    g_autofree guchar *data = g_base64_decode(json_text(frame, "bytes"), &length);
    if (strcmp(json_text(frame, "meta.requestId"), s->request) || json_int(frame, "meta.sequence", -1) != s->sequence || !length || length > CHUNK ||
        s->bytes->len + length > s->length)
        return window_frame_answer(w, frame, NULL, "invalid transfer chunk", "malformed");
    g_byte_array_append(s->bytes, data, (guint)length);
    g_autofree char *result = json_make("{'sequence':%i,'received':%i}", s->sequence++, (gint64)s->bytes->len);
    window_frame_answer(w, frame, result, NULL, NULL);
}

void save_end(Window *w, const char *id, const Json *args) {
    if (!w->saving || strcmp(w->saving->request, json_text(args, "requestId")))
        return window_refuse(w, id, "transfer request does not match", NULL);
    Saving *s = g_steal_pointer(&w->saving);
    gboolean over = !strcmp(s->purpose, "saveInPlace");
    window_answer(w, id, over ? "{\"accepted\":true,\"picker\":false}" : "{\"accepted\":true,\"picker\":true}");
    if (over) finish(w, s, NULL, FALSE);
    else if (s->token && *s->token) {
        const Place *place = places ? g_hash_table_lookup(places, s->token) : NULL;
        g_autofree char *token = g_strdup(s->token);
        if (place) finish(w, s, place->path, place->unasked);
        else {
            report(w, s, "failed", NULL, NULL, FALSE, FALSE, "the chosen destination is no longer known", NULL);
            saving_free(s);
        }
        if (place) g_hash_table_remove(places, token);
    } else ask_where(w, s->name, s->original, on_saved_where, asking_new(w, id, s->name, s->original, s));
}

void save_cancel(Window *w, const char *id, const Json *args) {
    gboolean ours = w->saving && !strcmp(w->saving->request, json_text(args, "requestId"));
    if (ours) {
        g_autoptr(Saving) s = g_steal_pointer(&w->saving);
        report(w, s, "failed", NULL, NULL, FALSE, FALSE, "the page canceled the unfinished transfer", NULL);
    }
    g_autofree char *result = json_make("{'cancelled':%b,'inFlight':false}", ours);
    window_answer(w, id, result);
}

void save_acknowledged(Window *w, const char *id, const Json *args) {
    g_autofree char *digest = g_ascii_strdown(json_text(args, "payloadDigest"), -1);
    for (guint i = w->receipts->len; i--;) {
        const char *text = w->receipts->pdata[i];
        g_autoptr(Json) receipt = json_parse(text, strlen(text));
        if (!strcmp(json_text(receipt, "detail.requestId"), json_text(args, "requestId")) && !strcmp(json_text(receipt, "detail.payloadDigest"), digest))
            g_ptr_array_remove_index(w->receipts, i);
    }
    window_answer(w, id, "{\"acknowledged\":true}");
}
