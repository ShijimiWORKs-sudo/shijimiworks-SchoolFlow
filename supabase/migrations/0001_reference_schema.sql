-- SchoolFlow migration 0001, derived from physical schema reference v1.0.
-- Source: SchoolFlow_Requirements_v1.0.md, unchanged requirements baseline.
-- Applied and tested against disposable native PostgreSQL 17 on Windows.
-- The original unmodified design contract remains in packages/contracts/design.
-- Requires PostgreSQL with Supabase auth.users and auth.sessions. Adapt the
-- migration role, actual server version and secrets to a disposable environment.
-- No secrets, production data, sample users or public Storage grants are included.
--
-- Security model:
--  * sf is NOT added to Supabase Data API exposed schemas.
--  * clients use the application /v1 API for upload and download; Storage write
--    credentials stay server-only. API validates JWT before transaction-local
--    app.actor_id and app.session_id. These settings are NOT authentication alone.
--  * sf_api reads through RLS; no general INSERT/UPDATE/DELETE grant is given.
--  * sf_worker can only execute reviewed worker command routines once implemented.
--  * sf_ops is a NOLOGIN capability role for reviewed SECURITY DEFINER routines;
--    it has an explicit privileged RLS policy. Never grant membership to API login.
--  * business command routines are described in the detailed design and MUST be
--    implemented + tested before granting EXECUTE. This file intentionally does
--    not expose a generic SQL/mutation function or claim all business logic exists.
--  * source rows are tombstoned before physical purge. Purge clears optional item
--    references explicitly; no document->action_item cascading delete exists.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sf_api') THEN
    CREATE ROLE sf_api NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sf_worker') THEN
    CREATE ROLE sf_worker NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sf_ops') THEN
    CREATE ROLE sf_ops NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

CREATE SCHEMA sf;
CREATE SCHEMA sf_private;
REVOKE ALL ON SCHEMA sf, sf_private FROM PUBLIC;
REVOKE ALL ON SCHEMA sf, sf_private FROM anon, authenticated;
GRANT USAGE ON SCHEMA sf, sf_private TO sf_api, sf_worker, sf_ops;
ALTER DEFAULT PRIVILEGES IN SCHEMA sf REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA sf_private REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE TYPE sf.item_type AS ENUM ('event','task','material','payment');
CREATE TYPE sf.item_scope AS ENUM ('children','household','unassigned');
CREATE TYPE sf.item_status AS ENUM ('open','in_progress','done','cancelled');
CREATE TYPE sf.date_mode AS ENUM ('unknown','date','datetime');
CREATE TYPE sf.document_state AS ENUM
  ('uploading','ready','queued','processing','review_required','confirmed',
   'failed','cancelled','deleting','deleted');
CREATE TYPE sf.original_state AS ENUM ('available','deleting','deleted','expired');
CREATE TYPE sf.job_state AS ENUM
  ('queued','running','retry_wait','succeeded','failed','cancelled','stale');

-- 01: profile id equals the initial verified Supabase user sub. Keep a minimal
-- tombstone after account erasure; auth_user_id and display_name can be removed.
CREATE TABLE sf.profiles (
  id uuid PRIMARY KEY,
  auth_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  display_name varchar(50) NOT NULL,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','deleting','deleted')),
  session_invalid_before timestamptz,
  pilot_admission_id uuid UNIQUE,
  pilot_admission_config_version varchar(80),
  pilot_claimed_at timestamptz,
  pilot_household_id uuid,
  deletion_epoch bigint NOT NULL DEFAULT 0 CHECK (deletion_epoch >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (state <> 'active' OR (auth_user_id IS NOT NULL AND auth_user_id = id)),
  CHECK ((pilot_admission_id IS NULL) = (pilot_admission_config_version IS NULL)),
  CHECK ((pilot_claimed_at IS NULL) = (pilot_household_id IS NULL)),
  CHECK (pilot_claimed_at IS NULL OR pilot_admission_id IS NOT NULL)
);

-- 02: owner_user_id is the canonical owner; membership role is checked by the
-- deferred invariant trigger below. Create household + membership atomically.
CREATE TABLE sf.households (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(50) NOT NULL,
  owner_user_id uuid NOT NULL REFERENCES sf.profiles(id),
  timezone text NOT NULL DEFAULT 'Asia/Tokyo',
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','deleting','deleted')),
  deletion_epoch bigint NOT NULL DEFAULT 0 CHECK (deletion_epoch >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0)
);

-- 03: one current row per household/user; rejoin updates the row and increments
-- membership_epoch. History lives in audit_events, not duplicate membership rows.
CREATE TABLE sf.household_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES sf.households(id),
  user_id uuid NOT NULL REFERENCES sf.profiles(id),
  role text NOT NULL CHECK (role IN ('owner','member')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','left','removed')),
  membership_epoch bigint NOT NULL DEFAULT 1 CHECK (membership_epoch > 0),
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  anonymized_before timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (household_id, id),
  UNIQUE (household_id, user_id)
);
CREATE UNIQUE INDEX memberships_one_active_household
  ON sf.household_memberships(user_id) WHERE state = 'active';
CREATE UNIQUE INDEX memberships_at_most_one_owner
  ON sf.household_memberships(household_id) WHERE state = 'active' AND role = 'owner';
CREATE INDEX memberships_lookup ON sf.household_memberships(household_id, state, user_id);
ALTER TABLE sf.profiles ADD CONSTRAINT pilot_claimed_household
  FOREIGN KEY (pilot_household_id) REFERENCES sf.households(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE sf.households ADD CONSTRAINT household_owner_membership
  FOREIGN KEY (id, owner_user_id) REFERENCES sf.household_memberships(household_id, user_id)
  DEFERRABLE INITIALLY DEFERRED;

-- 04: email_hmac uses a server-side keyed HMAC, not unkeyed low-entropy hashing.
-- All *_ciphertext fields store a versioned encryption envelope (key reference,
-- nonce and authentication tag); decryption keys are never stored in this schema.
CREATE TABLE sf.household_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES sf.households(id),
  invited_by uuid NOT NULL REFERENCES sf.profiles(id),
  email_hmac bytea NOT NULL CHECK (octet_length(email_hmac) = 32),
  email_ciphertext bytea NOT NULL,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','accepted','cancelled','expired')),
  expires_at timestamptz NOT NULL,
  accepted_by uuid REFERENCES sf.profiles(id),
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (household_id, id),
  FOREIGN KEY (household_id, invited_by) REFERENCES sf.household_memberships(household_id, user_id),
  FOREIGN KEY (household_id, accepted_by) REFERENCES sf.household_memberships(household_id, user_id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours'),
  CHECK ((state = 'accepted') = (accepted_by IS NOT NULL AND accepted_at IS NOT NULL))
);
CREATE INDEX invites_pending ON sf.household_invites(household_id, expires_at) WHERE state = 'pending';

-- 05: accepting transfers ownership, not subscription payer ownership.
CREATE TABLE sf.ownership_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES sf.households(id),
  from_user_id uuid NOT NULL,
  to_user_id uuid NOT NULL,
  expected_household_version bigint NOT NULL CHECK (expected_household_version > 0),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','accepted','cancelled','expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (household_id, from_user_id) REFERENCES sf.household_memberships(household_id, user_id),
  FOREIGN KEY (household_id, to_user_id) REFERENCES sf.household_memberships(household_id, user_id),
  CHECK (from_user_id <> to_user_id),
  CHECK (expires_at > created_at)
);
CREATE UNIQUE INDEX ownership_one_pending
  ON sf.ownership_transfers(household_id) WHERE state = 'pending';

-- 06/07: archive does not rewrite past enrollment labels.
CREATE TABLE sf.child_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES sf.households(id),
  nickname varchar(30) NOT NULL,
  color char(7) NOT NULL CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (household_id, id)
);
CREATE TABLE sf.child_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  child_id uuid NOT NULL,
  school_year smallint NOT NULL CHECK (school_year BETWEEN 1900 AND 2200),
  organization_kind text NOT NULL CHECK (organization_kind IN ('school','nursery','lesson','other')),
  school_name varchar(120),
  grade varchar(30),
  class_name varchar(30),
  starts_on date NOT NULL,
  ends_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (household_id, child_id) REFERENCES sf.child_profiles(household_id, id),
  UNIQUE (household_id, id),
  CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX enrollments_by_child ON sf.child_enrollments(household_id, child_id, school_year DESC);

-- 08: upload_manifest contains opaque object keys + byte counts, never public
-- URLs. Raw upload is not a shared original and is purged after normalization.
-- Upload uses authenticated SchoolFlow PUT streaming with a 5-minute token,
-- NOT a client-facing Supabase signed-upload URL. Each manifest entry stores
-- file_key, expected_bytes, received_bytes, actual_sha256, completed_at,
-- upload_state, lease_token and lease_until. Claim before streaming, outside DB
-- transaction, then recheck actor/epoch/lease before recording completion.
-- Failed/stale completion deletes the orphan object. register_document locks
-- the household and permits <=2 uploading/ready documents per household;
-- this pending-upload limit is distinct from the extraction-job limit.
CREATE TABLE sf.documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES sf.households(id),
  created_by uuid NOT NULL REFERENCES sf.profiles(id),
  client_document_key uuid NOT NULL,
  title varchar(120) NOT NULL DEFAULT '読み取り資料',
  issuer varchar(120),
  issue_date date,
  state sf.document_state NOT NULL DEFAULT 'uploading',
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','household')),
  original_state sf.original_state NOT NULL DEFAULT 'available',
  upload_manifest jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(upload_manifest) = 'array'),
  upload_expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  raw_purged_at timestamptz,
  total_bytes bigint NOT NULL DEFAULT 0 CHECK (total_bytes BETWEEN 0 AND 20000000),
  source_page_count integer CHECK (source_page_count BETWEEN 1 AND 50),
  selected_page_count integer CHECK (selected_page_count BETWEEN 1 AND 5),
  content_sha256 bytea CHECK (content_sha256 IS NULL OR octet_length(content_sha256) = 32),
  selection_sha256 bytea CHECK (selection_sha256 IS NULL OR octet_length(selection_sha256) = 32),
  current_generation integer NOT NULL DEFAULT 0 CHECK (current_generation >= 0),
  manual_reanalysis_count integer NOT NULL DEFAULT 0 CHECK (manual_reanalysis_count >= 0),
  first_confirmed_at timestamptz,
  original_expires_at timestamptz,
  draft_expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  deletion_epoch bigint NOT NULL DEFAULT 0 CHECK (deletion_epoch >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (household_id, id),
  UNIQUE (household_id, created_by, client_document_key),
  FOREIGN KEY (household_id, created_by) REFERENCES sf.household_memberships(household_id, user_id),
  CHECK (visibility <> 'household' OR first_confirmed_at IS NOT NULL),
  CHECK (first_confirmed_at IS NULL OR original_expires_at IS NOT NULL)
);
CREATE INDEX document_dedup ON sf.documents(household_id, content_sha256, selection_sha256) WHERE deleted_at IS NULL;
CREATE INDEX documents_private ON sf.documents(household_id, created_by, created_at DESC, id)
  WHERE visibility = 'private' AND deleted_at IS NULL;
CREATE INDEX documents_shared ON sf.documents(household_id, created_at DESC, id)
  WHERE visibility = 'household' AND deleted_at IS NULL;
CREATE INDEX documents_expiry ON sf.documents(original_expires_at) WHERE original_state = 'available';

-- 09: page_number is 1..5 after selection; source_page_number is the original
-- PDF page. Crop/rotation are normalized before sharing these page objects.
CREATE TABLE sf.document_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  document_id uuid NOT NULL,
  page_number smallint NOT NULL CHECK (page_number BETWEEN 1 AND 5),
  source_page_number smallint NOT NULL CHECK (source_page_number BETWEEN 1 AND 50),
  object_key text NOT NULL UNIQUE,
  thumbnail_key text,
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg','image/png')),
  width_px integer NOT NULL CHECK (width_px > 0),
  height_px integer NOT NULL CHECK (height_px > 0),
  rotation smallint NOT NULL DEFAULT 0 CHECK (rotation IN (0,90,180,270)),
  content_sha256 bytea NOT NULL CHECK (octet_length(content_sha256) = 32),
  ocr_text text,
  ocr_blocks jsonb CHECK (ocr_blocks IS NULL OR jsonb_typeof(ocr_blocks) = 'array'),
  original_deleted_at timestamptz,
  FOREIGN KEY (household_id, document_id) REFERENCES sf.documents(household_id, id),
  UNIQUE (household_id, id),
  UNIQUE (household_id, document_id, page_number),
  CHECK (width_px::bigint * height_px::bigint <= 25000000)
);

-- 10: attempt_count includes the first attempt and at most two automatic retry
-- attempts. Lease token is a fencing token; a stale worker cannot commit results.
CREATE TABLE sf.extraction_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  document_id uuid NOT NULL,
  requested_by uuid NOT NULL REFERENCES sf.profiles(id),
  request_key uuid NOT NULL,
  generation integer NOT NULL CHECK (generation > 0),
  request_kind text NOT NULL CHECK (request_kind IN ('initial','user_reanalysis')),
  state sf.job_state NOT NULL DEFAULT 'queued',
  stage text NOT NULL DEFAULT 'validation' CHECK (stage IN ('validation','ocr','structure','post_validation','complete')),
  result_kind text CHECK (result_kind IN ('candidates','no_candidates','unreadable')),
  attempt_count smallint NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  lease_token uuid,
  lease_until timestamptz,
  attempt_deadline_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  captured_document_epoch bigint NOT NULL,
  captured_household_epoch bigint NOT NULL,
  captured_membership_epoch bigint NOT NULL,
  consent_version varchar(80) NOT NULL,
  captured_consent_version bigint NOT NULL CHECK (captured_consent_version > 0),
  provider_configuration_version varchar(80) NOT NULL,
  error_code varchar(60),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (household_id, document_id) REFERENCES sf.documents(household_id, id),
  FOREIGN KEY (household_id, requested_by) REFERENCES sf.household_memberships(household_id, user_id),
  UNIQUE (household_id, id),
  UNIQUE (household_id, id, document_id),
  UNIQUE (household_id, requested_by, request_key),
  UNIQUE (household_id, document_id, generation),
  CHECK (state <> 'running' OR (lease_token IS NOT NULL AND lease_until IS NOT NULL AND attempt_deadline_at IS NOT NULL))
);
CREATE UNIQUE INDEX jobs_one_live_generation ON sf.extraction_jobs(document_id)
  WHERE state IN ('queued','running','retry_wait');
CREATE INDEX jobs_due ON sf.extraction_jobs(next_attempt_at, id) WHERE state IN ('queued','retry_wait');
CREATE INDEX jobs_lease_expiry ON sf.extraction_jobs(lease_until) WHERE state = 'running';

-- 11: payload is immutable source output validated against extraction.schema.json.
-- edited_payload and draft_variants store private human edits; all share version.
-- confirmed_variants is an append-only receipt array with operation, variant_key,
-- client_item_key, item_id and canonical request hash (no field values).
-- Model-supplied authorization/household ids are never accepted.
CREATE TABLE sf.extraction_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  job_id uuid NOT NULL,
  document_id uuid NOT NULL,
  candidate_index smallint NOT NULL CHECK (candidate_index BETWEEN 1 AND 50),
  origin text NOT NULL DEFAULT 'ai' CHECK (origin IN ('ai','manual')),
  client_candidate_key uuid,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  edited_payload jsonb CHECK (edited_payload IS NULL OR jsonb_typeof(edited_payload) = 'object'),
  draft_variants jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(draft_variants) = 'array' AND jsonb_array_length(draft_variants) <= 10),
  confirmed_variants jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(confirmed_variants) = 'array' AND jsonb_array_length(confirmed_variants) <= 10),
  review_state text NOT NULL DEFAULT 'pending' CHECK (review_state IN ('pending','reviewed','discarded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (household_id, job_id, document_id) REFERENCES sf.extraction_jobs(household_id, id, document_id),
  FOREIGN KEY (household_id, document_id) REFERENCES sf.documents(household_id, id),
  UNIQUE (household_id, id),
  UNIQUE (household_id, id, document_id),
  UNIQUE (job_id, candidate_index),
  UNIQUE (document_id, client_candidate_key),
  CHECK (origin <> 'manual' OR client_candidate_key IS NOT NULL),
  CHECK (octet_length(payload::text) <= 65536),
  CHECK (edited_payload IS NULL OR octet_length(edited_payload::text) <= 65536),
  CHECK (octet_length(draft_variants::text) <= 655360)
);

-- 12: confirmed items only. Source references are optional and NEVER cascade.
-- source_candidate_key is an immutable opaque confirmation identity, not a FK;
-- it survives the 30-day candidate purge and preserves split-item idempotency.
-- Scope child count is a transaction invariant. variant_key describes original
-- confirmation identity; later child/field edits never rewrite that identity.
CREATE TABLE sf.action_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES sf.households(id),
  client_item_key uuid NOT NULL,
  type sf.item_type NOT NULL,
  scope sf.item_scope NOT NULL,
  status sf.item_status NOT NULL DEFAULT 'open',
  title varchar(120) NOT NULL,
  description varchar(2000),
  condition_text varchar(500),
  date_mode sf.date_mode NOT NULL,
  due_date date,
  due_time time,
  start_date date,
  end_date date,
  start_at timestamptz,
  end_at timestamptz,
  timezone text NOT NULL DEFAULT 'Asia/Tokyo',
  required_on date,
  prepare_on date,
  date_expression varchar(500),
  amount_jpy bigint CHECK (amount_jpy BETWEEN 0 AND 99999999),
  amount_basis text NOT NULL DEFAULT 'not_applicable' CHECK (amount_basis IN ('per_child','household_total','unknown','not_applicable')),
  payment_method_note varchar(200),
  assignee_id uuid,
  source_document_id uuid,
  source_candidate_id uuid,
  source_candidate_key uuid,
  variant_key varchar(50),
  source_state text NOT NULL DEFAULT 'none' CHECK (source_state IN ('none','available','deleted','expired')),
  acknowledged_issues jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(acknowledged_issues) = 'array'),
  confirmed_by uuid NOT NULL REFERENCES sf.profiles(id),
  updated_by uuid NOT NULL REFERENCES sf.profiles(id),
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  user_updated_at timestamptz NOT NULL DEFAULT now(),
  retention_until timestamptz NOT NULL,
  deletion_epoch bigint NOT NULL DEFAULT 0 CHECK (deletion_epoch >= 0),
  deleted_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (household_id, assignee_id) REFERENCES sf.household_memberships(household_id, user_id),
  FOREIGN KEY (household_id, confirmed_by) REFERENCES sf.household_memberships(household_id, user_id),
  FOREIGN KEY (household_id, updated_by) REFERENCES sf.household_memberships(household_id, user_id),
  FOREIGN KEY (household_id, source_document_id) REFERENCES sf.documents(household_id, id),
  FOREIGN KEY (household_id, source_candidate_id, source_document_id) REFERENCES sf.extraction_candidates(household_id, id, document_id),
  UNIQUE (household_id, id),
  UNIQUE (household_id, client_item_key),
  UNIQUE (source_candidate_key, variant_key),
  CHECK ((source_candidate_key IS NULL) = (variant_key IS NULL)),
  CHECK (source_candidate_id IS NULL OR (source_document_id IS NOT NULL AND source_candidate_key IS NOT NULL AND source_candidate_id = source_candidate_key)),
  CHECK (variant_key IS NULL OR variant_key = 'shared' OR variant_key ~ '^child:[0-9a-f-]{36}$'),
  CHECK (type = 'payment' OR (amount_jpy IS NULL AND payment_method_note IS NULL)),
  CHECK ((type = 'payment') = (amount_basis <> 'not_applicable')),
  CHECK (type = 'material' OR (required_on IS NULL AND prepare_on IS NULL)),
  CHECK (type <> 'material' OR due_date IS NOT DISTINCT FROM coalesce(prepare_on, required_on)),
  CHECK (due_time IS NULL OR due_time < time '24:00'),
  CHECK (
    (date_mode = 'unknown' AND due_date IS NULL AND due_time IS NULL AND
      start_date IS NULL AND end_date IS NULL AND start_at IS NULL AND end_at IS NULL)
    OR
    (type = 'event' AND due_date IS NULL AND due_time IS NULL AND
      ((date_mode = 'date' AND start_date IS NOT NULL AND (end_date IS NULL OR end_date >= start_date) AND
        start_at IS NULL AND end_at IS NULL)
       OR (date_mode = 'datetime' AND start_at IS NOT NULL AND (end_at IS NULL OR end_at > start_at) AND
        start_date IS NULL AND end_date IS NULL)))
    OR
    (type <> 'event' AND start_date IS NULL AND end_date IS NULL AND start_at IS NULL AND end_at IS NULL
      AND due_date IS NOT NULL AND
      ((date_mode = 'date' AND due_time IS NULL) OR (date_mode = 'datetime' AND due_time IS NOT NULL)))
  )
);
CREATE INDEX items_due ON sf.action_items(household_id, due_date, id)
  WHERE deleted_at IS NULL AND status IN ('open','in_progress');
CREATE INDEX items_event ON sf.action_items(household_id, start_date, start_at, id)
  WHERE deleted_at IS NULL AND type = 'event';
CREATE INDEX items_updated ON sf.action_items(household_id, updated_at DESC, id) WHERE deleted_at IS NULL;
CREATE INDEX items_retention ON sf.action_items(retention_until) WHERE deleted_at IS NULL;

-- 13/14: composite FKs prevent cross-household child/item references.
CREATE TABLE sf.item_children (
  household_id uuid NOT NULL,
  item_id uuid NOT NULL,
  child_id uuid NOT NULL,
  PRIMARY KEY (item_id, child_id),
  FOREIGN KEY (household_id, item_id) REFERENCES sf.action_items(household_id, id) ON DELETE CASCADE,
  FOREIGN KEY (household_id, child_id) REFERENCES sf.child_profiles(household_id, id)
);
CREATE INDEX item_children_by_child ON sf.item_children(household_id, child_id, item_id);
CREATE TABLE sf.item_checklist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  item_id uuid NOT NULL,
  child_id uuid,
  label varchar(120) NOT NULL,
  position smallint NOT NULL CHECK (position >= 0),
  is_done boolean NOT NULL DEFAULT false,
  done_by uuid REFERENCES sf.profiles(id),
  done_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (household_id, item_id) REFERENCES sf.action_items(household_id, id) ON DELETE CASCADE,
  FOREIGN KEY (household_id, child_id) REFERENCES sf.child_profiles(household_id, id),
  FOREIGN KEY (item_id, child_id) REFERENCES sf.item_children(item_id, child_id),
  FOREIGN KEY (household_id, done_by) REFERENCES sf.household_memberships(household_id, user_id),
  UNIQUE (household_id, id),
  UNIQUE (item_id, position),
  CHECK (is_done = (done_at IS NOT NULL)),
  CHECK (is_done OR done_by IS NULL)
);

-- 15/16: evidence excerpts survive original purge but not item deletion.
CREATE TABLE sf.item_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  item_id uuid NOT NULL,
  field_name varchar(120) NOT NULL,
  source_document_id uuid,
  page_number smallint CHECK (page_number BETWEEN 1 AND 5),
  source_page_number smallint CHECK (source_page_number BETWEEN 1 AND 50),
  excerpt varchar(500) NOT NULL,
  inferred boolean NOT NULL DEFAULT false,
  source_deleted boolean NOT NULL DEFAULT false,
  FOREIGN KEY (household_id, item_id) REFERENCES sf.action_items(household_id, id) ON DELETE CASCADE,
  FOREIGN KEY (household_id, source_document_id) REFERENCES sf.documents(household_id, id),
  UNIQUE (household_id, id)
);
CREATE TABLE sf.item_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  item_id uuid NOT NULL,
  item_version bigint NOT NULL CHECK (item_version > 0),
  actor_id uuid REFERENCES sf.profiles(id),
  changed_fields jsonb NOT NULL CHECK (jsonb_typeof(changed_fields) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '90 days',
  FOREIGN KEY (household_id, item_id) REFERENCES sf.action_items(household_id, id) ON DELETE CASCADE,
  FOREIGN KEY (household_id, actor_id) REFERENCES sf.household_memberships(household_id, user_id),
  UNIQUE (item_id, item_version)
);

-- 17: no external event id is required. Handoff is not proof of Android save.
CREATE TABLE sf.calendar_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  item_id uuid NOT NULL,
  item_version bigint NOT NULL CHECK (item_version > 0),
  user_id uuid NOT NULL REFERENCES sf.profiles(id),
  mode text NOT NULL CHECK (mode IN ('ics','os_dialog')),
  calendar_uid varchar(120) NOT NULL,
  state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared','handed_off','save_confirmed','cancelled','unknown')),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  platform text NOT NULL CHECK (platform IN ('ios','android','web')),
  external_event_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  handed_off_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (household_id, item_id) REFERENCES sf.action_items(household_id, id),
  FOREIGN KEY (household_id, user_id) REFERENCES sf.household_memberships(household_id, user_id),
  CHECK (platform <> 'android' OR state <> 'save_confirmed')
);

-- 18/19: token is encrypted at application level. Ordinary API output omits it.
CREATE TABLE sf.devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES sf.profiles(id),
  installation_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('ios','android','web')),
  token_ciphertext bytea,
  token_hmac bytea UNIQUE,
  permission text NOT NULL DEFAULT 'unknown' CHECK (permission IN ('unknown','denied','provisional','granted')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','revoked','invalid')),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (user_id, installation_id),
  UNIQUE (user_id, id)
);
CREATE TABLE sf.notification_preferences (
  household_id uuid NOT NULL,
  user_id uuid NOT NULL,
  evening_enabled boolean NOT NULL DEFAULT true,
  evening_time time NOT NULL DEFAULT time '20:00',
  morning_enabled boolean NOT NULL DEFAULT false,
  morning_time time NOT NULL DEFAULT time '07:00',
  audience text NOT NULL DEFAULT 'self_and_unassigned' CHECK (audience IN ('self_and_unassigned','all_household')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (household_id, user_id),
  FOREIGN KEY (household_id, user_id) REFERENCES sf.household_memberships(household_id, user_id)
);

-- 20/21: one in-app digest per user/slot/date, one delivery per device.
CREATE TABLE sf.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  user_id uuid NOT NULL,
  local_date date NOT NULL,
  slot text NOT NULL CHECK (slot IN ('evening','morning','retention')),
  item_refs jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(item_refs) = 'array'),
  dispatch_state text NOT NULL DEFAULT 'planned' CHECK (dispatch_state IN ('planned','sent','missed','suppressed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  deleted_at timestamptz,
  FOREIGN KEY (household_id, user_id) REFERENCES sf.household_memberships(household_id, user_id),
  UNIQUE (household_id, id),
  UNIQUE (household_id, id, user_id),
  UNIQUE (household_id, user_id, local_date, slot)
);
CREATE TABLE sf.notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  notification_id uuid NOT NULL,
  user_id uuid NOT NULL,
  device_id uuid NOT NULL,
  captured_membership_epoch bigint NOT NULL,
  captured_household_epoch bigint NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','accepted','failed','unknown','cancelled')),
  provider_ticket_id text,
  provider_receipt_status text,
  attempt_count smallint NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  lease_token uuid,
  lease_until timestamptz,
  sent_at timestamptz,
  FOREIGN KEY (household_id, notification_id, user_id) REFERENCES sf.notifications(household_id, id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, device_id) REFERENCES sf.devices(user_id, id),
  UNIQUE (notification_id, device_id)
);

-- 22/23: one provider/original transaction belongs to one household forever.
-- encrypted provider references may be retained separately according to policy.
CREATE TABLE sf.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES sf.households(id),
  payer_user_id uuid NOT NULL REFERENCES sf.profiles(id),
  provider varchar(30) NOT NULL,
  original_transaction_hmac bytea NOT NULL CHECK (octet_length(original_transaction_hmac) = 32),
  original_transaction_ciphertext bytea NOT NULL,
  product_id varchar(120) NOT NULL,
  plan text NOT NULL CHECK (plan IN ('premium_monthly','premium_yearly')),
  state text NOT NULL CHECK (state IN ('active','grace','expired','revoked')),
  starts_at timestamptz NOT NULL,
  entitlement_until timestamptz NOT NULL,
  auto_renew boolean NOT NULL DEFAULT false,
  provider_state_version text,
  last_verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (provider, original_transaction_hmac),
  UNIQUE (household_id, id),
  FOREIGN KEY (household_id, payer_user_id) REFERENCES sf.household_memberships(household_id, user_id),
  CHECK (entitlement_until >= starts_at)
);
CREATE INDEX subscriptions_entitlement ON sf.subscriptions(household_id, entitlement_until DESC)
  WHERE state IN ('active','grace');
CREATE TABLE sf.billing_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid,
  subscription_id uuid,
  provider varchar(30) NOT NULL,
  provider_event_id text NOT NULL,
  event_source text NOT NULL DEFAULT 'webhook' CHECK (event_source IN ('webhook','client_verification')),
  requested_by uuid REFERENCES sf.profiles(id),
  client_request_id uuid,
  request_hash bytea CHECK (request_hash IS NULL OR octet_length(request_hash) = 32),
  verification_state text NOT NULL CHECK (verification_state IN ('received','verified','rejected','applied','ignored')),
  event_time timestamptz,
  received_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  signed_payload_ciphertext bytea,
  payload_expires_at timestamptz,
  error_code varchar(60),
  FOREIGN KEY (household_id, subscription_id) REFERENCES sf.subscriptions(household_id, id),
  UNIQUE (provider, provider_event_id),
  UNIQUE (requested_by, client_request_id),
  CHECK (subscription_id IS NULL OR household_id IS NOT NULL),
  CHECK (event_source <> 'client_verification' OR (requested_by IS NOT NULL AND client_request_id IS NOT NULL AND request_hash IS NOT NULL))
);

-- 24-26: counters are owned by locked domain commands. An entitlement downgrade
-- may leave consumed > current allowance; do not destroy historical consumption.
CREATE TABLE sf.usage_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES sf.households(id),
  period_kind text NOT NULL CHECK (period_kind IN ('pilot','calendar_month')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  allowance_documents integer NOT NULL CHECK (allowance_documents >= 0),
  allowance_pages integer NOT NULL CHECK (allowance_pages >= 0),
  consumed_documents integer NOT NULL DEFAULT 0 CHECK (consumed_documents >= 0),
  consumed_pages integer NOT NULL DEFAULT 0 CHECK (consumed_pages >= 0),
  reserved_documents integer NOT NULL DEFAULT 0 CHECK (reserved_documents >= 0),
  reserved_pages integer NOT NULL DEFAULT 0 CHECK (reserved_pages >= 0),
  entitlement_version bigint NOT NULL DEFAULT 1 CHECK (entitlement_version > 0),
  UNIQUE (household_id, id),
  UNIQUE (household_id, period_kind, starts_at),
  CHECK (ends_at > starts_at)
);
CREATE TABLE sf.usage_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  period_id uuid NOT NULL,
  job_id uuid NOT NULL,
  document_units smallint NOT NULL CHECK (document_units IN (0,1)),
  page_units smallint NOT NULL CHECK (page_units BETWEEN 0 AND 5),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','consumed','released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  FOREIGN KEY (household_id, period_id) REFERENCES sf.usage_periods(household_id, id),
  FOREIGN KEY (household_id, job_id) REFERENCES sf.extraction_jobs(household_id, id),
  UNIQUE (job_id),
  UNIQUE (household_id, id)
);
CREATE TABLE sf.usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  job_id uuid NOT NULL,
  event_key text NOT NULL UNIQUE,
  event_type text NOT NULL CHECK (event_type IN ('reserve','consume','release','external_attempt','cost_settle')),
  attempt_no smallint CHECK (attempt_no BETWEEN 1 AND 3),
  document_delta smallint NOT NULL DEFAULT 0,
  page_delta smallint NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (household_id, job_id) REFERENCES sf.extraction_jobs(household_id, id)
);

-- 27/28: budget uses integer micro-JPY after a documented price/FX estimate.
-- Provider native amount, unit counts, model/config revision may be in metadata.
CREATE TABLE sf.service_budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_start date NOT NULL UNIQUE,
  period_end date NOT NULL,
  budget_micros bigint NOT NULL CHECK (budget_micros >= 0),
  reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  spent_micros bigint NOT NULL DEFAULT 0 CHECK (spent_micros >= 0),
  ai_enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end > period_start)
);
CREATE TABLE sf.cost_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  job_id uuid NOT NULL,
  budget_id uuid NOT NULL REFERENCES sf.service_budgets(id),
  attempt_no smallint NOT NULL CHECK (attempt_no BETWEEN 1 AND 3),
  estimated_micros bigint NOT NULL CHECK (estimated_micros >= 0),
  actual_micros bigint CHECK (actual_micros >= 0),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','settled','unknown','released')),
  price_configuration_version varchar(50) NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  FOREIGN KEY (household_id, job_id) REFERENCES sf.extraction_jobs(household_id, id),
  UNIQUE (job_id, attempt_no)
);

-- 29: daily attempts never refunded for a started external pipeline.
CREATE TABLE sf.daily_attempt_counters (
  household_id uuid NOT NULL REFERENCES sf.households(id),
  local_date date NOT NULL,
  started_attempts integer NOT NULL DEFAULT 0 CHECK (started_attempts >= 0),
  attempt_limit integer NOT NULL DEFAULT 20 CHECK (attempt_limit BETWEEN 0 AND 1000),
  PRIMARY KEY (household_id, local_date),
  CHECK (started_attempts <= attempt_limit)
);

-- 30: response_ref contains identifiers/status only, not source text or signed
-- URLs. Replay rechecks live authorization and reconstructs the response.
CREATE TABLE sf.api_idempotency (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES sf.profiles(id),
  household_id uuid REFERENCES sf.households(id),
  route_key varchar(120) NOT NULL,
  key_hash bytea NOT NULL CHECK (octet_length(key_hash) = 32),
  request_hash bytea NOT NULL CHECK (octet_length(request_hash) = 32),
  state text NOT NULL CHECK (state IN ('processing','succeeded','failed')),
  response_status smallint CHECK (response_status BETWEEN 100 AND 599),
  response_ref jsonb CHECK (response_ref IS NULL OR jsonb_typeof(response_ref) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  FOREIGN KEY (household_id, actor_id) REFERENCES sf.household_memberships(household_id, user_id),
  UNIQUE (actor_id, route_key, key_hash)
);

-- 31: written in the business transaction; Cloud Tasks dispatch after commit.
-- An outbox lease transaction is committed before starting another domain command.
CREATE TABLE sf.outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid REFERENCES sf.households(id),
  topic varchar(60) NOT NULL,
  aggregate_id uuid NOT NULL,
  event_key text NOT NULL UNIQUE,
  payload jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload) = 'object'),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','dispatching','dispatched','failed')),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  dispatch_attempts integer NOT NULL DEFAULT 0 CHECK (dispatch_attempts >= 0),
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz
);
CREATE INDEX outbox_due ON sf.outbox_events(next_attempt_at, id) WHERE state IN ('pending','failed');

-- 32: tombstone/erasure journal is replicated separately from ordinary backups.
-- targets are UUID/object-key references only. Do not copy personal contents here.
CREATE TABLE sf.deletion_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid,
  requested_by uuid REFERENCES sf.profiles(id),
  scope text NOT NULL CHECK (scope IN ('original','document_and_items','item','account','household','retention')),
  target_id uuid NOT NULL,
  target_epoch bigint NOT NULL CHECK (target_epoch >= 0),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','retry_wait','completed','failed')),
  targets jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(targets) = 'object'),
  requested_at timestamptz NOT NULL DEFAULT now(),
  active_purge_due_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  backup_expiry_due_at timestamptz NOT NULL DEFAULT now() + interval '35 days',
  completed_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  error_code varchar(60),
  UNIQUE (scope, target_id, target_epoch)
);
CREATE INDEX deletion_due ON sf.deletion_jobs(next_attempt_at, id) WHERE state IN ('queued','retry_wait');

-- 33: consent rows are current state, with version and a structured audit event
-- for every transition. External-processing validity must
-- be rechecked before send and completion, never frozen solely into a job payload.
CREATE TABLE sf.consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES sf.profiles(id),
  purpose text NOT NULL CHECK (purpose IN ('terms','privacy','ai_processing','optional_analytics')),
  accepted boolean NOT NULL DEFAULT false,
  notice_version varchar(80) NOT NULL,
  provider_config_version varchar(80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  granted_at timestamptz,
  revoked_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (user_id, purpose),
  CHECK (NOT accepted OR granted_at IS NOT NULL),
  CHECK (purpose <> 'ai_processing' OR NOT accepted OR provider_config_version IS NOT NULL),
  CHECK (revoked_at IS NULL OR granted_at IS NULL OR revoked_at >= granted_at)
);

-- 34: structured IDs, operation labels and outcome only. No original/patch text.
CREATE TABLE sf.audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid,
  actor_id uuid REFERENCES sf.profiles(id),
  operation varchar(60) NOT NULL,
  resource_type varchar(40) NOT NULL,
  resource_id uuid,
  request_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('allowed','denied','failed')),
  details jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '90 days'
);

-- 35: Auth logout revokes refresh session; this blacklist closes application
-- access immediately while an already-issued access JWT might still be valid.
CREATE TABLE sf.revoked_sessions (
  session_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES sf.profiles(id),
  session_created_at timestamptz NOT NULL,
  revoked_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  reason varchar(40) NOT NULL,
  CHECK (expires_at > revoked_at),
  CHECK (expires_at >= session_created_at + interval '30 days')
);

-- 36: household export metadata only. The generated object is private, expires
-- in <=24h, and is streamed through API authorization on every GET. snapshot_refs
-- stores item(id,version,deletion_epoch), child(id,version), profile(id,version),
-- membership(id,version) arrays; a deleted/changed dependency invalidates output.
CREATE TABLE sf.data_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  format text NOT NULL CHECK (format IN ('json','csv')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','ready','failed','expired')),
  captured_household_version bigint NOT NULL CHECK (captured_household_version > 0),
  captured_household_epoch bigint NOT NULL,
  captured_membership_epoch bigint NOT NULL,
  snapshot_at timestamptz,
  snapshot_refs jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(snapshot_refs) = 'object'),
  object_key text UNIQUE,
  lease_token uuid,
  lease_until timestamptz,
  error_code varchar(60),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (household_id, requested_by) REFERENCES sf.household_memberships(household_id, user_id),
  UNIQUE (household_id, id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours'),
  CHECK (status <> 'ready' OR (object_key IS NOT NULL AND snapshot_at IS NOT NULL)),
  CHECK (octet_length(snapshot_refs::text) <= 1048576)
);
CREATE INDEX data_exports_expiry ON sf.data_exports(expires_at) WHERE status <> 'expired';

-- 37: no source attachment. Request text is encrypted separately and never
-- copied to outbox, analytics or operational logs. 90d is a design retention
-- proposal for support content; earlier privacy erasure overrides this limit.
CREATE TABLE sf.support_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  category text NOT NULL CHECK (category IN ('usage','extraction','billing','privacy','bug')),
  message_ciphertext bytea NOT NULL,
  related_request_id uuid,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received','triaged','answered','closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  first_response_at timestamptz,
  closed_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '90 days',
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (household_id, requested_by) REFERENCES sf.household_memberships(household_id, user_id),
  UNIQUE (household_id, id)
);
CREATE INDEX support_requests_expiry ON sf.support_requests(expires_at);

-- Common immutable-tenant/version trigger. All versioned writes use WHERE
-- version = expected_version in the domain command; zero rows -> HTTP 412.
CREATE FUNCTION sf_private.guard_tenant_and_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF to_jsonb(NEW)->>'household_id' IS DISTINCT FROM to_jsonb(OLD)->>'household_id' THEN
    RAISE EXCEPTION 'household_id is immutable' USING ERRCODE = '23514';
  END IF;
  IF to_jsonb(NEW)->>'id' IS DISTINCT FROM to_jsonb(OLD)->>'id' THEN
    RAISE EXCEPTION 'id is immutable' USING ERRCODE = '23514';
  END IF;
  NEW.version := OLD.version + 1;
  IF to_jsonb(NEW) ? 'updated_at' THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object('updated_at', clock_timestamp()));
  END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['profiles','households','household_memberships','household_invites',
    'ownership_transfers','child_profiles','child_enrollments','documents','extraction_jobs',
    'extraction_candidates','action_items','item_checklist_entries','calendar_exports',
    'devices','notification_preferences','subscriptions','consents','data_exports','support_requests'] LOOP
    EXECUTE format('CREATE TRIGGER row_version BEFORE UPDATE ON sf.%I FOR EACH ROW EXECUTE FUNCTION sf_private.guard_tenant_and_version()', t);
  END LOOP;
END $$;

-- Preserve permanent business identity while permitting source FK detachment.
CREATE FUNCTION sf_private.guard_business_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE k text;
BEGIN
  FOREACH k IN ARRAY TG_ARGV LOOP
    IF to_jsonb(NEW)->k IS DISTINCT FROM to_jsonb(OLD)->k THEN
      RAISE EXCEPTION 'immutable business identity: %', k USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER candidate_identity BEFORE UPDATE ON sf.extraction_candidates
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_business_identity('job_id','document_id','candidate_index','origin','client_candidate_key','payload');
CREATE FUNCTION sf_private.guard_confirmation_receipts() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT (NEW.confirmed_variants @> OLD.confirmed_variants) THEN
    RAISE EXCEPTION 'confirmation receipts are append-only' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER candidate_confirmations BEFORE UPDATE ON sf.extraction_candidates
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_confirmation_receipts();
CREATE TRIGGER item_identity BEFORE UPDATE ON sf.action_items
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_business_identity('client_item_key','source_candidate_key','variant_key');
CREATE TRIGGER document_identity BEFORE UPDATE ON sf.documents
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_business_identity('created_by','client_document_key');
CREATE TRIGGER membership_identity BEFORE UPDATE ON sf.household_memberships
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_business_identity('user_id');
CREATE TRIGGER enrollment_identity BEFORE UPDATE ON sf.child_enrollments
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_business_identity('child_id');
CREATE TRIGGER device_identity BEFORE UPDATE ON sf.devices
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_business_identity('user_id','installation_id');
CREATE TRIGGER notification_identity BEFORE UPDATE ON sf.notifications
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_business_identity('household_id','user_id','local_date','slot');
CREATE TRIGGER subscription_identity BEFORE UPDATE ON sf.subscriptions
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_business_identity('payer_user_id','provider','original_transaction_hmac');
CREATE TRIGGER consent_identity BEFORE UPDATE ON sf.consents
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_business_identity('user_id','purpose');
CREATE FUNCTION sf_private.guard_anonymization_cutoff() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.anonymized_before IS NOT NULL AND
    (NEW.anonymized_before IS NULL OR NEW.anonymized_before < OLD.anonymized_before) THEN
    RAISE EXCEPTION 'anonymization cutoff cannot move backwards' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER membership_anonymization BEFORE UPDATE ON sf.household_memberships
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_anonymization_cutoff();
CREATE FUNCTION sf_private.guard_pilot_claim() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.pilot_admission_id IS NOT NULL AND NEW.pilot_admission_id IS DISTINCT FROM OLD.pilot_admission_id THEN
    RAISE EXCEPTION 'pilot admission identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.pilot_claimed_at IS NOT NULL AND
    (NEW.pilot_claimed_at IS DISTINCT FROM OLD.pilot_claimed_at OR
     NEW.pilot_household_id IS DISTINCT FROM OLD.pilot_household_id) THEN
    RAISE EXCEPTION 'pilot claim cannot be reset' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pilot_claim_once BEFORE UPDATE ON sf.profiles
  FOR EACH ROW EXECUTE FUNCTION sf_private.guard_pilot_claim();

-- Enforce cross-row family limits at transaction end. Business commands first
-- lock this household row, so concurrent acceptance/add-child calls serialize.
CREATE FUNCTION sf_private.assert_household_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  h uuid;
  owner_id uuid;
  household_state text;
  total_members integer;
  correct_owner integer;
  active_children integer;
BEGIN
  h := coalesce((to_jsonb(NEW)->>TG_ARGV[0])::uuid, (to_jsonb(OLD)->>TG_ARGV[0])::uuid);
  SELECT owner_user_id, state INTO owner_id, household_state FROM sf.households WHERE id = h FOR UPDATE;
  IF NOT FOUND OR household_state <> 'active' THEN RETURN NULL; END IF;
  SELECT count(*), count(*) FILTER (WHERE role = 'owner' AND user_id = owner_id)
    INTO total_members, correct_owner FROM sf.household_memberships WHERE household_id = h AND state = 'active';
  SELECT count(*) INTO active_children FROM sf.child_profiles WHERE household_id = h AND state = 'active';
  IF total_members NOT BETWEEN 1 AND 4 OR correct_owner <> 1 OR active_children > 10 THEN
    RAISE EXCEPTION 'invalid household membership/owner/child count' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER household_shape AFTER INSERT OR UPDATE ON sf.households
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sf_private.assert_household_shape('id');
CREATE CONSTRAINT TRIGGER membership_shape AFTER INSERT OR UPDATE OR DELETE ON sf.household_memberships
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sf_private.assert_household_shape('household_id');
CREATE CONSTRAINT TRIGGER child_shape AFTER INSERT OR UPDATE OR DELETE ON sf.child_profiles
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sf_private.assert_household_shape('household_id');

-- API actor is server-provided, transaction-local and never read from body ids.
CREATE FUNCTION sf_private.actor_id() RETURNS uuid LANGUAGE sql STABLE
SET search_path = '' AS $$ SELECT nullif(current_setting('app.actor_id', true), '')::uuid $$;
CREATE FUNCTION sf_private.session_id() RETURNS uuid LANGUAGE sql STABLE
SET search_path = '' AS $$ SELECT nullif(current_setting('app.session_id', true), '')::uuid $$;
CREATE FUNCTION sf_private.actor_is_active() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT sf_private.actor_id() IS NOT NULL AND sf_private.session_id() IS NOT NULL
    AND EXISTS (SELECT 1 FROM sf.profiles p JOIN auth.sessions s ON s.user_id = p.auth_user_id
      WHERE p.id = sf_private.actor_id() AND p.state = 'active'
      AND s.id = sf_private.session_id() AND s.created_at > now() - interval '30 days'
      AND (p.session_invalid_before IS NULL OR s.created_at >= p.session_invalid_before))
    AND NOT EXISTS (SELECT 1 FROM sf.revoked_sessions r WHERE r.session_id = sf_private.session_id());
$$;
CREATE FUNCTION sf_private.is_member(h uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT sf_private.actor_is_active() AND EXISTS (
    SELECT 1 FROM sf.household_memberships m JOIN sf.households hh ON hh.id = m.household_id
    WHERE m.household_id = h AND m.user_id = sf_private.actor_id() AND m.state = 'active' AND hh.state = 'active');
$$;
CREATE FUNCTION sf_private.is_owner(h uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT sf_private.is_member(h) AND EXISTS (
    SELECT 1 FROM sf.households hh WHERE hh.id = h AND hh.owner_user_id = sf_private.actor_id());
$$;
CREATE FUNCTION sf_private.can_read_document(h uuid, d uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT sf_private.is_member(h) AND EXISTS (
    SELECT 1 FROM sf.documents x WHERE x.household_id = h AND x.id = d AND x.deleted_at IS NULL
      AND x.state NOT IN ('deleting','deleted')
      AND (x.visibility = 'household' OR (x.created_by = sf_private.actor_id() AND x.draft_expires_at > now())));
$$;
CREATE FUNCTION sf_private.can_read_original(h uuid, d uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT sf_private.can_read_document(h,d) AND EXISTS (SELECT 1 FROM sf.documents x
    WHERE x.household_id = h AND x.id = d AND x.original_state = 'available'
      AND (x.original_expires_at IS NULL OR x.original_expires_at > now()));
$$;
CREATE FUNCTION sf_private.is_document_importer(h uuid, d uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT sf_private.can_read_original(h,d) AND EXISTS (
    SELECT 1 FROM sf.documents x WHERE x.household_id = h AND x.id = d AND x.created_by = sf_private.actor_id()
      AND x.deleted_at IS NULL AND x.state NOT IN ('deleting','deleted'));
$$;
CREATE FUNCTION sf_private.can_read_item(h uuid, i uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT sf_private.is_member(h) AND EXISTS (
    SELECT 1 FROM sf.action_items x WHERE x.household_id = h AND x.id = i AND x.deleted_at IS NULL
      AND x.retention_until > now());
$$;
CREATE FUNCTION sf_private.can_read_profile(u uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT sf_private.actor_is_active() AND (u = sf_private.actor_id() OR EXISTS (
    SELECT 1 FROM sf.household_memberships other_member
    WHERE other_member.user_id = u AND other_member.state = 'active'
      AND sf_private.is_member(other_member.household_id)));
$$;

-- All tenant and internal tables default deny. sf_ops capability is used only
-- inside reviewed definer commands, not by ordinary application SQL connections.
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'sf' LOOP
    EXECUTE format('ALTER TABLE sf.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE sf.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY ops_internal ON sf.%I FOR ALL TO sf_ops USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

CREATE POLICY api_read ON sf.profiles FOR SELECT TO sf_api USING (sf_private.can_read_profile(id));
CREATE POLICY api_read ON sf.households FOR SELECT TO sf_api USING (sf_private.is_member(id));
CREATE POLICY api_read ON sf.household_memberships FOR SELECT TO sf_api USING (sf_private.is_member(household_id));
CREATE POLICY api_read ON sf.household_invites FOR SELECT TO sf_api USING (sf_private.is_owner(household_id));
CREATE POLICY api_read ON sf.ownership_transfers FOR SELECT TO sf_api
  USING (sf_private.is_member(household_id) AND sf_private.actor_id() IN (from_user_id,to_user_id));
CREATE POLICY api_read ON sf.child_profiles FOR SELECT TO sf_api USING (sf_private.is_member(household_id));
CREATE POLICY api_read ON sf.child_enrollments FOR SELECT TO sf_api USING (sf_private.is_member(household_id));
CREATE POLICY api_read ON sf.documents FOR SELECT TO sf_api USING (sf_private.can_read_document(household_id,id));
CREATE POLICY api_read ON sf.document_pages FOR SELECT TO sf_api
  USING (sf_private.can_read_original(household_id,document_id) AND original_deleted_at IS NULL);
CREATE POLICY api_read ON sf.extraction_jobs FOR SELECT TO sf_api USING (sf_private.is_document_importer(household_id,document_id));
CREATE POLICY api_read ON sf.extraction_candidates FOR SELECT TO sf_api USING (sf_private.is_document_importer(household_id,document_id));
CREATE POLICY api_read ON sf.action_items FOR SELECT TO sf_api USING (sf_private.can_read_item(household_id,id));
CREATE POLICY api_read ON sf.item_children FOR SELECT TO sf_api USING (sf_private.can_read_item(household_id,item_id));
CREATE POLICY api_read ON sf.item_checklist_entries FOR SELECT TO sf_api USING (sf_private.can_read_item(household_id,item_id));
CREATE POLICY api_read ON sf.item_evidence FOR SELECT TO sf_api USING (sf_private.can_read_item(household_id,item_id));
CREATE POLICY api_read ON sf.item_revisions FOR SELECT TO sf_api
  USING (sf_private.can_read_item(household_id,item_id) AND expires_at > now());
CREATE POLICY api_read ON sf.calendar_exports FOR SELECT TO sf_api
  USING (sf_private.can_read_item(household_id,item_id) AND user_id = sf_private.actor_id());
CREATE POLICY api_read ON sf.devices FOR SELECT TO sf_api USING (sf_private.actor_is_active() AND user_id = sf_private.actor_id());
CREATE POLICY api_read ON sf.notification_preferences FOR SELECT TO sf_api
  USING (sf_private.is_member(household_id) AND user_id = sf_private.actor_id());
CREATE POLICY api_read ON sf.notifications FOR SELECT TO sf_api
  USING (sf_private.is_member(household_id) AND user_id = sf_private.actor_id() AND deleted_at IS NULL);
CREATE POLICY api_read ON sf.notification_deliveries FOR SELECT TO sf_api
  USING (sf_private.is_member(household_id) AND user_id = sf_private.actor_id());
CREATE POLICY api_read ON sf.subscriptions FOR SELECT TO sf_api
  USING (sf_private.is_member(household_id) AND
    (sf_private.is_owner(household_id) OR payer_user_id = sf_private.actor_id()));
CREATE POLICY api_read ON sf.billing_events FOR SELECT TO sf_api
  USING (event_source = 'client_verification' AND requested_by = sf_private.actor_id()
    AND sf_private.is_member(household_id) AND
    (sf_private.is_owner(household_id) OR EXISTS (SELECT 1 FROM sf.subscriptions s
      WHERE s.id = subscription_id AND s.household_id = sf.billing_events.household_id
        AND s.payer_user_id = sf_private.actor_id())));
-- For a non-owner restore, the command resolves a previously verified original
-- contract and binds subscription_id only after matching the current actor to
-- that contract's payer in the same active household. An unresolved provider
-- proof is not a general billing-event read capability for arbitrary members.
CREATE POLICY api_read ON sf.usage_periods FOR SELECT TO sf_api USING (sf_private.is_member(household_id));
CREATE POLICY api_read ON sf.api_idempotency FOR SELECT TO sf_api
  USING (sf_private.actor_is_active() AND actor_id = sf_private.actor_id());
CREATE POLICY api_read ON sf.consents FOR SELECT TO sf_api USING (sf_private.actor_is_active() AND user_id = sf_private.actor_id());
CREATE POLICY api_read ON sf.data_exports FOR SELECT TO sf_api
  USING (sf_private.is_owner(household_id) AND requested_by = sf_private.actor_id());
CREATE POLICY api_read ON sf.support_requests FOR SELECT TO sf_api
  USING (sf_private.is_member(household_id) AND requested_by = sf_private.actor_id());
-- Internal budgets, reservations, provider-originated billing events, deletion queue,
-- audit log and revoked-session rows intentionally have no sf_api read policy.

GRANT SELECT ON ALL TABLES IN SCHEMA sf TO sf_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sf TO sf_ops;
-- Verify these Auth schema columns/grants on the selected Supabase project.
-- No Auth rows are granted to sf_api; the reviewed helper returns boolean only.
GRANT USAGE ON SCHEMA auth TO sf_ops;
GRANT SELECT (id, user_id, created_at) ON auth.sessions TO sf_ops;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA sf FROM sf_api, sf_worker;
REVOKE ALL ON ALL TABLES IN SCHEMA sf FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sf_private FROM PUBLIC, anon, authenticated;

-- Read helper ownership avoids membership-policy recursion while returning
-- only actor-scoped booleans. Never define these in a client-writable schema.
GRANT CREATE ON SCHEMA sf_private TO sf_ops;
ALTER FUNCTION sf_private.actor_id() OWNER TO sf_ops;
ALTER FUNCTION sf_private.session_id() OWNER TO sf_ops;
ALTER FUNCTION sf_private.actor_is_active() OWNER TO sf_ops;
ALTER FUNCTION sf_private.is_member(uuid) OWNER TO sf_ops;
ALTER FUNCTION sf_private.is_owner(uuid) OWNER TO sf_ops;
ALTER FUNCTION sf_private.can_read_document(uuid,uuid) OWNER TO sf_ops;
ALTER FUNCTION sf_private.can_read_original(uuid,uuid) OWNER TO sf_ops;
ALTER FUNCTION sf_private.is_document_importer(uuid,uuid) OWNER TO sf_ops;
ALTER FUNCTION sf_private.can_read_item(uuid,uuid) OWNER TO sf_ops;
ALTER FUNCTION sf_private.can_read_profile(uuid) OWNER TO sf_ops;
ALTER FUNCTION sf_private.assert_household_shape() OWNER TO sf_ops;
REVOKE CREATE ON SCHEMA sf_private FROM sf_ops;
GRANT EXECUTE ON FUNCTION sf_private.actor_id(), sf_private.session_id(), sf_private.actor_is_active(),
  sf_private.is_member(uuid), sf_private.is_owner(uuid), sf_private.can_read_document(uuid,uuid), sf_private.can_read_original(uuid,uuid),
  sf_private.is_document_importer(uuid,uuid), sf_private.can_read_item(uuid,uuid),
  sf_private.can_read_profile(uuid) TO sf_api, sf_ops;

-- Mandatory command contracts (implementation work, intentionally not exposed):
-- API: bootstrap_profile, create_household, manage_child, invite_member,
-- accept_invite, remove_or_leave_member, request_transfer, accept_transfer,
-- register_document, finalize_upload, request_extraction, confirm_candidates,
-- create_manual_item, update_item, update_checklist, prepare_calendar_export,
-- record_calendar_outcome, register_device, update_notification_preferences,
-- update_consent, request_deletion, logout_session, restore_subscription,
-- create_data_export, create_support_request.
-- Worker: claim_attempt, finish_attempt, fail_attempt, cancel_job,
-- dispatch_outbox, plan_notifications, claim_delivery, record_delivery,
-- apply_billing_event, purge_targets, reconcile_usage, reconcile_budget,
-- claim_data_export, complete_data_export, expire_data_export, process_support.
-- Each function: explicit signature, SET search_path='', bounded SQL, own actor/
-- tenant/state checks, fixed lock order, audit/outbox, no arbitrary SQL parameter.
-- GRANT EXECUTE only to the needed role after the contract tests pass.

COMMIT;
