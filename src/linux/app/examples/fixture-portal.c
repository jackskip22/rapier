#define _GNU_SOURCE

#include "buf.h"
#include "json.h"
#include "sha256.h"

#include <ctype.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

typedef uint32_t dbus_bool_t;
typedef struct DBusConnection DBusConnection;
typedef struct DBusMessage DBusMessage;

typedef struct {
    const char *name;
    const char *message;
    unsigned int dummy1 : 1;
    unsigned int dummy2 : 1;
    unsigned int dummy3 : 1;
    unsigned int dummy4 : 1;
    unsigned int dummy5 : 1;
    void *padding1;
} DBusError;

typedef struct {
    void *dummy1;
    void *dummy2;
    uint32_t dummy3;
    int dummy4;
    int dummy5;
    int dummy6;
    int dummy7;
    int dummy8;
    int dummy9;
    int dummy10;
    int dummy11;
    int pad1;
    void *pad2;
    void *pad3;
} DBusMessageIter;

typedef int (*DBusHandleMessageFunction)(DBusConnection *connection, DBusMessage *message, void *user_data);
typedef void (*DBusFreeFunction)(void *memory);

#define DBUS_BUS_SESSION 0
#define DBUS_DISPATCH_DATA_REMAINS 0
#define DBUS_HANDLER_RESULT_HANDLED 0
#define DBUS_HANDLER_RESULT_NOT_YET_HANDLED 1
#define DBUS_MESSAGE_TYPE_METHOD_CALL 1
#define DBUS_NAME_FLAG_DO_NOT_QUEUE 4
#define DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER 1

static dbus_bool_t (*p_dbus_threads_init_default)(void);
static void (*p_dbus_error_init)(DBusError *error);
static void (*p_dbus_error_free)(DBusError *error);
static dbus_bool_t (*p_dbus_error_is_set)(const DBusError *error);
static DBusConnection *(*p_dbus_bus_get_private)(int type, DBusError *error);
static const char *(*p_dbus_bus_get_unique_name)(DBusConnection *connection);
static int (*p_dbus_bus_request_name)(DBusConnection *connection, const char *name, unsigned int flags, DBusError *error);
static void (*p_dbus_connection_set_exit_on_disconnect)(DBusConnection *connection, dbus_bool_t exit_on_disconnect);
static void (*p_dbus_connection_close)(DBusConnection *connection);
static void (*p_dbus_connection_unref)(DBusConnection *connection);
static void (*p_dbus_connection_flush)(DBusConnection *connection);
static dbus_bool_t (*p_dbus_connection_get_is_connected)(DBusConnection *connection);
static dbus_bool_t (*p_dbus_connection_get_unix_fd)(DBusConnection *connection, int *fd);
static int (*p_dbus_connection_get_dispatch_status)(DBusConnection *connection);
static int (*p_dbus_connection_dispatch)(DBusConnection *connection);
static dbus_bool_t (*p_dbus_connection_read_write)(DBusConnection *connection, int timeout_milliseconds);
static dbus_bool_t (*p_dbus_connection_add_filter)(DBusConnection *connection, DBusHandleMessageFunction function, void *user_data, DBusFreeFunction free_data_function);
static dbus_bool_t (*p_dbus_connection_send)(DBusConnection *connection, DBusMessage *message, uint32_t *serial);
static DBusMessage *(*p_dbus_message_ref)(DBusMessage *message);
static void (*p_dbus_message_unref)(DBusMessage *message);
static int (*p_dbus_message_get_type)(DBusMessage *message);
static const char *(*p_dbus_message_get_path)(DBusMessage *message);
static const char *(*p_dbus_message_get_interface)(DBusMessage *message);
static const char *(*p_dbus_message_get_member)(DBusMessage *message);
static const char *(*p_dbus_message_get_sender)(DBusMessage *message);
static DBusMessage *(*p_dbus_message_new_method_return)(DBusMessage *method_call);
static DBusMessage *(*p_dbus_message_new_error)(DBusMessage *reply_to, const char *error_name, const char *error_message);
static DBusMessage *(*p_dbus_message_new_signal)(const char *path, const char *iface, const char *name);
static dbus_bool_t (*p_dbus_message_set_destination)(DBusMessage *message, const char *destination);
static void (*p_dbus_message_iter_init_append)(DBusMessage *message, DBusMessageIter *iter);
static dbus_bool_t (*p_dbus_message_iter_init)(DBusMessage *message, DBusMessageIter *iter);
static int (*p_dbus_message_iter_get_arg_type)(DBusMessageIter *iter);
static dbus_bool_t (*p_dbus_message_iter_next)(DBusMessageIter *iter);
static void (*p_dbus_message_iter_recurse)(DBusMessageIter *iter, DBusMessageIter *sub);
static void (*p_dbus_message_iter_get_basic)(DBusMessageIter *iter, void *value);
static void (*p_dbus_message_iter_get_fixed_array)(DBusMessageIter *iter, void *value, int *n_elements);
static dbus_bool_t (*p_dbus_message_iter_append_basic)(DBusMessageIter *iter, int type, const void *value);
static dbus_bool_t (*p_dbus_message_iter_open_container)(DBusMessageIter *iter, int type, const char *contained_signature, DBusMessageIter *sub);
static dbus_bool_t (*p_dbus_message_iter_close_container)(DBusMessageIter *iter, DBusMessageIter *sub);

static bool load_fn(void *lib, const char *name, void *out_ptr) {
    void *sym = dlsym(lib, name);
    if (!sym) return false;
    memcpy(out_ptr, &sym, sizeof(sym));
    return true;
}

static bool init_dbus(void) {
    void *lib = dlopen("libdbus-1.so.3", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return false;
    if (!load_fn(lib, "dbus_threads_init_default", &p_dbus_threads_init_default) ||
        !load_fn(lib, "dbus_error_init", &p_dbus_error_init) ||
        !load_fn(lib, "dbus_error_free", &p_dbus_error_free) ||
        !load_fn(lib, "dbus_error_is_set", &p_dbus_error_is_set) ||
        !load_fn(lib, "dbus_bus_get_private", &p_dbus_bus_get_private) ||
        !load_fn(lib, "dbus_bus_get_unique_name", &p_dbus_bus_get_unique_name) ||
        !load_fn(lib, "dbus_bus_request_name", &p_dbus_bus_request_name) ||
        !load_fn(lib, "dbus_connection_set_exit_on_disconnect", &p_dbus_connection_set_exit_on_disconnect) ||
        !load_fn(lib, "dbus_connection_close", &p_dbus_connection_close) ||
        !load_fn(lib, "dbus_connection_unref", &p_dbus_connection_unref) ||
        !load_fn(lib, "dbus_connection_flush", &p_dbus_connection_flush) ||
        !load_fn(lib, "dbus_connection_get_is_connected", &p_dbus_connection_get_is_connected) ||
        !load_fn(lib, "dbus_connection_get_unix_fd", &p_dbus_connection_get_unix_fd) ||
        !load_fn(lib, "dbus_connection_get_dispatch_status", &p_dbus_connection_get_dispatch_status) ||
        !load_fn(lib, "dbus_connection_dispatch", &p_dbus_connection_dispatch) ||
        !load_fn(lib, "dbus_connection_read_write", &p_dbus_connection_read_write) ||
        !load_fn(lib, "dbus_connection_add_filter", &p_dbus_connection_add_filter) ||
        !load_fn(lib, "dbus_connection_send", &p_dbus_connection_send) ||
        !load_fn(lib, "dbus_message_ref", &p_dbus_message_ref) ||
        !load_fn(lib, "dbus_message_unref", &p_dbus_message_unref) ||
        !load_fn(lib, "dbus_message_get_type", &p_dbus_message_get_type) ||
        !load_fn(lib, "dbus_message_get_path", &p_dbus_message_get_path) ||
        !load_fn(lib, "dbus_message_get_interface", &p_dbus_message_get_interface) ||
        !load_fn(lib, "dbus_message_get_member", &p_dbus_message_get_member) ||
        !load_fn(lib, "dbus_message_get_sender", &p_dbus_message_get_sender) ||
        !load_fn(lib, "dbus_message_new_method_return", &p_dbus_message_new_method_return) ||
        !load_fn(lib, "dbus_message_new_error", &p_dbus_message_new_error) ||
        !load_fn(lib, "dbus_message_new_signal", &p_dbus_message_new_signal) ||
        !load_fn(lib, "dbus_message_set_destination", &p_dbus_message_set_destination) ||
        !load_fn(lib, "dbus_message_iter_init_append", &p_dbus_message_iter_init_append) ||
        !load_fn(lib, "dbus_message_iter_init", &p_dbus_message_iter_init) ||
        !load_fn(lib, "dbus_message_iter_get_arg_type", &p_dbus_message_iter_get_arg_type) ||
        !load_fn(lib, "dbus_message_iter_next", &p_dbus_message_iter_next) ||
        !load_fn(lib, "dbus_message_iter_recurse", &p_dbus_message_iter_recurse) ||
        !load_fn(lib, "dbus_message_iter_get_basic", &p_dbus_message_iter_get_basic) ||
        !load_fn(lib, "dbus_message_iter_get_fixed_array", &p_dbus_message_iter_get_fixed_array) ||
        !load_fn(lib, "dbus_message_iter_append_basic", &p_dbus_message_iter_append_basic) ||
        !load_fn(lib, "dbus_message_iter_open_container", &p_dbus_message_iter_open_container) ||
        !load_fn(lib, "dbus_message_iter_close_container", &p_dbus_message_iter_close_container)) {
        return false;
    }
    return p_dbus_threads_init_default() != 0;
}

typedef struct {
    char *path;
    atomic_bool closed;
    pthread_mutex_t response_gate;
    atomic_int refs;
} RequestState;

static RequestState *request_state_new(const char *path) {
    RequestState *st = (RequestState *)calloc(1, sizeof(RequestState));
    if (!st) return NULL;
    st->path = rapier_strdup(path);
    if (!st->path) {
        free(st);
        return NULL;
    }
    atomic_init(&st->closed, false);
    pthread_mutex_init(&st->response_gate, NULL);
    atomic_init(&st->refs, 1);
    return st;
}

static RequestState *request_state_retain(RequestState *st) {
    if (st) atomic_fetch_add_explicit(&st->refs, 1, memory_order_relaxed);
    return st;
}

static void request_state_release(RequestState *st) {
    if (!st) return;
    if (atomic_fetch_sub_explicit(&st->refs, 1, memory_order_acq_rel) == 1) {
        pthread_mutex_destroy(&st->response_gate);
        free(st->path);
        free(st);
    }
}

static pthread_mutex_t g_log_mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t g_req_mu = PTHREAD_MUTEX_INITIALIZER;
static RequestState **g_requests = NULL;
static size_t g_requests_len = 0;
static size_t g_requests_cap = 0;

static char *g_root = NULL;
static DBusConnection *g_conn = NULL;
static int g_wake_fds[2] = { -1, -1 };

static void wake_main_loop(void) {
    if (g_wake_fds[1] >= 0) {
        char c = 'w';
        ssize_t wr = write(g_wake_fds[1], &c, 1);
        (void)wr;
    }
}

static bool register_request(RequestState *st) {
    pthread_mutex_lock(&g_req_mu);
    for (size_t i = 0; i < g_requests_len; i++) {
        if (strcmp(g_requests[i]->path, st->path) == 0) {
            RequestState *old = g_requests[i];
            g_requests[i] = request_state_retain(st);
            pthread_mutex_unlock(&g_req_mu);
            request_state_release(old);
            return true;
        }
    }
    if (g_requests_len == g_requests_cap) {
        size_t nc = g_requests_cap ? g_requests_cap * 2 : 16;
        RequestState **np = (RequestState **)realloc(g_requests, nc * sizeof(RequestState *));
        if (!np) {
            pthread_mutex_unlock(&g_req_mu);
            return false;
        }
        g_requests = np;
        g_requests_cap = nc;
    }
    g_requests[g_requests_len++] = request_state_retain(st);
    pthread_mutex_unlock(&g_req_mu);
    return true;
}

static RequestState *find_request_retained(const char *path) {
    if (!path) return NULL;
    pthread_mutex_lock(&g_req_mu);
    for (size_t i = 0; i < g_requests_len; i++) {
        if (strcmp(g_requests[i]->path, path) == 0) {
            RequestState *st = request_state_retain(g_requests[i]);
            pthread_mutex_unlock(&g_req_mu);
            return st;
        }
    }
    pthread_mutex_unlock(&g_req_mu);
    return NULL;
}

static bool remove_request(const char *path) {
    if (!path) return false;
    pthread_mutex_lock(&g_req_mu);
    for (size_t i = 0; i < g_requests_len; i++) {
        if (strcmp(g_requests[i]->path, path) == 0) {
            RequestState *old = g_requests[i];
            for (size_t j = i + 1; j < g_requests_len; j++) {
                g_requests[j - 1] = g_requests[j];
            }
            g_requests_len--;
            pthread_mutex_unlock(&g_req_mu);
            request_state_release(old);
            return true;
        }
    }
    pthread_mutex_unlock(&g_req_mu);
    return false;
}

static bool write_all_fd(int fd, const void *buf, size_t len) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t at = 0;
    while (at < len) {
        ssize_t n = write(fd, p + at, len - at);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (n == 0) return false;
        at += (size_t)n;
    }
    return true;
}

static bool append_log(const char *root, const JsonValue *val) {
    size_t jlen = 0;
    char *jstr = json_stringify(val, &jlen);
    if (!jstr) return false;
    char *lpath = rapier_path_join(root, "requests.jsonl");
    if (!lpath) {
        free(jstr);
        return false;
    }
    pthread_mutex_lock(&g_log_mu);
    int fd = open(lpath, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0666);
    bool ok = false;
    if (fd >= 0) {
        ok = write_all_fd(fd, jstr, jlen) && write_all_fd(fd, "\n", 1);
        close(fd);
    }
    pthread_mutex_unlock(&g_log_mu);
    free(lpath);
    free(jstr);
    return ok;
}

static char *read_trimmed_file(const char *dir, const char *name) {
    char *path = rapier_path_join(dir, name);
    if (!path) return NULL;
    size_t len = 0;
    uint8_t *raw = rapier_read_file(path, &len);
    free(path);
    if (!raw) return NULL;
    size_t s = 0;
    while (s < len && isspace((unsigned char)raw[s])) s++;
    size_t e = len;
    while (e > s && isspace((unsigned char)raw[e - 1])) e--;
    char *out = rapier_strndup((const char *)(raw + s), e - s);
    free(raw);
    return out;
}

static char *sanitize_sender(const char *sender) {
    if (!sender) return rapier_strdup("");
    while (*sender == ':') sender++;
    char *out = rapier_strdup(sender);
    if (!out) return NULL;
    for (char *p = out; *p; p++) {
        if (*p == '.') *p = '_';
    }
    return out;
}

static bool valid_objpath_segment(const char *s) {
    if (!s || !s[0]) return false;
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
        if (!(isalnum(*p) || *p == '_')) return false;
    }
    return true;
}

static size_t utf8_error_len(const uint8_t *p, size_t rem) {
    uint8_t c = p[0];
    if ((c & 0xE0u) == 0xC0u) return 1;
    if ((c & 0xF0u) == 0xE0u) {
        if (rem >= 2) {
            uint8_t b1 = p[1];
            bool ok1 = (c == 0xE0u) ? (b1 >= 0xA0u && b1 <= 0xBFu)
                     : (c == 0xEDu) ? (b1 >= 0x80u && b1 <= 0x9Fu)
                                    : (b1 >= 0x80u && b1 <= 0xBFu);
            if (ok1) return 2;
        }
        return 1;
    }
    if ((c & 0xF8u) == 0xF0u && c <= 0xF4u) {
        if (rem >= 2) {
            uint8_t b1 = p[1];
            bool ok1 = (c == 0xF0u) ? (b1 >= 0x90u && b1 <= 0xBFu)
                     : (c == 0xF4u) ? (b1 >= 0x80u && b1 <= 0x8Fu)
                                    : (b1 >= 0x80u && b1 <= 0xBFu);
            if (ok1) return (rem >= 3 && (p[2] & 0xC0u) == 0x80u) ? 3 : 2;
        }
        return 1;
    }
    return 1;
}

static char *utf8_lossy(const uint8_t *bytes, size_t len) {
    Buf out;
    buf_init(&out);
    const uint8_t *p = bytes;
    size_t rem = len;
    while (rem > 0) {
        size_t valid_prefix = 0;
        bool incomplete_tail = false;
        if (rapier_utf8_valid(p, rem, &valid_prefix, &incomplete_tail)) {
            buf_push_bytes(&out, p, rem);
            break;
        }
        if (valid_prefix > 0) {
            buf_push_bytes(&out, p, valid_prefix);
            p += valid_prefix;
            rem -= valid_prefix;
        }
        buf_push_bytes(&out, "\xEF\xBF\xBD", 3);
        if (incomplete_tail) break;
        size_t skip = utf8_error_len(p, rem);
        p += skip;
        rem -= skip;
    }
    return buf_detach(&out);
}

static void send_error_reply(DBusConnection *conn, DBusMessage *msg, const char *err_name, const char *err_msg) {
    DBusMessage *rep = p_dbus_message_new_error(msg, err_name, err_msg ? err_msg : "");
    if (!rep) return;
    p_dbus_connection_send(conn, rep, NULL);
    p_dbus_message_unref(rep);
    wake_main_loop();
}

static void send_objpath_reply(DBusConnection *conn, DBusMessage *msg, const char *objpath) {
    DBusMessage *rep = p_dbus_message_new_method_return(msg);
    if (!rep) return;
    DBusMessageIter args;
    p_dbus_message_iter_init_append(rep, &args);
    p_dbus_message_iter_append_basic(&args, 'o', &objpath);
    p_dbus_connection_send(conn, rep, NULL);
    p_dbus_message_unref(rep);
    wake_main_loop();
}

static void send_string_reply(DBusConnection *conn, DBusMessage *msg, const char *s) {
    DBusMessage *rep = p_dbus_message_new_method_return(msg);
    if (!rep) return;
    DBusMessageIter args;
    p_dbus_message_iter_init_append(rep, &args);
    p_dbus_message_iter_append_basic(&args, 's', &s);
    p_dbus_connection_send(conn, rep, NULL);
    p_dbus_message_unref(rep);
    wake_main_loop();
}

static void send_empty_reply(DBusConnection *conn, DBusMessage *msg) {
    DBusMessage *rep = p_dbus_message_new_method_return(msg);
    if (!rep) return;
    p_dbus_connection_send(conn, rep, NULL);
    p_dbus_message_unref(rep);
    wake_main_loop();
}

static uint32_t current_open_version(void) {
    char *s = read_trimmed_file(g_root, "open-version");
    if (!s) return 3;
    char *end = NULL;
    errno = 0;
    unsigned long v = strtoul(s, &end, 10);
    bool ok = (errno == 0 && end && *end == '\0' && end != s && v <= UINT32_MAX);
    free(s);
    return ok ? (uint32_t)v : 3u;
}

static bool emit_response_signal(DBusConnection *conn, const char *dest_sender, const char *handle,
                                 uint32_t code, const char *single_uri) {
    DBusMessage *sig = p_dbus_message_new_signal(handle, "org.freedesktop.portal.Request", "Response");
    if (!sig) return false;
    if (dest_sender && dest_sender[0]) {
        p_dbus_message_set_destination(sig, dest_sender);
    }
    DBusMessageIter args;
    DBusMessageIter dict;
    p_dbus_message_iter_init_append(sig, &args);
    bool ok = p_dbus_message_iter_append_basic(&args, 'u', &code) &&
              p_dbus_message_iter_open_container(&args, 'a', "{sv}", &dict);
    if (ok && single_uri) {
        DBusMessageIter entry;
        DBusMessageIter var;
        DBusMessageIter arr;
        const char *ukey = "uris";
        ok = p_dbus_message_iter_open_container(&dict, 'e', NULL, &entry) &&
             p_dbus_message_iter_append_basic(&entry, 's', &ukey) &&
             p_dbus_message_iter_open_container(&entry, 'v', "as", &var) &&
             p_dbus_message_iter_open_container(&var, 'a', "s", &arr) &&
             p_dbus_message_iter_append_basic(&arr, 's', &single_uri) &&
             p_dbus_message_iter_close_container(&var, &arr) &&
             p_dbus_message_iter_close_container(&entry, &var) &&
             p_dbus_message_iter_close_container(&dict, &entry);
    }
    if (ok) {
        if (!p_dbus_message_iter_close_container(&args, &dict)) ok = false;
    }
    bool sent = false;
    if (ok) {
        sent = p_dbus_connection_send(conn, sig, NULL) != 0;
        p_dbus_connection_flush(conn);
        wake_main_loop();
    }
    p_dbus_message_unref(sig);
    return sent;
}

static char *encode_file_uri(const char *path) {
    Buf b;
    buf_init(&b);
    buf_push_str(&b, "file:\x2f\x2f");
    for (const char *p = path; *p; p++) {
        if (*p == '%') buf_push_str(&b, "%25");
        else if (*p == ' ') buf_push_str(&b, "%20");
        else if (*p == '#') buf_push_str(&b, "%23");
        else if (*p == '?') buf_push_str(&b, "%3F");
        else buf_push_char(&b, *p);
    }
    return buf_detach(&b);
}

typedef struct {
    char *sender;
    char *handle;
    char *chosen;
    RequestState *state;
} ChooserEmitJob;

static void *chooser_emit_thread(void *arg) {
    ChooserEmitJob *job = (ChooserEmitJob *)arg;
    usleep(25000);
    pthread_mutex_lock(&job->state->response_gate);
    if (!atomic_load_explicit(&job->state->closed, memory_order_acquire)) {
        if (strcmp(job->chosen, "CANCEL") == 0) {
            (void)emit_response_signal(g_conn, job->sender, job->handle, 1, NULL);
        } else {
            char *uri = encode_file_uri(job->chosen);
            if (uri) {
                (void)emit_response_signal(g_conn, job->sender, job->handle, 0, uri);
                free(uri);
            }
        }
    }
    pthread_mutex_unlock(&job->state->response_gate);
    (void)remove_request(job->handle);
    request_state_release(job->state);
    free(job->sender);
    free(job->handle);
    free(job->chosen);
    free(job);
    return NULL;
}

static void handle_chooser_call(DBusConnection *conn, DBusMessage *msg, const char *kind) {
    DBusMessageIter it;
    if (!p_dbus_message_iter_init(msg, &it) || p_dbus_message_iter_get_arg_type(&it) != 's') {
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "expected parent");
        return;
    }
    const char *parent = NULL;
    p_dbus_message_iter_get_basic(&it, &parent);
    if (!p_dbus_message_iter_next(&it) || p_dbus_message_iter_get_arg_type(&it) != 's') {
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "expected title");
        return;
    }
    if (!p_dbus_message_iter_next(&it) || p_dbus_message_iter_get_arg_type(&it) != 'a') {
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "expected options");
        return;
    }

    const char *token = NULL;
    bool directory = false;
    const char *current_name = NULL;
    char *current_folder = NULL;

    DBusMessageIter dict;
    p_dbus_message_iter_recurse(&it, &dict);
    while (p_dbus_message_iter_get_arg_type(&dict) == 'e') {
        DBusMessageIter entry;
        p_dbus_message_iter_recurse(&dict, &entry);
        if (p_dbus_message_iter_get_arg_type(&entry) == 's') {
            const char *k = NULL;
            p_dbus_message_iter_get_basic(&entry, &k);
            if (k && p_dbus_message_iter_next(&entry) && p_dbus_message_iter_get_arg_type(&entry) == 'v') {
                DBusMessageIter var;
                p_dbus_message_iter_recurse(&entry, &var);
                int vt = p_dbus_message_iter_get_arg_type(&var);
                if (strcmp(k, "handle_token") == 0 && vt == 's') {
                    p_dbus_message_iter_get_basic(&var, &token);
                } else if (strcmp(k, "directory") == 0 && vt == 'b') {
                    dbus_bool_t bv = 0;
                    p_dbus_message_iter_get_basic(&var, &bv);
                    directory = (bv != 0);
                } else if (strcmp(k, "current_name") == 0 && vt == 's') {
                    p_dbus_message_iter_get_basic(&var, &current_name);
                } else if (strcmp(k, "current_folder") == 0 && vt == 'a') {
                    DBusMessageIter arr;
                    p_dbus_message_iter_recurse(&var, &arr);
                    if (p_dbus_message_iter_get_arg_type(&arr) == 'y' || p_dbus_message_iter_get_arg_type(&arr) == 0) {
                        const uint8_t *bytes = NULL;
                        int nbytes = 0;
                        p_dbus_message_iter_get_fixed_array(&arr, &bytes, &nbytes);
                        size_t blen = (nbytes > 0 && bytes) ? (size_t)nbytes : 0;
                        if (blen > 0 && bytes[blen - 1] == 0) blen--;
                        free(current_folder);
                        current_folder = utf8_lossy(bytes ? bytes : (const uint8_t *)"", blen);
                    }
                }
            }
        }
        if (!p_dbus_message_iter_next(&dict)) break;
    }

    const char *sender = p_dbus_message_get_sender(msg);
    if (!token || !valid_objpath_segment(token) || !sender) {
        free(current_folder);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "missing handle token");
        return;
    }

    char *san = sanitize_sender(sender);
    char *handle = rapier_fmt("/org/freedesktop/portal/desktop/request/%s/%s", san ? san : "", token);
    free(san);
    char *chosen = read_trimmed_file(g_root, "next");
    if (!chosen || !handle) {
        free(handle);
        free(chosen);
        free(current_folder);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.Failed", "failed to read next");
        return;
    }

    bool special = strcmp(chosen, "CANCEL") == 0 ||
                   strcmp(chosen, "STALL_CALL") == 0 ||
                   strcmp(chosen, "STALL_RESPONSE") == 0;
    if (!special && chosen[0] != '/') {
        free(handle);
        free(chosen);
        free(current_folder);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "fixture path must be absolute");
        return;
    }

    JsonValue *rec = json_new_object();
    json_object_set_str(rec, "method", kind);
    json_object_set_str(rec, "chosen", chosen);
    json_object_set_str(rec, "parent", parent ? parent : "");
    json_object_set_bool(rec, "directory", directory);
    if (current_name) json_object_set_str(rec, "currentName", current_name);
    else json_object_set_null(rec, "currentName");
    if (current_folder) json_object_set_str(rec, "currentFolder", current_folder);
    else json_object_set_null(rec, "currentFolder");
    (void)append_log(g_root, rec);
    json_free(rec);
    free(current_folder);

    if (strcmp(chosen, "STALL_CALL") == 0) {
        free(handle);
        free(chosen);
        return;
    }
    if (strcmp(chosen, "STALL_RESPONSE") == 0) {
        send_objpath_reply(conn, msg, handle);
        free(handle);
        free(chosen);
        return;
    }

    RequestState *st = request_state_new(handle);
    ChooserEmitJob *job = (ChooserEmitJob *)calloc(1, sizeof(ChooserEmitJob));
    if (!st || !job) {
        request_state_release(st);
        free(job);
        free(handle);
        free(chosen);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.Failed", "out of memory");
        return;
    }
    (void)register_request(st);
    job->sender = rapier_strdup(sender);
    job->handle = handle;
    job->chosen = chosen;
    job->state = st;

    send_objpath_reply(conn, msg, handle);

    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    pthread_t tid;
    if (pthread_create(&tid, &attr, chooser_emit_thread, job) != 0) {
        (void)remove_request(job->handle);
        request_state_release(job->state);
        free(job->sender);
        free(job->handle);
        free(job->chosen);
        free(job);
    }
    pthread_attr_destroy(&attr);
}

static void respond_openuri(const char *handle, const char *sender, RequestState *state, uint32_t code) {
    pthread_mutex_lock(&state->response_gate);
    if (atomic_load_explicit(&state->closed, memory_order_acquire)) {
        pthread_mutex_unlock(&state->response_gate);
        return;
    }
    bool emitted = emit_response_signal(g_conn, sender, handle, code, NULL);
    JsonValue *ev = json_new_object();
    if (ev) {
        json_object_set_str(ev, "method", "Request.Response");
        json_object_set_str(ev, "handle", handle);
        json_object_set_uint(ev, "code", code);
        json_object_set_bool(ev, "responseEmitted", emitted);
        (void)append_log(g_root, ev);
        json_free(ev);
    }
    pthread_mutex_unlock(&state->response_gate);
    (void)remove_request(handle);
}

typedef struct {
    int fd;
    char *mode;
    char *handle;
    char *sender;
    RequestState *state;
    JsonValue *record;
} OpenUriWorkerJob;

static void *openuri_worker_thread(void *arg) {
    OpenUriWorkerJob *job = (OpenUriWorkerJob *)arg;
    char *hold_hash_path = rapier_path_join(g_root, "hold-hash");

    Sha256Ctx sha;
    sha256_init(&sha);
    uint64_t total_bytes = 0;
    uint8_t buf[16384];

    for (;;) {
        if (atomic_load_explicit(&job->state->closed, memory_order_acquire)) {
            JsonValue *ev = json_new_object();
            if (ev) {
                json_object_set_str(ev, "method", "FD.HashCancelled");
                json_object_set_str(ev, "handle", job->handle);
                json_object_set_uint(ev, "bytes", total_bytes);
                (void)append_log(g_root, ev);
                json_free(ev);
            }
            goto done;
        }
        while (hold_hash_path && access(hold_hash_path, F_OK) == 0) {
            if (atomic_load_explicit(&job->state->closed, memory_order_acquire)) {
                JsonValue *ev = json_new_object();
                if (ev) {
                    json_object_set_str(ev, "method", "FD.HashCancelled");
                    json_object_set_str(ev, "handle", job->handle);
                    json_object_set_uint(ev, "bytes", total_bytes);
                    (void)append_log(g_root, ev);
                    json_free(ev);
                }
                goto done;
            }
            usleep(10000);
        }

        ssize_t n;
        do {
            n = read(job->fd, buf, sizeof(buf));
        } while (n < 0 && errno == EINTR);
        if (n < 0) {
            int e = errno;
            JsonValue *ev = json_new_object();
            if (ev) {
                json_object_set_str(ev, "method", "FD.ReadError");
                json_object_set_str(ev, "handle", job->handle);
                json_object_set_str(ev, "error", strerror(e));
                (void)append_log(g_root, ev);
                json_free(ev);
            }
            respond_openuri(job->handle, job->sender, job->state, 2);
            goto done;
        }
        if (n == 0) break;
        total_bytes += (uint64_t)n;
        sha256_update(&sha, buf, (size_t)n);
    }

    close(job->fd);
    job->fd = -1;

    uint8_t digest_raw[32];
    char digest_hex[65];
    sha256_final(&sha, digest_raw);
    hex_encode_bytes(digest_raw, 32, digest_hex);

    json_object_set_str(job->record, "method", "OpenURI.OpenFile");
    json_object_set_uint(job->record, "bytes", total_bytes);
    json_object_set_str(job->record, "sha256", digest_hex);
    if (!append_log(g_root, job->record)) goto done;

    if (strcmp(job->mode, "DENY") == 0 ||
        strcmp(job->mode, "STALL_CALL") == 0 ||
        strcmp(job->mode, "STALL") == 0 ||
        strcmp(job->mode, "DISAPPEAR") == 0 ||
        strcmp(job->mode, "WRONG_HANDLE") == 0) {
        goto done;
    }

    usleep(25000);

    if (strcmp(job->mode, "WRONG_SENDER") == 0) {
        pthread_mutex_lock(&job->state->response_gate);
        if (!atomic_load_explicit(&job->state->closed, memory_order_acquire)) {
            DBusError oerr;
            p_dbus_error_init(&oerr);
            DBusConnection *other = p_dbus_bus_get_private(DBUS_BUS_SESSION, &oerr);
            p_dbus_error_free(&oerr);
            if (other) {
                p_dbus_connection_set_exit_on_disconnect(other, 0);
                (void)emit_response_signal(other, job->sender, job->handle, 0, NULL);
                const char *forged_u = p_dbus_bus_get_unique_name(other);
                const char *portal_u = p_dbus_bus_get_unique_name(g_conn);
                JsonValue *fev = json_new_object();
                if (fev) {
                    json_object_set_str(fev, "method", "Forged.Response");
                    json_object_set_str(fev, "handle", job->handle);
                    if (forged_u) json_object_set_str(fev, "forgedSender", forged_u);
                    else json_object_set_null(fev, "forgedSender");
                    if (portal_u) json_object_set_str(fev, "portalSender", portal_u);
                    else json_object_set_null(fev, "portalSender");
                    (void)append_log(g_root, fev);
                    json_free(fev);
                }
                p_dbus_connection_close(other);
                p_dbus_connection_unref(other);
            }
        }
        pthread_mutex_unlock(&job->state->response_gate);
        usleep(75000);
    }

    uint32_t code = 1;
    if (strcmp(job->mode, "OPEN") == 0 ||
        strcmp(job->mode, "SUCCESS_BEFORE_RETURN") == 0 ||
        strcmp(job->mode, "SUCCESS_WITHOUT_RETURN") == 0) {
        code = 0;
    } else if (strcmp(job->mode, "REFUSE") == 0) {
        code = 2;
    }
    respond_openuri(job->handle, job->sender, job->state, code);

done:
    if (job->fd >= 0) close(job->fd);
    free(hold_hash_path);
    json_free(job->record);
    request_state_release(job->state);
    free(job->mode);
    free(job->handle);
    free(job->sender);
    free(job);
    return NULL;
}

typedef struct {
    DBusMessage *msg;
    char *returned;
} DelayedReturnJob;

static void *delayed_return_thread(void *arg) {
    DelayedReturnJob *job = (DelayedReturnJob *)arg;
    char *hold_path = rapier_path_join(g_root, "hold-open-return");
    while (hold_path && access(hold_path, F_OK) == 0) {
        usleep(10000);
    }
    free(hold_path);
    send_objpath_reply(g_conn, job->msg, job->returned);
    p_dbus_connection_flush(g_conn);
    p_dbus_message_unref(job->msg);
    free(job->returned);
    free(job);
    return NULL;
}

static bool valid_openuri_mode(const char *m) {
    static const char *MODES[] = {
        "OPEN", "CANCEL", "REFUSE", "DENY", "STALL", "DISAPPEAR",
        "WRONG_HANDLE", "WRONG_SENDER", "STALL_CALL",
        "SUCCESS_BEFORE_RETURN", "SUCCESS_WITHOUT_RETURN"
    };
    for (size_t i = 0; i < sizeof(MODES) / sizeof(MODES[0]); i++) {
        if (strcmp(m, MODES[i]) == 0) return true;
    }
    return false;
}

static void handle_openuri_openfile(DBusConnection *conn, DBusMessage *msg) {
    DBusMessageIter it;
    if (!p_dbus_message_iter_init(msg, &it) || p_dbus_message_iter_get_arg_type(&it) != 's') {
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "expected parent");
        return;
    }
    const char *parent = NULL;
    p_dbus_message_iter_get_basic(&it, &parent);
    if (!p_dbus_message_iter_next(&it) || p_dbus_message_iter_get_arg_type(&it) != 'h') {
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "expected fd");
        return;
    }
    int fd = -1;
    p_dbus_message_iter_get_basic(&it, &fd);
    if (!p_dbus_message_iter_next(&it) || p_dbus_message_iter_get_arg_type(&it) != 'a') {
        if (fd >= 0) close(fd);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "expected options");
        return;
    }

    const char *token = NULL;
    bool has_ask = false;
    bool ask_val = false;
    bool has_writable = false;
    bool writable_val = false;

    DBusMessageIter dict;
    p_dbus_message_iter_recurse(&it, &dict);
    while (p_dbus_message_iter_get_arg_type(&dict) == 'e') {
        DBusMessageIter entry;
        p_dbus_message_iter_recurse(&dict, &entry);
        if (p_dbus_message_iter_get_arg_type(&entry) == 's') {
            const char *k = NULL;
            p_dbus_message_iter_get_basic(&entry, &k);
            if (k && p_dbus_message_iter_next(&entry) && p_dbus_message_iter_get_arg_type(&entry) == 'v') {
                DBusMessageIter var;
                p_dbus_message_iter_recurse(&entry, &var);
                int vt = p_dbus_message_iter_get_arg_type(&var);
                if (strcmp(k, "handle_token") == 0 && vt == 's') {
                    p_dbus_message_iter_get_basic(&var, &token);
                } else if (strcmp(k, "ask") == 0 && vt == 'b') {
                    dbus_bool_t bv = 0;
                    p_dbus_message_iter_get_basic(&var, &bv);
                    has_ask = true;
                    ask_val = (bv != 0);
                } else if (strcmp(k, "writable") == 0 && vt == 'b') {
                    dbus_bool_t bv = 0;
                    p_dbus_message_iter_get_basic(&var, &bv);
                    has_writable = true;
                    writable_val = (bv != 0);
                }
            }
        }
        if (!p_dbus_message_iter_next(&dict)) break;
    }

    const char *sender = p_dbus_message_get_sender(msg);
    if (!token || !valid_objpath_segment(token) || !sender) {
        if (fd >= 0) close(fd);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "missing handle token");
        return;
    }

    char *mode = read_trimmed_file(g_root, "next-open");
    if (!mode) mode = rapier_strdup("OPEN");
    if (!mode || !valid_openuri_mode(mode)) {
        free(mode);
        if (fd >= 0) close(fd);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "unknown attachment fixture mode");
        return;
    }

    int flags = fcntl(fd, F_GETFL);
    if (flags < 0) {
        int e = errno;
        free(mode);
        close(fd);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.Failed", strerror(e));
        return;
    }
    bool readonly = ((flags & O_ACCMODE) == O_RDONLY);

    char proc_fd[64];
    snprintf(proc_fd, sizeof(proc_fd), "/proc/self/fd/%d", fd);
    char link_buf[4096];
    ssize_t link_len = readlink(proc_fd, link_buf, sizeof(link_buf) - 1);
    char *fd_path = NULL;
    if (link_len >= 0) {
        link_buf[link_len] = '\0';
        fd_path = utf8_lossy((const uint8_t *)link_buf, (size_t)link_len);
    }

    char *san = sanitize_sender(sender);
    char *handle = rapier_fmt("/org/freedesktop/portal/desktop/request/%s/%s", san ? san : "", token);
    free(san);
    char *returned = (strcmp(mode, "WRONG_HANDLE") == 0)
        ? rapier_fmt("%swrong", handle ? handle : "")
        : rapier_strdup(handle ? handle : "");
    RequestState *st = returned ? request_state_new(returned) : NULL;
    if (!handle || !returned || !st) {
        request_state_release(st);
        free(handle);
        free(returned);
        free(fd_path);
        free(mode);
        close(fd);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.Failed", "out of memory");
        return;
    }

    if (strcmp(mode, "DENY") != 0 &&
        strcmp(mode, "STALL_CALL") != 0 &&
        strcmp(mode, "DISAPPEAR") != 0) {
        (void)register_request(st);
    }

    JsonValue *record = json_new_object();
    json_object_set_str(record, "method", "OpenURI.Request");
    json_object_set_str(record, "mode", mode);
    json_object_set_str(record, "parent", parent ? parent : "");
    json_object_set_str(record, "handle", handle);
    json_object_set_str(record, "returnedHandle", returned);
    json_object_set_str(record, "sender", sender);
    if (has_ask) json_object_set_bool(record, "ask", ask_val);
    else json_object_set_null(record, "ask");
    if (has_writable) json_object_set_bool(record, "writable", writable_val);
    else json_object_set_null(record, "writable");
    json_object_set_bool(record, "readOnlyFd", readonly);
    json_object_set_int(record, "fdFlags", flags);
    if (fd_path) json_object_set_str(record, "path", fd_path);
    else json_object_set_null(record, "path");
    free(fd_path);

    if (!append_log(g_root, record)) {
        (void)remove_request(returned);
        json_free(record);
        request_state_release(st);
        free(handle);
        free(returned);
        free(mode);
        close(fd);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.Failed", "log write failed");
        return;
    }

    OpenUriWorkerJob *wjob = (OpenUriWorkerJob *)calloc(1, sizeof(OpenUriWorkerJob));
    if (!wjob) {
        (void)remove_request(returned);
        json_free(record);
        request_state_release(st);
        free(handle);
        free(returned);
        free(mode);
        close(fd);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.Failed", "out of memory");
        return;
    }
    wjob->fd = fd;
    wjob->mode = rapier_strdup(mode);
    wjob->handle = handle;
    wjob->sender = rapier_strdup(sender);
    wjob->state = request_state_retain(st);
    wjob->record = record;

    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    pthread_t wtid;
    if (pthread_create(&wtid, &attr, openuri_worker_thread, wjob) != 0) {
        close(wjob->fd);
        json_free(wjob->record);
        request_state_release(wjob->state);
        free(wjob->mode);
        free(wjob->handle);
        free(wjob->sender);
        free(wjob);
    }
    pthread_attr_destroy(&attr);
    request_state_release(st);

    if (strcmp(mode, "DENY") == 0) {
        free(returned);
        free(mode);
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.AccessDenied", "fixture refusal");
        return;
    }
    if (strcmp(mode, "STALL_CALL") == 0 || strcmp(mode, "SUCCESS_WITHOUT_RETURN") == 0) {
        free(returned);
        free(mode);
        return;
    }
    if (strcmp(mode, "SUCCESS_BEFORE_RETURN") == 0) {
        DelayedReturnJob *djob = (DelayedReturnJob *)calloc(1, sizeof(DelayedReturnJob));
        if (djob) {
            djob->msg = p_dbus_message_ref(msg);
            djob->returned = returned;
            pthread_attr_t dattr;
            pthread_attr_init(&dattr);
            pthread_attr_setdetachstate(&dattr, PTHREAD_CREATE_DETACHED);
            pthread_t dtid;
            if (pthread_create(&dtid, &dattr, delayed_return_thread, djob) != 0) {
                p_dbus_message_unref(djob->msg);
                free(djob->returned);
                free(djob);
            }
            pthread_attr_destroy(&dattr);
        } else {
            free(returned);
        }
        free(mode);
        return;
    }

    send_objpath_reply(conn, msg, returned);
    free(returned);
    free(mode);
}

typedef struct {
    char *path;
} RemoveCloseJob;

static void *remove_closed_thread(void *arg) {
    RemoveCloseJob *job = (RemoveCloseJob *)arg;
    bool removed = remove_request(job->path);
    JsonValue *ev = json_new_object();
    if (ev) {
        json_object_set_str(ev, "method", "Request.Closed");
        json_object_set_str(ev, "handle", job->path);
        json_object_set_bool(ev, "removed", removed);
        (void)append_log(g_root, ev);
        json_free(ev);
    }
    free(job->path);
    free(job);
    return NULL;
}

static void handle_request_close(DBusConnection *conn, DBusMessage *msg, const char *path) {
    RequestState *st = find_request_retained(path);
    if (!st) {
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.UnknownObject", "Unknown object");
        return;
    }
    pthread_mutex_lock(&st->response_gate);
    atomic_store_explicit(&st->closed, true, memory_order_release);
    JsonValue *ev = json_new_object();
    bool logged = false;
    if (ev) {
        json_object_set_str(ev, "method", "Request.Close");
        json_object_set_str(ev, "handle", path);
        json_object_set_bool(ev, "responseEmitted", false);
        logged = append_log(g_root, ev);
        json_free(ev);
    }
    pthread_mutex_unlock(&st->response_gate);
    request_state_release(st);

    if (!logged) {
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.Failed", "log write failed");
        return;
    }

    send_empty_reply(conn, msg);

    RemoveCloseJob *rjob = (RemoveCloseJob *)calloc(1, sizeof(RemoveCloseJob));
    if (rjob) {
        rjob->path = rapier_strdup(path);
        pthread_attr_t attr;
        pthread_attr_init(&attr);
        pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
        pthread_t tid;
        if (pthread_create(&tid, &attr, remove_closed_thread, rjob) != 0) {
            bool removed = remove_request(rjob->path);
            JsonValue *cev = json_new_object();
            if (cev) {
                json_object_set_str(cev, "method", "Request.Closed");
                json_object_set_str(cev, "handle", rjob->path);
                json_object_set_bool(cev, "removed", removed);
                (void)append_log(g_root, cev);
                json_free(cev);
            }
            free(rjob->path);
            free(rjob);
        }
        pthread_attr_destroy(&attr);
    }
}

static void handle_properties_call(DBusConnection *conn, DBusMessage *msg, const char *member) {
    if (strcmp(member, "Get") == 0) {
        DBusMessageIter it;
        const char *iface = NULL;
        const char *prop = NULL;
        if (!p_dbus_message_iter_init(msg, &it) || p_dbus_message_iter_get_arg_type(&it) != 's') {
            send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "expected interface");
            return;
        }
        p_dbus_message_iter_get_basic(&it, &iface);
        if (!p_dbus_message_iter_next(&it) || p_dbus_message_iter_get_arg_type(&it) != 's') {
            send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "expected property");
            return;
        }
        p_dbus_message_iter_get_basic(&it, &prop);
        if (iface && prop &&
            (strcmp(iface, "org.freedesktop.portal.OpenURI") == 0 || iface[0] == '\0') &&
            strcmp(prop, "version") == 0) {
            uint32_t ver = current_open_version();
            DBusMessage *rep = p_dbus_message_new_method_return(msg);
            if (!rep) return;
            DBusMessageIter args;
            DBusMessageIter var;
            p_dbus_message_iter_init_append(rep, &args);
            p_dbus_message_iter_open_container(&args, 'v', "u", &var);
            p_dbus_message_iter_append_basic(&var, 'u', &ver);
            p_dbus_message_iter_close_container(&args, &var);
            p_dbus_connection_send(conn, rep, NULL);
            p_dbus_message_unref(rep);
            wake_main_loop();
            return;
        }
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "unknown property");
        return;
    }
    if (strcmp(member, "GetAll") == 0) {
        DBusMessageIter it;
        const char *iface = "";
        if (p_dbus_message_iter_init(msg, &it) && p_dbus_message_iter_get_arg_type(&it) == 's') {
            p_dbus_message_iter_get_basic(&it, &iface);
        }
        DBusMessage *rep = p_dbus_message_new_method_return(msg);
        if (!rep) return;
        DBusMessageIter args;
        DBusMessageIter dict;
        p_dbus_message_iter_init_append(rep, &args);
        p_dbus_message_iter_open_container(&args, 'a', "{sv}", &dict);
        if (iface && (strcmp(iface, "org.freedesktop.portal.OpenURI") == 0 || iface[0] == '\0')) {
            uint32_t ver = current_open_version();
            const char *vkey = "version";
            DBusMessageIter entry;
            DBusMessageIter var;
            p_dbus_message_iter_open_container(&dict, 'e', NULL, &entry);
            p_dbus_message_iter_append_basic(&entry, 's', &vkey);
            p_dbus_message_iter_open_container(&entry, 'v', "u", &var);
            p_dbus_message_iter_append_basic(&var, 'u', &ver);
            p_dbus_message_iter_close_container(&entry, &var);
            p_dbus_message_iter_close_container(&dict, &entry);
        }
        p_dbus_message_iter_close_container(&args, &dict);
        p_dbus_connection_send(conn, rep, NULL);
        p_dbus_message_unref(rep);
        wake_main_loop();
        return;
    }
    send_error_reply(conn, msg, "org.freedesktop.DBus.Error.UnknownMethod", "Unknown method");
}

static int fixture_message_filter(DBusConnection *conn, DBusMessage *msg, void *user_data) {
    (void)user_data;
    if (p_dbus_message_get_type(msg) != DBUS_MESSAGE_TYPE_METHOD_CALL) {
        return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    }
    const char *path = p_dbus_message_get_path(msg);
    const char *iface = p_dbus_message_get_interface(msg);
    const char *member = p_dbus_message_get_member(msg);
    if (!path || !member) {
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.InvalidArgs", "missing header");
        return DBUS_HANDLER_RESULT_HANDLED;
    }

    if (strcmp(path, "/org/freedesktop/portal/desktop") == 0) {
        if (iface && strcmp(iface, "org.freedesktop.DBus.Introspectable") == 0 && strcmp(member, "Introspect") == 0) {
            send_string_reply(conn, msg,
                "<node><interface name=\"org.freedesktop.portal.FileChooser\"/>"
                "<interface name=\"org.freedesktop.portal.OpenURI\"/></node>");
            return DBUS_HANDLER_RESULT_HANDLED;
        }
        if (iface && strcmp(iface, "org.freedesktop.DBus.Properties") == 0) {
            handle_properties_call(conn, msg, member);
            return DBUS_HANDLER_RESULT_HANDLED;
        }
        if (iface && strcmp(iface, "org.freedesktop.portal.FileChooser") == 0) {
            if (strcmp(member, "OpenFile") == 0 || strcmp(member, "SaveFile") == 0) {
                handle_chooser_call(conn, msg, member);
                return DBUS_HANDLER_RESULT_HANDLED;
            }
            send_error_reply(conn, msg, "org.freedesktop.DBus.Error.UnknownMethod", "Unknown method");
            return DBUS_HANDLER_RESULT_HANDLED;
        }
        if (iface && strcmp(iface, "org.freedesktop.portal.OpenURI") == 0) {
            if (strcmp(member, "OpenFile") == 0) {
                handle_openuri_openfile(conn, msg);
                return DBUS_HANDLER_RESULT_HANDLED;
            }
            send_error_reply(conn, msg, "org.freedesktop.DBus.Error.UnknownMethod", "Unknown method");
            return DBUS_HANDLER_RESULT_HANDLED;
        }
        send_error_reply(conn, msg, "org.freedesktop.DBus.Error.UnknownInterface", "Unknown interface");
        return DBUS_HANDLER_RESULT_HANDLED;
    }

    if (strncmp(path, "/org/freedesktop/portal/desktop/request/", 40) == 0) {
        if (iface && strcmp(iface, "org.freedesktop.DBus.Introspectable") == 0 && strcmp(member, "Introspect") == 0) {
            RequestState *st = find_request_retained(path);
            if (!st) {
                send_error_reply(conn, msg, "org.freedesktop.DBus.Error.UnknownObject", "Unknown object");
            } else {
                request_state_release(st);
                send_string_reply(conn, msg,
                    "<node><interface name=\"org.freedesktop.portal.Request\"><method name=\"Close\"/></interface></node>");
            }
            return DBUS_HANDLER_RESULT_HANDLED;
        }
        if ((!iface || strcmp(iface, "org.freedesktop.portal.Request") == 0) && strcmp(member, "Close") == 0) {
            handle_request_close(conn, msg, path);
            return DBUS_HANDLER_RESULT_HANDLED;
        }
        RequestState *st = find_request_retained(path);
        if (!st) {
            send_error_reply(conn, msg, "org.freedesktop.DBus.Error.UnknownObject", "Unknown object");
        } else {
            request_state_release(st);
            send_error_reply(conn, msg, "org.freedesktop.DBus.Error.UnknownMethod", "Unknown method");
        }
        return DBUS_HANDLER_RESULT_HANDLED;
    }

    send_error_reply(conn, msg, "org.freedesktop.DBus.Error.UnknownObject", "Unknown object");
    return DBUS_HANDLER_RESULT_HANDLED;
}

int main(void) {
    const char *env_root = getenv("PORTAL_FIXTURE");
    if (!env_root || !env_root[0]) {
        fprintf(stderr, "PORTAL_FIXTURE not set\n");
        return 1;
    }
    g_root = rapier_strdup(env_root);
    if (!g_root || !init_dbus()) {
        fprintf(stderr, "failed to initialize dbus\n");
        return 1;
    }
    if (pipe2(g_wake_fds, O_CLOEXEC | O_NONBLOCK) != 0) {
        fprintf(stderr, "failed to create wakeup pipe\n");
        return 1;
    }

    DBusError err;
    p_dbus_error_init(&err);
    g_conn = p_dbus_bus_get_private(DBUS_BUS_SESSION, &err);
    if (!g_conn) {
        fprintf(stderr, "failed to connect to session bus: %s\n", err.message ? err.message : "error");
        p_dbus_error_free(&err);
        return 1;
    }
    p_dbus_connection_set_exit_on_disconnect(g_conn, 0);

    if (!p_dbus_connection_add_filter(g_conn, fixture_message_filter, NULL, NULL)) {
        fprintf(stderr, "failed to add filter\n");
        return 1;
    }

    p_dbus_error_init(&err);
    int rrc = p_dbus_bus_request_name(g_conn, "org.freedesktop.portal.Desktop", DBUS_NAME_FLAG_DO_NOT_QUEUE, &err);
    if (p_dbus_error_is_set(&err) || rrc != DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER) {
        fprintf(stderr, "failed to acquire portal bus name: %s\n", err.message ? err.message : "not primary owner");
        p_dbus_error_free(&err);
        return 1;
    }
    p_dbus_error_free(&err);
    p_dbus_connection_flush(g_conn);

    char *ready_path = rapier_path_join(g_root, "ready");
    if (!ready_path) return 1;
    int rfd = open(ready_path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0666);
    free(ready_path);
    if (rfd < 0 || !write_all_fd(rfd, "fixture only\n", 13)) {
        if (rfd >= 0) close(rfd);
        return 1;
    }
    close(rfd);

    int dbus_fd = -1;
    if (!p_dbus_connection_get_unix_fd(g_conn, &dbus_fd)) {
        dbus_fd = -1;
    }

    for (;;) {
        while (p_dbus_connection_get_dispatch_status(g_conn) == DBUS_DISPATCH_DATA_REMAINS) {
            p_dbus_connection_dispatch(g_conn);
        }
        p_dbus_connection_flush(g_conn);
        if (!p_dbus_connection_get_is_connected(g_conn)) break;

        if (dbus_fd >= 0) {
            struct pollfd pfds[2];
            pfds[0].fd = dbus_fd;
            pfds[0].events = POLLIN;
            pfds[0].revents = 0;
            pfds[1].fd = g_wake_fds[0];
            pfds[1].events = POLLIN;
            pfds[1].revents = 0;
            int prc = poll(pfds, 2, 100);
            if (prc > 0 && (pfds[1].revents & POLLIN)) {
                char drain[64];
                while (read(g_wake_fds[0], drain, sizeof(drain)) > 0) {}
            }
        }
        if (!p_dbus_connection_read_write(g_conn, dbus_fd >= 0 ? 0 : 20)) break;
    }

    p_dbus_connection_close(g_conn);
    p_dbus_connection_unref(g_conn);
    return 0;
}
