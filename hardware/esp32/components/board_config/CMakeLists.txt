set(board_srcs "")
if(DEFINED BOARD_PROFILE)
    string(TOLOWER "${BOARD_PROFILE}" _profile_id)
    file(GLOB board_srcs "${CMAKE_CURRENT_LIST_DIR}/../../boards/${_profile_id}/*.c")
    list(SORT board_srcs)
endif()

idf_component_register(
    SRCS ${board_srcs}
    INCLUDE_DIRS "include"
    REQUIRES esp_common driver log
    PRIV_REQUIRES input_hal esp_lcd esp_lcd_sh8601
)

if(board_srcs)
    target_link_libraries(${COMPONENT_LIB} INTERFACE "-u board_power_early_init -u board_power_pre_sleep -u board_light_sleep_pins_init -u board_input_init -u board_display_create_panel -u board_display_set_brightness -u board_display_round_area")
endif()
