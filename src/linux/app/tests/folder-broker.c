#include "../src/files.h"
#include "../src/folder.h"
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    g_autoptr(GError) error = NULL;
    Folder *folder = argc > 1 ? folder_new(argv[1], &error) : NULL;
    if (!folder) return g_printerr("%s\n", error ? error->message : "expected a folder"), 1;
    char *line = NULL;
    size_t room = 0;
    for (ssize_t length; (length = getline(&line, &room, stdin)) >= 0;) {
        g_autoptr(Json) request = length <= 16384 ? json_parse(line, (gsize)length) : NULL;
        g_autoptr(GError) why = NULL;
        const char *method = json_text(request, "method");
        g_autofree char *id = json_raw(request, "id", "null"), *value = NULL;
        if (length > 16384) g_set_error_literal(&why, G_IO_ERROR, G_IO_ERROR_FAILED, "request_limit");
        else value = strcmp(method, "hello") ? folder_call(folder, method, json_get(request, "args"), &why) : folder_hello(folder, "check");
        g_autofree char *reply = value ? json_make("{'id':%j,'value':%j}", id, value) : json_make("{'id':%j,'error':%s}", id, why->message);
        puts(reply);
        fflush(stdout);
    }
    free(line);
    folder_free(folder);
    return 0;
}
