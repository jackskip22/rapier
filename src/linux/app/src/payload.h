#ifndef RAPIER_PAYLOAD_H
#define RAPIER_PAYLOAD_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define PAYLOAD_WAYLAND_ENTRY "chrome-rapier.local__rapier.html-Default.desktop"

char *payload_version_line(void);
char *payload_unpacked(char **err_out);
bool payload_unpack_bytes(const uint8_t *tar_gz, size_t tar_gz_len,
                          const uint8_t *contents_json, size_t contents_len,
                          const char *cache_root_dir, char **out_target_dir, char **err_out);
bool payload_install(const char *app_dir, char **err_out);
void payload_uninstall(void);
void payload_omarchy_hooks(char **out_theme_hook, char **out_font_hook);

#endif
