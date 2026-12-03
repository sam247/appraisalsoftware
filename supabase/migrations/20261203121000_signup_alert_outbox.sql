-- Queue an internal "new sign-up" email for every new workspace.
-- The outbox drain sends kind 'signup_alert' to CONTACT_TO_EMAIL and ignores
-- to_email, so the recipient lives in deployment config, not the database.

CREATE OR REPLACE FUNCTION private.enqueue_signup_alert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  owner_email text;
  owner_name text;
BEGIN
  SELECT u.email, u.raw_user_meta_data ->> 'full_name'
    INTO owner_email, owner_name
  FROM auth.users u
  WHERE u.id = auth.uid();

  INSERT INTO public.email_outbox (organization_id, kind, to_email, subject, payload, idempotency_key)
  VALUES (
    NEW.id,
    'signup_alert',
    'internal',
    'New sign-up: ' || coalesce(NEW.name, 'unnamed workspace'),
    jsonb_build_object(
      'org_name', NEW.name,
      'owner_email', owner_email,
      'owner_name', owner_name,
      'created_at', NEW.created_at
    ),
    'signup:' || NEW.id::text
  )
  ON CONFLICT (idempotency_key) DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never block a sign-up because the alert couldn't be queued.
  RAISE WARNING 'signup alert not queued: %', SQLERRM;
  RETURN NEW;
END
$function$;

-- AFTER triggers fire in name order; "zz" keeps this after
-- organizations_start_entitlement, whose row the outbox write guard needs.
DROP TRIGGER IF EXISTS organizations_zz_signup_alert ON public.organizations;
CREATE TRIGGER organizations_zz_signup_alert
  AFTER INSERT ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION private.enqueue_signup_alert();
