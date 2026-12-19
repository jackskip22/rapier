#define _GNU_SOURCE

#include "folder.h"
#include "buf.h"
#include "json.h"

#include <errno.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "expected a folder\n");
        return 1;
    }
    char *open_err = NULL;
    Broker *broker = broker_open(argv[1], &open_err);
    if (!broker) {
        fprintf(stderr, "%s\n", open_err ? open_err : "unavailable");
        free(open_err);
        return 1;
    }

    uint8_t rbuf[8192];
    size_t rpos = 0;
    size_t rlen = 0;

    for (;;) {
        Buf line;
        buf_init(&line);
        bool oversized = false;

        for (;;) {
            if (rpos == rlen) {
                ssize_t n;
                do {
                    n = read(STDIN_FILENO, rbuf, sizeof(rbuf));
                } while (n < 0 && errno == EINTR);
                if (n < 0) {
                    buf_free(&line);
                    broker_free(broker);
                    return 1;
                }
                if (n == 0) {
                    buf_free(&line);
                    broker_free(broker);
                    return 0;
                }
                rpos = 0;
                rlen = (size_t)n;
            }
            const uint8_t *nl = (const uint8_t *)memchr(rbuf + rpos, '\n', rlen - rpos);
            size_t count = nl ? (size_t)(nl - (rbuf + rpos)) + 1 : (rlen - rpos);
            bool complete = (rbuf[rpos + count - 1] == '\n');
            if (!oversized && line.len + count <= FOLDER_MAX_REQUEST) {
                if (!buf_push_bytes(&line, rbuf + rpos, count)) {
                    buf_free(&line);
                    broker_free(broker);
                    return 1;
                }
            } else {
                oversized = true;
                line.len = 0;
                if (line.data) line.data[0] = '\0';
            }
            rpos += count;
            if (complete) break;
        }

        JsonValue *frame = NULL;
        if (!oversized && line.data) {
            frame = json_parse(line.data, line.len, NULL);
        }
        buf_free(&line);
        if (!frame) frame = json_new_object();

        const JsonValue *id_v = json_is_object(frame) ? json_get(frame, "id") : NULL;
        JsonValue *id_clone = id_v ? json_clone(id_v) : json_new_null();

        JsonValue *val = NULL;
        char *err_code = NULL;
        if (oversized) {
            err_code = rapier_strdup("request_limit");
        } else {
            const JsonValue *m_v = json_is_object(frame) ? json_get(frame, "method") : NULL;
            size_t m_len = 0;
            const char *m_s = json_as_str(m_v, &m_len);
            const char *method = "";
            if (m_s) {
                method = (memchr(m_s, '\0', m_len) != NULL) ? "\xff" : m_s;
            }
            const JsonValue *args_v = json_is_object(frame) ? json_get(frame, "args") : NULL;
            val = broker_dispatch(broker, method, args_v, &err_code);
        }
        json_free(frame);

        JsonValue *reply = json_new_object();
        if (reply && id_clone) {
            json_object_set(reply, "id", id_clone);
            if (val) {
                json_object_set(reply, "value", val);
            } else {
                json_object_set_str(reply, "error", err_code ? err_code : "unavailable");
            }
        } else {
            json_free(id_clone);
            json_free(val);
        }
        free(err_code);

        size_t out_len = 0;
        char *out_str = json_stringify(reply, &out_len);
        json_free(reply);
        if (!out_str) {
            broker_free(broker);
            return 1;
        }
        if (fwrite(out_str, 1, out_len, stdout) != out_len ||
            fputc('\n', stdout) == EOF ||
            fflush(stdout) != 0) {
            free(out_str);
            broker_free(broker);
            return 1;
        }
        free(out_str);
    }
}
