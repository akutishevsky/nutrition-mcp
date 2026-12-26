-- Only after reverting the server and backing up any approved date overrides.
begin;
drop function public.save_calorie_rebalance(uuid,uuid,date,text,jsonb,jsonb,timestamptz,timestamptz,timestamptz);
drop function public.calorie_rebalance_inputs(uuid,uuid,date,text,date,timestamptz,timestamptz,timestamptz);
drop trigger calorie_goal_revision on public.nutrition_goals;
drop function public.calorie_goal_revision();
alter table public.nutrition_goals drop column rebalance, drop column rebalance_version;
commit;
