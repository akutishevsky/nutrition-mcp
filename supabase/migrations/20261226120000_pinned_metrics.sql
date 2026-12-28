-- Per-user preference: up to 3 nutrients pinned under the calorie gauge of the
-- meal-logged widget, in the order the user chose. Empty (the default) keeps
-- every existing profile's card as it was. Set via set_widget_display's
-- `pinned_metrics`; the server passes it to the widget in the tool result's
-- _meta (nutrition-mcp.com/widget-prefs). The names are validated in the server
-- (src/pinned-metrics.ts), which ignores any it does not know, so a new
-- nutrient needs no migration.
-- Covered by the existing "Users manage their own profile" RLS policy.
alter table public.profiles
    add column if not exists pinned_metrics text[] not null default '{}'
        constraint profiles_pinned_metrics_max check (cardinality(pinned_metrics) <= 3);
