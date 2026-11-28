import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Existing Chrome/Playwright runner. All network access except the local preview
// is intercepted. Synthetic HTTP identity responses test the actual UI gate,
// not real Supabase Auth, JWT verification, RLS, GPS providers or production.
const output = resolve('.tmp/automotive-browser');
await mkdir(output, { recursive: true });
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const results = [];
const errors = [];
const blockedRequests = [];
const localWrites = [];
let base, browser, testedSha, testedTree, expectedHead, expectedTree;
let stage = 'provenance';
try {
  testedSha = git('rev-parse', 'HEAD');
  testedTree = git('rev-parse', 'HEAD^{tree}');
  expectedHead = process.env.ATLAS_EXPECTED_HEAD || testedSha;
  assert.match(expectedHead, /^[a-f0-9]{40}$/);
  if (process.env.GITHUB_SHA) assert.equal(testedSha, process.env.GITHUB_SHA, 'Unexpected CI checkout SHA');
  const parents = git('show', '-s', '--format=%P', testedSha).split(' ');
  assert.ok(testedSha === expectedHead || parents.includes(expectedHead), 'Unexpected checkout: expected candidate must be HEAD or a direct merge parent');
  expectedTree = git('rev-parse', expectedHead + '^{tree}');
  assert.equal(testedTree, expectedTree, 'Integration tree differs from candidate; exact candidate verification required');
  stage = 'browser-bootstrap';
  base = new URL(process.env.ATLAS_AUTOMOTIVE_BASE_URL || 'http://127.0.0.1:4173');
  assert.equal(base.origin, 'http://127.0.0.1:4173', 'Only the isolated CI preview is permitted');
  const modulePath = process.env.ATLAS_PLAYWRIGHT_MODULE;
  const { chromium } = await import(modulePath ? pathToFileURL(resolve(modulePath)).href : 'playwright');
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox','--disable-dev-shm-usage'] });
} catch (error) {
  await writeFile(resolve(output,'verification.json'), JSON.stringify({ok:false,stage,testedSha,testedTree,expectedHead,expectedTree,results,error:String(error)},null,2));
  throw error;
}
let page;
const token = 'ATLAS_E2E_SYNTHETIC_NOT_A_JWT';
const fixtureOrigin = 'https://ggmanzcgtlrvqfoccgsh.supabase.co';
const member = {org_id:'00000000-0000-4000-8000-000000000777',role:'member',status:'active',organizations:{id:'00000000-0000-4000-8000-000000000777',name:'CI synthetic organization',active:true}};
const routePath = '/mobility/automotive';
const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQCegBAAFsAPH6cDjBAAAAAElFTkSuQmCC','base64');
const cors = {'access-control-allow-origin':base.origin,'access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'authorization,apikey,content-type,x-client-info'};
let memberCalls=0;
let loginCalls=0;
let mode='allow';
let phase='setup';
let unexpectedFixtureRequests=0;

async function contextFor() {
  const context = await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true,serviceWorkers:'block'});
  await context.route('**/*', async route => {
    const req=route.request();
    const url=new URL(req.url());
    const method=req.method();
    if (url.origin===base.origin) {
      if (!['GET','HEAD','OPTIONS'].includes(method)) {
        localWrites.push({method,path:url.pathname,phase});
        return route.abort();
      }
      return route.continue();
    }
    if(url.origin===fixtureOrigin && (url.pathname==='/auth/v1/token'||url.pathname==='/rest/v1/organization_members')) {
      if(method==='OPTIONS') return route.fulfill({status:204,headers:cors,body:''});
      if(url.pathname==='/auth/v1/token'&&method==='POST'&&url.searchParams.get('grant_type')==='password'&&phase==='login') {
        const body=req.postDataJSON();
        assert.equal(body.email,'automotive-ci@example.invalid');
        assert.equal(body.password,'synthetic-ci-only');
        loginCalls++;
        return route.fulfill({status:200,headers:cors,json:{access_token:token}});
      }
      if(url.pathname==='/rest/v1/organization_members'&&method==='GET'&&req.headers().authorization==='Bearer '+token) {
        memberCalls++;
        return route.fulfill({status:200,headers:cors,json:mode==='allow'?[member]:[]});
      }
      unexpectedFixtureRequests++;
      return route.fulfill({status:401,headers:cors,json:{message:'invalid_session'}});
    }
    blockedRequests.push({method,origin:url.origin,path:url.pathname,phase});
    return route.abort();
  });
  const p=await context.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror',e=>errors.push(e.message));
  return {context,p};
}
const record=(name,details={})=>results.push({name,passed:true,...details});
const go=async(p,path)=>p.goto(new URL(path,base).href,{waitUntil:'domcontentloaded'});
const identity=async(p)=>{
  await p.getByRole('heading',{name:'ATLAS Identity',exact:true}).waitFor();
  assert.equal(new URL(p.url()).pathname,'/identity');
  assert.equal(new URL(p.url()).searchParams.get('app'),routePath);
  assert.equal(await p.getByRole('heading',{name:'Automotive Intelligence',exact:true}).count(),0);
};
try {
  const anon=await contextFor(); page=anon.p;
  await go(page,routePath); await identity(page);
  record('anonymous route denied');
  await anon.context.close();

  const denied=await contextFor(); page=denied.p; mode='deny';
  await denied.context.addInitScript(t=>localStorage.setItem('atlas_access_token',t),token);
  await go(page,routePath); await identity(page);
  assert.ok(memberCalls>0);
  record('synthetic session without membership denied');
  await denied.context.close();

  mode='allow'; phase='login';
  const allowed=await contextFor(); page=allowed.p;
  await go(page,routePath); await identity(page);
  await page.getByLabel('Email',{exact:true}).fill('automotive-ci@example.invalid');
  await page.getByLabel('Password',{exact:true}).fill('synthetic-ci-only');
  await page.getByRole('button',{name:'Sign in to ATLAS'}).click();
  const heading=page.getByRole('heading',{name:'Automotive Intelligence',exact:true});
  await heading.waitFor();
  assert.equal(new URL(page.url()).pathname,routePath);
  assert.equal(loginCalls,1);
  record('actual identity UI with intercepted synthetic HTTP responses');
  phase='automotive';
  const input=page.getByLabel(/Select JPEG, PNG or WebP/);
  const select=page.getByLabel('Reference model',{exact:true});
  const exportLink=page.getByRole('link',{name:/Download model dossier/});
  assert.equal(await exportLink.count(),0);
  await input.setInputFiles({name:'CI-photo.png',mimeType:'image/png',buffer:photo});
  const image=page.getByAltText(/Locally selected vehicle photograph/);
  await image.waitFor();
  const objectUrl=await image.getAttribute('src');
  assert.match(objectUrl,/^blob:/);
  await image.evaluate(el=>el.decode());
  assert.equal(await image.evaluate(el=>el.naturalWidth),1);
  await page.getByRole('button',{name:'Clear image'}).click();
  await image.waitFor({state:'detached'});
  await page.waitForFunction(async url=>{try{await fetch(url);return false;}catch{return true;}},objectUrl);
  record('private valid PNG preview and object URL revoked');
  await input.setInputFiles({name:'CI-spoof.jpg',mimeType:'image/jpeg',buffer:photo});
  await page.getByRole('alert').filter({hasText:'signature does not match'}).waitFor();
  assert.equal(await image.count(),0);
  record('spoofed MIME rejected');
  await input.setInputFiles({name:'CI-private-photo.png',mimeType:'image/png',buffer:photo});
  await image.waitFor();
  await select.focus();
  assert.equal(await select.evaluate(el=>document.activeElement===el),true);
  await page.keyboard.press('ArrowDown');
  assert.equal(await select.inputValue(),'mclaren-720s-spider');
  await page.getByText('2.8 / 2.9 s',{exact:true}).waitFor();
  await page.getByText('Source conflict',{exact:true}).waitFor();
  const downloadPromise=page.waitForEvent('download');
  await exportLink.click();
  const download=await downloadPromise;
  assert.equal(download.suggestedFilename(),'atlas-automotive-dossier.json');
  const file=resolve(output,'model-dossier.json');
  await download.saveAs(file);
  const bytes=await readFile(file);
  const dossier=JSON.parse(bytes.toString('utf8'));
  assert.equal(dossier.photoIncluded,false);
  assert.equal(dossier.identification.vinVerified,false);
  assert.equal(dossier.identification.visualRecognitionPerformed,false);
  assert.equal(dossier.identification.confidencePercent,null);
  assert.equal(dossier.marketPriceUsd,null);
  assert.ok(!bytes.includes(Buffer.from('CI-private-photo.png')));
  const conflict=dossier.claims.find(x=>x.key==='zero_to_100_seconds');
  assert.equal(conflict.status,'conflict');
  assert.deepEqual(conflict.values,[2.8,2.9]);
  assert.equal(conflict.sources.length,2);
  record('keyboard model selection and actual JSON download with provenance',{sha256:createHash('sha256').update(bytes).digest('hex')});
  const screens=[];
  for(const width of [1440,768,390,320]){
    await page.setViewportSize({width,height:900});
    const dimensions=await page.evaluate(()=>({viewport:innerWidth,scroll:document.documentElement.scrollWidth}));
    assert.ok(dimensions.scroll<=dimensions.viewport,'Horizontal overflow '+JSON.stringify(dimensions));
    await page.screenshot({path:resolve(output,'automotive-'+width+'.png'),fullPage:true});
    screens.push({width,...dimensions});
  }
  record('responsive browser viewports',{screens});
  assert.deepEqual(localWrites,[]);
  assert.deepEqual(blockedRequests.filter(x=>x.phase==='automotive'&&!['GET','HEAD','OPTIONS'].includes(x.method)),[]);
  record('no external or local upload observed during photo and dossier flow');
  phase='gps';
  await page.getByRole('link',{name:'Open ATLAS GPS 4D'}).click();
  await page.getByRole('heading',{name:'Navigation & Spatial Intelligence',exact:true}).waitFor();
  assert.equal(new URL(page.url()).pathname,'/gps');
  record('canonical GPS route handoff; no physical location or routing provider certification');
  phase='return';
  await go(page,routePath); await heading.waitFor();
  assert.equal(await image.count(),0);
  assert.equal(await exportLink.count(),0);
  record('photo and dossier state not retained after leaving workspace');
  assert.deepEqual(localWrites,[]);
  assert.equal(unexpectedFixtureRequests,0);
  assert.deepEqual(errors,[]);
  await allowed.context.close();
  const report={ok:true,testedSha,testedTree,expectedHead,expectedTree,environment:'isolated Chrome local preview',identity:'synthetic intercepted HTTP; real Auth/RLS not certified',results,blockedRequests,errors,localWrites};
  await writeFile(resolve(output,'verification.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
} catch(error) {
  await page?.screenshot({path:resolve(output,'failure.png'),fullPage:true}).catch(()=>{});
  await writeFile(resolve(output,'verification.json'),JSON.stringify({ok:false,testedSha,testedTree,expectedHead,expectedTree,results,error:String(error),errors,blockedRequests,localWrites},null,2));
  throw error;
} finally {await browser.close();}
