#!/usr/bin/env bash
set -euo pipefail
: "${PGHOST:?isolated test DB required}"
[[ "$PGHOST" == localhost || "$PGHOST" == 127.0.0.1 ]] || { echo 'refusing non-local database'; exit 1; }
: "${PGDATABASE:?test database required}"
[[ "$PGDATABASE" == atlas_dialogue_test ]] || exit 1
psql -v ON_ERROR_STOP=1 -f tests/sql/atlas-dialogue-ledger-fixture.sql
psql -v ON_ERROR_STOP=1 -f supabase/migrations/20261219060000_atlas_dialogue_turn_bus.sql
[[ $(psql -Atqc 'show wal_level') == logical ]]
psql -v ON_ERROR_STOP=1 -Atqc "select slot_name from pg_create_logical_replication_slot('atlas_dialogue_test_slot','pgoutput');" >/dev/null
org=11111111-1111-4111-8111-111111111111
actor=22222222-2222-4222-8222-222222222222
other=33333333-3333-4333-8333-333333333333
a=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
b=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb
c=cccccccc-cccc-4ccc-8ccc-cccccccccccc
sql(){ psql -v ON_ERROR_STOP=1 -Atq -c "set role service_role; $1"; }
expect_fail(){ local expected="$1"; shift; local output; if output=$(sql "$*" 2>&1); then echo "expected $expected, succeeded"; exit 1; fi; grep -q "$expected" <<<"$output"; }
begin(){ echo "select public.atlas_begin_dialogue('$org','$actor','$1',$2,'assistant','balanced',array['generation'],'question',2);"; }
sql "$(begin "$a" null)" >/dev/null
expect_fail dialogue_duplicate "$(begin "$a" null)"
# Real competing database connections: both try to use the same active conversation.
expect_fail dialogue_busy "$(begin "$b" "'$a'::uuid")" & one=$!
expect_fail dialogue_busy "$(begin "$c" "'$a'::uuid")" & two=$!
wait "$one"; wait "$two"
expect_fail dialogue_turn_conflict "select public.atlas_dialogue_turn('$org','$actor','$a',2,'gemini','out of order',null,'[]');"
expect_fail dialogue_interrupted "select public.atlas_dialogue_turn('$other','$actor','$a',1,'openai','cross tenant',null,'[]');"
sql "select public.atlas_dialogue_turn('$org','$actor','$a',1,'openai','first',null,'[]');" >/dev/null
expect_fail dialogue_turn_conflict "select public.atlas_dialogue_turn('$org','$actor','$a',1,'openai','duplicate',null,'[]');"
expect_fail dialogue_interrupted "select public.atlas_finish_dialogue('$org','$actor','$a','{}',1);"
# Browser may not invoke the service RPC or forge the reserved ledger columns.
if psql -v ON_ERROR_STOP=1 -Atq -c "set role authenticated; select public.atlas_cancel_dialogue('$org','$actor','$a','forged');" >/dev/null 2>&1; then exit 1; fi
if psql -v ON_ERROR_STOP=1 -Atq -c "set role authenticated; set test.actor='$actor'; update public.atlas_ai_requests set status='failed' where trace_id='$a';" >/dev/null 2>&1; then exit 1; fi
sql "select public.atlas_dialogue_turn('$org','$actor','$a',2,'gemini','second',null,'[]'); select public.atlas_finish_dialogue('$org','$actor','$a','{}',1);" >/dev/null
[[ $(sql "select count(*) from public.atlas_ai_messages where trace_id='$a' and dialogue_turn is not null") == 2 ]]
[[ $(sql "select count(*) from public.audit_logs where action='intelligence.council.dialogue.completed'") == 1 ]]
# Race two new requests against each other: exactly one can claim the released conversation.
set +e
sql "$(begin "$b" "'$a'::uuid")" > /tmp/atlas-dialogue-b.log 2>&1 & one=$!
sql "$(begin "$c" "'$a'::uuid")" > /tmp/atlas-dialogue-c.log 2>&1 & two=$!
wait "$one"; rb=$?
wait "$two"; rc=$?
set -e
[[ ( $rb == 0 && $rc != 0 ) || ( $rc == 0 && $rb != 0 ) ]]
[[ $(sql "select count(*) from public.atlas_ai_requests where conversation_id='$a' and status='started'") == 1 ]]
winner=$b; [[ $rb == 0 ]] || winner=$c
sql "select public.atlas_cancel_dialogue('$org','$actor','$winner','dialogue_interrupted');" >/dev/null
expect_fail dialogue_interrupted "select public.atlas_dialogue_turn('$org','$actor','$winner',1,'openai','late response',null,'[]');"
[[ $(sql "select count(*) from pg_publication_tables where pubname='supabase_realtime' and tablename='atlas_ai_messages'") == 1 ]]
# Decode actual committed INSERT changes from the existing publication using pgoutput.
# Its binary protocol starts each Insert message with byte 73 (ASCII I).
[[ $(psql -v ON_ERROR_STOP=1 -Atqc "select count(*) from pg_logical_slot_get_binary_changes('atlas_dialogue_test_slot',null,null,'proto_version','1','publication_names','supabase_realtime') where get_byte(data,0)=73;") -ge 4 ]]
psql -v ON_ERROR_STOP=1 -Atqc "select pg_drop_replication_slot('atlas_dialogue_test_slot');" >/dev/null
echo 'PASS: PostgreSQL 17 atomic turns, simultaneous claim, duplicate, cancel, tenant isolation, permission and audit and actual publication WAL changes'
