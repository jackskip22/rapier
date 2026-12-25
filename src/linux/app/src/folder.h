#pragma once
#include "json.h"
#include <gio/gio.h>

typedef struct Folder Folder;

Folder *folder_new(const char *path, GError **error);
void folder_free(Folder *folder);
const char *folder_root(const Folder *folder);
char *folder_hello(Folder *folder, const char *token);
char *folder_call(Folder *folder, const char *method, const Json *args, GError **error);
