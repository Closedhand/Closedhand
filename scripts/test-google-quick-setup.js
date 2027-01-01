const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const ROOT=path.join(__dirname,'..');
const read=f=>fs.readFileSync(path.join(ROOT,f),'utf8');
const ID='123456789012-example0example0example0example0.apps.googleusercontent.com';

function fresh(env){
 delete process.env.CLOSEDHAND_GOOGLE_CLIENT_ID;delete process.env.CLOSEDHAND_GOOGLE_CLIENT_SECRET;
 Object.assign(process.env,env);
 delete require.cache[require.resolve('../lib/google-app')];
 return require('../lib/google-app');
}

test('Closedhand\'s Google app exists only when the build carries both parts',()=>{
 assert.equal(fresh({}).app(),null);
 assert.equal(fresh({CLOSEDHAND_GOOGLE_CLIENT_ID:ID}).app(),null);
 assert.equal(fresh({CLOSEDHAND_GOOGLE_CLIENT_ID:'not-a-google-id',CLOSEDHAND_GOOGLE_CLIENT_SECRET:'s'}).app(),null);
 assert.deepEqual(fresh({CLOSEDHAND_GOOGLE_CLIENT_ID:` ${ID} `,CLOSEDHAND_GOOGLE_CLIENT_SECRET:'s'}).app(),{clientId:ID,clientSecret:'s'});
});

test('the quick route is offered only where Google can hand the sign-in back to this computer',()=>{
 const g=fresh({});
 for(const u of ['http://localhost:3000','http://127.0.0.1:4310','http://[::1]:3000']) assert.equal(g.canReturnTo(u),true,u);
 for(const u of ['https://name.closedhand.ai','http://192.168.1.20:3000','not a url',undefined]) assert.equal(g.canReturnTo(u),false,String(u));
});

test('a sign-in renews through the app that made it',()=>{
 const g=fresh({});
 assert.deepEqual(g.clientFor({client_id:'quick',client_secret:'qs'},'own','os'),{client_id:'quick',client_secret:'qs'});
 assert.deepEqual(g.clientFor({refresh_token:'r'},'own','os'),{client_id:'own',client_secret:'os'});
 assert.equal(g.clientFor({refresh_token:'r'},null,null),null);
});

test('every Google renewal asks which app made the sign-in',()=>{
 assert.match(read('lib/services/google.js'),/require\("\.\.\/google-app"\)\.clientFor\(tokens, GOOGLE_CLIENT_ID\(\), GOOGLE_CLIENT_SECRET\(\)\)/);
 assert.match(read('webapp/rag-processor.js'),/require\("\.\/google-app"\)\.clientFor\(tokens, ownGoogleClientId\(\), ownGoogleClientSecret\(\)\)/);
 assert.match(read('webapp/server.js'),/require\("\.\/google-app"\)\.clientFor\(toks, SERVICES\.google\.clientId, SERVICES\.google\.clientSecret\)/);
});

test('sign-in uses Closedhand\'s app without an own app, or when asked, and keeps it with the sign-in',()=>{
 const server=read('webapp/server.js');
 assert.match(server,/if \(quick && googleApp\.canReturnTo\(BASE_URL\) && \(req\.query\.quick === "1" \|\| !own\)\) \{\n\s+svc = \{ \.\.\.svc, clientId: quick\.clientId, clientSecret: quick\.clientSecret, personalClient: true, usePKCE: true \};/);
 // personalClient is what makes the callback keep the app's ID and secret on the tokens.
 assert.match(server,/if \(svc\.personalClient\) \{ tokens\.client_id = svc\.clientId; tokens\.client_secret = svc\.clientSecret; \}/);
 assert.match(read('webapp/setup-state.js'),/const googleQuick = !!googleApp\.app\(\) && googleApp\.canReturnTo\(/);
});

test('a sign-in through Closedhand\'s Google app claims the personal URL too, and one through an own project never does',()=>{
 const server=read('webapp/server.js');
 assert.match(server,/if \(!idToken \|\| !closedhandApp \|\| tokens\.client_id !== closedhandApp\.clientId\) return;\n\s+try \{ await claimPersonalUrlWith\("google", idToken\); \}/);
 // Added accounts too: they connected, but never signed in to the Closedhand account.
 assert.equal((server.match(/await passGoogleSignIn\(tokens\);/g)||[]).length,3,'the first account, an added one, and an added one signed in again');
 assert.match(server,/claimPersonalUrl: \(idToken\) => claimPersonalUrlWith\("microsoft", idToken\)/,'both sign-ins claim the same way');
});

test('a second account connected before the claim is added beside the first and signs in to the same Closedhand account',async()=>{
 const server=read('webapp/server.js'),html=read('webapp/views/setup.html');
 assert.match(html,/href="\/auth\/google\?return=setup&amp;extra=1"[^>]*>Connect another Google account/,'added, never swapped for the first');
 const start=server.indexOf('let claimAwaitingTerms'),end=server.indexOf('\n}\n',server.indexOf('async function claimPersonalUrlWith'))+3;
 const token=sub=>'h.'+Buffer.from(JSON.stringify({iss:'https://accounts.google.com',sub})).toString('base64url')+'.s'+Math.random();
 let agreed=false;const claims=[],added=[];
 const registration={status:()=>({ownershipConfirmed:false}),termsAccepted:async()=>agreed,claimElsewhere:async()=>false,serviceAvailable:async()=>true,
  claimWithSignIn:async(p,t)=>{claims.push(t);return {url:'https://amber-fox-42.closedhand.ai'};},addSignIn:async(p,t)=>{added.push(t);}};
 const context={require:()=>registration,getRuntimeConf:async()=>null,phoneAccess:{enable:async()=>{}},console,Buffer,Date};
 require('node:vm').runInNewContext(server.slice(start,end)+';this.claim=claimPersonalUrlWith;this.waiting=signInWaiting;',context);
 const [first,again,second]=[token('1'),token('1'),token('2')];
 await context.claim('google',first);await context.claim('google',second);
 assert.equal(context.waiting().idToken,first,'the first account still claims');
 await context.claim('google',again);
 assert.equal(context.waiting().idToken,again,'signed in again, its newer sign-in does');
 agreed=true;
 assert.equal(await context.claim('google',context.waiting().idToken),'https://amber-fox-42.closedhand.ai');
 assert.deepEqual([claims,added],[[again],[second]]);
});

test('setup offers the quick route first and keeps the own project one link away',()=>{
 const html=read('webapp/views/setup.html');
 assert.match(html,/<div id="g-quick" hidden>/);
 assert.match(html,/href="\/auth\/google\?return=setup&amp;quick=1"/);
 assert.match(html,/id="g-own-open"/);
 // Both routes sign in the usual way now, so neither card carries a "Quick setup" badge.
 assert.doesNotMatch(html,/Quick setup/);
});

test('Closedhand\'s Google app comes from the build, never from the source',()=>{
 for(const f of ['Dockerfile','webapp/Dockerfile']) assert.match(read(f),/ARG CLOSEDHAND_GOOGLE_CLIENT_ID=""\nARG CLOSEDHAND_GOOGLE_CLIENT_SECRET=""/,f);
 assert.match(read('.github/workflows/build-selfhost-images.yml'),/CLOSEDHAND_GOOGLE_CLIENT_SECRET=\$\{\{ secrets\.CLOSEDHAND_GOOGLE_CLIENT_SECRET \}\}/);
 assert.match(read('desktop/Info.plist'),/__GOOGLE_CLIENT_ID__/);
 const tracked=execFileSync('git',['ls-files','-z'],{cwd:ROOT}).toString().split('\0').filter(Boolean);
 for(const f of tracked){
  if(/\.(png|jpe?g|gif|ico|icns|woff2?|ttf|onnx|bin|zip|gz|mp4|webm|pdf)$/i.test(f)) continue;
  let s; try{ s=fs.readFileSync(path.join(ROOT,f),'utf8'); }catch(_){ continue; }
  assert.ok(!/GOCSPX-[A-Za-z0-9_-]{10,}/.test(s),`${f} contains a Google client secret`);
 }
});
