-- POS is included in the Premium plan by default.
-- An explicit false set later by Central Administration remains authoritative
-- because planEntitlements.js only applies defaults to missing feature keys.
UPDATE public.plans
SET features = jsonb_set(
  COALESCE(features, '{}'::jsonb),
  '{pos}',
  'true'::jsonb,
  true
)
WHERE id = 'premium';
