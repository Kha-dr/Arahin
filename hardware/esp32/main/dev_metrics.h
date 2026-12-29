#ifndef ARAHIN_DEV_METRICS_H
#define ARAHIN_DEV_METRICS_H

#include "sdkconfig.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Initialize on-demand USB Serial/JTAG dev telemetry task (no-op when CONFIG_ARAHIN_DEV_METRICS is off).
 */
void dev_metrics_init(void);

#ifdef __cplusplus
}
#endif

#endif /* ARAHIN_DEV_METRICS_H */
