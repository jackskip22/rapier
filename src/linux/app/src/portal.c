#define _GNU_SOURCE

#include "portal.h"
#include "buf.h"

#include <ctype.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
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

static pthread_once_t g_dbus_once = PTHREAD_ONCE_INIT;
static bool g_dbus_ok = false;

static dbus_bool_t (*p_dbus_threads_init_default)(void);
static void (*p_dbus_error_init)(DBusError *error);
static void (*p_dbus_error_free)(DBusError *error);
static dbus_bool_t (*p_dbus_error_is_set)(const DBusError *error);
static DBusConnection *(*p_dbus_bus_get_private)(int type, DBusError *error);
static const char *(*p_dbus_bus_get_unique_name)(DBusConnection *connection);
static void (*p_dbus_bus_add_match)(DBusConnection *connection, const char *rule, DBusError *error);
static void (*p_dbus_connection_set_exit_on_disconnect)(DBusConnection *connection, dbus_bool_t exit_on_disconnect);
static void (*p_dbus_connection_close)(DBusConnection *connection);
static void (*p_dbus_connection_unref)(DBusConnection *connection);
static void (*p_dbus_connection_flush)(DBusConnection *connection);
static dbus_bool_t (*p_dbus_connection_get_is_connected)(DBusConnection *connection);
static int (*p_dbus_connection_get_dispatch_status)(DBusConnection *connection);
static int (*p_dbus_connection_dispatch)(DBusConnection *connection);
static dbus_bool_t (*p_dbus_connection_read_write_dispatch)(DBusConnection *connection, int timeout_milliseconds);
static dbus_bool_t (*p_dbus_connection_add_filter)(DBusConnection *connection, DBusHandleMessageFunction function, void *user_data, DBusFreeFunction free_data_function);
static void (*p_dbus_connection_remove_filter)(DBusConnection *connection, DBusHandleMessageFunction function, void *user_data);
static DBusMessage *(*p_dbus_connection_send_with_reply_and_block)(DBusConnection *connection, DBusMessage *message, int timeout_milliseconds, DBusError *error);
static DBusMessage *(*p_dbus_message_new_method_call)(const char *bus_name, const char *path, const char *iface, const char *method);
static void (*p_dbus_message_unref)(DBusMessage *message);
static dbus_bool_t (*p_dbus_message_is_signal)(DBusMessage *message, const char *iface, const char *signal_name);
static const char *(*p_dbus_message_get_path)(DBusMessage *message);
static dbus_bool_t (*p_dbus_message_has_sender)(DBusMessage *message, const char *sender);
static void (*p_dbus_message_iter_init_append)(DBusMessage *message, DBusMessageIter *iter);
static dbus_bool_t (*p_dbus_message_iter_init)(DBusMessage *message, DBusMessageIter *iter);
static int (*p_dbus_message_iter_get_arg_type)(DBusMessageIter *iter);
static dbus_bool_t (*p_dbus_message_iter_next)(DBusMessageIter *iter);
static void (*p_dbus_message_iter_recurse)(DBusMessageIter *iter, DBusMessageIter *sub);
static void (*p_dbus_message_iter_get_basic)(DBusMessageIter *iter, void *value);
static dbus_bool_t (*p_dbus_message_iter_append_basic)(DBusMessageIter *iter, int type, const void *value);
static dbus_bool_t (*p_dbus_message_iter_append_fixed_array)(DBusMessageIter *iter, int element_type, const void *value, int n_elements);
static dbus_bool_t (*p_dbus_message_iter_open_container)(DBusMessageIter *iter, int type, const char *contained_signature, DBusMessageIter *sub);
static dbus_bool_t (*p_dbus_message_iter_close_container)(DBusMessageIter *iter, DBusMessageIter *sub);

static bool load_fn(void *lib, const char *name, void *out_ptr) {
    void *sym = dlsym(lib, name);
    if (!sym) return false;
    memcpy(out_ptr, &sym, sizeof(sym));
    return true;
}

static void init_dbus_once(void) {
    void *lib = dlopen("libdbus-1.so.3", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return;
    if (!load_fn(lib, "dbus_threads_init_default", &p_dbus_threads_init_default) ||
        !load_fn(lib, "dbus_error_init", &p_dbus_error_init) ||
        !load_fn(lib, "dbus_error_free", &p_dbus_error_free) ||
        !load_fn(lib, "dbus_error_is_set", &p_dbus_error_is_set) ||
        !load_fn(lib, "dbus_bus_get_private", &p_dbus_bus_get_private) ||
        !load_fn(lib, "dbus_bus_get_unique_name", &p_dbus_bus_get_unique_name) ||
        !load_fn(lib, "dbus_bus_add_match", &p_dbus_bus_add_match) ||
        !load_fn(lib, "dbus_connection_set_exit_on_disconnect", &p_dbus_connection_set_exit_on_disconnect) ||
        !load_fn(lib, "dbus_connection_close", &p_dbus_connection_close) ||
        !load_fn(lib, "dbus_connection_unref", &p_dbus_connection_unref) ||
        !load_fn(lib, "dbus_connection_flush", &p_dbus_connection_flush) ||
        !load_fn(lib, "dbus_connection_get_is_connected", &p_dbus_connection_get_is_connected) ||
        !load_fn(lib, "dbus_connection_get_dispatch_status", &p_dbus_connection_get_dispatch_status) ||
        !load_fn(lib, "dbus_connection_dispatch", &p_dbus_connection_dispatch) ||
        !load_fn(lib, "dbus_connection_read_write_dispatch", &p_dbus_connection_read_write_dispatch) ||
        !load_fn(lib, "dbus_connection_add_filter", &p_dbus_connection_add_filter) ||
        !load_fn(lib, "dbus_connection_remove_filter", &p_dbus_connection_remove_filter) ||
        !load_fn(lib, "dbus_connection_send_with_reply_and_block", &p_dbus_connection_send_with_reply_and_block) ||
        !load_fn(lib, "dbus_message_new_method_call", &p_dbus_message_new_method_call) ||
        !load_fn(lib, "dbus_message_unref", &p_dbus_message_unref) ||
        !load_fn(lib, "dbus_message_is_signal", &p_dbus_message_is_signal) ||
        !load_fn(lib, "dbus_message_get_path", &p_dbus_message_get_path) ||
        !load_fn(lib, "dbus_message_has_sender", &p_dbus_message_has_sender) ||
        !load_fn(lib, "dbus_message_iter_init_append", &p_dbus_message_iter_init_append) ||
        !load_fn(lib, "dbus_message_iter_init", &p_dbus_message_iter_init) ||
        !load_fn(lib, "dbus_message_iter_get_arg_type", &p_dbus_message_iter_get_arg_type) ||
        !load_fn(lib, "dbus_message_iter_next", &p_dbus_message_iter_next) ||
        !load_fn(lib, "dbus_message_iter_recurse", &p_dbus_message_iter_recurse) ||
        !load_fn(lib, "dbus_message_iter_get_basic", &p_dbus_message_iter_get_basic) ||
        !load_fn(lib, "dbus_message_iter_append_basic", &p_dbus_message_iter_append_basic) ||
        !load_fn(lib, "dbus_message_iter_append_fixed_array", &p_dbus_message_iter_append_fixed_array) ||
        !load_fn(lib, "dbus_message_iter_open_container", &p_dbus_message_iter_open_container) ||
        !load_fn(lib, "dbus_message_iter_close_container", &p_dbus_message_iter_close_container)) {
        return;
    }
    if (!p_dbus_threads_init_default()) return;
    g_dbus_ok = true;
}

static bool ensure_dbus(void) {
    pthread_once(&g_dbus_once, init_dbus_once);
    return g_dbus_ok;
}

static DBusConnection *open_private_session(DBusError *err) {
    if (!ensure_dbus()) return NULL;
    p_dbus_error_init(err);
    DBusConnection *conn = p_dbus_bus_get_private(DBUS_BUS_SESSION, err);
    if (!conn) return NULL;
    p_dbus_connection_set_exit_on_disconnect(conn, 0);
    return conn;
}

static void close_private_session(DBusConnection *conn) {
    if (!conn) return;
    p_dbus_connection_close(conn);
    p_dbus_connection_unref(conn);
}

static int hex_nibble(unsigned char c) {
    if (c >= '0' && c <= '9') return (int)(c - '0');
    if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
    return -1;
}

static size_t utf8_error_len(const uint8_t *p, size_t rem) {
    uint8_t c = p[0];
    if ((c & 0xE0u) == 0xC0u) {
        return 1;
    }
    if ((c & 0xF0u) == 0xE0u) {
        if (rem >= 2) {
            uint8_t b1 = p[1];
            bool ok1 = false;
            if (c == 0xE0u) ok1 = (b1 >= 0xA0u && b1 <= 0xBFu);
            else if (c == 0xEDu) ok1 = (b1 >= 0x80u && b1 <= 0x9Fu);
            else ok1 = (b1 >= 0x80u && b1 <= 0xBFu);
            if (ok1) return 2;
        }
        return 1;
    }
    if ((c & 0xF8u) == 0xF0u && c <= 0xF4u) {
        if (rem >= 2) {
            uint8_t b1 = p[1];
            bool ok1 = false;
            if (c == 0xF0u) ok1 = (b1 >= 0x90u && b1 <= 0xBFu);
            else if (c == 0xF4u) ok1 = (b1 >= 0x80u && b1 <= 0x8Fu);
            else ok1 = (b1 >= 0x80u && b1 <= 0xBFu);
            if (ok1) {
                if (rem >= 3 && (p[2] & 0xC0u) == 0x80u) return 3;
                return 2;
            }
        }
        return 1;
    }
    return 1;
}

static char *utf8_lossy_to_string(const uint8_t *bytes, size_t len) {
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
        if (incomplete_tail) {
            break;
        }
        size_t skip = utf8_error_len(p, rem);
        p += skip;
        rem -= skip;
    }
    return buf_detach(&out);
}

char *portal_percent_decode(const char *text) {
    if (!text) return rapier_strdup("");
    size_t n = strlen(text);
    Buf raw;
    buf_init(&raw);
    buf_reserve(&raw, n);
    size_t i = 0;
    while (i < n) {
        if (text[i] == '%' && i + 2 < n) {
            int hi = hex_nibble((unsigned char)text[i + 1]);
            int lo = hex_nibble((unsigned char)text[i + 2]);
            if (hi >= 0 && lo >= 0) {
                uint8_t byte = (uint8_t)((hi << 4) | lo);
                buf_push_bytes(&raw, &byte, 1);
                i += 3;
                continue;
            }
        }
        buf_push_char(&raw, text[i]);
        i++;
    }
    char *decoded = utf8_lossy_to_string((const uint8_t *)(raw.data ? raw.data : ""), raw.len);
    buf_free(&raw);
    return decoded;
}

static char *sanitize_sender(const char *unique_name) {
    if (!unique_name) return rapier_strdup("");
    while (*unique_name == ':') unique_name++;
    char *out = rapier_strdup(unique_name);
    if (!out) return NULL;
    for (char *p = out; *p; p++) {
        if (*p == '.') *p = '_';
    }
    return out;
}

static uint64_t monotonic_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
}

static bool dict_append_str(DBusMessageIter *dict, const char *key, const char *val) {
    DBusMessageIter entry;
    DBusMessageIter var;
    if (!val) val = "";
    if (!p_dbus_message_iter_open_container(dict, 'e', NULL, &entry)) return false;
    if (!p_dbus_message_iter_append_basic(&entry, 's', &key)) {
        p_dbus_message_iter_close_container(dict, &entry);
        return false;
    }
    if (!p_dbus_message_iter_open_container(&entry, 'v', "s", &var)) {
        p_dbus_message_iter_close_container(dict, &entry);
        return false;
    }
    bool ok = p_dbus_message_iter_append_basic(&var, 's', &val) != 0;
    p_dbus_message_iter_close_container(&entry, &var);
    p_dbus_message_iter_close_container(dict, &entry);
    return ok;
}

static bool dict_append_bool(DBusMessageIter *dict, const char *key, bool val) {
    DBusMessageIter entry;
    DBusMessageIter var;
    dbus_bool_t bval = val ? 1u : 0u;
    if (!p_dbus_message_iter_open_container(dict, 'e', NULL, &entry)) return false;
    if (!p_dbus_message_iter_append_basic(&entry, 's', &key)) {
        p_dbus_message_iter_close_container(dict, &entry);
        return false;
    }
    if (!p_dbus_message_iter_open_container(&entry, 'v', "b", &var)) {
        p_dbus_message_iter_close_container(dict, &entry);
        return false;
    }
    bool ok = p_dbus_message_iter_append_basic(&var, 'b', &bval) != 0;
    p_dbus_message_iter_close_container(&entry, &var);
    p_dbus_message_iter_close_container(dict, &entry);
    return ok;
}

static bool dict_append_bytes(DBusMessageIter *dict, const char *key, const uint8_t *bytes, size_t len) {
    DBusMessageIter entry;
    DBusMessageIter var;
    DBusMessageIter arr;
    if (!p_dbus_message_iter_open_container(dict, 'e', NULL, &entry)) return false;
    if (!p_dbus_message_iter_append_basic(&entry, 's', &key)) {
        p_dbus_message_iter_close_container(dict, &entry);
        return false;
    }
    if (!p_dbus_message_iter_open_container(&entry, 'v', "ay", &var)) {
        p_dbus_message_iter_close_container(dict, &entry);
        return false;
    }
    if (!p_dbus_message_iter_open_container(&var, 'a', "y", &arr)) {
        p_dbus_message_iter_close_container(&entry, &var);
        p_dbus_message_iter_close_container(dict, &entry);
        return false;
    }
    const uint8_t *ptr = bytes;
    bool ok = p_dbus_message_iter_append_fixed_array(&arr, 'y', &ptr, (int)len) != 0;
    p_dbus_message_iter_close_container(&var, &arr);
    p_dbus_message_iter_close_container(&entry, &var);
    p_dbus_message_iter_close_container(dict, &entry);
    return ok;
}

typedef struct {
    const char *path1;
    const char *path2;
    const char *expected_sender;
    bool got_response;
    bool malformed;
    bool disconnected;
    uint32_t code;
    bool has_first_uri;
    char *first_uri;
} ResponseWaitCtx;

static void parse_portal_response(DBusMessage *msg, ResponseWaitCtx *ctx) {
    DBusMessageIter it;
    if (!p_dbus_message_iter_init(msg, &it) || p_dbus_message_iter_get_arg_type(&it) != 'u') {
        ctx->got_response = true;
        ctx->malformed = true;
        return;
    }
    uint32_t code = 2;
    p_dbus_message_iter_get_basic(&it, &code);
    ctx->code = code;
    if (!p_dbus_message_iter_next(&it) || p_dbus_message_iter_get_arg_type(&it) != 'a') {
        ctx->got_response = true;
        ctx->malformed = true;
        return;
    }
    DBusMessageIter dict;
    p_dbus_message_iter_recurse(&it, &dict);
    while (p_dbus_message_iter_get_arg_type(&dict) == 'e') {
        DBusMessageIter entry;
        p_dbus_message_iter_recurse(&dict, &entry);
        if (p_dbus_message_iter_get_arg_type(&entry) == 's') {
            const char *k = NULL;
            p_dbus_message_iter_get_basic(&entry, &k);
            if (k && strcmp(k, "uris") == 0 && p_dbus_message_iter_next(&entry) &&
                p_dbus_message_iter_get_arg_type(&entry) == 'v') {
                DBusMessageIter var;
                p_dbus_message_iter_recurse(&entry, &var);
                if (p_dbus_message_iter_get_arg_type(&var) == 'a') {
                    DBusMessageIter arr;
                    p_dbus_message_iter_recurse(&var, &arr);
                    if (p_dbus_message_iter_get_arg_type(&arr) == 's') {
                        const char *u = NULL;
                        p_dbus_message_iter_get_basic(&arr, &u);
                        if (u && !ctx->first_uri) {
                            ctx->first_uri = rapier_strdup(u);
                            ctx->has_first_uri = (ctx->first_uri != NULL);
                        }
                    }
                }
            }
        }
        if (!p_dbus_message_iter_next(&dict)) break;
    }
    ctx->got_response = true;
}

static int portal_response_filter(DBusConnection *conn, DBusMessage *msg, void *user_data) {
    (void)conn;
    ResponseWaitCtx *ctx = (ResponseWaitCtx *)user_data;
    if (p_dbus_message_is_signal(msg, "org.freedesktop.DBus.Local", "Disconnected")) {
        ctx->disconnected = true;
        return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    }
    if (!p_dbus_message_is_signal(msg, "org.freedesktop.portal.Request", "Response")) {
        return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    }
    const char *mpath = p_dbus_message_get_path(msg);
    if (!mpath) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    bool path_ok = (ctx->path1 && strcmp(mpath, ctx->path1) == 0) ||
                   (ctx->path2 && strcmp(mpath, ctx->path2) == 0);
    if (!path_ok) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    if (ctx->expected_sender && !p_dbus_message_has_sender(msg, ctx->expected_sender)) {
        return DBUS_HANDLER_RESULT_HANDLED;
    }
    if (!ctx->got_response) {
        parse_portal_response(msg, ctx);
    }
    return DBUS_HANDLER_RESULT_HANDLED;
}

static void drain_queued_messages(DBusConnection *conn, ResponseWaitCtx *ctx) {
    while (!ctx->got_response && !ctx->disconnected &&
           p_dbus_connection_get_dispatch_status(conn) == DBUS_DISPATCH_DATA_REMAINS) {
        p_dbus_connection_dispatch(conn);
    }
}

static bool call_request_close(DBusConnection *conn, const char *peer, const char *request_path, int timeout_ms) {
    DBusMessage *m = p_dbus_message_new_method_call(peer, request_path, "org.freedesktop.portal.Request", "Close");
    if (!m) return false;
    DBusError err;
    p_dbus_error_init(&err);
    DBusMessage *reply = p_dbus_connection_send_with_reply_and_block(conn, m, timeout_ms, &err);
    p_dbus_message_unref(m);
    bool ok = (reply != NULL && !p_dbus_error_is_set(&err));
    if (reply) p_dbus_message_unref(reply);
    p_dbus_error_free(&err);
    return ok;
}

static bool probe_request_alive(DBusConnection *conn, const char *peer, const char *request_path) {
    DBusMessage *m = p_dbus_message_new_method_call(peer, request_path, "org.freedesktop.DBus.Introspectable", "Introspect");
    if (!m) return false;
    DBusError err;
    p_dbus_error_init(&err);
    DBusMessage *reply = p_dbus_connection_send_with_reply_and_block(conn, m, 3000, &err);
    p_dbus_message_unref(m);
    bool ok = false;
    if (reply && !p_dbus_error_is_set(&err)) {
        DBusMessageIter it;
        if (p_dbus_message_iter_init(reply, &it) && p_dbus_message_iter_get_arg_type(&it) == 's') {
            ok = true;
        }
    }
    if (reply) p_dbus_message_unref(reply);
    p_dbus_error_free(&err);
    return ok;
}

static bool wait_portal_response(DBusConnection *conn, ResponseWaitCtx *ctx, const char *dest_peer,
                                 const char *request_path, const atomic_bool *cancelled, char **err_out) {
    uint64_t checked_ms = monotonic_ms();
    int slice_ms = cancelled ? 50 : 200;

    for (;;) {
        drain_queued_messages(conn, ctx);
        if (ctx->got_response) {
            if (ctx->malformed) {
                if (err_out) *err_out = rapier_strdup("malformed portal response");
                return false;
            }
            return true;
        }
        if (ctx->disconnected || !p_dbus_connection_get_is_connected(conn)) {
            if (err_out) *err_out = rapier_strdup("the portal closed without an answer");
            return false;
        }
        if (cancelled && atomic_load_explicit(cancelled, memory_order_acquire)) {
            bool closed_ok = call_request_close(conn, dest_peer, request_path, 2000);
            drain_queued_messages(conn, ctx);
            if (ctx->got_response) {
                if (ctx->malformed) {
                    if (err_out) *err_out = rapier_strdup("malformed portal response");
                    return false;
                }
                return true;
            }
            if (closed_ok) {
                ctx->got_response = true;
                ctx->code = 1;
                return true;
            }
            if (err_out) *err_out = rapier_strdup("the attachment chooser cancellation was not confirmed");
            return false;
        }

        if (!p_dbus_connection_read_write_dispatch(conn, slice_ms)) {
            drain_queued_messages(conn, ctx);
            if (ctx->got_response && !ctx->malformed) return true;
            if (err_out) *err_out = rapier_strdup("the portal closed without an answer");
            return false;
        }
        drain_queued_messages(conn, ctx);
        if (ctx->got_response) {
            if (ctx->malformed) {
                if (err_out) *err_out = rapier_strdup("malformed portal response");
                return false;
            }
            return true;
        }

        uint64_t now = monotonic_ms();
        if (now - checked_ms >= 2000ULL) {
            bool alive = probe_request_alive(conn, dest_peer, request_path);
            checked_ms = monotonic_ms();
            drain_queued_messages(conn, ctx);
            if (ctx->got_response) {
                if (ctx->malformed) {
                    if (err_out) *err_out = rapier_strdup("malformed portal response");
                    return false;
                }
                return true;
            }
            if (!alive) {
                if (err_out) *err_out = rapier_strdup("the file chooser went away");
                return false;
            }
        }
    }
}

static bool is_absent_dbus_error(const char *name) {
    if (!name) return false;
    return strcmp(name, "org.freedesktop.DBus.Error.ServiceUnknown") == 0 ||
           strcmp(name, "org.freedesktop.DBus.Error.NameHasNoOwner") == 0 ||
           strcmp(name, "org.freedesktop.DBus.Error.UnknownMethod") == 0 ||
           strcmp(name, "org.freedesktop.DBus.Error.UnknownInterface") == 0;
}

static char *decode_local_file_uri(const char *uri) {
    if (!uri) return NULL;
    if (strncmp(uri, "file:", 5) != 0 || uri[5] != '/' || uri[6] != '/') return NULL;
    const char *rest = uri + 7;
    if (rest[0] == '/') {
        return portal_percent_decode(rest);
    }
    if (strncmp(rest, "localhost/", 10) == 0) {
        return portal_percent_decode(rest + 9);
    }
    return NULL;
}

bool portal_pick(bool save, const char *name, const char *title, bool directory,
                 const char *start_dir, const char *parent_window,
                 char **out_path, char **err_out) {
    if (out_path) *out_path = NULL;
    if (err_out) *err_out = NULL;

    DBusError err;
    DBusConnection *conn = open_private_session(&err);
    if (!conn) {
        if (g_dbus_ok) p_dbus_error_free(&err);
        if (err_out) *err_out = rapier_strdup(PORTAL_NO_CHOOSER);
        return false;
    }

    char *sender = sanitize_sender(p_dbus_bus_get_unique_name(conn));
    char rhex[17];
    rapier_random_hex(8, rhex);
    char *token = rapier_fmt("rapier%s", rhex);
    char *handle = rapier_fmt("/org/freedesktop/portal/desktop/request/%s/%s", sender ? sender : "", token ? token : "");
    char *rule = rapier_fmt("type='signal',interface='org.freedesktop.portal.Request',member='Response',path='%s'", handle ? handle : "");
    free(sender);
    if (!token || !handle || !rule) {
        free(token);
        free(handle);
        free(rule);
        close_private_session(conn);
        if (err_out) *err_out = rapier_strdup(PORTAL_CHOOSER_FAILED);
        return false;
    }

    ResponseWaitCtx wctx;
    memset(&wctx, 0, sizeof(wctx));
    wctx.path1 = handle;

    if (!p_dbus_connection_add_filter(conn, portal_response_filter, &wctx, NULL)) {
        free(token);
        free(handle);
        free(rule);
        close_private_session(conn);
        if (err_out) *err_out = rapier_strdup(PORTAL_CHOOSER_FAILED);
        return false;
    }

    p_dbus_error_init(&err);
    p_dbus_bus_add_match(conn, rule, &err);
    free(rule);
    if (p_dbus_error_is_set(&err)) {
        p_dbus_error_free(&err);
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(token);
        free(handle);
        free(wctx.first_uri);
        close_private_session(conn);
        if (err_out) *err_out = rapier_strdup(PORTAL_CHOOSER_FAILED);
        return false;
    }

    DBusMessage *call = p_dbus_message_new_method_call(
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.FileChooser",
        save ? "SaveFile" : "OpenFile");
    if (!call) {
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(token);
        free(handle);
        free(wctx.first_uri);
        close_private_session(conn);
        if (err_out) *err_out = rapier_strdup(PORTAL_CHOOSER_FAILED);
        return false;
    }

    const char *parent_s = parent_window ? parent_window : "";
    const char *title_s = title ? title : "";
    const char *name_s = name ? name : "";
    DBusMessageIter args;
    DBusMessageIter dict;
    p_dbus_message_iter_init_append(call, &args);
    bool built = p_dbus_message_iter_append_basic(&args, 's', &parent_s) &&
                 p_dbus_message_iter_append_basic(&args, 's', &title_s) &&
                 p_dbus_message_iter_open_container(&args, 'a', "{sv}", &dict);
    if (built) {
        built = dict_append_str(&dict, "handle_token", token) &&
                dict_append_bool(&dict, "modal", true);
        if (built && directory) {
            built = dict_append_bool(&dict, "directory", true);
        }
        if (built && save) {
            built = dict_append_str(&dict, "current_name", name_s);
        }
        if (built && start_dir && start_dir[0] != '\0' && rapier_is_dir(start_dir)) {
            built = dict_append_bytes(&dict, "current_folder", (const uint8_t *)start_dir, strlen(start_dir) + 1);
        }
        if (!p_dbus_message_iter_close_container(&args, &dict)) built = false;
    }
    free(token);

    if (!built) {
        p_dbus_message_unref(call);
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(handle);
        free(wctx.first_uri);
        close_private_session(conn);
        if (err_out) *err_out = rapier_strdup(PORTAL_CHOOSER_FAILED);
        return false;
    }

    p_dbus_error_init(&err);
    DBusMessage *reply = p_dbus_connection_send_with_reply_and_block(conn, call, 10000, &err);
    p_dbus_message_unref(call);
    if (!reply) {
        bool absent = is_absent_dbus_error(err.name);
        p_dbus_error_free(&err);
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(handle);
        free(wctx.first_uri);
        close_private_session(conn);
        if (err_out) *err_out = rapier_strdup(absent ? PORTAL_NO_CHOOSER : PORTAL_CHOOSER_FAILED);
        return false;
    }
    p_dbus_error_free(&err);

    char *req_path = NULL;
    DBusMessageIter rit;
    if (p_dbus_message_iter_init(reply, &rit) && p_dbus_message_iter_get_arg_type(&rit) == 'o') {
        const char *rp = NULL;
        p_dbus_message_iter_get_basic(&rit, &rp);
        if (rp) req_path = rapier_strdup(rp);
    }
    p_dbus_message_unref(reply);
    if (!req_path) {
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(handle);
        free(wctx.first_uri);
        close_private_session(conn);
        if (err_out) *err_out = rapier_strdup(PORTAL_CHOOSER_FAILED);
        return false;
    }

    if (strcmp(req_path, handle) != 0 && strchr(req_path, '\'') == NULL) {
        wctx.path2 = req_path;
        char *rule2 = rapier_fmt("type='signal',interface='org.freedesktop.portal.Request',member='Response',path='%s'", req_path);
        if (rule2) {
            DBusError merr;
            p_dbus_error_init(&merr);
            p_dbus_bus_add_match(conn, rule2, &merr);
            p_dbus_error_free(&merr);
            free(rule2);
        }
    }

    char *werr = NULL;
    bool waited = wait_portal_response(conn, &wctx, "org.freedesktop.portal.Desktop", req_path, NULL, &werr);
    free(werr);
    p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
    free(req_path);
    free(handle);
    close_private_session(conn);

    if (!waited) {
        free(wctx.first_uri);
        if (err_out) *err_out = rapier_strdup(PORTAL_CHOOSER_FAILED);
        return false;
    }
    if (wctx.code == 1) {
        free(wctx.first_uri);
        if (out_path) *out_path = rapier_strdup("");
        return true;
    }
    if (wctx.code != 0 || !wctx.has_first_uri) {
        free(wctx.first_uri);
        if (err_out) *err_out = rapier_strdup(PORTAL_CHOOSER_FAILED);
        return false;
    }
    char *decoded = decode_local_file_uri(wctx.first_uri);
    free(wctx.first_uri);
    if (!decoded) {
        if (err_out) *err_out = rapier_strdup(PORTAL_CHOOSER_FAILED);
        return false;
    }
    if (out_path) *out_path = decoded;
    else free(decoded);
    return true;
}

static bool iter_unwrap_u32(DBusMessageIter *it, uint32_t *out) {
    DBusMessageIter cur = *it;
    for (int depth = 0; depth < 8; depth++) {
        int t = p_dbus_message_iter_get_arg_type(&cur);
        if (t == 'u') {
            p_dbus_message_iter_get_basic(&cur, out);
            return true;
        }
        if (t != 'v') return false;
        DBusMessageIter sub;
        p_dbus_message_iter_recurse(&cur, &sub);
        cur = sub;
    }
    return false;
}

static bool query_openuri_version(DBusConnection *conn, const char *dest, uint32_t *out_ver, char **err_out) {
    DBusMessage *m = p_dbus_message_new_method_call(
        dest,
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.DBus.Properties",
        "Get");
    if (!m) {
        if (err_out) *err_out = rapier_strdup("failed to allocate message");
        return false;
    }
    const char *iface = "org.freedesktop.portal.OpenURI";
    const char *prop = "version";
    DBusMessageIter args;
    p_dbus_message_iter_init_append(m, &args);
    if (!p_dbus_message_iter_append_basic(&args, 's', &iface) ||
        !p_dbus_message_iter_append_basic(&args, 's', &prop)) {
        p_dbus_message_unref(m);
        if (err_out) *err_out = rapier_strdup("failed to build message");
        return false;
    }
    DBusError err;
    p_dbus_error_init(&err);
    DBusMessage *reply = p_dbus_connection_send_with_reply_and_block(conn, m, 2000, &err);
    p_dbus_message_unref(m);
    if (!reply) {
        if (err_out) *err_out = rapier_strdup(err.message ? err.message : (err.name ? err.name : "dbus error"));
        p_dbus_error_free(&err);
        return false;
    }
    p_dbus_error_free(&err);

    DBusMessageIter rit;
    uint32_t ver = 0;
    bool ok = p_dbus_message_iter_init(reply, &rit) && iter_unwrap_u32(&rit, &ver);
    p_dbus_message_unref(reply);
    if (!ok) {
        if (err_out) *err_out = rapier_strdup("invalid version property");
        return false;
    }
    *out_ver = ver;
    return true;
}

bool portal_attachment_open_available(void) {
    DBusError err;
    DBusConnection *conn = open_private_session(&err);
    if (!conn) {
        if (g_dbus_ok) p_dbus_error_free(&err);
        return false;
    }
    uint32_t ver = 0;
    bool ok = query_openuri_version(conn, "org.freedesktop.portal.Desktop", &ver, NULL) && ver >= 3;
    close_private_session(conn);
    return ok;
}

static char *query_name_owner(DBusConnection *conn, const char *bus_name, char **err_out) {
    DBusMessage *m = p_dbus_message_new_method_call(
        "org.freedesktop.DBus",
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
        "GetNameOwner");
    if (!m) {
        if (err_out) *err_out = rapier_strdup("failed to allocate message");
        return NULL;
    }
    DBusMessageIter args;
    p_dbus_message_iter_init_append(m, &args);
    if (!p_dbus_message_iter_append_basic(&args, 's', &bus_name)) {
        p_dbus_message_unref(m);
        if (err_out) *err_out = rapier_strdup("failed to build message");
        return NULL;
    }
    DBusError err;
    p_dbus_error_init(&err);
    DBusMessage *reply = p_dbus_connection_send_with_reply_and_block(conn, m, 2000, &err);
    p_dbus_message_unref(m);
    if (!reply) {
        if (err_out) *err_out = rapier_strdup(err.message ? err.message : (err.name ? err.name : "dbus error"));
        p_dbus_error_free(&err);
        return NULL;
    }
    p_dbus_error_free(&err);
    DBusMessageIter rit;
    char *owner = NULL;
    if (p_dbus_message_iter_init(reply, &rit) && p_dbus_message_iter_get_arg_type(&rit) == 's') {
        const char *s = NULL;
        p_dbus_message_iter_get_basic(&rit, &s);
        if (s && s[0] != '\0') owner = rapier_strdup(s);
    }
    p_dbus_message_unref(reply);
    if (!owner && err_out) *err_out = rapier_strdup("missing name owner");
    return owner;
}

AttachmentOutcome portal_open_attachment(int file_fd, const char *parent_window,
                                         const atomic_bool *cancelled) {
    AttachmentOutcome out = { false, false, NULL, false };
    if (cancelled && atomic_load_explicit(cancelled, memory_order_acquire)) {
        out.ok = true;
        out.opened = false;
        out.retain = false;
        return out;
    }

    DBusError err;
    DBusConnection *conn = open_private_session(&err);
    if (!conn) {
        out.error = rapier_strdup(g_dbus_ok && err.message ? err.message : "session bus unavailable");
        if (g_dbus_ok) p_dbus_error_free(&err);
        return out;
    }

    char *peer = query_name_owner(conn, "org.freedesktop.portal.Desktop", &out.error);
    if (!peer || strchr(peer, '\'') != NULL) {
        if (!out.error) out.error = rapier_strdup("invalid portal owner");
        free(peer);
        close_private_session(conn);
        return out;
    }

    uint32_t ver = 0;
    if (!query_openuri_version(conn, peer, &ver, &out.error)) {
        free(peer);
        close_private_session(conn);
        return out;
    }
    if (ver < 3) {
        free(peer);
        close_private_session(conn);
        out.error = rapier_strdup("the attachment app chooser is unavailable");
        return out;
    }

    char *sender = sanitize_sender(p_dbus_bus_get_unique_name(conn));
    char rhex[33];
    rapier_random_hex(16, rhex);
    char *token = rapier_fmt("rapier%s", rhex);
    char *handle = rapier_fmt("/org/freedesktop/portal/desktop/request/%s/%s", sender ? sender : "", token ? token : "");
    char *rule = rapier_fmt("type='signal',sender='%s',interface='org.freedesktop.portal.Request',member='Response',path='%s'",
                            peer, handle ? handle : "");
    free(sender);
    if (!token || !handle || !rule) {
        free(token);
        free(handle);
        free(rule);
        free(peer);
        close_private_session(conn);
        out.error = rapier_strdup("out of memory");
        return out;
    }

    ResponseWaitCtx wctx;
    memset(&wctx, 0, sizeof(wctx));
    wctx.path1 = handle;
    wctx.expected_sender = peer;

    if (!p_dbus_connection_add_filter(conn, portal_response_filter, &wctx, NULL)) {
        free(token);
        free(handle);
        free(rule);
        free(peer);
        close_private_session(conn);
        out.error = rapier_strdup("failed to add dbus filter");
        return out;
    }

    p_dbus_error_init(&err);
    p_dbus_bus_add_match(conn, rule, &err);
    free(rule);
    if (p_dbus_error_is_set(&err)) {
        out.error = rapier_strdup(err.message ? err.message : "failed to add match rule");
        p_dbus_error_free(&err);
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(token);
        free(handle);
        free(peer);
        free(wctx.first_uri);
        close_private_session(conn);
        return out;
    }

    DBusMessage *call = p_dbus_message_new_method_call(
        peer,
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.OpenURI",
        "OpenFile");
    if (!call) {
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(token);
        free(handle);
        free(peer);
        free(wctx.first_uri);
        close_private_session(conn);
        out.error = rapier_strdup("failed to allocate message");
        return out;
    }

    const char *parent_s = parent_window ? parent_window : "";
    DBusMessageIter args;
    DBusMessageIter dict;
    p_dbus_message_iter_init_append(call, &args);
    bool built = p_dbus_message_iter_append_basic(&args, 's', &parent_s) &&
                 p_dbus_message_iter_append_basic(&args, 'h', &file_fd) &&
                 p_dbus_message_iter_open_container(&args, 'a', "{sv}", &dict);
    if (built) {
        built = dict_append_str(&dict, "handle_token", token) &&
                dict_append_bool(&dict, "ask", true) &&
                dict_append_bool(&dict, "writable", false);
        if (!p_dbus_message_iter_close_container(&args, &dict)) built = false;
    }
    free(token);

    if (!built) {
        p_dbus_message_unref(call);
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(handle);
        free(peer);
        free(wctx.first_uri);
        close_private_session(conn);
        out.error = rapier_strdup("failed to marshal attachment request");
        return out;
    }

    if (cancelled && atomic_load_explicit(cancelled, memory_order_acquire)) {
        p_dbus_message_unref(call);
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(handle);
        free(peer);
        free(wctx.first_uri);
        close_private_session(conn);
        out.ok = true;
        out.opened = false;
        out.retain = false;
        return out;
    }

    out.retain = true;

    p_dbus_error_init(&err);
    DBusMessage *reply = p_dbus_connection_send_with_reply_and_block(conn, call, 2000, &err);
    p_dbus_message_unref(call);
    if (!reply) {
        out.error = rapier_strdup(err.message ? err.message : (err.name ? err.name : "attachment open failed"));
        p_dbus_error_free(&err);
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(handle);
        free(peer);
        free(wctx.first_uri);
        close_private_session(conn);
        return out;
    }
    p_dbus_error_free(&err);

    char *req_path = NULL;
    DBusMessageIter rit;
    if (p_dbus_message_iter_init(reply, &rit) && p_dbus_message_iter_get_arg_type(&rit) == 'o') {
        const char *rp = NULL;
        p_dbus_message_iter_get_basic(&rit, &rp);
        if (rp) req_path = rapier_strdup(rp);
    }
    p_dbus_message_unref(reply);

    if (!req_path || strcmp(req_path, handle) != 0) {
        if (req_path && req_path[0] == '/') {
            (void)call_request_close(conn, peer, req_path, 2000);
        }
        p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
        free(req_path);
        free(handle);
        free(peer);
        free(wctx.first_uri);
        close_private_session(conn);
        out.error = rapier_strdup("the attachment chooser changed its request");
        return out;
    }
    free(req_path);

    char *werr = NULL;
    bool waited = wait_portal_response(conn, &wctx, peer, handle, cancelled, &werr);
    p_dbus_connection_remove_filter(conn, portal_response_filter, &wctx);
    free(handle);
    free(peer);
    free(wctx.first_uri);
    close_private_session(conn);

    if (!waited) {
        out.error = werr ? werr : rapier_strdup("the portal closed without an answer");
        return out;
    }
    free(werr);

    if (wctx.code == 0) {
        out.ok = true;
        out.opened = true;
        out.retain = true;
    } else if (wctx.code == 1) {
        out.ok = true;
        out.opened = false;
        out.retain = false;
    } else if (wctx.code == 2) {
        out.ok = false;
        out.opened = false;
        out.retain = false;
        out.error = rapier_strdup("the attachment app chooser failed");
    } else {
        out.ok = false;
        out.opened = false;
        out.retain = true;
        out.error = rapier_strdup("the attachment app chooser returned an unknown response");
    }
    return out;
}

static bool try_dbus_notify(const char *summary, const char *body) {
    DBusError err;
    DBusConnection *conn = open_private_session(&err);
    if (!conn) {
        if (g_dbus_ok) p_dbus_error_free(&err);
        return false;
    }
    DBusMessage *m = p_dbus_message_new_method_call(
        "org.freedesktop.Notifications",
        "/org/freedesktop/Notifications",
        "org.freedesktop.Notifications",
        "Notify");
    if (!m) {
        close_private_session(conn);
        return false;
    }
    const char *app_name = "Rapier";
    uint32_t replaces_id = 0;
    const char *app_icon = "rapier";
    const char *sum_s = summary ? summary : "";
    const char *body_s = body ? body : "";
    int32_t expire_timeout = 0;

    DBusMessageIter args;
    DBusMessageIter actions;
    DBusMessageIter hints;
    p_dbus_message_iter_init_append(m, &args);
    bool built = p_dbus_message_iter_append_basic(&args, 's', &app_name) &&
                 p_dbus_message_iter_append_basic(&args, 'u', &replaces_id) &&
                 p_dbus_message_iter_append_basic(&args, 's', &app_icon) &&
                 p_dbus_message_iter_append_basic(&args, 's', &sum_s) &&
                 p_dbus_message_iter_append_basic(&args, 's', &body_s);
    if (built) {
        if (!p_dbus_message_iter_open_container(&args, 'a', "s", &actions) ||
            !p_dbus_message_iter_close_container(&args, &actions)) {
            built = false;
        }
    }
    if (built) {
        if (!p_dbus_message_iter_open_container(&args, 'a', "{sv}", &hints) ||
            !p_dbus_message_iter_close_container(&args, &hints)) {
            built = false;
        }
    }
    if (built) {
        if (!p_dbus_message_iter_append_basic(&args, 'i', &expire_timeout)) built = false;
    }
    if (!built) {
        p_dbus_message_unref(m);
        close_private_session(conn);
        return false;
    }
    p_dbus_error_init(&err);
    DBusMessage *reply = p_dbus_connection_send_with_reply_and_block(conn, m, 3000, &err);
    p_dbus_message_unref(m);
    bool ok = (reply != NULL && !p_dbus_error_is_set(&err));
    if (reply) p_dbus_message_unref(reply);
    p_dbus_error_free(&err);
    close_private_session(conn);
    return ok;
}

static bool spawn_detached_dialog(const char *exe, char *const argv[]) {
    int pfd[2];
    if (pipe2(pfd, O_CLOEXEC) != 0) return false;

    pid_t mid = fork();
    if (mid < 0) {
        close(pfd[0]);
        close(pfd[1]);
        return false;
    }
    if (mid == 0) {
        close(pfd[0]);
        pid_t grand = fork();
        if (grand < 0) {
            uint8_t fail = 1;
            ssize_t wr = write(pfd[1], &fail, 1);
            (void)wr;
            _exit(1);
        }
        if (grand == 0) {
            (void)setpgid(0, 0);
            int devnull = open("/dev/null", O_RDWR);
            if (devnull >= 0) {
                (void)dup2(devnull, STDIN_FILENO);
                (void)dup2(devnull, STDOUT_FILENO);
                (void)dup2(devnull, STDERR_FILENO);
                if (devnull > 2) close(devnull);
            }
            execv(exe, argv);
            uint8_t fail = 1;
            ssize_t wr = write(pfd[1], &fail, 1);
            (void)wr;
            _exit(127);
        }
        _exit(0);
    }

    close(pfd[1]);
    int status = 0;
    while (waitpid(mid, &status, 0) < 0 && errno == EINTR) {}
    uint8_t err_byte = 0;
    ssize_t rd;
    do {
        rd = read(pfd[0], &err_byte, 1);
    } while (rd < 0 && errno == EINTR);
    close(pfd[0]);
    return (rd == 0);
}

void portal_tell(const char *summary, const char *body) {
    if (try_dbus_notify(summary, body)) return;
    char *text = rapier_fmt("%s\n\n%s", summary ? summary : "", body ? body : "");
    if (!text) return;

    char *zpath = rapier_which("zenity");
    if (zpath) {
        char *argv[] = {
            zpath,
            (char *)"--error",
            (char *)"--title=Rapier",
            (char *)"--no-markup",
            (char *)"--text",
            text,
            NULL
        };
        bool ok = spawn_detached_dialog(zpath, argv);
        free(zpath);
        if (ok) {
            free(text);
            return;
        }
    }

    char *kpath = rapier_which("kdialog");
    if (kpath) {
        char *argv[] = {
            kpath,
            (char *)"--title",
            (char *)"Rapier",
            (char *)"--error",
            text,
            NULL
        };
        bool ok = spawn_detached_dialog(kpath, argv);
        free(kpath);
        if (ok) {
            free(text);
            return;
        }
    }

    char *xpath = rapier_which("xmessage");
    if (xpath) {
        char *argv[] = {
            xpath,
            (char *)"-center",
            (char *)"-title",
            (char *)"Rapier",
            text,
            NULL
        };
        (void)spawn_detached_dialog(xpath, argv);
        free(xpath);
    }
    free(text);
}

typedef struct X11Display X11Display;
typedef unsigned long X11Window;
typedef unsigned long X11Atom;

typedef struct {
    int type;
    X11Display *display;
    unsigned long resourceid;
    unsigned long serial;
    unsigned char error_code;
    unsigned char request_code;
    unsigned char minor_code;
} X11ErrorEvent;

typedef int (*X11ErrorHandler)(X11Display *display, X11ErrorEvent *event);

typedef struct {
    int x;
    int y;
    int width;
    int height;
    int border_width;
    int depth;
    void *visual;
    X11Window root;
    int c_class;
    int bit_gravity;
    int win_gravity;
    int backing_store;
    unsigned long backing_planes;
    unsigned long backing_pixel;
    int save_under;
    unsigned long colormap;
    int map_installed;
    int map_state;
    long all_event_masks;
    long your_event_mask;
    long do_not_propagate_mask;
    int override_redirect;
    void *screen;
} X11WindowAttributes;

#define X11_XA_CARDINAL ((X11Atom)6)
#define X11_XA_STRING ((X11Atom)31)
#define X11_XA_WM_CLASS ((X11Atom)67)
#define X11_IS_VIEWABLE 2

static pthread_once_t g_x11_once = PTHREAD_ONCE_INIT;
static pthread_mutex_t g_x11_mu = PTHREAD_MUTEX_INITIALIZER;
static bool g_x11_ok = false;

static X11Display *(*p_XOpenDisplay)(const char *display_name);
static int (*p_XCloseDisplay)(X11Display *display);
static X11Window (*p_XDefaultRootWindow)(X11Display *display);
static X11Atom (*p_XInternAtom)(X11Display *display, const char *atom_name, int only_if_exists);
static int (*p_XGetWindowProperty)(X11Display *display, X11Window w, X11Atom property,
                                   long long_offset, long long_length, int delete_prop,
                                   X11Atom req_type, X11Atom *actual_type_return,
                                   int *actual_format_return, unsigned long *nitems_return,
                                   unsigned long *bytes_after_return, unsigned char **prop_return);
static int (*p_XGetWindowAttributes)(X11Display *display, X11Window w, X11WindowAttributes *attrs);
static int (*p_XQueryTree)(X11Display *display, X11Window w, X11Window *root_return,
                           X11Window *parent_return, X11Window **children_return,
                           unsigned int *nchildren_return);
static int (*p_XGetInputFocus)(X11Display *display, X11Window *focus_return, int *revert_to_return);
static X11ErrorHandler (*p_XSetErrorHandler)(X11ErrorHandler handler);
static int (*p_XFree)(void *data);

static void init_x11_once(void) {
    void *lib = dlopen("libX11.so.6", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return;
    if (!load_fn(lib, "XOpenDisplay", &p_XOpenDisplay) ||
        !load_fn(lib, "XCloseDisplay", &p_XCloseDisplay) ||
        !load_fn(lib, "XDefaultRootWindow", &p_XDefaultRootWindow) ||
        !load_fn(lib, "XInternAtom", &p_XInternAtom) ||
        !load_fn(lib, "XGetWindowProperty", &p_XGetWindowProperty) ||
        !load_fn(lib, "XGetWindowAttributes", &p_XGetWindowAttributes) ||
        !load_fn(lib, "XQueryTree", &p_XQueryTree) ||
        !load_fn(lib, "XGetInputFocus", &p_XGetInputFocus) ||
        !load_fn(lib, "XSetErrorHandler", &p_XSetErrorHandler) ||
        !load_fn(lib, "XFree", &p_XFree)) {
        return;
    }
    g_x11_ok = true;
}

static int noop_x11_error_handler(X11Display *dpy, X11ErrorEvent *ev) {
    (void)dpy;
    (void)ev;
    return 0;
}

static bool wm_class_has_rapier(const unsigned char *data, size_t len) {
    size_t start = 0;
    for (size_t i = 0; i <= len; i++) {
        if (i == len || data[i] == '\0') {
            size_t seg_len = i - start;
            if (seg_len == 6 && memcmp(data + start, "rapier", 6) == 0) return true;
            start = i + 1;
        }
    }
    return false;
}

static bool x11_window_owned(X11Display *dpy, X11Atom pid_atom, X11Window w, uint32_t pid) {
    X11Atom actual_type = 0;
    int actual_fmt = 0;
    unsigned long nitems = 0;
    unsigned long bytes_after = 0;
    unsigned char *prop = NULL;

    bool pid_ok = false;
    if (p_XGetWindowProperty(dpy, w, pid_atom, 0, 1, 0, X11_XA_CARDINAL,
                             &actual_type, &actual_fmt, &nitems, &bytes_after, &prop) == 0) {
        if (prop && actual_type == X11_XA_CARDINAL && actual_fmt == 32 && nitems >= 1) {
            unsigned long raw_val = 0;
            memcpy(&raw_val, prop, sizeof(unsigned long));
            pid_ok = ((uint32_t)raw_val == pid);
        }
    }
    if (prop) p_XFree(prop);
    if (!pid_ok) return false;

    prop = NULL;
    actual_type = 0;
    actual_fmt = 0;
    nitems = 0;
    bytes_after = 0;
    bool class_ok = false;
    if (p_XGetWindowProperty(dpy, w, X11_XA_WM_CLASS, 0, 64, 0, X11_XA_STRING,
                             &actual_type, &actual_fmt, &nitems, &bytes_after, &prop) == 0) {
        if (prop && actual_type == X11_XA_STRING && actual_fmt == 8) {
            class_ok = wm_class_has_rapier(prop, (size_t)nitems);
        }
    }
    if (prop) p_XFree(prop);
    if (!class_ok) return false;

    X11WindowAttributes attrs;
    memset(&attrs, 0, sizeof(attrs));
    if (p_XGetWindowAttributes(dpy, w, &attrs) == 0) return false;
    return attrs.map_state == X11_IS_VIEWABLE;
}

char *portal_x11_parent(uint32_t pid) {
    pthread_once(&g_x11_once, init_x11_once);
    if (!g_x11_ok) return rapier_strdup("");

    pthread_mutex_lock(&g_x11_mu);
    X11Display *dpy = p_XOpenDisplay(NULL);
    if (!dpy) {
        pthread_mutex_unlock(&g_x11_mu);
        return rapier_strdup("");
    }
    X11ErrorHandler prev_handler = p_XSetErrorHandler(noop_x11_error_handler);

    X11Window root = p_XDefaultRootWindow(dpy);
    X11Atom pid_atom = p_XInternAtom(dpy, "_NET_WM_PID", 0);
    if (pid_atom == 0) {
        p_XSetErrorHandler(prev_handler);
        p_XCloseDisplay(dpy);
        pthread_mutex_unlock(&g_x11_mu);
        return rapier_strdup("");
    }

    X11Window *found = NULL;
    size_t found_len = 0;
    size_t found_cap = 0;

    X11Window r_ret = 0;
    X11Window p_ret = 0;
    X11Window *tops = NULL;
    unsigned int ntops = 0;
    if (p_XQueryTree(dpy, root, &r_ret, &p_ret, &tops, &ntops) != 0 && tops) {
        for (unsigned int i = 0; i < ntops; i++) {
            X11Window top = tops[i];
            if (x11_window_owned(dpy, pid_atom, top, pid)) {
                if (found_len == found_cap) {
                    size_t nc = found_cap ? found_cap * 2 : 8;
                    X11Window *nf = (X11Window *)realloc(found, nc * sizeof(X11Window));
                    if (nf) {
                        found = nf;
                        found_cap = nc;
                    }
                }
                if (found_len < found_cap) found[found_len++] = top;
            } else {
                X11Window cr = 0;
                X11Window cp = 0;
                X11Window *children = NULL;
                unsigned int nchildren = 0;
                if (p_XQueryTree(dpy, top, &cr, &cp, &children, &nchildren) != 0 && children) {
                    for (unsigned int j = 0; j < nchildren; j++) {
                        if (x11_window_owned(dpy, pid_atom, children[j], pid)) {
                            if (found_len == found_cap) {
                                size_t nc = found_cap ? found_cap * 2 : 8;
                                X11Window *nf = (X11Window *)realloc(found, nc * sizeof(X11Window));
                                if (nf) {
                                    found = nf;
                                    found_cap = nc;
                                }
                            }
                            if (found_len < found_cap) found[found_len++] = children[j];
                        }
                    }
                }
                if (children) p_XFree(children);
            }
        }
    }
    if (tops) p_XFree(tops);

    X11Window chosen = 0;
    X11Window focus = 0;
    int revert_to = 0;
    if (found_len > 0 && p_XGetInputFocus(dpy, &focus, &revert_to) != 0 && focus != 0 && focus != 1) {
        X11Window w = focus;
        for (int step = 0; step < 4; step++) {
            for (size_t k = 0; k < found_len; k++) {
                if (found[k] == w) {
                    chosen = w;
                    break;
                }
            }
            if (chosen != 0) break;
            X11Window qr = 0;
            X11Window qp = 0;
            X11Window *qch = NULL;
            unsigned int qn = 0;
            int qok = p_XQueryTree(dpy, w, &qr, &qp, &qch, &qn);
            if (qch) p_XFree(qch);
            if (qok == 0 || qp == 0) break;
            w = qp;
        }
    }
    if (chosen == 0 && found_len > 0) {
        chosen = found[0];
    }
    free(found);

    p_XSetErrorHandler(prev_handler);
    p_XCloseDisplay(dpy);
    pthread_mutex_unlock(&g_x11_mu);

    if (chosen != 0) {
        return rapier_fmt("x11:%lx", (unsigned long)chosen);
    }
    return rapier_strdup("");
}

static bool desktop_of(const char *key, uint32_t number, DesktopSetting *out) {
    if (!key) return false;
    if (strcmp(key, "color-scheme") == 0) {
        if (number == 1) {
            out->kind = DESKTOP_DARK;
            out->enabled = true;
            return true;
        }
        if (number == 2) {
            out->kind = DESKTOP_DARK;
            out->enabled = false;
            return true;
        }
        return false;
    }
    if (strcmp(key, "contrast") == 0) {
        out->kind = DESKTOP_CONTRAST;
        out->enabled = (number == 1);
        return true;
    }
    return false;
}

static void ascii_lower_inplace(char *s) {
    for (; *s; s++) {
        if (*s >= 'A' && *s <= 'Z') *s = (char)(*s - 'A' + 'a');
    }
}

static bool str_ends_with(const char *s, const char *suffix) {
    size_t ls = strlen(s);
    size_t lsf = strlen(suffix);
    return ls >= lsf && memcmp(s + ls - lsf, suffix, lsf) == 0;
}

static bool str_starts_with(const char *s, const char *prefix) {
    size_t lp = strlen(prefix);
    return strncmp(s, prefix, lp) == 0;
}

static char *run_gsettings_get(const char *schema, const char *key) {
    int pfd[2];
    if (pipe2(pfd, O_CLOEXEC) != 0) return NULL;
    pid_t pid = fork();
    if (pid < 0) {
        close(pfd[0]);
        close(pfd[1]);
        return NULL;
    }
    if (pid == 0) {
        close(pfd[0]);
        int devnull = open("/dev/null", O_RDWR);
        if (devnull >= 0) {
            (void)dup2(devnull, STDIN_FILENO);
            (void)dup2(devnull, STDERR_FILENO);
            if (devnull > 2) close(devnull);
        }
        (void)dup2(pfd[1], STDOUT_FILENO);
        if (pfd[1] > 2) close(pfd[1]);
        execlp("gsettings", "gsettings", "get", schema, key, (char *)NULL);
        _exit(127);
    }
    close(pfd[1]);
    Buf out;
    buf_init(&out);
    uint8_t chunk[256];
    for (;;) {
        ssize_t n = read(pfd[0], chunk, sizeof(chunk));
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (n == 0) break;
        if (!buf_push_bytes(&out, chunk, (size_t)n)) break;
        if (out.len > 4096) break;
    }
    close(pfd[0]);
    int status = 0;
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        buf_free(&out);
        return NULL;
    }
    char *raw = buf_detach(&out);
    if (!raw) return NULL;
    size_t s = 0;
    size_t e = strlen(raw);
    while (s < e && isspace((unsigned char)raw[s])) s++;
    while (e > s && isspace((unsigned char)raw[e - 1])) e--;
    while (s < e && raw[s] == '\'') s++;
    while (e > s && raw[e - 1] == '\'') e--;
    char *trimmed = rapier_strndup(raw + s, e - s);
    free(raw);
    if (trimmed) ascii_lower_inplace(trimmed);
    return trimmed;
}

static bool fallback_dark_setting(bool *out_dark) {
    const char *env = getenv("GTK_THEME");
    if (env) {
        char *low = rapier_strdup(env);
        if (low) {
            ascii_lower_inplace(low);
            if (str_ends_with(low, ":dark")) {
                free(low);
                *out_dark = true;
                return true;
            }
            if (low[0] != '\0') {
                *out_dark = str_ends_with(low, "-dark");
                free(low);
                return true;
            }
            free(low);
        }
    }
    char *cs = run_gsettings_get("org.gnome.desktop.interface", "color-scheme");
    if (cs) {
        if (strcmp(cs, "prefer-dark") == 0) {
            free(cs);
            *out_dark = true;
            return true;
        }
        if (strcmp(cs, "prefer-light") == 0) {
            free(cs);
            *out_dark = false;
            return true;
        }
        free(cs);
    }
    char *gt = run_gsettings_get("org.gnome.desktop.interface", "gtk-theme");
    if (gt) {
        *out_dark = str_ends_with(gt, "-dark");
        free(gt);
        return true;
    }
    return false;
}

static bool fallback_contrast_setting(bool *out_contrast) {
    const char *env = getenv("GTK_THEME");
    if (env && env[0] != '\0') {
        char *low = rapier_strdup(env);
        if (low) {
            ascii_lower_inplace(low);
            *out_contrast = str_starts_with(low, "highcontrast");
            free(low);
            return true;
        }
    }
    char *hc = run_gsettings_get("org.gnome.desktop.a11y.interface", "high-contrast");
    if (hc) {
        bool is_true = (strcmp(hc, "true") == 0);
        free(hc);
        if (is_true) {
            *out_contrast = true;
            return true;
        }
    }
    char *gt = run_gsettings_get("org.gnome.desktop.interface", "gtk-theme");
    if (gt) {
        *out_contrast = str_starts_with(gt, "highcontrast");
        free(gt);
        return true;
    }
    return false;
}

typedef struct {
    PortalDesktopCallback cb;
    void *userdata;
    atomic_bool spoke[2];
    atomic_int refs;
} WatchDesktopState;

static WatchDesktopState *watch_state_retain(WatchDesktopState *st) {
    atomic_fetch_add_explicit(&st->refs, 1, memory_order_relaxed);
    return st;
}

static void watch_state_release(WatchDesktopState *st) {
    if (atomic_fetch_sub_explicit(&st->refs, 1, memory_order_acq_rel) == 1) {
        free(st);
    }
}

static int desktop_slot(DesktopSettingKind kind) {
    return kind == DESKTOP_DARK ? 0 : 1;
}

static void *watch_fallback_thread(void *arg) {
    WatchDesktopState *st = (WatchDesktopState *)arg;
    bool dark = false;
    if (fallback_dark_setting(&dark)) {
        DesktopSetting s = { DESKTOP_DARK, dark };
        if (!atomic_load_explicit(&st->spoke[desktop_slot(s.kind)], memory_order_seq_cst)) {
            st->cb(s, st->userdata);
        }
    }
    bool contrast = false;
    if (fallback_contrast_setting(&contrast)) {
        DesktopSetting s = { DESKTOP_CONTRAST, contrast };
        if (!atomic_load_explicit(&st->spoke[desktop_slot(s.kind)], memory_order_seq_cst)) {
            st->cb(s, st->userdata);
        }
    }
    watch_state_release(st);
    return NULL;
}

static void *watch_portal_read_thread(void *arg) {
    WatchDesktopState *st = (WatchDesktopState *)arg;
    DBusError err;
    DBusConnection *conn = open_private_session(&err);
    if (!conn) {
        if (g_dbus_ok) p_dbus_error_free(&err);
        watch_state_release(st);
        return NULL;
    }
    const char *keys[2] = { "color-scheme", "contrast" };
    const char *ns = "org.freedesktop.appearance";
    for (size_t i = 0; i < 2; i++) {
        DBusMessage *m = p_dbus_message_new_method_call(
            "org.freedesktop.portal.Desktop",
            "/org/freedesktop/portal/desktop",
            "org.freedesktop.portal.Settings",
            "Read");
        if (!m) continue;
        DBusMessageIter args;
        p_dbus_message_iter_init_append(m, &args);
        const char *k = keys[i];
        if (!p_dbus_message_iter_append_basic(&args, 's', &ns) ||
            !p_dbus_message_iter_append_basic(&args, 's', &k)) {
            p_dbus_message_unref(m);
            continue;
        }
        p_dbus_error_init(&err);
        DBusMessage *reply = p_dbus_connection_send_with_reply_and_block(conn, m, 10000, &err);
        p_dbus_message_unref(m);
        if (reply && !p_dbus_error_is_set(&err)) {
            DBusMessageIter rit;
            uint32_t num = 0;
            DesktopSetting setting;
            if (p_dbus_message_iter_init(reply, &rit) &&
                iter_unwrap_u32(&rit, &num) &&
                desktop_of(k, num, &setting)) {
                atomic_store_explicit(&st->spoke[desktop_slot(setting.kind)], true, memory_order_seq_cst);
                st->cb(setting, st->userdata);
            }
        }
        if (reply) p_dbus_message_unref(reply);
        p_dbus_error_free(&err);
    }
    close_private_session(conn);
    watch_state_release(st);
    return NULL;
}

static int settings_signal_filter(DBusConnection *conn, DBusMessage *msg, void *user_data) {
    (void)conn;
    WatchDesktopState *st = (WatchDesktopState *)user_data;
    if (!p_dbus_message_is_signal(msg, "org.freedesktop.portal.Settings", "SettingChanged")) {
        return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    }
    const char *mpath = p_dbus_message_get_path(msg);
    if (!mpath || strcmp(mpath, "/org/freedesktop/portal/desktop") != 0) {
        return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    }
    DBusMessageIter it;
    if (!p_dbus_message_iter_init(msg, &it) || p_dbus_message_iter_get_arg_type(&it) != 's') {
        return DBUS_HANDLER_RESULT_HANDLED;
    }
    const char *ns = NULL;
    p_dbus_message_iter_get_basic(&it, &ns);
    if (!ns || strcmp(ns, "org.freedesktop.appearance") != 0) {
        return DBUS_HANDLER_RESULT_HANDLED;
    }
    if (!p_dbus_message_iter_next(&it) || p_dbus_message_iter_get_arg_type(&it) != 's') {
        return DBUS_HANDLER_RESULT_HANDLED;
    }
    const char *key = NULL;
    p_dbus_message_iter_get_basic(&it, &key);
    if (!p_dbus_message_iter_next(&it)) {
        return DBUS_HANDLER_RESULT_HANDLED;
    }
    uint32_t num = 0;
    DesktopSetting setting;
    if (iter_unwrap_u32(&it, &num) && desktop_of(key, num, &setting)) {
        atomic_store_explicit(&st->spoke[desktop_slot(setting.kind)], true, memory_order_seq_cst);
        st->cb(setting, st->userdata);
    }
    return DBUS_HANDLER_RESULT_HANDLED;
}

static void *watch_portal_listen_thread(void *arg) {
    WatchDesktopState *st = (WatchDesktopState *)arg;
    DBusError err;
    DBusConnection *conn = open_private_session(&err);
    if (!conn) {
        if (g_dbus_ok) p_dbus_error_free(&err);
        watch_state_release(st);
        return NULL;
    }
    if (!p_dbus_connection_add_filter(conn, settings_signal_filter, st, NULL)) {
        close_private_session(conn);
        watch_state_release(st);
        return NULL;
    }
    p_dbus_error_init(&err);
    p_dbus_bus_add_match(
        conn,
        "type='signal',interface='org.freedesktop.portal.Settings',member='SettingChanged',path='/org/freedesktop/portal/desktop'",
        &err);
    if (p_dbus_error_is_set(&err)) {
        p_dbus_error_free(&err);
        p_dbus_connection_remove_filter(conn, settings_signal_filter, st);
        close_private_session(conn);
        watch_state_release(st);
        return NULL;
    }
    p_dbus_connection_flush(conn);

    pthread_t read_tid;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    WatchDesktopState *read_ref = watch_state_retain(st);
    if (pthread_create(&read_tid, &attr, watch_portal_read_thread, read_ref) != 0) {
        watch_state_release(read_ref);
    }
    pthread_attr_destroy(&attr);

    while (p_dbus_connection_read_write_dispatch(conn, -1)) {}

    p_dbus_connection_remove_filter(conn, settings_signal_filter, st);
    close_private_session(conn);
    watch_state_release(st);
    return NULL;
}

void portal_watch_desktop(PortalDesktopCallback cb, void *userdata) {
    if (!cb) return;
    WatchDesktopState *st = (WatchDesktopState *)calloc(1, sizeof(WatchDesktopState));
    if (!st) return;
    st->cb = cb;
    st->userdata = userdata;
    atomic_init(&st->spoke[0], false);
    atomic_init(&st->spoke[1], false);
    atomic_init(&st->refs, 2);

    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);

    pthread_t t1;
    if (pthread_create(&t1, &attr, watch_fallback_thread, st) != 0) {
        watch_state_release(st);
    }
    pthread_t t2;
    if (pthread_create(&t2, &attr, watch_portal_listen_thread, st) != 0) {
        watch_state_release(st);
    }
    pthread_attr_destroy(&attr);
}
