idf_component_register(
    SRCS "gps_hal.c"
    INCLUDE_DIRS "include"
    REQUIRES board_config driver freertos esp_timer
)
