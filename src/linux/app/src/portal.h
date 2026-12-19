#ifndef RAPIER_PORTAL_H
#define RAPIER_PORTAL_H

#include "app_env.h"
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>

#define PORTAL_NO_CHOOSER "No file chooser is available. Open a file from your file manager or run rapier-linux with its path, or install xdg-desktop-portal and its backend for your desktop."
#define PORTAL_CHOOSER_FAILED "File chooser did not answer. Try again."

typedef struct {
    bool ok;
    bool opened;
    char *error;
    bool retain;
} AttachmentOutcome;

typedef void (*PortalDesktopCallback)(DesktopSetting setting, void *userdata);

char *portal_percent_decode(const char *text);
bool portal_pick(bool save, const char *name, const char *title, bool directory,
                 const char *start_dir, const char *parent_window,
                 char **out_path, char **err_out);
bool portal_attachment_open_available(void);
AttachmentOutcome portal_open_attachment(int file_fd, const char *parent_window,
                                         const atomic_bool *cancelled);
void portal_tell(const char *summary, const char *body);
char *portal_x11_parent(uint32_t pid);
void portal_watch_desktop(PortalDesktopCallback cb, void *userdata);

#endif
