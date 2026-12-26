import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

// Run the actual edge handler with synthetic dependencies. No network or filesystem in the handler.
const source = readFileSync(new URL('../../supabase/functions/atlas-creator-native/index.ts', import.meta.url), 'utf8');
const script = stripTypeScriptTypes(source).replace(/^import .*;$/gm, '');
const shared = readFileSync(new URL('../../supabase/functions/atlas-creator/_shared/errors.ts', import.meta.url), 'utf8');
const { optionsResponse, withCors } = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(shared)));

function fixture(statuses, allowed = true, renderStatus = 200) {
  const calls = [], writes = [];
  let handler;
  const sb = {
    storage: {
      getBucket: () => ({data:{}}),
      from: () => ({upload: path => { writes.push(path); return {}; }})
    },
    from(table) {
      return {
        insert() { writes.push(table); return this; },
        select() { return this; }, single() { return {data:{id:'job'}}; },
        update() { return this; }, eq() { return this; }
      };
    }
  };
  runInNewContext(script, {
    URL, Response, AbortSignal, TypeError, optionsResponse, withCors,
    setTimeout: fn => queueMicrotask(fn),
    Deno: {env:{get: () => 'https://synthetic.invalid'}, serve: fn => { handler = fn; }},
    resolveCreatorContext: () => ({orgId:'org', userId:'u'}),
    requireCreatorPermission: () => { if (!allowed) throw Error('denied'); },
    getProduction: () => ({version:1,production_spec_json:{
      audioPlan:{dialogue:['test']},audioEnabled:true,aspectRatio:'9:16'
    }}),
    validateProductionSpec: () => ({status:'ok'}),
    createClient: () => sb, writeCreatorAudit: () => {},
    creatorError: (message,status) => Object.assign(Error(message),{status}),
    creatorErrorResponse: e => Response.json({error:e.message},{status:e.status || 500}),
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      calls.push((init.method || 'GET') + ' ' + path);
      if (path === '/health') return Response.json({state:'ready'});
      if (path === '/generate') return Response.json({ok:true,assetPath:'/asset',jobId:'j'}, {status:renderStatus});
      const status = statuses.shift();
      if (status === 'offline') throw new TypeError('network');
      if (status === 'truncated') return {ok:true, arrayBuffer:async () => { throw new TypeError('stream'); }};
      return new Response('synthetic',{status});
    }
  });
  return {calls,writes,handler,run: () => handler(new Request('https://atlas.invalid/?api=generate',{
    method:'POST',body:JSON.stringify({production_id:'p',expected_version:1})
  }))};
}

for (const first of [503, 'offline', 'truncated']) {
  test('native asset recovery without duplicate render: ' + first, async () => {
    const f = fixture([first,200]);
    const response = await f.run();
    assert.equal(response.status,201,await response.text());
    assert.deepEqual(f.calls,['GET /health','POST /generate','GET /asset','GET /asset']);
    assert.deepEqual(f.writes,['creator_generation_jobs','org/p/job.mp4','creator_assets']);
  });
}
for (const statuses of [[403],[429],[503,503]]) {
  test('stops native reads on ' + statuses.join('/'), async () => {
    const f = fixture([...statuses]);
    assert.equal((await f.run()).status,502);
    assert.equal(f.calls.length,2 + statuses.length);
    assert.deepEqual(f.writes,['creator_generation_jobs']);
  });
}
test('denied permission stops generation before any I/O', async () => {
  const f = fixture([],false);
  assert.equal((await f.run()).status,403);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.writes,[]);
});
test('normal download has no extra requests', async () => {
  const f = fixture([200]);
  assert.equal((await f.run()).status,201);
  assert.deepEqual(f.calls,['GET /health','POST /generate','GET /asset']);
});
test('ambiguous generation failure is never resubmitted', async () => {
  const f = fixture([],true,503);
  assert.equal((await f.run()).status,502);
  assert.deepEqual(f.calls,['GET /health','POST /generate']);
  assert.deepEqual(f.writes,['creator_generation_jobs']);
});
test('native preflight uses the existing Creator origin list without invoking the renderer', async () => {
  const f = fixture([]);
  for (const origin of ['https://atlasenterprisesuite.com','https://other.invalid']) {
    const result = await f.handler(new Request('https://atlas.invalid/?api=generate',{method:'OPTIONS',headers:{origin}}));
    assert.equal(result.status,204);
    assert.equal(result.headers.get('access-control-allow-origin'),origin.endsWith('.invalid') ? null : origin);
  }
  assert.deepEqual(f.calls,[]);
});
test('allowed browser can read an authorization failure without rendering', async () => {
  const f = fixture([],false);
  const origin = 'https://www.atlasenterprisesuite.com';
  const result = await f.handler(new Request('https://atlas.invalid/?api=readiness',{headers:{origin}}));
  assert.equal(result.status,403);
  assert.equal(result.headers.get('access-control-allow-origin'),origin);
  assert.deepEqual(f.calls,[]);
});
