#include "sync.h"
#include "files.h"
#include "hosts.h"
#include "outside.h"
#include <dlfcn.h>
#include <string.h>

#define CHUNK (128 << 10)
#define MOST 150000000

enum {
    NOPROGRESS = 43, NOBODY = 44, NOSIGNAL = 99, TIMEOUT_MS = 155, PROTOCOLS = 181, WRITEDATA = 10001, URL = 10002, PROXY = 10004,
    POSTFIELDS = 10015, HTTPHEADER = 10023, HEADERDATA = 10029, CUSTOMREQUEST = 10036, PROGRESSDATA = 10057, WRITEFUNCTION = 20011,
    HEADERFUNCTION = 20079, PROGRESSFUNCTION = 20219, POSTFIELDSIZE = 30120, HTTPS_ONLY = 2, STATUS = 0x200002
};

static struct {
    int (*start)(long);
    void *(*open)(void);
    int (*set)(void *, int, ...);
    int (*run)(void *);
    int (*get)(void *, int, ...);
    void (*close)(void *);
    void *(*append)(void *, const char *);
    void (*forget)(void *);
} curl;

gboolean sync_can(void) {
    static gsize once;
    if (g_once_init_enter(&once)) {
        void *library = dlopen("libcurl.so.4", RTLD_NOW);
        if (!library) library = dlopen("libcurl-gnutls.so.4", RTLD_NOW);
        const char *names[] = {"global_init", "easy_init", "easy_setopt", "easy_perform", "easy_getinfo", "easy_cleanup", "slist_append", "slist_free_all"};
        gboolean all = library != NULL;
        for (guint i = 0; all && i < G_N_ELEMENTS(names); i++) {
            g_autofree char *name = g_strconcat("curl_", names[i], NULL);
            all = (((void **)&curl)[i] = dlsym(library, name)) != NULL;
        }
        g_once_init_leave(&once, all && !curl.start(3) ? 1 : 2);
    }
    return once == 1;
}

typedef struct {
    Window *w;
    char *answer, *url, *method, *digest;
    void *headers;
    GByteArray *out, *in;
    GHashTable *head;
    gint64 size, timeout;
    long status;
    int failed;
    gboolean sent, done;
    gint stopped;
} Transfer;

static GHashTable *transfers;

static void transfer_clear(gpointer data) {
    Transfer *t = data;
    g_free(t->answer);
    g_free(t->url);
    g_free(t->method);
    g_free(t->digest);
    curl.forget(t->headers);
    g_byte_array_unref(t->out);
    g_byte_array_unref(t->in);
    g_hash_table_unref(t->head);
}

static void transfer_release(gpointer data) {
    g_atomic_rc_box_release_full(data, transfer_clear);
}

static void transfer_drop(gpointer data) {
    g_atomic_int_set(&((Transfer *)data)->stopped, TRUE);
    transfer_release(data);
}

static gboolean transfer_lost(gpointer key, gpointer data, gpointer user) {
    (void)key, (void)user;
    return !window_alive(((Transfer *)data)->w);
}

static Transfer *transfer(Window *w, const char *id, const Json *args) {
    Transfer *t = transfers ? g_hash_table_lookup(transfers, json_text(args, "transfer")) : NULL;
    if (t && t->w == w) return t;
    window_refuse(w, id, "sync:cancelled", NULL);
    return NULL;
}

void sync_begin(Window *w, const char *id, const Json *args) {
    const Json *headers = json_get(args, "headers");
    gint64 size = json_int(args, "size", -1);
    if (!hosts_reach(json_text(args, "url"), json_text(args, "storage"))) return window_refuse(w, id, "sync:authority", NULL);
    if (!sync_can() || (headers && headers->type != JSON_OBJECT) || !*json_text(args, "method") || size < 0 || size > MOST)
        return window_refuse(w, id, "sync:fault", NULL);
    if (!transfers) transfers = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, transfer_drop);
    g_hash_table_foreach_remove(transfers, transfer_lost, NULL);
    Transfer *t = g_atomic_rc_box_new0(Transfer);
    *t = (Transfer){
        .w = w, .url = g_strdup(json_text(args, "url")), .method = g_strdup(json_text(args, "method")), .digest = g_strdup(json_text(args, "sha256")),
        .out = g_byte_array_new(), .in = g_byte_array_new(), .head = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_free),
        .size = size, .timeout = json_int(args, "timeoutMs", 30000),
    };
    t->headers = curl.append(curl.append(NULL, "Expect:"), "Content-Type:");
    for (guint i = 0; headers && headers->items && i < headers->items->len; i++) {
        const Json *header = headers->items->pdata[i];
        if (!header->string || strpbrk(header->string, "\r\n") || strpbrk(header->name, ":\r\n")) continue;
        g_autofree char *line = g_strconcat(header->name, ": ", header->string, NULL);
        t->headers = curl.append(t->headers, line);
    }
    char *name = files_random();
    g_hash_table_insert(transfers, name, t);
    g_autofree char *answer = json_make("{'transfer':%s}", name);
    window_answer(w, id, answer);
}

void sync_write(Window *w, const char *id, const Json *args) {
    Transfer *t = transfer(w, id, args);
    if (!t) return;
    gsize length;
    g_autofree guchar *data = g_base64_decode(json_text(args, "bytes"), &length);
    if (t->sent || json_int(args, "offset", -1) != t->out->len || length > CHUNK || t->out->len + length > (guint64)t->size)
        return window_refuse(w, id, "sync:fault", NULL);
    g_byte_array_append(t->out, data, (guint)length);
    g_autofree char *answer = json_make("{'offset':%i}", (gint64)t->out->len);
    window_answer(w, id, answer);
}

static size_t on_body(const guchar *data, size_t one, size_t length, void *user) {
    Transfer *t = user;
    if (t->in->len + one * length > MOST) return 0;
    g_byte_array_append(t->in, data, (guint)(one * length));
    return one * length;
}

static size_t on_header(const char *data, size_t one, size_t length, void *user) {
    Transfer *t = user;
    g_autofree char *line = g_strndup(data, one * length), *name = NULL;
    char *colon = strchr(line, ':');
    if (g_str_has_prefix(line, "HTTP/")) g_hash_table_remove_all(t->head);
    else if (colon && g_utf8_validate(line, -1, NULL)) {
        name = g_ascii_strdown(line, colon - line);
        const char *before = g_hash_table_lookup(t->head, name), *value = g_strstrip(colon + 1);
        if (strcmp(name, "set-cookie")) g_hash_table_insert(t->head, g_strdup(name), before ? g_strconcat(before, ", ", value, NULL) : g_strdup(value));
    }
    return one * length;
}

static int on_progress(void *user, gint64 all_in, gint64 in, gint64 all_out, gint64 out) {
    (void)all_in, (void)in, (void)all_out, (void)out;
    return g_atomic_int_get(&((Transfer *)user)->stopped);
}

static void perform(GTask *task, gpointer source, gpointer data, GCancellable *cancellable) {
    (void)source, (void)cancellable;
    Transfer *t = data;
    void *request = curl.open();
    g_auto(GStrv) proxies = g_proxy_resolver_lookup(g_proxy_resolver_get_default(), t->url, NULL, NULL);
    if (proxies && proxies[0] && !g_str_has_prefix(proxies[0], "direct")) curl.set(request, PROXY, proxies[0]);
    curl.set(request, URL, t->url);
    curl.set(request, PROTOCOLS, (long)HTTPS_ONLY);
    curl.set(request, NOSIGNAL, 1L);
    curl.set(request, TIMEOUT_MS, (long)t->timeout);
    curl.set(request, HTTPHEADER, t->headers);
    const char *const with_body[] = {"POST", "PUT", "PATCH", NULL};
    if (t->size || g_strv_contains(with_body, t->method)) {
        curl.set(request, POSTFIELDSIZE, (gint64)t->out->len);
        curl.set(request, POSTFIELDS, t->out->len ? (const char *)t->out->data : "");
    }
    if (!strcmp(t->method, "HEAD")) curl.set(request, NOBODY, 1L);
    else curl.set(request, CUSTOMREQUEST, t->method);
    curl.set(request, WRITEFUNCTION, on_body);
    curl.set(request, WRITEDATA, t);
    curl.set(request, HEADERFUNCTION, on_header);
    curl.set(request, HEADERDATA, t);
    curl.set(request, PROGRESSFUNCTION, on_progress);
    curl.set(request, PROGRESSDATA, t);
    curl.set(request, NOPROGRESS, 0L);
    t->failed = curl.run(request);
    curl.get(request, STATUS, &t->status);
    curl.close(request);
    g_task_return_boolean(task, TRUE);
}

static void on_performed(GObject *source, GAsyncResult *result, gpointer data) {
    (void)source, (void)result;
    Transfer *t = data;
    t->done = TRUE;
    if (window_alive(t->w) && !t->stopped) {
        if (t->failed) window_refuse(t->w, t->answer, "sync:unconfirmed", NULL);
        else {
            GString *head = g_string_new("{");
            GHashTableIter each;
            gpointer name, value;
            for (g_hash_table_iter_init(&each, t->head); g_hash_table_iter_next(&each, &name, &value);) {
                g_autofree char *pair = json_make(head->len > 1 ? ",%s:%s" : "%s:%s", name, value);
                g_string_append(head, pair);
            }
            g_autofree char *headers = g_string_free(g_string_append_c(head, '}'), FALSE);
            g_autofree char *digest = g_compute_checksum_for_data(G_CHECKSUM_SHA256, t->in->data, t->in->len);
            g_autofree char *answer = json_make("{'url':%s,'redirected':false,'status':%i,'headers':%j,'size':%i,'sha256':%s}", t->url,
                                                (gint64)t->status, headers, (gint64)t->in->len, digest);
            window_answer(t->w, t->answer, answer);
        }
    }
    transfer_release(t);
}

void sync_send(Window *w, const char *id, const Json *args) {
    Transfer *t = transfer(w, id, args);
    if (!t) return;
    g_autofree char *digest = g_compute_checksum_for_data(G_CHECKSUM_SHA256, t->out->data, t->out->len);
    if (t->sent || t->out->len != t->size || strcmp(digest, t->digest)) return window_refuse(w, id, "sync:fault", NULL);
    t->sent = TRUE;
    t->answer = g_strdup(id);
    g_autoptr(GTask) task = g_task_new(NULL, NULL, on_performed, g_atomic_rc_box_acquire(t));
    g_task_set_task_data(task, t, NULL);
    g_task_run_in_thread(task, perform);
}

void sync_read(Window *w, const char *id, const Json *args) {
    Transfer *t = transfer(w, id, args);
    if (!t) return;
    gint64 offset = json_int(args, "offset", -1), size = json_int(args, "size", -1);
    if (!t->done || offset < 0 || size < 0 || size > CHUNK || offset + size > t->in->len) return window_refuse(w, id, "sync:fault", NULL);
    g_autofree char *bytes = g_base64_encode(t->in->data + offset, (gsize)size);
    g_autofree char *answer = json_make("{'offset':%i,'bytes':%s}", offset, bytes);
    window_answer(w, id, answer);
}

void sync_close(Window *w, const char *id, const Json *args) {
    if (transfer(w, id, args)) {
        g_hash_table_remove(transfers, json_text(args, "transfer"));
        window_answer(w, id, "{\"closed\":true}");
    }
}

static struct {
    GSocketService *service;
    Window *w;
    char *id, *back, *state;
    guint timer;
} signing;

static void signing_end(const char *query) {
    if (!signing.service) return;
    g_autofree char *answer = query ? json_make("{'search':%s}", query) : g_strdup("{\"cancelled\":true}");
    if (window_alive(signing.w)) window_answer(signing.w, signing.id, answer);
    g_socket_service_stop(signing.service);
    g_socket_listener_close(G_SOCKET_LISTENER(signing.service));
    g_object_unref(signing.service);
    if (signing.timer) g_source_remove(signing.timer);
    g_free(signing.id);
    g_free(signing.back);
    g_free(signing.state);
    memset(&signing, 0, sizeof signing);
}

static gboolean on_signing_late(gpointer data) {
    (void)data;
    signing.timer = 0;
    signing_end(NULL);
    return G_SOURCE_REMOVE;
}

typedef struct {
    GSocketConnection *connection;
    char text[16384];
} Visit;

static void on_visit(GObject *source, GAsyncResult *result, gpointer data) {
    Visit *visit = data;
    gssize length = g_input_stream_read_finish(G_INPUT_STREAM(source), result, NULL);
    visit->text[MAX(length, 0)] = 0;
    g_auto(GStrv) words = g_strsplit(visit->text, " ", 3);
    const char *query = length > 0 && signing.service && g_str_is_ascii(visit->text) && !strcmp(words[0], "GET") &&
        words[1] && g_str_has_prefix(words[1], signing.back) ? words[1] + strlen(signing.back) : NULL;
    g_autoptr(GHashTable) fields = query ? g_uri_parse_params(query, -1, "&", G_URI_PARAMS_WWW_FORM, NULL) : NULL;
    const char *state = fields ? g_hash_table_lookup(fields, "state") : NULL;
    gboolean ours = state && !strcmp(state, signing.state);
    g_autofree char *page = g_strconcat("HTTP/1.1 ", ours ? "200 OK" : "400 Bad Request", "\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                                        ours ? "Go back to Rapier." : "This sign-in was not started by Rapier. Start again from Rapier.", NULL);
    g_output_stream_write_all(g_io_stream_get_output_stream(G_IO_STREAM(visit->connection)), page, strlen(page), NULL, NULL, NULL);
    g_io_stream_close(G_IO_STREAM(visit->connection), NULL, NULL);
    if (ours) {
        signing_end(query);
        windows_front();
    }
    g_object_unref(visit->connection);
    g_free(visit);
}

static gboolean on_incoming(GSocketService *service, GSocketConnection *connection, GObject *source, gpointer data) {
    (void)service, (void)source, (void)data;
    Visit *visit = g_new(Visit, 1);
    visit->connection = g_object_ref(connection);
    g_input_stream_read_async(g_io_stream_get_input_stream(G_IO_STREAM(connection)), visit->text, sizeof visit->text - 1, G_PRIORITY_DEFAULT, NULL, on_visit, visit);
    return TRUE;
}

void sync_authorize(Window *w, const char *id, const Json *args) {
    const char *address = json_text(args, "url"), *back = json_text(args, "back");
    g_autoptr(GUri) uri = g_uri_parse(address, G_URI_FLAGS_ENCODED, NULL);
    g_autoptr(GHashTable) fields = uri && g_uri_get_query(uri) ? g_uri_parse_params(g_uri_get_query(uri), -1, "&", G_URI_PARAMS_WWW_FORM, NULL) : NULL;
    const char *state = fields ? g_hash_table_lookup(fields, "state") : NULL;
    if (!state || !*state || !hosts_sign_in(address) || !g_str_has_prefix(back, "/sync/")) return window_refuse(w, id, "sync:fault", NULL);
    signing_end(NULL);
    g_autoptr(GSocketAddress) here = g_inet_socket_address_new_from_string("127.0.0.1", 53682);
    GSocketService *service = g_socket_service_new();
    if (!g_socket_listener_add_address(G_SOCKET_LISTENER(service), here, G_SOCKET_TYPE_STREAM, G_SOCKET_PROTOCOL_TCP, NULL, NULL, NULL)) {
        g_object_unref(service);
        return window_refuse(w, id, "sync:busy", NULL);
    }
    signing.service = service;
    signing.w = w;
    signing.id = g_strdup(id);
    signing.back = g_strconcat(back, "?", NULL);
    signing.state = g_strdup(state);
    signing.timer = g_timeout_add_seconds(600, on_signing_late, NULL);
    g_signal_connect(service, "incoming", G_CALLBACK(on_incoming), NULL);
    outside_open(address);
}
