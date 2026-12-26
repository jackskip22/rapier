#include "open.h"
#include "files.h"
#include <string.h>

#define CHUNK (128 << 10)

struct Opening {
    gint64 id, delivery, sequence;
    char *name, *path, *authority, *version, *purpose, *type, *frame;
    gboolean binary, transient, sent, again;
    GBytes *bytes;
    gsize offset;
};

static gint64 last_id, last_delivery;

static void opening_free(Opening *o) {
    char *texts[] = {o->name, o->path, o->authority, o->version, o->purpose, o->type, o->frame};
    for (guint i = 0; i < G_N_ELEMENTS(texts); i++) g_free(texts[i]);
    g_bytes_unref(o->bytes);
    g_free(o);
}

void open_drop(Window *w) {
    g_clear_pointer(&w->opening, opening_free);
    g_clear_pointer(&w->offered, bound_free);
}

static void send_part(Window *w) {
    Opening *o = w->opening;
    gsize size, length;
    const guchar *data = g_bytes_get_data(o->bytes, &size);
    if (o->offset >= size) {
        if (o->sent) return;
        o->sent = TRUE;
        g_autofree char *end = json_make("{'type':'end','id':%i,'deliveryGeneration':%i,'fileGeneration':%s}", o->id, o->delivery, o->version ? o->version : "");
        window_send(w, "intake", end);
        return;
    }
    length = MIN(size - o->offset, CHUNK);
    g_autofree char *part = g_base64_encode(data + o->offset, length), *id = g_strdup_printf("%" G_GINT64_FORMAT, o->id);
    o->offset += length;
    g_autofree char *text = json_make("{'v':1,'op':'intake.chunk','requestId':%s,'generation':%s,'meta':{'sequence':%i},'bytes':%s}", id, o->frame, o->sequence, part);
    window_send(w, "intake", text);
}

static void begin(Window *w) {
    Opening *o = w->opening;
    o->delivery = ++last_delivery;
    o->offset = 0;
    o->sequence = 0;
    o->sent = o->again = FALSE;
    g_free(o->frame);
    o->frame = files_random();
    g_autofree char *type = o->type ? json_make(",'contentType':%s", o->type) : g_strdup(""), *text = json_make(
        "{'type':'begin','id':%i,'deliveryGeneration':%i,'generation':%s,'name':%s,'path':%s,'documentAuthority':%s,'fileGeneration':%s,"
        "'purpose':%s,'transient':%b,'binary':%b%j}",
        o->id, o->delivery, o->frame, o->name, o->path, o->authority, o->version, o->purpose, o->transient, o->binary, type);
    window_send(w, "intake", text);
    send_part(w);
}

static const char *type_of(const char *name) {
    static const char *const types[][2] = {
        {".docx", ""}, {".pdf", ""}, {".textpack", ""}, {".zip", ""}, {".ora", ""}, {".heic", "image/heic"}, {".heif", "image/heif"},
        {".png", "image/png"}, {".jpg", "image/jpeg"}, {".jpeg", "image/jpeg"}, {".gif", "image/gif"}, {".webp", "image/webp"},
        {".avif", "image/avif"}, {".jxl", "image/jxl"},
    };
    g_autofree char *lower = g_ascii_strdown(name, -1);
    for (guint i = 0; i < G_N_ELEMENTS(types); i++)
        if (g_str_has_suffix(lower, types[i][0])) return types[i][1];
    return NULL;
}

gboolean open_file(Window *w, const char *path, const char *purpose, GError **error) {
    if (w->opening || w->offered) {
        g_set_error_literal(error, G_IO_ERROR, G_IO_ERROR_BUSY, "another file open is already in progress");
        return FALSE;
    }
    gboolean compare = !strcmp(purpose, "compare");
    g_autofree char *version = NULL;
    g_autoptr(GError) failed = NULL;
    g_autoptr(GBytes) bytes = files_read(path, &version, &failed);
    if (!bytes && !compare && g_error_matches(failed, G_FILE_ERROR, G_FILE_ERROR_NOENT)) {
        bytes = g_bytes_new(NULL, 0);
        version = g_strdup("");
    }
    if (!bytes) return g_propagate_error(error, g_steal_pointer(&failed)), FALSE;
    const char *type = compare ? NULL : type_of(path);
    Opening *o = w->opening = g_new0(Opening, 1);
    o->id = ++last_id;
    o->name = files_shown_name(path);
    o->path = g_strdup(path);
    o->authority = files_authority(path);
    o->version = g_steal_pointer(&version);
    o->purpose = g_strdup(purpose);
    o->binary = type != NULL;
    o->type = type && *type ? g_strdup(type) : NULL;
    o->bytes = g_steal_pointer(&bytes);
    if (!compare) {
        w->offered = bound_new(path, o->authority, o->version);
        w->offered_id = o->id;
        w->untitled = 0;
        g_free(w->beside);
        w->beside = g_path_get_dirname(path);
        window_label(w);
    }
    begin(w);
    return TRUE;
}

static gboolean is_page(GBytes *text) {
    gsize size;
    const char *data = g_bytes_get_data(text, &size);
    while (size >= 3 && !memcmp(data, "\xEF\xBB\xBF", 3)) data += 3, size -= 3;
    while (size && g_ascii_isspace(*data)) data++, size--;
    return size >= 14 && !g_ascii_strncasecmp(data, "<!doctype html", 14);
}

void open_text(Window *w, GBytes *text, const char *folder) {
    gsize size = text ? g_bytes_get_size(text) : 0;
    w->has_text = size > 0;
    window_bind(w, NULL);
    g_free(w->beside);
    w->beside = g_strdup(folder);
    window_label(w);
    gboolean taken = TRUE;
    for (w->untitled = 0; taken;) {
        w->untitled++;
        taken = FALSE;
        for (guint i = 0; i < windows->len; i++) taken = taken || (windows->pdata[i] != w && ((Window *)windows->pdata[i])->untitled == w->untitled);
    }
    const char *suffix = size && is_page(text) ? "html" : "md";
    g_autofree char *name = w->untitled > 1 ? g_strdup_printf("untitled %u.%s", w->untitled, suffix) : g_strdup_printf("untitled.%s", suffix);
    if (!size && w->ready) {
        g_autofree char *detail = json_make("{'name':%s}", name);
        window_tell(w, "document.new", detail);
        return;
    }
    Opening *o = w->opening = g_new0(Opening, 1);
    o->id = ++last_id;
    o->name = g_steal_pointer(&name);
    o->authority = g_strdup("");
    o->purpose = g_strdup("external");
    o->transient = TRUE;
    o->bytes = text ? g_bytes_ref(text) : g_bytes_new(NULL, 0);
    begin(w);
}

void open_next(Window *w) {
    while (w->listening && !w->opening && !w->offered) {
        const Item *next = g_queue_peek_head(&w->items);
        if (!next) return;
        Item *item = g_queue_pop_head(&w->items);
        g_autoptr(GError) error = NULL;
        if (item->kind != ITEM_FILE) open_text(w, item->text, item->folder);
        else if (!open_file(w, item->path, "external", &error)) {
            g_autofree char *name = files_shown_name(item->path), *detail = json_make("{'name':%s,'error':%s,'message':%s}", name, error->message, error->message);
            window_tell(w, "file.openFailed", detail);
        }
        item_free(item);
    }
}

gboolean open_waits(const Window *w) {
    return w->opening || w->offered || !g_queue_is_empty((GQueue *)&w->items);
}

gboolean open_holds(const Window *w, const char *path) {
    if ((w->bound && files_same(w->bound->path, path)) || (w->offered && files_same(w->offered->path, path))) return TRUE;
    for (const GList *l = w->items.head; l; l = l->next) {
        const Item *item = l->data;
        if (item->kind == ITEM_FILE && files_same(item->path, path)) return TRUE;
    }
    return FALSE;
}

void open_clear(Window *w, gint64 id) {
    if (w->opening && (!id || w->opening->id == id)) g_clear_pointer(&w->opening, opening_free);
    if (w->offered && (!id || w->offered_id == id)) g_clear_pointer(&w->offered, bound_free);
}

void open_again(Window *w) {
    Opening *o = w->opening;
    if (!o) return;
    if (!w->offered && w->bound && o->sent && o->path && !strcmp(o->path, w->bound->path) && strcmp(o->purpose, "compare") &&
        files_same_words(o->version, w->bound->version)) {
        w->offered = bound_new(o->path, o->authority, o->version);
        w->offered_id = o->id;
    }
    o->again = TRUE;
}

void open_message(Window *w, const Json *message) {
    if (!strcmp(json_text(message, "type"), "ready")) {
        w->listening = TRUE;
        if (w->opening && w->opening->again) begin(w);
        open_next(w);
        return;
    }
    Opening *o = w->opening;
    if (!o || json_int(message, "v", 0) != 1 || strcmp(json_text(message, "op"), "intake.chunk") || strcmp(json_text(message, "generation"), o->frame)) return;
    if (!json_true(message, "meta.ok")) {
        open_drop(w);
        open_next(w);
    } else if (json_int(message, "meta.result.sequence", -1) == o->sequence) {
        o->sequence++;
        send_part(w);
    }
}
