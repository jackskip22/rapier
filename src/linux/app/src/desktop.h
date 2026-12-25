#pragma once
#include <gio/gio.h>

typedef enum { CHOOSE_FILE, CHOOSE_FOLDER, CHOOSE_SAVE } ChooseKind;
typedef void (*Chosen)(const char *path, const GError *error, gpointer data);

const char *desktop_platform(GError **error);
void desktop_choose(ChooseKind kind, const char *title, const char *name, const char *folder, Chosen chosen, gpointer data);
void desktop_tell(const char *summary, const char *body);
gint64 desktop_setting(const char *name);
void desktop_watch(void (*changed)(void));
