#define _GNU_SOURCE

#include "portal.h"
#include "buf.h"
#include "json.h"
#include "sha256.h"

#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static pid_t g_fixture_pid = -1;

static void kill_fixture(void) {
    if (g_fixture_pid > 0) {
        (void)kill(g_fixture_pid, SIGKILL);
        int status = 0;
        while (waitpid(g_fixture_pid, &status, 0) < 0 && errno == EINTR) {}
        g_fixture_pid = -1;
    }
}

static void fail_check(const char *msg, int line) {
    fprintf(stderr, "attachment-portal-check failed at line %d: %s\n", line, msg);
    kill_fixture();
    exit(1);
}

#define CHECK(cond, msg) do { if (!(cond)) fail_check((msg), __LINE__); } while (0)

static uint64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
}

static bool write_bytes_file(const char *path, const void *data, size_t len) {
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0666);
    if (fd < 0) return false;
    const uint8_t *p = (const uint8_t *)data;
    size_t at = 0;
    while (at < len) {
        ssize_t n = write(fd, p + at, len - at);
        if (n < 0) {
            if (errno == EINTR) continue;
            close(fd);
            return false;
        }
        if (n == 0) {
            close(fd);
            return false;
        }
        at += (size_t)n;
    }
    close(fd);
    return true;
}

static bool write_text_in(const char *root, const char *name, const char *text) {
    char *p = rapier_path_join(root, name);
    if (!p) return false;
    bool ok = write_bytes_file(p, text, strlen(text));
    free(p);
    return ok;
}

static JsonValue *read_logs(const char *root) {
    JsonValue *arr = json_new_array();
    if (!arr) return NULL;
    char *p = rapier_path_join(root, "requests.jsonl");
    if (!p) return arr;
    size_t len = 0;
    uint8_t *raw = rapier_read_file(p, &len);
    free(p);
    if (!raw) return arr;

    size_t start = 0;
    for (size_t i = 0; i <= len; i++) {
        if (i == len || raw[i] == '\n') {
            if (i > start) {
                JsonValue *v = json_parse((const char *)(raw + start), i - start, NULL);
                if (v) {
                    if (!json_array_push(arr, v)) json_free(v);
                }
            }
            start = i + 1;
        }
    }
    free(raw);
    return arr;
}

static size_t count_log_method(const char *root, const char *method) {
    JsonValue *logs = read_logs(root);
    if (!logs) return 0;
    size_t n = json_array_len(logs);
    size_t c = 0;
    for (size_t i = 0; i < n; i++) {
        const char *m = json_get_str(json_array_get(logs, i), "method");
        if (m && strcmp(m, method) == 0) c++;
    }
    json_free(logs);
    return c;
}

static JsonValue *find_last_log_method(const char *root, const char *method) {
    JsonValue *logs = read_logs(root);
    if (!logs) return NULL;
    size_t n = json_array_len(logs);
    JsonValue *found = NULL;
    for (size_t i = n; i > 0; i--) {
        const JsonValue *item = json_array_get(logs, i - 1);
        const char *m = json_get_str(item, "method");
        if (m && strcmp(m, method) == 0) {
            found = json_clone(item);
            break;
        }
    }
    json_free(logs);
    return found;
}

static bool has_log_entry(const char *root, const char *method, const char *handle,
                          const char *bool_key, bool has_bool_check, bool expected_bool) {
    JsonValue *logs = read_logs(root);
    if (!logs) return false;
    size_t n = json_array_len(logs);
    bool match = false;
    for (size_t i = 0; i < n; i++) {
        const JsonValue *item = json_array_get(logs, i);
        const char *m = json_get_str(item, "method");
        const char *h = json_get_str(item, "handle");
        if (m && strcmp(m, method) == 0 && h && strcmp(h, handle) == 0) {
            if (has_bool_check) {
                const JsonValue *bv = json_get(item, bool_key);
                if (bv && bv->type == JSON_BOOL && bv->u.b == expected_bool) {
                    match = true;
                    break;
                }
            } else {
                match = true;
                break;
            }
        }
    }
    json_free(logs);
    return match;
}

typedef struct {
    int fd;
    const char *parent;
    const atomic_bool *cancelled;
    pthread_mutex_t mu;
    pthread_cond_t cv;
    bool done;
    AttachmentOutcome outcome;
} AsyncOpenCall;

static void *async_open_worker(void *arg) {
    AsyncOpenCall *c = (AsyncOpenCall *)arg;
    AttachmentOutcome res = portal_open_attachment(c->fd, c->parent, c->cancelled);
    pthread_mutex_lock(&c->mu);
    c->outcome = res;
    c->done = true;
    pthread_cond_signal(&c->cv);
    pthread_mutex_unlock(&c->mu);
    return NULL;
}

static void start_async_open(AsyncOpenCall *c, pthread_t *tid, int fd, const char *parent, const atomic_bool *cancelled) {
    memset(c, 0, sizeof(*c));
    c->fd = fd;
    c->parent = parent;
    c->cancelled = cancelled;
    pthread_mutex_init(&c->mu, NULL);
    pthread_condattr_t cattr;
    pthread_condattr_init(&cattr);
    pthread_condattr_setclock(&cattr, CLOCK_MONOTONIC);
    pthread_cond_init(&c->cv, &cattr);
    pthread_condattr_destroy(&cattr);
    CHECK(pthread_create(tid, NULL, async_open_worker, c) == 0, "pthread_create failed");
}

static AttachmentOutcome finish_async_open(AsyncOpenCall *c, pthread_t tid, uint64_t timeout_ms) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    ts.tv_sec += (time_t)(timeout_ms / 1000ULL);
    ts.tv_nsec += (long)((timeout_ms % 1000ULL) * 1000000ULL);
    if (ts.tv_nsec >= 1000000000L) {
        ts.tv_sec += 1;
        ts.tv_nsec -= 1000000000L;
    }
    pthread_mutex_lock(&c->mu);
    while (!c->done) {
        int rc = pthread_cond_timedwait(&c->cv, &c->mu, &ts);
        if (rc == ETIMEDOUT && !c->done) {
            pthread_mutex_unlock(&c->mu);
            fail_check("async portal_open_attachment timed out", __LINE__);
        }
    }
    AttachmentOutcome out = c->outcome;
    pthread_mutex_unlock(&c->mu);
    pthread_join(tid, NULL);
    pthread_cond_destroy(&c->cv);
    pthread_mutex_destroy(&c->mu);
    return out;
}

static void hash_file_or_fallback(const char *p1, const char *p2, const char *fallback, char out_hex[65]) {
    size_t len = 0;
    uint8_t *data = p1 ? rapier_read_file(p1, &len) : NULL;
    if (!data && p2) data = rapier_read_file(p2, &len);
    if (!data && fallback) data = rapier_read_file(fallback, &len);
    if (data) {
        sha256_hex(data, len, out_hex);
        free(data);
    } else {
        sha256_hex("", 0, out_hex);
    }
}

int main(int argc, char **argv) {
    if (argc < 3) {
        fprintf(stderr, "Usage: %s <fixture-executable> <fresh-result-dir>\n", argv[0]);
        return 1;
    }

    char *fixture_exe = realpath(argv[1], NULL);
    CHECK(fixture_exe != NULL, "fixture executable realpath failed");
    CHECK(mkdir(argv[2], 0755) == 0, "fresh result directory mkdir failed");
    char *root = realpath(argv[2], NULL);
    CHECK(root != NULL, "result directory realpath failed");

    CHECK(write_text_in(root, "next", "CANCEL"), "write next failed");
    CHECK(write_text_in(root, "next-open", "OPEN"), "write next-open failed");

    char *out_log = rapier_path_join(root, "fixture.stdout");
    char *err_log = rapier_path_join(root, "fixture.stderr");
    int out_fd = open(out_log, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0666);
    int err_fd = open(err_log, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0666);
    free(out_log);
    free(err_log);
    CHECK(out_fd >= 0 && err_fd >= 0, "open fixture stdio logs failed");

    pid_t pid = fork();
    CHECK(pid >= 0, "fork fixture failed");
    if (pid == 0) {
        setenv("PORTAL_FIXTURE", root, 1);
        (void)dup2(out_fd, STDOUT_FILENO);
        (void)dup2(err_fd, STDERR_FILENO);
        close(out_fd);
        close(err_fd);
        execl(fixture_exe, fixture_exe, (char *)NULL);
        _exit(127);
    }
    close(out_fd);
    close(err_fd);
    g_fixture_pid = pid;

    char *ready_path = rapier_path_join(root, "ready");
    uint64_t wait_start = now_ms();
    while (access(ready_path, F_OK) != 0) {
        CHECK(now_ms() - wait_start < 10000ULL, "fixture did not reach ready");
        usleep(20000);
    }
    free(ready_path);

    JsonValue *cases = json_new_array();
    CHECK(cases != NULL, "alloc cases failed");

    CHECK(portal_attachment_open_available(), "expected attachment_open_available true");
    CHECK(write_text_in(root, "open-version", "2"), "write open-version 2");
    CHECK(!portal_attachment_open_available(), "expected attachment_open_available false for v2");
    CHECK(write_text_in(root, "open-version", "3"), "write open-version 3");
    {
        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", "capability-version");
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    static const uint8_t BYTES[] =
        "<!doctype html><script>window.untrusted=true</script>\0\xff\xfe\r\nexact attachment";
    const size_t BYTES_LEN = sizeof(BYTES) - 1;

    char *source = rapier_path_join(root, "\xE9\x9B\xAA & report.html");
    CHECK(source && write_bytes_file(source, BYTES, BYTES_LEN), "write source attachment failed");
    CHECK(chmod(source, 0400) == 0, "chmod 0400 source failed");

    char digest[65];
    sha256_hex(BYTES, BYTES_LEN, digest);

    int file_fd = open(source, O_RDONLY | O_CLOEXEC);
    CHECK(file_fd >= 0, "open source failed");

    static const struct {
        const char *mode;
        const char *expected;
    } MODES[7] = {
        { "OPEN", "opened" },
        { "CANCEL", "cancelled" },
        { "REFUSE", "refused" },
        { "DENY", "refused" },
        { "DISAPPEAR", "refused" },
        { "WRONG_HANDLE", "refused" },
        { "WRONG_SENDER", "cancelled" }
    };

    for (size_t i = 0; i < 7; i++) {
        const char *mode = MODES[i].mode;
        const char *expected = MODES[i].expected;
        CHECK(write_text_in(root, "next-open", mode), "write next-open mode");
        CHECK(lseek(file_fd, 0, SEEK_SET) == 0, "lseek 0");
        size_t before = count_log_method(root, "OpenURI.OpenFile");
        uint64_t started = now_ms();
        atomic_bool not_cancelled = false;
        AttachmentOutcome res = portal_open_attachment(file_fd, "x11:abc", &not_cancelled);
        uint64_t elapsed = now_ms() - started;

        const char *outcome = res.ok ? (res.opened ? "opened" : "cancelled") : "refused";
        CHECK(strcmp(outcome, expected) == 0, mode);
        bool expect_retain = !(strcmp(mode, "CANCEL") == 0 ||
                               strcmp(mode, "REFUSE") == 0 ||
                               strcmp(mode, "WRONG_SENDER") == 0);
        CHECK(res.retain == expect_retain, "retention fact mismatch");
        free(res.error);

        uint64_t w0 = now_ms();
        while (count_log_method(root, "OpenURI.OpenFile") <= before) {
            CHECK(now_ms() - w0 < 10000ULL, "timed out waiting for OpenURI.OpenFile log");
            usleep(20000);
        }

        JsonValue *entry = find_last_log_method(root, "OpenURI.OpenFile");
        CHECK(entry != NULL, "missing OpenURI.OpenFile entry");
        CHECK(json_get_str(entry, "mode") && strcmp(json_get_str(entry, "mode"), mode) == 0, "entry mode");
        CHECK(json_get_bool(entry, "ask", false) == true, "entry ask");
        CHECK(json_get_bool(entry, "writable", true) == false, "entry writable");
        CHECK(json_get_bool(entry, "readOnlyFd", false) == true, "entry readOnlyFd");
        CHECK(json_get_u64(entry, "bytes", 0) == BYTES_LEN, "entry bytes");
        CHECK(json_get_str(entry, "sha256") && strcmp(json_get_str(entry, "sha256"), digest) == 0, "entry sha256");
        CHECK(json_get_str(entry, "parent") && strcmp(json_get_str(entry, "parent"), "x11:abc") == 0, "entry parent");
        json_free(entry);

        size_t check_len = 0;
        uint8_t *check_bytes = rapier_read_file(source, &check_len);
        CHECK(check_bytes && check_len == BYTES_LEN && memcmp(check_bytes, BYTES, BYTES_LEN) == 0, "source mutated");
        free(check_bytes);

        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", mode);
        json_object_set_str(c, "outcome", outcome);
        json_object_set_bool(c, "retain", res.retain);
        json_object_set_uint(c, "milliseconds", elapsed);
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    {
        JsonValue *forgery = find_last_log_method(root, "Forged.Response");
        CHECK(forgery != NULL, "missing Forged.Response log");
        const char *fs = json_get_str(forgery, "forgedSender");
        const char *ps = json_get_str(forgery, "portalSender");
        CHECK(fs && ps && strcmp(fs, ps) != 0, "forgedSender == portalSender");
        json_free(forgery);
    }

    size_t count = count_log_method(root, "OpenURI.OpenFile");
    {
        atomic_bool pre_stop = true;
        AttachmentOutcome pre = portal_open_attachment(file_fd, "", &pre_stop);
        CHECK(pre.ok && !pre.opened && !pre.retain, "cancel-before-dispatch outcome");
        free(pre.error);
        CHECK(count_log_method(root, "OpenURI.OpenFile") == count, "cancel-before-dispatch dispatched");
        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", "cancel-before-dispatch");
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    {
        CHECK(write_text_in(root, "next-open", "STALL"), "write STALL");
        CHECK(lseek(file_fd, 0, SEEK_SET) == 0, "lseek 0");
        atomic_bool cancelled = false;
        int held = fcntl(file_fd, F_DUPFD_CLOEXEC, 0);
        CHECK(held >= 0, "dup held");
        AsyncOpenCall ac;
        pthread_t tid;
        start_async_open(&ac, &tid, held, "", &cancelled);

        uint64_t w0 = now_ms();
        while (count_log_method(root, "OpenURI.OpenFile") <= count) {
            CHECK(now_ms() - w0 < 10000ULL, "wait STALL OpenURI.OpenFile");
            usleep(20000);
        }
        uint64_t started = now_ms();
        atomic_store_explicit(&cancelled, true, memory_order_release);
        AttachmentOutcome res = finish_async_open(&ac, tid, 8000);
        uint64_t elapsed = now_ms() - started;
        close(held);
        CHECK(res.ok && !res.opened && !res.retain, "cancel-persistent-request-without-response outcome");
        free(res.error);

        JsonValue *req = find_last_log_method(root, "OpenURI.OpenFile");
        CHECK(req != NULL, "missing STALL OpenFile log");
        const char *req_handle = json_get_str(req, "handle");
        CHECK(req_handle != NULL, "missing handle");
        CHECK(has_log_entry(root, "Request.Close", req_handle, "responseEmitted", true, false), "missing Request.Close");

        w0 = now_ms();
        while (!has_log_entry(root, "Request.Closed", req_handle, "removed", true, true)) {
            CHECK(now_ms() - w0 < 10000ULL, "wait Request.Closed");
            usleep(20000);
        }
        json_free(req);

        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", "cancel-persistent-request-without-response");
        json_object_set_uint(c, "milliseconds", elapsed);
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    {
        CHECK(write_text_in(root, "hold-hash", "pause only this fixture's descriptor reader"), "write hold-hash");
        CHECK(write_text_in(root, "next-open", "OPEN"), "write OPEN");
        CHECK(lseek(file_fd, 0, SEEK_SET) == 0, "lseek 0");
        size_t before = count_log_method(root, "OpenURI.Request");
        atomic_bool cancelled = false;
        int held = fcntl(file_fd, F_DUPFD_CLOEXEC, 0);
        CHECK(held >= 0, "dup held");
        uint64_t started = now_ms();
        AsyncOpenCall ac;
        pthread_t tid;
        start_async_open(&ac, &tid, held, "", &cancelled);

        uint64_t w0 = now_ms();
        while (count_log_method(root, "OpenURI.Request") <= before) {
            CHECK(now_ms() - w0 < 10000ULL, "wait OpenURI.Request");
            usleep(20000);
        }
        JsonValue *req = find_last_log_method(root, "OpenURI.Request");
        CHECK(req != NULL, "missing OpenURI.Request");
        const char *req_handle = json_get_str(req, "handle");
        CHECK(req_handle != NULL, "missing handle");

        atomic_store_explicit(&cancelled, true, memory_order_release);
        AttachmentOutcome res = finish_async_open(&ac, tid, 8000);
        uint64_t elapsed = now_ms() - started;
        close(held);
        CHECK(res.ok && !res.opened && !res.retain, "cancel-during-pending-fd-read outcome");
        free(res.error);

        w0 = now_ms();
        while (!has_log_entry(root, "Request.Closed", req_handle, "removed", true, true)) {
            CHECK(now_ms() - w0 < 10000ULL, "wait Request.Closed");
            usleep(20000);
        }
        w0 = now_ms();
        while (!has_log_entry(root, "FD.HashCancelled", req_handle, NULL, false, false)) {
            CHECK(now_ms() - w0 < 10000ULL, "wait FD.HashCancelled");
            usleep(20000);
        }
        char *hh = rapier_path_join(root, "hold-hash");
        CHECK(hh && unlink(hh) == 0, "unlink hold-hash");
        free(hh);

        CHECK(has_log_entry(root, "Request.Close", req_handle, "responseEmitted", true, false), "missing Request.Close");
        CHECK(!has_log_entry(root, "Request.Response", req_handle, NULL, false, false), "unexpected late Request.Response");
        json_free(req);

        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", "cancel-during-pending-fd-read-without-late-response");
        json_object_set_uint(c, "milliseconds", elapsed);
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    {
        CHECK(write_text_in(root, "hold-open-return", "hold method reply after success"), "write hold-open-return");
        CHECK(write_text_in(root, "next-open", "SUCCESS_BEFORE_RETURN"), "write SUCCESS_BEFORE_RETURN");
        CHECK(lseek(file_fd, 0, SEEK_SET) == 0, "lseek 0");
        size_t before = count_log_method(root, "Request.Response");
        atomic_bool cancelled = false;
        int held = fcntl(file_fd, F_DUPFD_CLOEXEC, 0);
        CHECK(held >= 0, "dup held");
        AsyncOpenCall ac;
        pthread_t tid;
        start_async_open(&ac, &tid, held, "", &cancelled);

        uint64_t w0 = now_ms();
        while (count_log_method(root, "Request.Response") <= before) {
            CHECK(now_ms() - w0 < 10000ULL, "wait Request.Response");
            usleep(20000);
        }
        JsonValue *resp = find_last_log_method(root, "Request.Response");
        CHECK(resp != NULL, "missing Request.Response");
        CHECK(json_get_u64(resp, "code", 99) == 0, "expected code 0");
        CHECK(json_get_bool(resp, "responseEmitted", false) == true, "expected responseEmitted true");
        json_free(resp);

        atomic_store_explicit(&cancelled, true, memory_order_release);
        char *hor = rapier_path_join(root, "hold-open-return");
        CHECK(hor && unlink(hor) == 0, "unlink hold-open-return");
        free(hor);

        AttachmentOutcome res = finish_async_open(&ac, tid, 8000);
        close(held);
        CHECK(res.ok && res.opened && res.retain, "queued-success-wins-over-cancel outcome");
        free(res.error);

        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", "queued-success-wins-over-cancel");
        json_object_set_bool(c, "retain", true);
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    {
        CHECK(write_text_in(root, "next-open", "SUCCESS_WITHOUT_RETURN"), "write SUCCESS_WITHOUT_RETURN");
        CHECK(lseek(file_fd, 0, SEEK_SET) == 0, "lseek 0");
        size_t before = count_log_method(root, "Request.Response");
        atomic_bool flag = false;
        AttachmentOutcome lost = portal_open_attachment(file_fd, "", &flag);
        CHECK(!lost.ok && lost.retain, "delivered-but-method-reply-lost outcome");
        free(lost.error);

        uint64_t w0 = now_ms();
        while (count_log_method(root, "Request.Response") <= before) {
            CHECK(now_ms() - w0 < 10000ULL, "wait Request.Response");
            usleep(20000);
        }
        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", "delivered-but-method-reply-lost");
        json_object_set_bool(c, "retain", true);
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    {
        CHECK(write_text_in(root, "next", "CANCEL"), "write next CANCEL");
        char *picked = NULL;
        char *perr = NULL;
        CHECK(portal_pick(false, "", "", false, root, "", &picked, &perr), "file-chooser-cancel failed");
        CHECK(picked && strcmp(picked, "") == 0, "file-chooser-cancel expected empty string");
        free(picked);
        free(perr);

        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", "file-chooser-cancel");
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    {
        CHECK(write_text_in(root, "next", "STALL_RESPONSE"), "write next STALL_RESPONSE");
        uint64_t started = now_ms();
        char *picked = NULL;
        char *perr = NULL;
        CHECK(!portal_pick(false, "", "", false, root, "", &picked, &perr), "expected STALL_RESPONSE failure");
        uint64_t elapsed = now_ms() - started;
        free(picked);
        free(perr);

        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", "file-chooser-request-disappeared");
        json_object_set_uint(c, "milliseconds", elapsed);
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    {
        CHECK(write_text_in(root, "next-open", "STALL_CALL"), "write STALL_CALL");
        CHECK(lseek(file_fd, 0, SEEK_SET) == 0, "lseek 0");
        uint64_t started = now_ms();
        atomic_bool flag = false;
        AttachmentOutcome timed_out = portal_open_attachment(file_fd, "", &flag);
        uint64_t elapsed = now_ms() - started;
        CHECK(!timed_out.ok && timed_out.retain, "attachment-call-timeout outcome");
        free(timed_out.error);

        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", "attachment-call-timeout");
        json_object_set_uint(c, "milliseconds", elapsed);
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    {
        CHECK(write_text_in(root, "next-open", "STALL"), "write STALL");
        CHECK(lseek(file_fd, 0, SEEK_SET) == 0, "lseek 0");
        size_t before = count_log_method(root, "OpenURI.OpenFile");
        int held = fcntl(file_fd, F_DUPFD_CLOEXEC, 0);
        CHECK(held >= 0, "dup held");
        atomic_bool flag = false;
        AsyncOpenCall ac;
        pthread_t tid;
        start_async_open(&ac, &tid, held, "", &flag);

        uint64_t w0 = now_ms();
        while (count_log_method(root, "OpenURI.OpenFile") <= before) {
            CHECK(now_ms() - w0 < 10000ULL, "wait STALL OpenFile");
            usleep(20000);
        }
        uint64_t started = now_ms();
        kill_fixture();
        AttachmentOutcome vanished = finish_async_open(&ac, tid, 8000);
        uint64_t elapsed = now_ms() - started;
        close(held);
        CHECK(!vanished.ok && vanished.retain, "portal-service-disappeared outcome");
        free(vanished.error);
        CHECK(!portal_attachment_open_available(), "expected portal unavailable after kill");

        JsonValue *c = json_new_object();
        json_object_set_str(c, "case", "portal-service-disappeared");
        json_object_set_uint(c, "milliseconds", elapsed);
        json_object_set_bool(c, "passed", true);
        json_array_push(cases, c);
    }

    close(file_fd);
    {
        size_t check_len = 0;
        uint8_t *check_bytes = rapier_read_file(source, &check_len);
        CHECK(check_bytes && check_len == BYTES_LEN && memcmp(check_bytes, BYTES, BYTES_LEN) == 0, "final source check");
        free(check_bytes);
    }
    free(source);

    const char *self_file = __FILE__;
    const char *slash = strrchr(self_file, '/');
    char *dir_prefix = slash ? rapier_strndup(self_file, (size_t)(slash - self_file)) : rapier_strdup(".");
    char *portal_rel = rapier_path_join(dir_prefix, "../src/portal.c");
    char *fixture_rel = rapier_path_join(dir_prefix, "fixture-portal.c");
    char portal_sha[65];
    char fixture_sha[65];
    hash_file_or_fallback(portal_rel, "src/portal.c", argv[0], portal_sha);
    hash_file_or_fallback(fixture_rel, "examples/fixture-portal.c", fixture_exe, fixture_sha);
    free(dir_prefix);
    free(portal_rel);
    free(fixture_rel);

    size_t passed_count = json_array_len(cases);
    JsonValue *result = json_new_object();
    json_object_set_str(result, "scope", "production portal.c; isolated real D-Bus and read-only file descriptors; no desktop chooser UI");
    json_object_set_uint(result, "passed", (uint64_t)passed_count);
    json_object_set_uint(result, "failed", 0);
    json_object_set(result, "cases", cases);
    json_object_set_uint(result, "sourceBytes", (uint64_t)BYTES_LEN);
    json_object_set_str(result, "sourceSha256", digest);
    json_object_set_str(result, "portalSourceSha256", portal_sha);
    json_object_set_str(result, "fixtureSourceSha256", fixture_sha);

    size_t rlen = 0;
    char *rjson = json_stringify(result, &rlen);
    json_free(result);
    CHECK(rjson != NULL, "stringify result");

    char *res_path = rapier_path_join(root, "results.json");
    CHECK(res_path && write_bytes_file(res_path, rjson, rlen), "write results.json");
    free(res_path);

    printf("%s\n", rjson);
    free(rjson);
    free(root);
    free(fixture_exe);
    return 0;
}
