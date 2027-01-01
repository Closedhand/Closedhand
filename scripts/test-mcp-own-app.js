// An MCP server that signs people in only through an app they make with the
// service (it turns away an app that registers itself, as Slack's does). The
// whole way through, with the real MCP library against a stand-in server:
// Closedhand is turned away and says what the app needs, the pasted client
// ID starts the sign-in, and the sign-in comes back to a saved connection.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const vm=require('node:vm');
process.env.TOKEN_ENCRYPTION_KEY=crypto.randomBytes(32).toString('base64');
const mcp=require('../webapp/mcp-client');
const {createCatalogue}=require('../webapp/connection-catalogue');

const PERSONAL='https://example-name.closedhand.ai';
const CALLBACK=PERSONAL+'/auth/mcp-oauth/callback';
const catalogueWith=(personal,services={slack:{name:'Slack'}},fetchFn)=>createCatalogue({db:null,services,userId:()=>'person-1',baseUrl:'http://localhost:3000',personalUrl:async()=>personal,fetchFn});

// A server like Slack's: it names its sign-in pages and permissions, has no
// way for an app to register itself, and hands out a token only to the app
// whose secret it knows, for the callback address that app was given. With
// `registers`, one like most: any app may register itself, with the callback
// address it wants its sign-ins sent back to.
async function standIn({registers=false}={}){
  const state={challenge:null,tokenAsks:[],registered:[]};
  const server=http.createServer(async(req,res)=>{
    const base='http://127.0.0.1:'+server.address().port;
    const send=(code,body,headers={})=>{res.writeHead(code,{'Content-Type':'application/json',...headers});res.end(body===undefined?'':JSON.stringify(body));};
    let raw='';for await(const chunk of req)raw+=chunk;
    if(req.url==='/.well-known/oauth-protected-resource')return send(200,{resource:base,authorization_servers:[base],scopes_supported:['notes:read','notes:write']});
    if(req.url==='/.well-known/oauth-authorization-server')return send(200,{issuer:base,authorization_endpoint:base+'/authorize',token_endpoint:base+'/token',
      response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],
      ...(registers?{registration_endpoint:base+'/register',token_endpoint_auth_methods_supported:['none']}:{token_endpoint_auth_methods_supported:['client_secret_post']})});
    if(req.url==='/register'&&registers){
      const asked=JSON.parse(raw);state.registered.push(asked.redirect_uris);
      return send(201,{...asked,client_id:'registered-'+state.registered.length});
    }
    if(req.url==='/token'){
      const form=Object.fromEntries(new URLSearchParams(raw));state.tokenAsks.push(form);
      const proved=crypto.createHash('sha256').update(form.code_verifier||'').digest('base64url')===state.challenge;
      if(form.client_id!=='app-1'||form.client_secret!=='app-secret'||form.code!=='code-1'||form.redirect_uri!==CALLBACK||!proved)return send(400,{error:'invalid_grant'});
      return send(200,{access_token:'token-1',token_type:'Bearer',expires_in:3600,refresh_token:'refresh-1',scope:'notes:read notes:write'});
    }
    if(req.url==='/mcp'&&req.method==='POST'){
      if(req.headers.authorization!=='Bearer token-1')return send(401,{error:'sign in'},{'WWW-Authenticate':`Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`});
      const call=JSON.parse(raw);
      if(call.method==='initialize')return send(200,{jsonrpc:'2.0',id:call.id,result:{protocolVersion:call.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'Notes',version:'1'}}});
      if(call.method==='tools/list')return send(200,{jsonrpc:'2.0',id:call.id,result:{tools:[{name:'find_notes',inputSchema:{type:'object'}}]}});
      return call.id===undefined?send(202):send(200,{jsonrpc:'2.0',id:call.id,result:{}});
    }
    send(req.url==='/mcp'?405:404,{error:'not here'});
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  return {url:'http://127.0.0.1:'+server.address().port+'/mcp',state,close:()=>new Promise(done=>{server.closeAllConnections();server.close(done);})};
}

// The connect route, the sign-in callback and what opens a connection for
// them, as written in the webapp, around the real client and catalogue.
function webapp(catalogue){
  const src=fs.readFileSync(path.join(__dirname,'../webapp/server.js'),'utf8');
  const cut=(from,to)=>{const a=src.indexOf(from);assert.ok(a>=0,from);const b=src.indexOf(to,a);assert.ok(b>a,to);return src.slice(a,b);};
  const routes={},saved=[],oauthStates=new Map();
  const callbackRoute=cut('// What a sign-in that did not finish says','\n// OAuth callback for any service');
  const resolver=require('../webapp/mcp-input-resolver');
  vm.runInNewContext([
    cut('async function mcpOpenForDiscovery','\nasync function scanModelFor'),
    cut('async function connectMcpHandler','\n// Connecting Google or Microsoft through'),
    callbackRoute,
    'routes.connect=connectMcpHandler;routes.open=mcpOpenForDiscovery;',
  ].join('\n'),{
    routes,app:{get:(route,handler)=>{routes[route]=handler;},post:(route,handler)=>{routes[route]=handler;}},console:{log(){},error(){}},crypto,URL,
    mcpClient:mcp,connectionCatalogue:catalogue,oauthStates,
    consumeOAuthState:key=>{const found=oauthStates.get(key);oauthStates.delete(key);return found||null;},
    getUserIdFromRequest:()=>'person-1',fromElsewhere:req=>!!req.elsewhere,apiKeys:{bareKey:()=>false},mcpHost:url=>new URL(url).hostname,
    require:name=>name==='./mcp-input-resolver'?{...resolver,resolveInput:async()=>null}:name==='./code-sign-in'?require('../webapp/code-sign-in'):require(name),
    mcpDiscoverAndScan:async client=>({found:{tools:(await client.listTools()).tools,serverInfo:client.getServerVersion()},verdict:null}),
    mcpSaveRow:async(userId,row,found)=>{saved.push({userId,row:{...row},found});return {id:'row-1',name:found.serverInfo.name};},
  });
  const ask=async(body,elsewhere=false)=>{let reply;await routes.connect({body,elsewhere},{json(v){reply=v;return this;},status(){return this;}});return reply;};
  const comeBack=async query=>{let to;await routes['/auth/mcp-oauth/callback']({query},{redirect(v){to=decodeURIComponent(v);}});return to;};
  return {ask,comeBack,open:routes.open,routes,saved,oauthStates};
}

test('a server that turns Closedhand away is connected through an app the person made',async()=>{
  const server=await standIn(),app=webapp(catalogueWith(PERSONAL));
  try{
    // Turned away: the reply carries what the own-app form shows.
    const first=await app.ask({input:server.url});
    assert.equal(first.needs_credentials,true);
    assert.equal(first.own_app.redirectUri,CALLBACK,'the callback address to give the app is the personal URL');
    assert.deepEqual(first.own_app.scopes,['notes:read','notes:write'],'and the permissions are the ones the server names');
    assert.equal(first.own_app.serverUrl,server.url);
    assert.equal(first.own_app.secretOptional,true,'a server Closedhand has no steps for may take an app with no secret');
    assert.equal(app.oauthStates.size,0);

    // The app's client ID and secret start the sign-in at the service.
    const second=await app.ask({input:server.url,client_id:' app-1 ',client_secret:'app-secret'});
    assert.equal(second.auth_required,true);
    const signIn=new URL(second.redirect_url);
    assert.equal(signIn.pathname,'/authorize');
    assert.equal(signIn.searchParams.get('client_id'),'app-1');
    assert.equal(signIn.searchParams.get('redirect_uri'),CALLBACK,'the sign-in comes back to the address written into the app');
    assert.equal(signIn.searchParams.get('scope'),'notes:read notes:write');
    assert.equal(signIn.searchParams.get('code_challenge_method'),'S256');
    assert.equal(/app-secret/.test(second.redirect_url),false,'the secret never rides in the address');
    server.state.challenge=signIn.searchParams.get('code_challenge');

    // Back from the service: the code is swapped with the app's secret, and
    // the connection is saved signed in, marked as through the person's app.
    const landed=await app.comeBack({code:'code-1',state:signIn.searchParams.get('state')});
    assert.match(landed,/^\/dashboard\?mcp_connected=Notes/);
    assert.equal(server.state.tokenAsks.length,1);
    const {row,found,userId}=app.saved[0];
    assert.equal(userId,'person-1');
    assert.equal(row.auth_token,'token-1');assert.equal(row.oauth_refresh_token,'refresh-1');
    assert.equal(row.oauth_client_id,'app-1');assert.equal(row.oauth_client_secret,'app-secret');
    assert.equal(row.installed_via,'own_app','so signing in again later uses the same callback address');
    assert.equal(found.tools[0].name,'find_notes');

    // A reused sign-in saves nothing, and says so in words for the person.
    assert.equal(await app.comeBack({code:'code-1',state:signIn.searchParams.get('state')}),'/dashboard?mcp_error=That sign-in took too long or was already used. Start it again.');
    assert.equal(app.saved.length,1);
  }finally{await server.close();}
});

test('a sign-in that does not finish says what to do, never what the service or the library said',async()=>{
  const server=await standIn(),app=webapp(catalogueWith(PERSONAL));
  try{
    assert.equal(await app.comeBack({error:'access_denied',state:'any'}),'/dashboard?mcp_error=The sign-in was cancelled.');
    assert.equal(await app.comeBack({error:'server_error',state:'any'}),'/dashboard?mcp_error=The service turned the sign-in down. Try again.');
    // The app's secret was pasted wrong: the service refuses the swap.
    const started=await app.ask({input:server.url,client_id:'app-1',client_secret:'not-the-secret'});
    const signIn=new URL(started.redirect_url);server.state.challenge=signIn.searchParams.get('code_challenge');
    const landed=await app.comeBack({code:'code-1',state:signIn.searchParams.get('state')});
    assert.equal(landed,'/dashboard?mcp_error=The service did not accept your app’s client ID or secret. Check them and try again.');
    assert.equal(/invalid_grant|Error|400/.test(landed),false);
    assert.equal(app.saved.length,0);
  }finally{await server.close();}
});

test('a sign-in Closedhand registers for itself comes back to where it was started',async()=>{
  const LOCAL='http://localhost:3000/auth/mcp-oauth/callback';
  const server=await standIn({registers:true}),app=webapp(catalogueWith(PERSONAL));
  try{
    // On the computer itself: back to its own address.
    const here=new URL((await app.ask({input:server.url})).redirect_url);
    assert.equal(here.searchParams.get('redirect_uri'),LOCAL);
    // From a phone, through the personal URL: localhost opens nothing there.
    const away=new URL((await app.ask({input:server.url},true)).redirect_url);
    assert.equal(away.searchParams.get('redirect_uri'),CALLBACK);
    assert.deepEqual(server.state.registered,[[LOCAL],[CALLBACK]],'each registered with the address it then used');

    // Signing in again later, from the other place: the app registered then
    // knows only the old address, so Closedhand registers again for this one.
    const row={server_url:server.url,transport:'http',auth_type:'oauth',auth_token:'no-longer-taken',oauth_client_id:'registered-1',installed_via:'oauth'};
    const again=await app.open(row,{allowOAuth:true,state:'state-2',callback:CALLBACK}).then(()=>null,e=>e);
    const next=new URL(again.redirectUrl);
    assert.equal(next.searchParams.get('client_id'),'registered-3');
    assert.equal(next.searchParams.get('redirect_uri'),CALLBACK);
    assert.deepEqual(server.state.registered[2],[CALLBACK]);
    assert.equal(row.oauth_client_id,'registered-3');

    // An app the person made is theirs: never swapped for a registered one.
    const own={server_url:server.url,transport:'http',auth_type:'oauth',auth_token:'no-longer-taken',oauth_client_id:'app-1',oauth_client_secret:'app-secret',installed_via:'own_app'};
    const kept=await app.open(own,{allowOAuth:true,state:'state-3',callback:CALLBACK}).then(()=>null,e=>e);
    assert.equal(new URL(kept.redirectUrl).searchParams.get('client_id'),'app-1');
    assert.equal(server.state.registered.length,3);
  }finally{await server.close();}
});

test('the callback address: this computer for a sign-in Closedhand registered, the personal URL for the person’s own app',async()=>{
  const claimed=catalogueWith(PERSONAL+'/'),unclaimed=catalogueWith(null);
  assert.equal(await claimed.mcpCallback({installed_via:'oauth'}),'http://localhost:3000/auth/mcp-oauth/callback');
  assert.equal(await claimed.mcpCallback({installed_via:'oauth'},true),CALLBACK,'started away from this computer, the personal URL');
  assert.equal(await unclaimed.mcpCallback({},true),'http://localhost:3000/auth/mcp-oauth/callback');
  assert.equal(await claimed.mcpCallback({}),'http://localhost:3000/auth/mcp-oauth/callback');
  assert.equal(await claimed.mcpCallback({installed_via:'own_app'}),CALLBACK);
  assert.equal(await unclaimed.mcpCallback({installed_via:'own_app'}),'http://localhost:3000/auth/mcp-oauth/callback','with no personal URL yet, this computer');
});

test('Slack’s app is made by Closedhand from a token: its callback address, permissions and MCP server in one call',async()=>{
  const asked=[];
  let answer={ok:true,app_id:'A0FIXTURE',credentials:{client_id:'1111.2222',client_secret:'made-secret',verification_token:'v',signing_secret:'s'}};
  const fetchFn=async(url,init)=>{asked.push({url,init});return {status:200,json:async()=>answer};};
  const catalogue=catalogueWith(PERSONAL,undefined,fetchFn);
  const slack=await catalogue.ownApp('https://mcp.slack.com/mcp',{scopes_supported:['chat:write']});
  assert.equal(slack.name,'Slack');
  assert.equal(slack.steps.length,3);
  assert.match(slack.steps.join(' '),/“Generate Token”[\s\S]*“Copy” under “Access Token”[\s\S]*“Allow”/,'the buttons Slack shows, and the access token, not the refresh token beside it');
  assert.equal(slack.guide,'https://api.slack.com/apps','the app list, where its configuration tokens are made');
  assert.equal(slack.token,'Configuration token');
  assert.deepEqual([slack.redirectUri,slack.scopes],[null,[]],'nothing to copy across: Closedhand writes both into the app');

  const made=await catalogue.createOwnApp('https://mcp.slack.com/mcp','  xoxe.xoxp-1-fixture  ',{scopes_supported:['chat:write','search:read.public','not a scope',7]});
  assert.deepEqual(made,{clientId:'1111.2222',clientSecret:'made-secret'});
  assert.equal(asked.length,1);
  assert.equal(asked[0].url,'https://slack.com/api/apps.manifest.create');
  const form=new URLSearchParams(asked[0].init.body);
  assert.equal(form.get('token'),'xoxe.xoxp-1-fixture');
  assert.deepEqual(JSON.parse(form.get('manifest')),{display_information:{name:'Closedhand'},oauth_config:{redirect_urls:[CALLBACK],scopes:{user:['chat:write','search:read.public']}},settings:{is_mcp_enabled:true}},
    'the personal URL to come back to, only well-formed permissions from the server, and the MCP server on');

  // What Slack refuses is said in words the person can act on.
  answer={ok:false,error:'invalid_auth'};
  await assert.rejects(catalogue.createOwnApp('https://mcp.slack.com/mcp','xoxe.xoxp-1-old',{}),{plain:true,message:'Slack didn’t take that token. Generate a new one and paste it here.'});
  answer={ok:false,error:'invalid_manifest',errors:[{pointer:'/settings',message:'fixture'}]};
  await assert.rejects(catalogue.createOwnApp('https://mcp.slack.com/mcp','xoxe.xoxp-1-fixture',{}),{plain:true,message:'Slack couldn’t make the app. Try again.'});
  await assert.rejects(catalogue.createOwnApp('https://mcp.slack.com/mcp','',{}),{plain:true});
  await assert.rejects(catalogue.createOwnApp('https://mcp.example-crm.test/v1','token',{}),/no way for Closedhand to make the app/);
  assert.equal(asked.length,3,'no call to Slack without a token, nor for another service');

  // Any other server: the form for an app's client ID and secret, by its
  // address, with steps that say what to make and what to paste, and no link
  // invented for it. Everything that doesn't connect at once says what's needed.
  const other=await catalogue.ownApp('https://mcp.example-crm.test/v1',{scopes_supported:['crm.read']});
  assert.equal(other.name,'example-crm.test');
  assert.deepEqual([other.token,other.guide,other.scopes,other.redirectUri],[null,null,['crm.read'],CALLBACK]);
  assert.equal(other.steps.length,3);
  assert.match(other.steps[0],/^On example-crm\.test’s developer site, make a new app for signing in/);
  assert.match(other.instruction,/^example-crm\.test signs you in through an app you make with it/);
  // Xero: its tile and its address both find its own steps and its page.
  const xero=await catalogue.ownApp('https://api.xero.com/mcp/v1',{scopes_supported:['accounting.invoices.read']});
  assert.deepEqual([xero.name,xero.guide,xero.steps.length,xero.redirectUri,xero.secretOptional],['Xero','https://developer.xero.com/app/manage',4,CALLBACK,true]);
  // Xero's own form: it recommends a mobile or desktop app, which has no secret; a web app's secret works too.
  assert.match(xero.steps[1],/Name it just Closedhand \(Xero turns down a name with “Xero” in it\) and choose “Mobile or desktop app”, the type Xero’s remote MCP needs/);
  assert.match(xero.steps[2],/“No” to using Xero data to train an AI model and “Yes” to Xero’s security requirements[\s\S]*OAuth 2\.0 redirect URI/);
  assert.match(xero.steps[3],/A mobile or desktop app has no secret, so leave that empty\./);
  assert.deepEqual(xero.scopes,[],'a new Xero app has every permission already: nothing to tick, so no list of codes');
  assert.match(xero.instruction,/On Xero’s free developer plan the app reaches only Xero’s demo company: your own organisation needs its Core plan or above\./,'said before the steps, not found out after them');
  // Elsewhere the permissions are folded away as one box to copy, for a service that asks.
  const page=require('fs').readFileSync(require('path').join(__dirname,'..','webapp','public','connection-catalogue.js'),'utf8');
  assert.match(page,/if\(s\.scopes\.length\)\{const asks=el\('details','catalogue-instead'\);asks\.append\(el\('summary','','If '\+s\.name\+' asks which permissions the app needs'\),copyBox\('Permissions',s\.scopes\.join\(' '\),status\)\);form\.append\(asks\);\}/);
  assert.doesNotMatch(page,/Enable these permissions/);
});

test('a token pasted in the form makes the app, and the sign-in starts with it',async()=>{
  const server=await standIn(),real=catalogueWith(PERSONAL),tokens=[];
  const app=webapp({...real,createOwnApp:async(url,token,published)=>{tokens.push([url,token,published&&published.scopes_supported]);return {clientId:'app-1',clientSecret:'app-secret'};}});
  try{
    const started=await app.ask({input:server.url,app_token:'xoxe.xoxp-1-fixture'});
    assert.deepEqual(tokens,[[server.url,'xoxe.xoxp-1-fixture',['notes:read','notes:write']]],'with the permissions the server names');
    const signIn=new URL(started.redirect_url);
    assert.equal(signIn.searchParams.get('client_id'),'app-1');
    assert.equal(signIn.searchParams.get('redirect_uri'),CALLBACK);
    server.state.challenge=signIn.searchParams.get('code_challenge');
    assert.match(await app.comeBack({code:'code-1',state:signIn.searchParams.get('state')}),/mcp_connected=Notes/);
    const {row}=app.saved[0];
    assert.equal(row.installed_via,'own_app');
    assert.equal(JSON.stringify(row).includes('xoxe.xoxp-1-fixture'),false,'the token is kept nowhere');
    // A refusal from the company comes back as the form's message.
    const refused=webapp({...real,createOwnApp:async()=>{throw Object.assign(new Error('Slack didn’t take that token. Generate a new one and paste it here.'),{plain:true});}});
    let code,reply;await refused.routes.connect({body:{input:server.url,app_token:'old'}},{status(c){code=c;return this;},json(v){reply=v;return this;}});
    assert.equal(code,400);assert.equal(reply.error,'Slack didn’t take that token. Generate a new one and paste it here.');
  }finally{await server.close();}
});

test('the dashboard has one own-app form, and the paste box opens it instead of fields of its own',()=>{
  const page=fs.readFileSync(path.join(__dirname,'../webapp/views/dashboard.html'),'utf8');
  const script=fs.readFileSync(path.join(__dirname,'../webapp/public/connection-catalogue.js'),'utf8');
  assert.equal(script.split('function ownAppForm(').length,2);
  assert.equal(script.split('ownAppForm(').length,5,'the catalogue’s own-app tiles, Shopify and MCP servers share it');
  assert.equal(/client[-_ ]?secret/i.test(page.slice(page.indexOf('id="mcp-credentials"'),page.indexOf('id="mcp-credentials"')+2500)),false,'no second place to type an app’s secret');
  assert.match(page,/openOwnApp\(ownApp\)/);
  assert.match(page,/showToast\(decodeURIComponent\(params\.get\("mcp_connected"\)\) \+ " connected"\);/,'connected through a server reads as any connection does');
});

// A server's sign-in description is found under its own path first (RFC
// 9728), as Xero publishes it, then at the root. Looked for at the root alone,
// Xero's server read as one that wants a key: a bare key box, no steps.
test("what a server says about signing in is read under its own path first", async () => {
  const seen = [];
  const real = global.fetch;
  global.fetch = async (url) => {
    seen.push(String(url));
    const ok = url === "https://api.books.example/.well-known/oauth-protected-resource/mcp/v1";
    return { ok, status: ok ? 200 : 404, json: async () => ({ resource: "https://api.books.example/mcp/v1", authorization_servers: ["https://identity.books.example"], scopes_supported: ["books.read"] }) };
  };
  try {
    const { oauthMetadata } = require("../webapp/mcp-client");
    const doc = await oauthMetadata("https://api.books.example/mcp/v1");
    assert.deepEqual(doc.scopes_supported, ["books.read"]);
    assert.equal(seen[0], "https://api.books.example/.well-known/oauth-protected-resource/mcp/v1");
    seen.length = 0;
    assert.equal(await oauthMetadata("https://other.books.example/"), null);
    assert.deepEqual(seen, ["https://other.books.example/.well-known/oauth-protected-resource", "https://other.books.example/.well-known/oauth-authorization-server"], "a server at the root: the root, as before");
  } finally { global.fetch = real; }
});

// A company whose MCP server turns Closedhand away but whose own sign-in
// gives a code (GitHub's): no app to make, nothing to paste.
function answering(send){return {code:200,body:null,set(){return this;},status(c){this.code=c;return this;},json(b){this.body=b;if(send)send(b);return this;}};}
function codeSignIn({answers,finish,permissions=async()=>['repo','gist']}){
  const codes=require('../webapp/code-sign-in'),routes={},asked=[];
  codes.register({post:(where,handler)=>{routes[where]=handler;}},{userId:req=>req.owner===undefined?'person-1':req.owner,permissions,finish,
    fetchFn:async(url,init)=>{asked.push({url,form:Object.fromEntries(new URLSearchParams(init.body)),accept:init.headers.Accept});const next=answers.shift();if(next instanceof Error)throw next;return {json:async()=>next};}});
  const call=async(what,body={server_url:GITHUB},owner)=>{const res=answering();await routes['/api/mcps/code/'+what]({body,owner},res);return {code:res.code,...res.body};};
  return {call,asked};
}
const GITHUB='https://api.githubcopilot.com/mcp/';
const withApp=fn=>async()=>{const was=process.env.CLOSEDHAND_GITHUB_APP_ID;process.env.CLOSEDHAND_GITHUB_APP_ID='public-app';try{await fn();}finally{if(was===undefined)delete process.env.CLOSEDHAND_GITHUB_APP_ID;else process.env.CLOSEDHAND_GITHUB_APP_ID=was;}};
const CODE={device_code:'device-1',user_code:'ABCD-1234',verification_uri:'https://github.com/login/device',expires_in:900,interval:0.001};
const beat=()=>new Promise(r=>setTimeout(r,15));

test('GitHub signs in by code: the code, the wait, then the connection, with its refresh token and no secret',withApp(async()=>{
  const rows=[];let land;
  const {call,asked}=codeSignIn({answers:[CODE,{error:'authorization_pending'},new Error('offline'),{access_token:'gho-1',refresh_token:'ghr-1',expires_in:28800,scope:'repo,gist'}],
    finish:(owner,row)=>new Promise(done=>{rows.push({owner,row});land=()=>done({saved:{id:'row-1',name:'GitHub'}});})});
  assert.deepEqual(await call('start'),{code:'ABCD-1234',url:CODE.verification_uri});
  assert.deepEqual(asked[0],{url:'https://github.com/login/device/code',form:{client_id:'public-app',scope:'repo gist workflow'},accept:'application/json'});
  assert.equal((await call('start')).code,'ABCD-1234');
  assert.equal(asked.length,1,'asked again, the same code: one already typed in still works');
  assert.deepEqual(await call('check'),{code:200,pending:true});await beat();
  assert.deepEqual(await call('check'),{code:200,pending:true},'GitHub out of reach for a moment is not the end');await beat();
  assert.equal((await call('check')).approved,true);
  assert.equal(asked[3].form.grant_type,'urn:ietf:params:oauth:grant-type:device_code');
  assert.equal(JSON.stringify(asked).includes('client_secret'),false);
  assert.equal((await call('check')).approved,true,'still connecting');
  land();await beat();
  assert.deepEqual(await call('check'),{code:200,connected:true,name:'GitHub'});
  assert.deepEqual(await call('check'),{code:200,idle:true});
  const {owner,row}=rows[0];
  assert.equal(owner,'person-1');
  assert.deepEqual([row.server_url,row.auth_type,row.auth_token,row.oauth_refresh_token,row.oauth_client_id,row.oauth_client_secret],[GITHUB,'oauth','gho-1','ghr-1','public-app',null]);
  assert.ok(Math.abs(row.oauth_token_expiry-Date.now()-28800000)<5000);
}));

test('a code sign-in that ends says why, and a new code can be asked for',withApp(async()=>{
  const finish=async()=>({blocked:'it hides what it does'});
  const {call}=codeSignIn({answers:[CODE,{error:'access_denied'},CODE,{error:'expired_token'},CODE,{error:'incorrect_device_code'},CODE,{access_token:'t'},{error:'device_flow_disabled'}],finish});
  for(const [code,words] of [[400,/cancelled/],[410,/ran out/],[400,/^GitHub turned the sign-in down/]]){
    await call('start');const end=await call('check');
    assert.equal(end.code,code);assert.match(end.error,words);
    assert.equal((await call('check')).idle,true);
  }
  await call('start');await call('check');await beat();
  assert.match((await call('check')).error,/^Blocked: it hides what it does/);
  const none=await call('start');
  assert.equal(none.code,503);assert.equal(none.error,'GitHub did not answer. Try again in a moment.');
  assert.equal((await call('start',{server_url:'https://elsewhere.test/mcp'})).code,400,'only a company Closedhand has an app with');
  assert.equal((await call('start',undefined,null)).code,401);
}));

test('the code page a company names is opened only at that company',withApp(async()=>{
  const {call}=codeSignIn({answers:[{...CODE,verification_uri:'https://github.com.evil.test/login'}],finish:async()=>({})});
  assert.equal((await call('start')).url,'https://github.com/login/device');
}));

test('a server with a code sign-in offers it first; a key or an app of the person’s own still goes its own way',withApp(async()=>{
  const codes=require('../webapp/code-sign-in');
  assert.equal(codes.offer(GITHUB).name,'GitHub');
  assert.equal(codes.offer('https://mcp.slack.com/mcp'),null);
  assert.equal(codes.appFor(GITHUB).appId(),'public-app','a fork ships its own app');
  delete process.env.CLOSEDHAND_GITHUB_APP_ID;
  assert.match(codes.appFor(GITHUB).appId(),/^Ov23li\w{14}$/,'Closedhand’s own app comes with it');
  assert.equal(codes.offer(GITHUB).name,'GitHub');
  const src=fs.readFileSync(path.join(__dirname,'../webapp/server.js'),'utf8');
  assert.match(src,/const byCode = e\.needsAuth && !row\.auth_token && !row\.oauth_client_id && require\("\.\/code-sign-in"\)\.offer\(row\.server_url\);/);
  assert.match(src,/const byCode = e\.needsAuth && reauth && mcp\.installed_via !== "own_app" && require\("\.\/code-sign-in"\)\.offer\(mcp\.server_url\);/,'and signing in again is by code too');
}));

test('a server Closedhand knows is called by its name, and one it does not takes a key as well',async()=>{
  const catalogue=catalogueWith(PERSONAL,{slack:{name:'Slack'},gitlab:{name:'GitLab'}});
  const known=await catalogue.ownApp('https://gitlab.com/api/v4/mcp',{});
  assert.equal(known.name,'GitLab');
  assert.match(known.steps[0],/^On GitLab’s developer site/);
  assert.equal(known.keyInstead,true);
  assert.equal((await catalogue.ownApp('https://api.xero.com/mcp/v1',{})).keyInstead,false,'Xero takes no key');
  const page=fs.readFileSync(path.join(__dirname,'../webapp/public/connection-catalogue.js'),'utf8');
  assert.match(page,/key\?\{input:app\.serverUrl,auth_token:key\}/);
});

test('Dropbox and Meta Ads, which register only the apps they approve, have steps of their own',async()=>{
  const {remote}=require('../webapp/connection-catalogue'),catalogue=catalogueWith(PERSONAL,{dropbox:{name:'Dropbox'},meta_ads:{name:'Meta Ads'}});
  const dropbox=await catalogue.ownApp(remote.dropbox,{scopes_supported:['files.content.read','sharing.read']});
  assert.equal(dropbox.name,'Dropbox');assert.match(dropbox.guide,/^https:\/\/www\.dropbox\.com\//);
  assert.deepEqual(dropbox.scopes,['files.content.read','sharing.read'],'the permissions to tick are listed');
  assert.equal(dropbox.redirectUri,CALLBACK);assert.deepEqual([dropbox.noSecret,dropbox.tickScopes,dropbox.idLabel],[true,true,'App key']);
  assert.deepEqual(catalogue.signInNeeds(remote.dropbox),{params:{token_access_type:'offline'}},'or the sign-in could not be renewed');
  const meta=await catalogue.ownApp(remote.meta_ads,{scopes_supported:['ads_read','instagram_basic']});
  assert.deepEqual(meta.scopes,[],'they come with the use case');assert.equal(meta.keyInstead,true);
  assert.deepEqual(catalogue.signInNeeds(remote.meta_ads).ask,['ads_mcp_management','ads_management','ads_read']);
  assert.equal(catalogue.signInNeeds('https://elsewhere.test/mcp'),null);
});

test('File Search reads Dropbox through the connection people have, and offers it on Connections',()=>{
  const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
  const rag=read('webapp/rag-processor.js');
  assert.equal(rag.split('dropboxToken(userId)').length,5,'listing, reading and hearing a file');
  assert.match(rag,/eq\("server_url", require\("\.\/connection-catalogue"\)\.remote\.dropbox\)/);
  assert.match(read('webapp/server.js'),/dropbox: !!dropbox\?\.length/);
  assert.equal(/\/auth\/dropbox/.test(read('webapp/views/index.html')),false,'that sign-in is gone');
});
