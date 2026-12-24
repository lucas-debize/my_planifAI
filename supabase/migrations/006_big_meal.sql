-- Migration 006 : Ajout du drapeau "gros plat" (is_big_meal) pour planifier automatiquement un reste au repas suivant
alter table public.meals add column if not exists is_big_meal boolean not null default false;
