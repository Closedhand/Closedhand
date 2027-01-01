// Against a real Chrome: scripts Closedhand writes for a page. They are what it
// uses for the same thing many times over, and left alone they sent a site a
// change twice, sent one the page was still holding back, typed into forms that
// never heard of it, and said nothing of what the site refused (2026-12-26).
// Needs Chrome (CHROME) and the sandbox image's Python packages (PYTHON):
// GitHub runs it with BROWSER_MUST_RUN=1, elsewhere it is skipped without them.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const MUST = process.env.BROWSER_MUST_RUN === "1";
const CHROME = process.env.CHROME || ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome"].find((p) => fs.existsSync(p));
const PYTHON = process.env.PYTHON;
const python = !!PYTHON && spawnSync(PYTHON, ["-c", "import playwright"]).status === 0;

const CHECKS = String.raw`import sys, json, http.server, threading, time, os
sys.path.insert(0, sys.argv[1])
import browser_helper as h
from playwright.sync_api import sync_playwright
got = []; status = {"v": 200}
PAGE = """<!doctype html><meta charset=utf-8><button id=ok onclick="fetch('/save',{method:'POST',body:'a=1'})">Save</button> <span id=n>0</span>
<form id=f action="/form" method=post><input name=x required></form>
<script>fetch('/api/v2/orders',{method:'POST',body:'{"from":0}'});if(location.search=='?grey'){const b=document.createElement('button');b.id='g';b.disabled=true;b.textContent='Find a table';document.body.append(b);const l=document.createElement('label');l.innerHTML='<input type=checkbox id=c>I have read the notice';document.body.append(l)}
document.body.addEventListener('click',()=>n.textContent++)</script>"""
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(s): s.send_response(200); s.send_header("content-type","text/html"); s.end_headers(); s.wfile.write(PAGE.encode())
    def do_POST(s):
        b=s.rfile.read(int(s.headers.get("content-length") or 0)).decode(); got.append((s.path,b)); s.send_response(status["v"]); s.end_headers(); s.wfile.write(b'{"done":true}')
    def log_message(*a): pass
srv=http.server.ThreadingHTTPServer(("127.0.0.1",0),H); threading.Thread(target=srv.serve_forever,daemon=True).start(); U=f"http://127.0.0.1:{srv.server_port}/"
bad=0
def ok(name, c, r=None):
    global bad
    print(("ok   " if c else "FAIL ")+name, "" if c else json.dumps(r)[:700]); bad+=not c
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=sys.argv[2],headless=True); cx=b.new_context(); pg=cx.new_page()
    def go(u): h._goto(pg,u); pg.wait_for_timeout(150)
    def run(js): return h._with_outline(pg,h._step(pg,cx,{"action":"eval_js","script":js}),{"action":"eval_js"})
    n=lambda path: sum(1 for x in got if x[0]==path)
    go(U)
    for js,want in (("1+1",2),("1+1;",2),("return 3",3),("const a=4; a",4),("const a=await Promise.resolve(5); return a",5),("await Promise.resolve(6)",6),("const q=await (await fetch('/x')).text(); let z=0; while(z<3){z++} return z",3),("async function f(){return await 10}; f()",10),("let k=0; for(const x of [1,2]){k+=x}; k",3),("() => 7",7),("(() => { return 8 })();",8),("async () => { return 9 }",9),("document.querySelector('#ok').textContent // x","Save"),("({a:1})",{"a":1}),("",None)):
        r=run(js); ok("runs "+js[:40], r.get("ok") and r.get("result")==want, r)
    ok("a read gives no outline", "outline" not in run("1"))
    r=run("throw new SyntaxError('mine')"); ok("an error is told", r["ok"] is False and "mine" in r["error"], r)
    r=run("await fetch('/change',{method:'POST',body:'d=14'}).then(r=>r.text())"); ok("a send goes and is told", n("/change")==1 and r["sent"]["count"]==1 and "200" in r["sent"]["last"][0] and "outline" in r, r)
    r=run("fetch('/change',{method:'POST',body:'d=14'}).then(r=>r.text()).catch(()=>'caught')"); ok("not twice", n("/change")==1 and r["held_back"], r)
    go(U); r=run("fetch('/change',{method:'POST',body:'d=14'})"); ok("nor after the page is opened again, once taken", n("/change")==1 and not r["ok"], r)
    r=run("fetch('/change',{method:'POST',body:'d=15'}).then(()=>1)"); ok("another one goes", n("/change")==2, r)
    status["v"]=504; r=run("fetch('/van',{method:'POST',body:'v'}).then(r=>r.status)"); r=run("const x=new XMLHttpRequest();x.open('POST','/van');x.send('v')"); ok("no second try blind after an error", n("/van")==1 and "may have gone through" in r["held_back"][0], r)
    go(U); r=run("fetch('/van',{method:'POST',body:'v'}).then(r=>r.status)"); ok("a second try once the page was looked at", n("/van")==2, r); status["v"]=200
    c=n("/api/v2/orders"); r=run("Promise.all([0,30,0].map(f=>fetch('/api/v2/orders',{method:'POST',body:JSON.stringify({from:f})}).then(r=>r.json())))"); ok("what the page loads by itself is a read", n("/api/v2/orders")==c+3 and "sent" not in r, r)
    r=run("for(let i=0;i<4;i++){document.getElementById('ok').click();await new Promise(r=>setTimeout(r,150))}"); ok("presses are the page's own", n("/save")==4 and r["pressed"]==4 and "sent" not in r and "outline" in r, r)
    r=run("fetch('/save',{method:'POST',body:'{}'})"); ok("none that leaves out what the page sends", n("/save")==4 and "with a, and this left some out" in r["held_back"][0], r)
    r=h._step(pg,cx,{"action":"scrape_text","url":U}); ok("reminded what the site already took", "took" in r.get("already_done","") and "POST /save (answered 200)" in r["already_done"], r)
    ok("and when only reading", "already_done" not in h._step(pg,cx,{"action":"scrape_text"}))
    r=run("for(let i=0;i<3;i++)document.getElementById('ok').click()"); ok("one press at a time", n("/save")==5 and r["pressed"]==1 and "had not answered" in r["held_back"][0], r)
    r=run("fetch('/save',{method:'POST',body:'a=1'})"); ok("not again what the page sent", n("/save")==5 and r["held_back"], r)
    for m,u in (("POST","/api/sendMessage"),("POST","/checkout"),("DELETE","/item/4"),("POST","/v1/payments/confirm")):
        r=run(f"fetch('{u}',{{method:'{m}',body:'q'}})"); ok(f"left to its button: {m} {u}", n(u)==0 and "own button" in r["held_back"][0], r)
    r=run("fetch('/api/resend-settings',{method:'POST',body:'q'}).then(r=>r.status)"); ok("a word inside another is not one", n("/api/resend-settings")==1, r)
    r=run("document.getElementById('f').submit()"); ok("a form keeps its checks", n("/form")==0, r)
    go(U+"?grey"); r=run("fetch('/new',{method:'POST',body:'z'})"); ok("held while the page's button is grey", n("/new")==0 and "Find a table" in r["held_back"][0] and "I have read the notice" in r["hint"], r)
    r=run("const g=document.getElementById('g');g.disabled=false;g.removeAttribute('disabled');g.click();g.disabled"); ok("grey stays grey", r["result"] is True and len(r["held_back"])==2, r)
    go(U); r=run("fetch('/new3',{method:'POST',body:'z'})"); ok("nor sent from another page of the site", n("/new3")==0 and "another page" in r["held_back"][0], r); go(U+"?grey")
    r=run("document.getElementById('g').onclick()"); ok("nor is its code run instead", "yourself" in r["held_back"][0], r)
    r=run("fetch('/x',{headers:{'X-Forwarded-For':'1.2.3.4'}})"); ok("nor a made-up place given", not r["ok"] and "somewhere it does not" in r["error"], r)
    ok("a button that is not grey keeps its code", run("typeof document.getElementById('ok').onclick")["result"]=="function")
    h._stuck["looks"]=0
    looks=[run("1").get("stop") for _ in range(7)]; ok("told to stop looking and say so", not any(looks[:4]) and looks[-1] and "tell the person now" in looks[-1], looks)
    ok("said first", list(run("1"))[0]=="stop"); [run("1") for _ in range(4)]; r=run("window.ran=1"); ok("then not run at all", "Not run" in r["error"] and pg.evaluate("window.ran") is None, r)
    r=run("const f=document.createElement('form');f.method='post';f.action='/new4';document.body.append(f);f.submit()"); ok("nor sent by a form of its own", n("/new4")==0, r)
    try: h._goto(pg,"data:text/html,<form method=post action=x>"); ok("nor from a page of its own", False)
    except ValueError: ok("nor from a page of its own", True)
    ok("read_pages neither", "error" in h.read_pages(["javascript:1"]))
    ok("www. is the same site", h._site("http://www.a.example/x")==h._site("http://a.example/"))
    h._stuck["looks"]=20; r=h._step(pg,cx,{"action":"scrape_text"}); ok("in the end nothing more on that site", "Answer the person now" in r["error"] and "Find a table" in r["error"], r)
    r=h._step(pg,cx,{"action":"eval_js","script":"5"}); ok("the job's own do not", "Answer the person" in r["error"], r)
    ok("nor read", "Answer the person" in h.read_pages([U+"a"])["error"])
    r=h._step(pg,cx,{"action":"eval_js","ours":True,"script":"() => 5"}); ok("Closedhand's own checks go on, uncounted", r.get("result")==5 and h._stuck["looks"]>=20, r)
    h._stuck["looks"]=9; pg.evaluate("document.getElementById('g').disabled=false"); h._step(pg,cx,{"action":"scrape_text"}); ok("all forgotten once the button can be pressed", h._stuck["site"] is None and h._stuck["looks"]==0, h._stuck); pg.evaluate("document.getElementById('g').disabled=true"); h._stuck.update(site="127.0.0.1",looks=9,at=time.time())
    h._step(pg,cx,{"action":"click","selector":"#ok"}); run("document.getElementById('ok').click()"); ok("until something goes through", "stop" not in run("1"), run("1"))
    pg.evaluate("document.getElementById('g').disabled=false"); ok("the page itself may lift it", pg.evaluate("document.getElementById('g').disabled") is False)
    ok("the page is left as it was", pg.evaluate("fetch.toString().includes('native') && !window.__chScript"))
    status["v"]=429; r=run("document.getElementById('ok').click()"); ok("a refusal is told", r.get("refused")==["POST /save answered 429"] and "more slowly" in r["refused_hint"], r); status["v"]=200
    REACT='''<input id=i value=a><select id=s><option>x<option>y</select><textarea id=t></textarea><script>window.heard=[];const V=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');let now='a';Object.defineProperty(i,'value',{configurable:true,get(){return V.get.call(this)},set(v){now=''+v;V.set.call(this,v)}});i._valueTracker={getValue:()=>now,setValue(v){now=''+v}};
i.addEventListener('input',()=>{const v=V.get.call(i);if(v!==now){now=v;heard.push('i='+v)}});for(const e of [s,t])e.addEventListener('change',()=>heard.push(e.id+'='+e.value))</script>'''
    pg.evaluate("(h)=>{document.body.innerHTML='';document.body.append(document.createRange().createContextualFragment(h))}",REACT)
    heard=lambda: pg.evaluate("heard.splice(0)")
    run("i.value='b';s.value='y';t.value='z'"); x=heard(); ok("fields set by a script are heard", x==["i=b","s=y","t=z"], x)
    run("i.value='c';i.dispatchEvent(new Event('input',{bubbles:true}));t.value='q';t.dispatchEvent(new Event('change'))"); x=heard(); ok("once, with the script's own event", x==["i=c","t=q"], x)
    run("Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'d');i.dispatchEvent(new Event('input',{bubbles:true}))"); x=heard(); ok("and once done the long way", x==["i=d"], x)
    run("i.value+i.id"); ok("nothing for a read", heard()==[])
    pg.evaluate('''()=>{document.body.innerHTML='<ul></ul>';window.on={A:1,B:1};window.draw=()=>{const u=document.querySelector('ul');u.innerHTML='';for(const k in on){const l=document.createElement('li'),b=document.createElement('button');l.append(k+' ',b);b.textContent=on[k]?'Following':'Follow';b.onclick=async()=>{b.textContent='...';await fetch('/slow?'+k+Math.random(),{method:'POST',body:k});on[k]=!on[k];draw()};u.append(l)}};draw()}''')
    r=run("const f=(k)=>[...document.querySelectorAll('li')].find(l=>l.textContent.startsWith(k)).querySelector('button');f('A').click();draw();f('A').click();f('B').click();await new Promise(r=>setTimeout(r,300));return on"); ok("a list drawn again is not pressed again", r["result"]=={"A":False,"B":False} and r["pressed"]==2, r)
    h.SCRIPT_MS=1500; r=run("await new Promise(r=>setTimeout(r,2500)); window.late=1"); ok("a long one is told so", "still_running" in r, r); pg.wait_for_timeout(1500); ok("and goes on", pg.evaluate("window.late")==1)
    b.close()
print("done")
`;

test("a script in a page does what it says, once, past none of the page's checks, and is told what came of it", { skip: !(CHROME && python) && !MUST && "no CHROME or PYTHON with playwright", timeout: 120000 }, () => {
  const run = spawnSync(PYTHON, ["-c", CHECKS, path.join(__dirname, "../sandbox-image/agent"), CHROME], { encoding: "utf8", timeout: 110000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.deepEqual(run.stdout.split("\n").filter((l) => l.startsWith("FAIL")), [], run.stderr);
  assert.match(run.stdout, /^done$/m, run.stderr);
});

test("a script is for what takes many presses, on the page's own buttons", () => {
  const defs = fs.readFileSync(path.join(__dirname, "../lib/tools/definitions.js"), "utf8");
  assert.match(defs, /press the page's own buttons \(\.click\(\)\) and set its own fields, so the page checks it/);
  assert.match(defs, /do one and read that it took, then the rest a few at a time, then open the page again and count/);
});
