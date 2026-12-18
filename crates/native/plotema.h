#ifndef PLOTEMA_H
#define PLOTEMA_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct plotema_handle plotema_handle;

enum plotema_command {
    PLOTEMA_OPEN = 1,
    PLOTEMA_STEP = 2,
    PLOTEMA_SAVE = 3,
    PLOTEMA_RESUME = 4,
    PLOTEMA_REIMPORT = 5,
    PLOTEMA_RESTART = 6,
    PLOTEMA_JOURNAL = 7,
    PLOTEMA_FRAME = 8,
    PLOTEMA_UPDATE = 9,
    PLOTEMA_PACKAGE = 10
};

uint32_t plotema_abi(void);
plotema_handle *plotema_create(void);
void plotema_destroy(plotema_handle *handle);

/* Serialize access to each handle. Read or copy the returned UTF-8 bytes
 * before another call or destruction. They are not NUL-terminated. Never
 * free the reply or reuse it directly as the input to the next call.
 * A NULL result signals a transport failure. Dispose of the handle. */
const uint8_t *plotema_call(plotema_handle *handle, uint32_t command,
                            const uint8_t *input, uint32_t size,
                            uint32_t *out_len);

#ifdef __cplusplus
}
#endif
#endif
