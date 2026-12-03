-- New workspaces must be created from a work email address.
-- Consumer providers (Gmail, Hotmail, Yahoo...) are refused when a signed-in
-- user creates an organisation. Existing workspaces are unaffected, and
-- invited admins join an existing workspace, so they never hit this check.
-- Keep the list in sync with src/lib/auth/work-email.ts (a test checks this).

CREATE OR REPLACE FUNCTION private.free_email_domains()
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY[
    'aol.com', 'btinternet.com', 'btopenworld.com', 'gmail.com', 'gmx.com', 'gmx.co.uk',
    'gmx.net', 'googlemail.com', 'hotmail.co.uk', 'hotmail.com', 'icloud.com', 'live.co.uk',
    'live.com', 'mac.com', 'mail.com', 'me.com', 'msn.com', 'ntlworld.com',
    'outlook.com', 'pm.me', 'proton.me', 'protonmail.com', 'sky.com', 'talktalk.net',
    'tiscali.co.uk', 'virginmedia.com', 'yahoo.co.uk', 'yahoo.com', 'yandex.com', 'ymail.com',
    'zoho.com'
  ]::text[]
$$;

CREATE OR REPLACE FUNCTION private.require_work_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  domain text;
BEGIN
  IF auth.uid() IS NULL OR private.is_service_role() THEN
    RETURN NEW;
  END IF;
  SELECT lower(split_part(u.email, '@', 2)) INTO domain FROM auth.users u WHERE u.id = auth.uid();
  IF domain = ANY (private.free_email_domains()) THEN
    RAISE EXCEPTION 'Please sign up with your work email. If your organisation doesn''t have its own email domain, contact us and we''ll set you up.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS organizations_require_work_email ON public.organizations;
CREATE TRIGGER organizations_require_work_email
  BEFORE INSERT ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION private.require_work_email();
