-- Existing intelligence ledger; no new table, provider or storage service.
alter table public.atlas_ai_requests
  add column if not exists dialogue_turns smallint check (dialogue_turns in (2,4)),
  add column if not exists dialogue_next_turn smallint check (dialogue_next_turn between 1 and 5),
  add column if not exists dialogue_deadline timestamptz;
alter table public.atlas_ai_messages add column if not exists dialogue_turn smallint check (dialogue_turn between 1 and 4);
create unique index if not exists atlas_ai_dialogue_active_idx on public.atlas_ai_requests(conversation_id)
 where dialogue_turns is not null and status='started';
create unique index if not exists atlas_ai_dialogue_turn_idx on public.atlas_ai_messages(trace_id,dialogue_turn) where dialogue_turn is not null;

-- Existing browser write policies must not permit forging the server dialogue ledger.
create or replace function public.atlas_guard_dialogue_ledger() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user not in ('service_role','postgres') then
    if tg_table_name='atlas_ai_requests' then
      if tg_op='UPDATE' then
        if old.dialogue_turns is not null then raise exception 'dialogue_server_only' using errcode='42501'; end if;
      end if;
      if new.dialogue_turns is not null or new.dialogue_next_turn is not null or new.dialogue_deadline is not null then raise exception 'dialogue_server_only' using errcode='42501'; end if;
    elsif new.dialogue_turn is not null then raise exception 'dialogue_server_only' using errcode='42501';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists atlas_ai_request_dialogue_guard on public.atlas_ai_requests;
create trigger atlas_ai_request_dialogue_guard before insert or update on public.atlas_ai_requests for each row execute function public.atlas_guard_dialogue_ledger();
drop trigger if exists atlas_ai_message_dialogue_guard on public.atlas_ai_messages;
create trigger atlas_ai_message_dialogue_guard before insert or update on public.atlas_ai_messages for each row execute function public.atlas_guard_dialogue_ledger();

create or replace function public.atlas_begin_dialogue(p_org uuid,p_actor uuid,p_trace uuid,p_conversation uuid,p_module text,p_intent text,p_capabilities text[],p_message text,p_turns integer)
returns jsonb language plpgsql set search_path='' as $$
declare c public.atlas_ai_conversations; r public.atlas_ai_requests;
begin
  if p_turns not in (2,4) or p_turns is null or p_message is null or length(btrim(p_message))=0 or octet_length(p_message)>24000 then raise exception 'invalid_dialogue_input'; end if;
  -- A globally unique trace is also the idempotency key. Replay never calls a provider again.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_trace::text,0));
  if exists(select 1 from public.atlas_ai_requests where trace_id=p_trace) then raise exception 'dialogue_duplicate'; end if;
  if p_conversation is null then
    insert into public.atlas_ai_conversations(id,org_id,created_by,module,title) values(p_trace,p_org,p_actor,p_module,left(p_message,80)) returning * into c;
  else
    select * into c from public.atlas_ai_conversations where id=p_conversation and org_id=p_org and created_by=p_actor and status='active' for update;
    if not found then raise exception 'conversation_not_found'; end if;
  end if;
  -- Recover abandoned runs without replaying a provider call. A stale runner cannot commit another turn.
  update public.atlas_ai_requests set status='failed',error_code='dialogue_expired',completed_at=now()
   where conversation_id=c.id and org_id=p_org and dialogue_turns is not null and status='started' and dialogue_deadline<=now();
  if exists(select 1 from public.atlas_ai_requests where conversation_id=c.id and dialogue_turns is not null and status='started') then raise exception 'dialogue_busy'; end if;
  insert into public.atlas_ai_requests(trace_id,org_id,actor_id,conversation_id,module,intent,capabilities_requested,status,dialogue_turns,dialogue_next_turn,dialogue_deadline)
  values(p_trace,p_org,p_actor,c.id,p_module,p_intent,p_capabilities,'started',p_turns,1,now()+interval '5 minutes') returning * into r;
  insert into public.atlas_ai_messages(org_id,conversation_id,actor_id,role,content,trace_id) values(p_org,c.id,p_actor,'user',jsonb_build_object('text',p_message),p_trace);
  return jsonb_build_object('conversation',to_jsonb(c),'request',to_jsonb(r));
end $$;

create or replace function public.atlas_dialogue_turn(p_org uuid,p_actor uuid,p_trace uuid,p_turn integer,p_provider text,p_text text,p_model text,p_provenance jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare r public.atlas_ai_requests; m public.atlas_ai_messages;
begin
  select * into r from public.atlas_ai_requests where trace_id=p_trace and org_id=p_org and actor_id=p_actor and dialogue_turns is not null for update;
  if not found or r.status<>'started' or r.dialogue_deadline<=now() then raise exception 'dialogue_interrupted'; end if;
  if p_turn is null or p_turn<>r.dialogue_next_turn or p_turn>r.dialogue_turns or p_provider is distinct from (case when p_turn%2=1 then 'openai' else 'gemini' end) or p_text is null or length(btrim(p_text))=0 or octet_length(p_text)>32000 then raise exception 'dialogue_turn_conflict'; end if;
  insert into public.atlas_ai_messages(org_id,conversation_id,role,content,provenance,trace_id,dialogue_turn)
  values(p_org,r.conversation_id,'assistant',jsonb_build_object('text',p_text,'dialogue',jsonb_build_object('turn',p_turn,'provider',p_provider,'listener',case when p_provider='openai' then 'gemini' else 'openai' end,'model',p_model)),coalesce(p_provenance,'[]'::jsonb),p_trace,p_turn) returning * into m;
  update public.atlas_ai_requests set dialogue_next_turn=p_turn+1 where id=r.id;
  return to_jsonb(m);
end $$;

create or replace function public.atlas_finish_dialogue(p_org uuid,p_actor uuid,p_trace uuid,p_usage jsonb,p_latency integer)
returns jsonb language plpgsql set search_path='' as $$
declare r public.atlas_ai_requests;
begin
  select * into r from public.atlas_ai_requests where trace_id=p_trace and org_id=p_org and actor_id=p_actor and dialogue_turns is not null for update;
  if not found or r.status<>'started' or r.dialogue_deadline<=now() or r.dialogue_next_turn<>r.dialogue_turns+1 then raise exception 'dialogue_interrupted'; end if;
  update public.atlas_ai_requests set status='completed',provider='atlas-council',capabilities_used=capabilities_requested,usage=coalesce(p_usage,'{}'::jsonb),latency_ms=greatest(p_latency,0),completed_at=now() where id=r.id returning * into r;
  insert into public.audit_logs(org_id,user_id,action,table_name,record_id,new_data) values(p_org,p_actor,'intelligence.council.dialogue.completed','atlas_ai_requests',r.id::text,jsonb_build_object('trace_id',p_trace,'conversation_id',r.conversation_id,'turn_count',r.dialogue_turns,'providers',jsonb_build_array('openai','gemini')));
  return to_jsonb(r);
end $$;

create or replace function public.atlas_cancel_dialogue(p_org uuid,p_actor uuid,p_trace uuid,p_reason text)
returns boolean language plpgsql set search_path='' as $$
begin
  update public.atlas_ai_requests set status='failed',error_code=left(coalesce(p_reason,'dialogue_interrupted'),100),completed_at=now()
  where trace_id=p_trace and org_id=p_org and actor_id=p_actor and dialogue_turns is not null and status='started';
  return found;
end $$;

revoke all on function public.atlas_begin_dialogue(uuid,uuid,uuid,uuid,text,text,text[],text,integer),public.atlas_dialogue_turn(uuid,uuid,uuid,integer,text,text,text,jsonb),public.atlas_finish_dialogue(uuid,uuid,uuid,jsonb,integer),public.atlas_cancel_dialogue(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.atlas_begin_dialogue(uuid,uuid,uuid,uuid,text,text,text[],text,integer),public.atlas_dialogue_turn(uuid,uuid,uuid,integer,text,text,text,jsonb),public.atlas_finish_dialogue(uuid,uuid,uuid,jsonb,integer),public.atlas_cancel_dialogue(uuid,uuid,uuid,text) to service_role;

-- Authenticated listeners use the existing SELECT RLS of messages; no anonymous channel.
do $$ begin
  if exists(select 1 from pg_catalog.pg_publication where pubname='supabase_realtime') and not exists(select 1 from pg_catalog.pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='atlas_ai_messages') then
    alter publication supabase_realtime add table public.atlas_ai_messages;
  end if;
end $$;
