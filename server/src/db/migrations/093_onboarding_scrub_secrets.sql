-- Onboarding rows saved before #574 can still hold a secret (#575,
-- Security R37): the verify code, the name on the card, any card or backup
-- card field, the owner's password, and the same inside the old `__flow`
-- blob. This removes those keys from onboarding.answers and from
-- answers.__flow, and nothing else. Every other key, our own `__` keys
-- included, stays as it is. Only rows that hold a secret are written.
-- Running it again changes nothing.
WITH cleaned AS (
  SELECT
    o.enquiry_id,
    (
      SELECT COALESCE(jsonb_object_agg(
        top.key,
        CASE
          WHEN top.key = '__flow' AND jsonb_typeof(top.value) = 'object' THEN (
            SELECT COALESCE(jsonb_object_agg(inner_kv.key, inner_kv.value), '{}'::jsonb)
            FROM jsonb_each(top.value) AS inner_kv(key, value)
            WHERE NOT (inner_kv.key IN ('ownerPass', 'code', 'backup') OR inner_kv.key LIKE 'card%')
          )
          ELSE top.value
        END
      ), '{}'::jsonb)
      FROM jsonb_each(o.answers) AS top(key, value)
      WHERE NOT (top.key IN ('ownerPass', 'code', 'backup') OR top.key LIKE 'card%')
    ) AS answers
  FROM onboarding o
  WHERE jsonb_typeof(o.answers) = 'object'
)
UPDATE onboarding o
SET answers = cleaned.answers
FROM cleaned
WHERE o.enquiry_id = cleaned.enquiry_id
  AND o.answers IS DISTINCT FROM cleaned.answers;
