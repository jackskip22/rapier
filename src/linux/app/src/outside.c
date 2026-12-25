#include "outside.h"
#include "files.h"
#include "save.h"
#include <errno.h>
#include <glib/gstdio.h>
#include <string.h>

#define CHUNK (128 << 10)

struct Outside {
    char *request, *generation, *digest, *path;
    gint64 length, sequence, done;
    GChecksum *sum;
    int fd;
};

gboolean outside_open(const char *address) {
    g_autofree char *scheme = g_uri_parse_scheme(address);
    const char *const allowed[] = {"https", "http", "mailto", NULL};
    if (!scheme || !g_strv_contains(allowed, scheme)) return FALSE;
    g_app_info_launch_default_for_uri_async(address, NULL, NULL, NULL, NULL);
    return TRUE;
}

void outside_free(Outside *o) {
    if (o->fd >= 0) {
        close(o->fd);
        g_unlink(o->path);
    }
    g_checksum_free(o->sum);
    g_free(o->request);
    g_free(o->generation);
    g_free(o->digest);
    g_free(o->path);
    g_free(o);
}

void outside_begin(Window *w, const char *id, const Json *args) {
    gint64 length = json_int(args, "payloadLength", -1);
    g_autofree char *root = g_build_filename(g_get_user_cache_dir(), "rapier/attachments", NULL), *random = files_random(), *name = files_shown_name(json_text(args, "name"));
    g_autofree char *folder = g_build_filename(root, random, NULL);
    if (length < 0 || strlen(json_text(args, "payloadDigest")) != 64) return window_refuse(w, id, "invalid attachment", NULL);
    g_clear_pointer(&w->outside, outside_free);
    if (g_mkdir_with_parents(folder, 0700)) return window_refuse(w, id, g_strerror(errno), NULL);
    Outside *o = w->outside = g_new0(Outside, 1);
    o->request = g_strdup(json_text(args, "requestId"));
    o->generation = g_strdup(json_text(args, "generation"));
    o->digest = g_ascii_strdown(json_text(args, "payloadDigest"), -1);
    o->path = g_build_filename(folder, name, NULL);
    o->length = length;
    o->sum = g_checksum_new(G_CHECKSUM_SHA256);
    o->fd = g_open(o->path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0400);
    if (o->fd < 0) return window_refuse(w, id, g_strerror(errno), NULL);
    g_autofree char *result = json_make("{'generation':%s,'chunkBytes':%i}", o->generation, (gint64)CHUNK);
    window_answer(w, id, result);
}

void outside_chunk(Window *w, const Json *frame) {
    Outside *o = w->outside;
    if (!o || strcmp(o->generation, json_text(frame, "generation")) || strcmp(o->request, json_text(frame, "meta.requestId")))
        return window_frame_answer(w, frame, NULL, "attachment generation changed", "generation");
    gsize length;
    g_autofree guchar *data = g_base64_decode(json_text(frame, "bytes"), &length);
    if (json_int(frame, "meta.sequence", -1) != o->sequence || length > CHUNK || o->done + (gint64)length > o->length ||
        write(o->fd, data, length) != (gssize)length)
        return window_frame_answer(w, frame, NULL, "invalid attachment chunk", "malformed");
    g_checksum_update(o->sum, data, (gssize)length);
    o->done += (gint64)length;
    g_autofree char *result = json_make("{'sequence':%i,'received':%i}", o->sequence++, o->done);
    window_frame_answer(w, frame, result, NULL, NULL);
}

typedef struct {
    Window *w;
    char *id;
} Launch;

static void on_launched(GObject *source, GAsyncResult *result, gpointer data) {
    (void)source;
    Launch *launch = data;
    g_autoptr(GError) error = NULL;
    gboolean opened = g_app_info_launch_default_for_uri_finish(result, &error);
    if (window_alive(launch->w)) {
        if (opened) window_answer(launch->w, launch->id, "{\"opened\":true,\"cancelled\":false}");
        else window_refuse(launch->w, launch->id, error->message, NULL);
    }
    g_free(launch->id);
    g_free(launch);
}

void outside_end(Window *w, const char *id, const Json *args) {
    Outside *o = w->outside;
    if (!o || strcmp(o->request, json_text(args, "requestId")) || o->done != o->length || strcmp(g_checksum_get_string(o->sum), o->digest))
        return window_refuse(w, id, "attachment transfer does not match", NULL);
    close(o->fd);
    o->fd = -1;
    g_autofree char *address = g_filename_to_uri(o->path, NULL, NULL);
    g_clear_pointer(&w->outside, outside_free);
    Launch *launch = g_new(Launch, 1);
    *launch = (Launch){w, g_strdup(id)};
    g_app_info_launch_default_for_uri_async(address, NULL, NULL, on_launched, launch);
}

void outside_cancel(Window *w, const char *id, const Json *args) {
    if (w->outside && !strcmp(w->outside->request, json_text(args, "requestId"))) g_clear_pointer(&w->outside, outside_free);
    window_answer(w, id, "{\"cancelled\":true}");
}
