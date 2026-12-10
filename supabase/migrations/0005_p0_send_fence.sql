BEGIN;
-- Budget controls stop the next provider send. Already-paid, valid responses may still be saved.
CREATE FUNCTION sf_private.validate_external_send(job_id uuid,token uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE snapshot jsonb; j sf.extraction_jobs;
BEGIN
 snapshot:=sf_private.validate_attempt(job_id,token);
 SELECT * INTO j FROM sf.extraction_jobs WHERE id=job_id;
 IF NOT EXISTS(SELECT 1 FROM sf.cost_reservations c JOIN sf.service_budgets b ON b.id=c.budget_id
  WHERE c.job_id=j.id AND c.attempt_no=CASE WHEN j.external_started THEN j.attempt_count ELSE j.attempt_count+1 END AND b.ai_enabled) THEN RAISE EXCEPTION 'SF_BUDGET_STOP'; END IF;
 RETURN snapshot;
END $$;
GRANT CREATE ON SCHEMA sf_private TO sf_ops;
ALTER FUNCTION sf_private.validate_external_send(uuid,uuid) OWNER TO sf_ops;
REVOKE ALL ON FUNCTION sf_private.validate_external_send(uuid,uuid) FROM PUBLIC,anon,authenticated,sf_api;
GRANT EXECUTE ON FUNCTION sf_private.validate_external_send(uuid,uuid) TO sf_worker;
REVOKE CREATE ON SCHEMA sf_private FROM sf_ops;
-- Safe deletion status response is appended below.
CREATE OR REPLACE FUNCTION sf_private.request_deletion(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid; target uuid:=(p->>'target_id')::uuid; scope_name text:=p->>'scope'; h uuid; epoch bigint; d sf.documents; i sf.action_items; hh sf.households; profile sf.profiles; proof sf_private.recent_proofs; docs jsonb:='[]'; items jsonb:='[]'; r jsonb; deletion_id uuid;
BEGIN
 u:=sf_private.require_actor(); r:=sf_private.idem_get('request_deletion',p);
 IF r IS NOT NULL THEN RETURN r; END IF;
 IF scope_name IN ('original','document_and_items') THEN
  d:=sf_private.require_document(target); h:=d.household_id; PERFORM sf_private.expect_version(d.version,p->'expected_version');
  docs:=jsonb_build_array(d.id); epoch:=d.deletion_epoch+1;
  IF scope_name='document_and_items' THEN SELECT coalesce(jsonb_agg(id),'[]') INTO items FROM sf.action_items WHERE source_document_id=d.id AND deleted_at IS NULL; END IF;
 ELSIF scope_name='item' THEN
  SELECT * INTO i FROM sf.action_items WHERE id=target;
  IF NOT FOUND OR NOT sf_private.can_read_item(i.household_id,i.id) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
  h:=sf_private.require_household(i.household_id); PERFORM sf_private.expect_version(i.version,p->'expected_version');
  items:=jsonb_build_array(i.id); epoch:=i.deletion_epoch+1;
 ELSIF scope_name='household' THEN
  h:=sf_private.require_household(target); IF NOT sf_private.is_owner(h) THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
  SELECT * INTO hh FROM sf.households WHERE id=h; PERFORM sf_private.expect_version(hh.version,p->'expected_version');
  SELECT * INTO proof FROM sf_private.recent_proofs WHERE id=(p->>'recent_proof')::uuid AND user_id=u AND session_id=sf_private.session_id() AND purpose='delete_household' AND target_id=h AND expires_at>now() AND (used_request_key IS NULL OR used_request_key=(p->>'idempotency_key')::uuid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SF_RECENT_AUTH_REQUIRED'; END IF;
  UPDATE sf_private.recent_proofs SET used_request_key=(p->>'idempotency_key')::uuid WHERE id=proof.id;
  SELECT coalesce(jsonb_agg(id),'[]') INTO docs FROM sf.documents WHERE household_id=h AND deleted_at IS NULL;
  SELECT coalesce(jsonb_agg(id),'[]') INTO items FROM sf.action_items WHERE household_id=h AND deleted_at IS NULL;
  epoch:=hh.deletion_epoch+1;
 ELSIF scope_name='account' THEN
  IF target<>u THEN RAISE EXCEPTION 'SF_NOT_FOUND'; END IF;
  SELECT * INTO profile FROM sf.profiles WHERE id=u; PERFORM sf_private.expect_version(profile.version,p->'expected_version');
  SELECT * INTO proof FROM sf_private.recent_proofs WHERE id=(p->>'recent_proof')::uuid AND user_id=u AND session_id=sf_private.session_id() AND purpose='delete_account' AND target_id=u AND expires_at>now() AND (used_request_key IS NULL OR used_request_key=(p->>'idempotency_key')::uuid) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SF_RECENT_AUTH_REQUIRED'; END IF;
  SELECT household_id INTO h FROM sf.household_memberships WHERE user_id=u AND state='active';
  IF h IS NOT NULL THEN
   RAISE EXCEPTION 'SF_OWNERSHIP_TRANSFER_REQUIRED';
  END IF;
  UPDATE sf_private.recent_proofs SET used_request_key=(p->>'idempotency_key')::uuid WHERE id=proof.id;
  epoch:=profile.deletion_epoch+1;
 ELSE RAISE EXCEPTION 'SF_INVALID_INPUT'; END IF;
 -- Capture keys before removing any references; tombstone visibility and queue atomically.
 deletion_id:=sf_private.enqueue_deletion(scope_name,target,epoch,h,docs,items,u);
 PERFORM sf_private.tombstone_documents(docs);
 UPDATE sf.action_items SET deleted_at=now(),deletion_epoch=deletion_epoch+1 WHERE id IN(SELECT (value#>>'{}')::uuid FROM jsonb_array_elements(items)) AND deleted_at IS NULL;
 SELECT jsonb_build_object('id',dj.id,'state',dj.state,'access_revoked',true,'scope',dj.scope,'target_id',dj.target_id,'requested_at',dj.requested_at,'active_purge_due_at',dj.active_purge_due_at,'backup_expiry_due_at',dj.backup_expiry_due_at,'completed_at',dj.completed_at) INTO r FROM sf.deletion_jobs dj WHERE dj.id=deletion_id;
 PERFORM sf_private.idem_put('request_deletion',p,h,r); PERFORM sf_private.audit('request_deletion',h,target);
 IF scope_name='household' THEN
  UPDATE sf.households SET state='deleting',deletion_epoch=deletion_epoch+1,deleted_at=now() WHERE id=h;
  UPDATE sf.household_memberships SET state='left',left_at=now(),anonymized_before=now(),membership_epoch=membership_epoch+1 WHERE household_id=h AND state='active';
 END IF;
 IF scope_name='account' THEN
  UPDATE sf.profiles SET state='deleting',session_invalid_before=now(),deletion_epoch=epoch,deleted_at=now() WHERE id=u;
 END IF;
 RETURN r;
END $$;
COMMIT;
