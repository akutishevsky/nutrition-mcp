# A shorter tool list

Every tool's schema together is about 170 kB, which is a lot for a self-hosted model with a small context window. Add `?tools=` to the connector URL to load only the groups you use:

```
https://nutrition-mcp.com/mcp?tools=meals,water
```

That example is about a third of the size. Without the parameter every tool is available.

| Group      | Tools                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `meals`    | `log_meal`, `update_meal`, `delete_meal`, `get_meals_today`, `get_meals_by_date`, `get_meals_by_date_range`, `search_meals`                                  |
| `import`   | `start_meal_import`, `bulk_import_meals`                                                                                                                     |
| `saved`    | `save_meal`, `get_saved_meals`, `log_saved_meal`, `update_saved_meal`, `delete_saved_meal`                                                                   |
| `plans`    | `plan_meal`, `get_meal_plan`, `confirm_planned_meal`, `update_planned_meal`, `delete_planned_meal`                                                           |
| `foods`    | `lookup_barcode`, `search_foods`, `get_food_macros`                                                                                                          |
| `water`    | `log_water`, `get_water_today`, `get_water_by_date`, `delete_water`                                                                                          |
| `weight`   | `log_weight`, `get_weight_today`, `get_weight_by_date`, `get_weight_by_date_range`, `get_weight_trends`, `update_weight`, `delete_weight`, `set_weight_unit` |
| `body`     | `log_body_measurement`, `get_body_measurements`, `update_body_measurement`, `delete_body_measurement`, `set_length_unit`                                     |
| `activity` | `log_active_calories`, `get_active_calories`, `delete_active_calories`, `set_activity_credit`                                                                |
| `sleep`    | `log_sleep`, `get_sleep`, `delete_sleep`                                                                                                                     |
| `goals`    | `set_nutrition_goals`, `get_nutrition_goals`, `get_goal_progress`                                                                                            |
| `insights` | `get_nutrition_summary`, `get_digest`, `get_trends`, `get_meal_patterns`                                                                                     |
| `settings` | `set_language`, `set_alcohol_tracking`, `set_widget_display`                                                                                                 |
| `account`  | `export_all_data`, `delete_account`                                                                                                                          |

`get_current_time`, `get_profile` and `set_timezone` are always included. To import alcohol from another app's export, add `settings` too: `set_alcohol_tracking` has to be on before the import. An unknown group name is refused with the list of valid ones. The groups only change which tools the AI sees, not what your account can do, so they are not an access control.
