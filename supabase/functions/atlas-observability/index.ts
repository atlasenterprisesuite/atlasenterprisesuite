// ATLAS Observability (VERSION=2) — thin wrapper over supabase/functions/_shared/atlas-cloud-api.ts.
// All handlers (context, permission, cloudResources, cloudProject, summary,
// cloudDomainVerify, cloudProjectCreate, incidents, page) live in the shared
// module, which atlas-cloud-mcp also consumes. No behavior change here.
import {
  SAFE_FORBIDDEN_KEYS,
  U,
  VERSION,
  cloudDomainVerify,
  cloudOpenApi,
  cloudProject,
  cloudProjectCreate,
  cloudResources,
  context,
  headers,
  incidentDetail,
  incidentList,
  json,
  page,
  summary
} from '../_shared/atlas-cloud-api.ts';

Deno.serve(async(req:Request)=>{
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:headers(req)});
  const url=new URL(req.url),api=url.searchParams.get('api');
  try{
    if(api==='readiness')return json(req,{ok:true,service:'atlas-observability',version:VERSION,state:'ready',incidents:true,traces:true,metrics:true,cloud_control:true,checkedAt:new Date().toISOString()});
    if(!api)return new Response(page(),{headers:headers(req,{'content-type':'text/html; charset=utf-8','content-security-policy':`default-src 'self'; connect-src ${U}; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`})});
    const ctx=await context(req);
    if(req.method==='GET'&&api==='cloud-openapi')return json(req,cloudOpenApi());
    if(req.method==='GET'&&api==='cloud-resources')return json(req,await cloudResources(ctx));
    if(req.method==='GET'&&api==='cloud-project')return json(req,await cloudProject(ctx,String(url.searchParams.get('id')||'')));
    if(req.method==='GET'&&api==='cloud-observability')return json(req,{ok:true,observability:await summary(ctx)});
    if(req.method==='GET'&&api==='cloud-domain-verify')return json(req,await cloudDomainVerify(ctx,url));
    if(req.method==='POST'&&api==='cloud-project-create')return json(req,await cloudProjectCreate(ctx,req),201);
    if(req.method!=='GET')return json(req,{ok:false,error:'method_not_allowed'},405);
    if(api==='summary')return json(req,await summary(ctx));
    if(api==='incidents')return json(req,{ok:true,incidents:await incidentList(ctx,url)});
    if(api==='incident')return json(req,await incidentDetail(ctx,String(url.searchParams.get('id')||'')));
    return json(req,{ok:false,error:'not_found'},404);
  }catch(error:any){const code=String(error?.code||error?.message||'internal_error');const status=Number(error?.status)||500;return json(req,{ok:false,error:SAFE_FORBIDDEN_KEYS.has(code)?'request_failed':code},status)}
});
