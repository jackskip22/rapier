#pragma once
#include "json.h"

typedef void (*BrowserAnswer)(const Json *result, const char *error, gpointer data);
typedef void (*BrowserEvent)(const char *session, const char *method, const Json *params);

gboolean browser_start(gboolean online, const char *profile_folder, BrowserEvent on_event, void (*on_gone)(void), GError **error);
void browser_call(const char *session, const char *method, const char *params);
void browser_ask(const char *session, const char *method, const char *params, BrowserAnswer answer, gpointer data);
void browser_open(const char *address);
void browser_stop(void);
gboolean browser_leaving(void);
const Json *browser_last_place(void);
char *browser_missing(void);

const char *browser_window(void);
char *browser_flatpak(void);
gboolean browser_snap(void);
