#ifndef RAPIER_NOTE_SHORTCUTS_H
#define RAPIER_NOTE_SHORTCUTS_H

#include "json.h"
#include <stdbool.h>

bool note_shortcuts_valid_id(const char *id);
char *note_shortcuts_path(const char *data_dir, const char *id, char **err_out);
char *note_shortcuts_entry(const char *exe_path, const char *file, const char *id, char **err_out);
bool note_shortcuts_write(const char *data_dir, const char *exe_path, const char *file,
                          const char *id, bool existing_only, bool *written_out, char **err_out);
void note_shortcuts_uninstall(const char *data_dir);
JsonValue *note_shortcuts_call(const char *operation, const JsonValue *args, char **err_out);

#endif
