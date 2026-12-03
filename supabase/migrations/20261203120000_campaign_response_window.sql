-- Response window safeguards.
--
-- 1. Close dates must leave people at least three days to respond.
-- 2. One "closing soon" reminder goes out in the final 48 hours.
-- 3. Admins can move the close date of a live campaign, and reopen a closed
--    annual appraisal. Closed 360s stay closed (anonymity guarantees).
--
-- Background: a campaign was sent at 18:13 and closed at midnight the same
-- day. The respondent answered everything but never pressed Submit, no
-- reminder could fire, and the response was locked out.

-- ---------------------------------------------------------------------------
-- 1. Minimum response window
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.min_response_window()
RETURNS interval LANGUAGE sql IMMUTABLE AS $$ SELECT interval '3 days' $$;

CREATE OR REPLACE FUNCTION private.guard_campaign_response_window()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  starts timestamptz;
BEGIN
  -- The scheduler activates campaigns whose timing was validated when saved.
  IF private.is_service_role() OR NEW.closes_at IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.status IN ('draft', 'scheduled') AND (
    TG_OP = 'INSERT'
    OR NEW.closes_at IS DISTINCT FROM OLD.closes_at
    OR NEW.opens_at IS DISTINCT FROM OLD.opens_at
  ) THEN
    starts := coalesce(NEW.opens_at, clock_timestamp());
  ELSIF TG_OP = 'UPDATE' AND NEW.status = 'active' AND OLD.status IN ('draft', 'scheduled') THEN
    starts := clock_timestamp();
  ELSE
    RETURN NEW;
  END IF;

  IF NEW.closes_at < starts + private.min_response_window() THEN
    RAISE EXCEPTION 'Give people at least 3 days to respond: choose a close date at least 3 days after invitations go out.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS campaigns_guard_response_window ON public.campaigns;
CREATE TRIGGER campaigns_guard_response_window
  BEFORE INSERT OR UPDATE OF closes_at, opens_at, status ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION private.guard_campaign_response_window();

-- ---------------------------------------------------------------------------
-- 2. Reminders: cadence as before, plus one final reminder before closing
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enqueue_appraisal_reminders(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 200);
  r record;
  n integer := 0;
  v_settings jsonb;
  v_strategy text;
  v_cadence_days numeric;
  v_baseline timestamptz;
  v_since timestamptz;
  v_final boolean;
  v_raw_token text;
  v_org_name text;
  v_subject_name text;
  v_respondent_name text;
  v_key text;
  v_subject_line text;
BEGIN
  IF NOT private.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    SELECT
      a.id AS assignment_id,
      a.organization_id,
      a.campaign_id,
      a.relationship,
      a.sent_at,
      a.last_reminded_at,
      a.respondent_person_id,
      a.subject_person_id,
      c.name AS campaign_name,
      c.closes_at,
      c.opens_at,
      c.reminder_settings
    FROM public.campaign_assignments a
    JOIN public.campaigns c ON c.id = a.campaign_id
    WHERE private.workspace_can_operate(c.organization_id) AND c.status = 'active'
      AND a.status IN ('sent', 'opened', 'started')
      AND (c.closes_at IS NULL OR c.closes_at > now())
    ORDER BY a.updated_at
    LIMIT v_limit
    FOR UPDATE OF a SKIP LOCKED
  LOOP
    v_settings := coalesce(r.reminder_settings, '{}'::jsonb);
    IF NOT coalesce((v_settings ->> 'enabled')::boolean, false) THEN
      CONTINUE;
    END IF;

    v_baseline := coalesce(r.sent_at, r.opens_at);
    IF v_baseline IS NULL THEN
      CONTINUE;
    END IF;
    v_since := coalesce(r.last_reminded_at, v_baseline);

    -- Final reminder: once, in the last 48 hours, unless someone was emailed
    -- in the past 12 hours.
    v_key := 'reminder:' || r.assignment_id::text || ':final';
    v_final := r.closes_at IS NOT NULL
      AND r.closes_at - now() <= interval '48 hours'
      AND v_since <= now() - interval '12 hours'
      AND NOT EXISTS (SELECT 1 FROM public.email_outbox WHERE idempotency_key = v_key);

    IF NOT v_final THEN
      v_strategy := coalesce(v_settings ->> 'strategy', 'cadence');
      IF v_strategy <> 'cadence' THEN
        CONTINUE;
      END IF;
      v_cadence_days := nullif(v_settings ->> 'cadenceDays', '')::numeric;
      IF v_cadence_days IS NULL OR v_cadence_days <= 0 THEN
        CONTINUE;
      END IF;
      IF now() < v_since + (v_cadence_days || ' days')::interval THEN
        CONTINUE;
      END IF;
      -- Leave the last 48 hours to the final reminder.
      IF r.closes_at IS NOT NULL AND r.closes_at - now() <= interval '48 hours' THEN
        CONTINUE;
      END IF;
      v_key := 'reminder:' || r.assignment_id::text || ':' || to_char(timezone('utc', now()), 'YYYY-MM-DD');
    END IF;

    -- Recover respond token from original invite outbox (never log this).
    SELECT payload ->> 'raw_token' INTO v_raw_token
    FROM public.email_outbox
    WHERE idempotency_key = 'invite:' || r.assignment_id::text
    LIMIT 1;

    IF v_raw_token IS NULL OR length(v_raw_token) = 0 THEN
      CONTINUE;
    END IF;

    SELECT name INTO v_org_name FROM public.organizations WHERE id = r.organization_id;
    SELECT full_name INTO v_respondent_name FROM public.people WHERE id = r.respondent_person_id;
    SELECT full_name INTO v_subject_name FROM public.people WHERE id = r.subject_person_id;

    IF r.relationship = 'self' THEN
      v_subject_line := 'complete your self-appraisal';
    ELSIF r.relationship = 'manager' THEN
      v_subject_line := 'manager appraisal for ' || coalesce(v_subject_name, 'a team member');
    ELSE
      v_subject_line := 'appraisal still open';
    END IF;
    v_subject_line := CASE WHEN v_final THEN 'Closing soon: ' ELSE 'Reminder: ' END || v_subject_line;

    INSERT INTO public.email_outbox (
      organization_id, kind, to_email, subject, payload, idempotency_key
    )
    SELECT
      r.organization_id,
      'appraisal_reminder',
      p.email,
      v_subject_line,
      jsonb_build_object(
        'campaign_id', r.campaign_id,
        'campaign_name', r.campaign_name,
        'assignment_id', r.assignment_id,
        'relationship', r.relationship,
        'raw_token', v_raw_token,
        'org_name', v_org_name,
        'respondent_name', v_respondent_name,
        'subject_name', v_subject_name,
        'closes_at', r.closes_at,
        'is_reminder', true,
        'is_final_reminder', v_final
      ),
      v_key
    FROM public.people p
    WHERE p.id = r.respondent_person_id
    ON CONFLICT (idempotency_key) DO NOTHING;

    IF FOUND THEN
      n := n + 1;
    END IF;
  END LOOP;

  RETURN n;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 3. Extend or reopen
-- ---------------------------------------------------------------------------

ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS closed_at timestamptz;

CREATE OR REPLACE FUNCTION public.close_campaign(p_campaign_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE
  v_campaign public.campaigns;
BEGIN
  SELECT * INTO v_campaign
  FROM public.campaigns c
  WHERE c.id = p_campaign_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campaign not found' USING ERRCODE = 'P0002';
  END IF;

  IF private.is_service_role() THEN
    NULL;
  ELSIF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  ELSIF NOT private.is_org_admin(v_campaign.organization_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_campaign.status = 'closed' THEN
    RETURN; -- idempotent
  END IF;

  IF v_campaign.status NOT IN ('active', 'scheduled', 'draft') THEN
    RAISE EXCEPTION 'Cannot close campaign in status %', v_campaign.status
      USING ERRCODE = 'P0001';
  END IF;

  -- now() is fixed for the transaction, so closed_at, the token revocations
  -- and the assignment updates below share one instant. extend_campaign uses
  -- it to restore exactly what closing took away.
  UPDATE public.access_tokens t
  SET revoked_at = now()
  FROM public.campaign_assignments a
  WHERE a.id = t.assignment_id
    AND a.campaign_id = p_campaign_id
    AND a.organization_id = v_campaign.organization_id
    AND t.revoked_at IS NULL;

  UPDATE public.campaign_assignments
  SET status = 'revoked', updated_at = now()
  WHERE campaign_id = p_campaign_id
    AND organization_id = v_campaign.organization_id
    AND status NOT IN ('submitted', 'revoked');

  UPDATE public.campaigns
  SET status = 'closed', closed_at = now(), updated_at = now()
  WHERE id = p_campaign_id;
END;
$function$;

-- Same as before, except a closed annual appraisal may reopen through
-- extend_campaign, which sets app.campaign_reopen for its own transaction.
CREATE OR REPLACE FUNCTION private.guard_identified_campaign_pipeline()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE c public.campaigns;
BEGIN
 IF TG_TABLE_NAME='campaigns' THEN
  c:=NEW;
  IF TG_OP='UPDATE' AND OLD.status IN ('closed','archived') AND NEW.status NOT IN ('closed','archived')
    AND NOT (OLD.status='closed' AND NEW.status='active' AND NEW.campaign_type='annual_appraisal'
             AND current_setting('app.campaign_reopen', true)='on') THEN
    RAISE EXCEPTION 'Closed campaigns cannot reopen';
  END IF;
  IF c.campaign_type='feedback_360' THEN
   IF TG_OP='UPDATE' AND NEW.settings IS DISTINCT FROM OLD.settings AND NEW.settings #>> '{anonymity,mode}' IS DISTINCT FROM 'anonymous' THEN RAISE EXCEPTION '360 anonymity policy cannot change'; END IF;
   IF TG_OP='UPDATE' AND (NEW.campaign_type<>OLD.campaign_type OR NEW.organization_id<>OLD.organization_id) THEN RAISE EXCEPTION '360 setup is locked'; END IF;
   IF TG_OP='UPDATE' AND NEW.template_id IS DISTINCT FROM OLD.template_id AND
     (OLD.status<>'draft' OR OLD.questions_frozen_at IS NOT NULL OR EXISTS(SELECT 1 FROM private.feedback_360_contracts WHERE campaign_id=OLD.id)) THEN
     RAISE EXCEPTION '360 questions are locked after finalisation';
   END IF;
   IF NEW.status IN ('closed','archived') THEN RETURN NEW; END IF;
   IF NEW.status='draft' THEN RETURN NEW; END IF;
   PERFORM private.require_360_release();
   IF NOT EXISTS (SELECT 1 FROM private.feedback_360_contracts WHERE campaign_id=c.id AND organization_id=c.organization_id) THEN RAISE EXCEPTION '360 privacy setup is required'; END IF;
   RETURN NEW;
  END IF;
 ELSE SELECT * INTO c FROM public.campaigns WHERE id=NEW.campaign_id;
 END IF;
 IF c.campaign_type<>'annual_appraisal' OR coalesce(c.settings #>> '{anonymity,mode}','identified')<>'identified' THEN RAISE EXCEPTION '360 cannot use the identified response pipeline'; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.extend_campaign(p_campaign_id uuid, p_close_date date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  c public.campaigns;
  closing timestamptz;
  closed_instant timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM public.campaigns WHERE id = p_campaign_id FOR UPDATE;
  IF NOT FOUND OR NOT private.is_org_admin(c.organization_id) THEN
    RAISE EXCEPTION 'Campaign unavailable' USING ERRCODE = '42501';
  END IF;
  IF c.status NOT IN ('active', 'closed') THEN
    RAISE EXCEPTION 'Only a sent campaign can change its close date';
  END IF;
  IF c.status = 'closed' AND c.campaign_type <> 'annual_appraisal' THEN
    RAISE EXCEPTION 'Closed 360 feedback cannot reopen, to protect reviewer anonymity';
  END IF;
  IF p_close_date IS NULL THEN
    RAISE EXCEPTION 'Choose a close date';
  END IF;

  SELECT d.closes_at INTO closing FROM public.campaign_date_instants(p_close_date, c.timezone) d;
  IF closing < clock_timestamp() + interval '1 day' THEN
    RAISE EXCEPTION 'Choose a close date at least one day away, so people have time to respond';
  END IF;

  IF c.status = 'closed' THEN
    -- Campaigns closed before closed_at existed: close_campaign stamped
    -- updated_at with the same instant.
    closed_instant := coalesce(c.closed_at, c.updated_at);

    UPDATE public.access_tokens t
    SET revoked_at = NULL
    FROM public.campaign_assignments a
    WHERE a.id = t.assignment_id
      AND a.campaign_id = c.id
      AND a.organization_id = c.organization_id
      AND a.status = 'revoked'
      AND t.revoked_at = closed_instant;

    UPDATE public.campaign_assignments a
    SET status = CASE
          WHEN EXISTS (SELECT 1 FROM public.responses r WHERE r.assignment_id = a.id) THEN 'started'
          ELSE 'sent'
        END,
        updated_at = now()
    WHERE a.campaign_id = c.id
      AND a.organization_id = c.organization_id
      AND a.status = 'revoked'
      AND a.sent_at IS NOT NULL
      AND a.updated_at = closed_instant;

    PERFORM set_config('app.campaign_reopen', 'on', true);
  END IF;

  UPDATE public.campaigns
  SET status = 'active', closes_at = closing, closed_at = NULL, updated_at = now()
  WHERE id = c.id;

  -- Links stay valid until the new close date.
  UPDATE public.access_tokens t
  SET expires_at = closing
  FROM public.campaign_assignments a
  WHERE a.id = t.assignment_id
    AND a.campaign_id = c.id
    AND a.organization_id = c.organization_id
    AND t.revoked_at IS NULL;

  PERFORM set_config('app.campaign_reopen', 'off', true);
END
$function$;

REVOKE ALL ON FUNCTION public.extend_campaign(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.extend_campaign(uuid, date) TO authenticated, service_role;
