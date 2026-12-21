import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const modulePath = process.env.ATLAS_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(resolve(modulePath)).href : 'playwright');
const base = 'http://127.0.0.1:4173';
const org = '11111111-1111-4111-8111-111111111111';
const workflow = '22222222-2222-4222-8222-222222222222';
const scope = { org_id: org, tenant_id: org };
const sha = 'a'.repeat(40);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [320, 768, 1366]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    let denied = false;
    let agentReads = 0;
    const errors = [];
    await ctx.route('**/*', async route => {
      const req = route.request();
      const { origin, pathname } = new URL(req.url());
      if (origin === base && req.method() === 'GET') return route.continue();
      const reply = json => route.fulfill({ json, headers: { 'access-control-allow-origin': base } });
      if (req.method() === 'OPTIONS') return route.fulfill({status:204,headers:{
        'access-control-allow-origin':base,'access-control-allow-methods':'GET, POST',
        'access-control-allow-headers':'authorization, apikey, content-type, x-atlas-org-id'
      }});
      if (req.headers().authorization !== 'Bearer atlas-synthetic') return route.abort();
      const now = new Date().toISOString();
      const payload = req.postData() ? JSON.parse(req.postData()) : {};
      if (pathname === '/rest/v1/organization_members') return reply([{org_id:org,status:'active',role:'member',organizations:{id:org,active:true}}]);
      if (pathname === '/rest/v1/rpc/has_identity_permission') return reply(payload.o === org &&
        ['analytics.read','execution.read','device.agent.read'].includes(payload.p) && !(denied && payload.p === 'device.agent.read'));
      if (pathname === '/functions/v1/atlas-memory') return reply({ok:true,organization_id:org,stats:{total_records:4,approved:2}});
      if (pathname === '/functions/v1/atlas-execution' && payload.operation === 'get_state' && payload.organization_id === org && payload.workflow_id === workflow)
        return reply({ok:true,workflow:{...scope,id:workflow,status:'now'},
          tasks:[{...scope,id:'t',title:'Synthetic ledger',workflow_id:workflow,module:'Finance',status:'now'}],
          evidence:[{...scope,id:'e',task_id:'t',created_at:now,verified:true,kind:'ci',
            reference:'https://github.com/atlasenterprisesuite/atlasenterprisesuite/commit/'+sha}]});
      if (pathname === '/functions/v1/atlas-local-control' && payload.operation === 'agents.list' && payload.organization_id === org) {
        agentReads++;
        return reply({ok:true,agents:[{id:workflow,org_id:org,name:'Synthetic reader',status:'online',last_seen_at:now}]});
      }
      if (pathname.startsWith('/functions/v1/atlas-local-control') || pathname.startsWith('/functions/v1/atlas-execution')) errors.push('unexpected operation');
      return route.abort();
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.name));
    await page.goto(base+'/analytics/executive');
    const panel = page.locator('.mc777');
    const click = name => panel.getByRole('button',{name,exact:true}).click();
    const shows = text => panel.getByText(text,{exact:true}).waitFor();
    try {
      await page.waitForURL(url => url.pathname === '/identity' && url.searchParams.get('app') === '/analytics/executive');
      assert.equal(await panel.count(),0);
      await page.evaluate(()=>localStorage.setItem('atlas_access_token','atlas-synthetic'));
      await page.goto(base+'/analytics/executive');
      await panel.getByLabel('Workflow ID').fill(workflow);
      await panel.getByRole('checkbox').check();
      await click('Refresh');
      await shows('Synthetic ledger');
      await click('Agents');
      await shows('Synthetic reader');
      await click('CI');
      await shows(sha);
      await shows('Unconfirmed reference');
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'panel overflow');
      const grip = panel.getByRole('button',{name:'Move window'});
      const waitForOffset = value => page.waitForFunction(expected => {
        const el = document.querySelector('.mc777-window');
        const y = new DOMMatrix(getComputedStyle(el).transform).m42;
        return expected === 'drag' ? y > 0 : y === expected;
      }, value);
      await grip.focus();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      await grip.press('ArrowDown');
      await waitForOffset(16);
      await grip.press('Home');
      await waitForOffset(0);
      await grip.hover();
      const box = await grip.boundingBox();
      await page.mouse.down();
      await page.mouse.move(box.x+box.width/2,box.y+box.height/2+20,{steps:4});
      await page.mouse.up();
      await waitForOffset('drag');
      await click('Center');
      await waitForOffset(0);
      await click('Expand');
      await click('Knowledge');
      await shows('Approved records');
      await click('Agents');
      denied = true;
      await click('Refresh');
      await shows('Agent data unavailable.');
      await panel.getByText(/Recorded state read/).waitFor();
      assert.equal(agentReads,1);
      await click('Tasks');
      await shows('Synthetic ledger');
      await page.evaluate(()=>window.dispatchEvent(new Event('atlas-session-changed')));
      await shows('No authorized snapshot.');
      assert.deepEqual(errors,[]);
      console.log('Mission Control Chrome PASS',width,'synthetic data, loopback preview');
    } catch (error) {
      console.error('Mission Control failure',width,new URL(page.url()).pathname,await panel.locator('[role=status]').allTextContents(),errors);
      throw error;
    } finally { await ctx.close(); }
  }
} finally { await browser.close(); }
