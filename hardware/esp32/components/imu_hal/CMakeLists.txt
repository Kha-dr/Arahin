idf_component_register(
    SRCS "imu_hal.c"
    INCLUDE_DIRS "include"
    REQUIRES board_config driver freertos esp_timer
)
