idf_component_register(
    SRCS "gnss_hal.c"
    INCLUDE_DIRS "include"
    REQUIRES board_config ble_arahin driver freertos
)
