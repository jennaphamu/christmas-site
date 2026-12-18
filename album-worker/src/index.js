/* daydreaming december: shared photo-strip album.
 *
 * Storage (Workers KV, binding ALBUM):
 *   img:<id>        the strip JPG. Its KV metadata holds {name, msg, created, status, tok}
 *                   where status is pending | approved | hidden and tok is a hash of the
 *                   visitor's private delete token. Nothing else is stored: no email,
 *                   location or IP address.
 *   index:approved  one JSON list of approved strips, newest first. The public album reads
 *                   only this (cached briefly), never a KV list.
 *   count:<date>    how many strips arrived that day, for the daily cap.
 *
 * Secrets: ADMIN_PASSWORD, set with `npx wrangler secret put ADMIN_PASSWORD`.
 */

const MAX_BYTES = 350 * 1024;
const NAME_MAX = 24, MSG_MAX = 80, INDEX_MAX = 300, SESSION_MS = 2 * 60 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const enc = new TextEncoder();

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomId = bytes => b64url(crypto.getRandomValues(new Uint8Array(bytes)));
const sha = async s => b64url(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function sameText(a, b) {            // constant-time comparison of two strings
  const [x, y] = await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', enc.encode(String(s)))));
  return crypto.subtle.timingSafeEqual(x, y);
}

/* plain text only: drop control and direction-override characters, squash spaces, cap length */
function plain(value, max) {
  const s = String(value ?? '').normalize('NFC')
    .replace(/[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, ' ')
    .replace(/\s+/g, ' ').trim();
  return [...s].length > max ? null : s;
}

/* a real JPEG: starts FFD8FF, ends FFD9, and has a frame header with sensible dimensions */
function jpegSize(u) {
  if (u.length < 64 || u[0] !== 0xFF || u[1] !== 0xD8 || u[2] !== 0xFF) return null;
  if (u[u.length - 2] !== 0xFF || u[u.length - 1] !== 0xD9) return null;
  let i = 2;
  while (i + 9 < u.length) {
    if (u[i] !== 0xFF) return null;
    const m = u[i + 1];
    if (m === 0xFF) { i++; continue; }
    if (m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
    const len = (u[i + 2] << 8) | u[i + 3];
    if (len < 2) return null;
    const sof = (m >= 0xC0 && m <= 0xC3) || (m >= 0xC5 && m <= 0xC7) || (m >= 0xC9 && m <= 0xCB) || (m >= 0xCD && m <= 0xCF);
    if (sof) return { h: (u[i + 5] << 8) | u[i + 6], w: (u[i + 7] << 8) | u[i + 8] };
    i += 2 + len;
  }
  return null;
}

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers }
});
const allowedOrigins = env => (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
function cors(req, env) {
  const o = req.headers.get('Origin');
  return o && allowedOrigins(env).includes(o) ? { 'Access-Control-Allow-Origin': o, 'Vary': 'Origin' } : null;
}
const visitorKey = req => req.headers.get('CF-Connecting-IP') || 'local';   // used only as a rate-limit key, never stored
async function limited(binding, req) {
  if (!binding) return false;
  try { return !(await binding.limit({ key: visitorKey(req) })).success; } catch { return false; }
}

/* ---------- the approved index ---------- */
async function readIndex(env, cached) {
  return (await env.ALBUM.get('index:approved', cached ? { type: 'json', cacheTtl: 60 } : { type: 'json' })) || [];
}
async function writeIndex(env, list) {
  list.sort((a, b) => b.created - a.created);
  await env.ALBUM.put('index:approved', JSON.stringify(list.slice(0, INDEX_MAX)));
}
async function removeFromIndex(env, id) {
  const list = await readIndex(env, false);
  if (list.some(s => s.id === id)) await writeIndex(env, list.filter(s => s.id !== id));
}

/* ---------- visitors ---------- */
async function postStrip(req, env) {
  const c = cors(req, env);
  if (!c) return json({ error: 'posts are only accepted from the album site' }, 403);
  if (await limited(env.POST_LIMIT, req)) return json({ error: 'too many tries. wait a minute and try again.' }, 429, c);
  if (+(req.headers.get('Content-Length') || 0) > MAX_BYTES + 8192) return json({ error: 'that picture is too big' }, 413, c);

  let form;
  try { form = await req.formData(); } catch { return json({ error: 'could not read that' }, 400, c); }
  const name = plain(form.get('name'), NAME_MAX), msg = plain(form.get('msg'), MSG_MAX), file = form.get('image');
  if (!name) return json({ error: 'add a first name (up to 24 letters)' }, 400, c);
  if (msg === null) return json({ error: 'keep the message to 80 characters' }, 400, c);
  if (form.get('consent') !== 'yes') return json({ error: 'please tick the box first' }, 400, c);
  if (!file || typeof file === 'string') return json({ error: 'no picture came through' }, 400, c);
  if (file.size > MAX_BYTES) return json({ error: 'that picture is too big' }, 413, c);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > MAX_BYTES) return json({ error: 'that picture is too big' }, 413, c);
  const dim = jpegSize(bytes);
  if (!dim || dim.w < 100 || dim.h < 100 || dim.w > 4000 || dim.h > 4000) return json({ error: 'that is not a photo strip picture' }, 415, c);

  const day = 'count:' + new Date().toISOString().slice(0, 10);
  const count = +(await env.ALBUM.get(day)) || 0;
  if (count >= (+env.DAILY_POST_CAP || 150)) return json({ error: 'the album is full for today. try again tomorrow.' }, 429, c);

  const id = randomId(16), token = randomId(24);
  await env.ALBUM.put('img:' + id, bytes, {
    metadata: { name, msg, created: Date.now(), status: 'pending', tok: await sha(token) }
  });
  await env.ALBUM.put(day, String(count + 1), { expirationTtl: 172800 });
  const deleteUrl = new URL('/delete#' + id + '.' + token, req.url).href;
  return json({ id, deleteUrl }, 201, c);
}

async function deleteOwn(req, env, id) {
  if (req.headers.get('Origin') !== new URL(req.url).origin) return json({ error: 'not allowed' }, 403);
  if (await limited(env.DELETE_LIMIT, req)) return json({ error: 'too many tries. wait a minute.' }, 429);
  let token = '';
  try { token = String((await req.json()).token || ''); } catch {}
  const { metadata: m } = await env.ALBUM.getWithMetadata('img:' + id, { type: 'stream' });
  if (!m) return json({ error: 'that strip is already gone' }, 404);
  if (!token || !(await sameText(await sha(token), m.tok))) return json({ error: 'that link does not match this strip' }, 403);
  await env.ALBUM.delete('img:' + id);
  await removeFromIndex(env, id);
  return json({ deleted: true });
}

/* ---------- jenna ---------- */
async function sessionKey(env) {
  return crypto.subtle.importKey('raw', enc.encode('daydreaming-admin|' + env.ADMIN_PASSWORD), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function login(req, env) {
  if (!env.ADMIN_PASSWORD) return json({ error: 'the password has not been set up yet' }, 503);
  if (await limited(env.LOGIN_LIMIT, req)) return json({ error: 'too many tries. wait a minute.' }, 429);
  let pw = '';
  try { pw = String((await req.json()).password || ''); } catch {}
  if (!pw || !(await sameText(pw, env.ADMIN_PASSWORD))) return json({ error: 'wrong password' }, 401);
  const exp = Date.now() + SESSION_MS;
  const sig = b64url(await crypto.subtle.sign('HMAC', await sessionKey(env), enc.encode(String(exp))));
  return json({ session: exp + '.' + sig, exp });
}
async function signedIn(req, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const m = /^Bearer (\d+)\.([A-Za-z0-9_-]+)$/.exec(req.headers.get('Authorization') || '');
  if (!m || +m[1] < Date.now()) return false;
  const expected = b64url(await crypto.subtle.sign('HMAC', await sessionKey(env), enc.encode(m[1])));
  return sameText(expected, m[2]);
}
async function listAll(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.ALBUM.list({ prefix: 'img:', cursor });
    for (const k of page.keys) if (k.metadata) {
      const { name, msg, created, status } = k.metadata;
      out.push({ id: k.name.slice(4), name, msg, created, status });
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return out.sort((a, b) => b.created - a.created);
}
async function setStatus(env, id, status) {
  const { value, metadata } = await env.ALBUM.getWithMetadata('img:' + id, { type: 'arrayBuffer' });
  if (!metadata) return json({ error: 'not found' }, 404);
  await env.ALBUM.put('img:' + id, value, { metadata: { ...metadata, status } });
  const list = (await readIndex(env, false)).filter(s => s.id !== id);
  if (status === 'approved') list.push({ id, name: metadata.name, msg: metadata.msg, created: metadata.created });
  await writeIndex(env, list);
  return json({ id, status });
}

/* ---------- pages served by the Worker ---------- */
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex'
};
const JS_HEADERS = { 'Content-Type': 'text/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
const STYLE = `<style>body{margin:0;background:#f3ead6;color:#3a0a0d;font:16px/1.45 system-ui,sans-serif}main{max-width:980px;margin:auto;padding:28px 18px 60px}
h1{color:#b9101f;font-weight:800;letter-spacing:-.01em;margin:0 0 18px}button,input{font:inherit}button{min-height:42px;padding:0 16px;border:2px solid #b9101f;border-radius:4px;background:#fcf6e8;color:#b9101f;font-weight:700;cursor:pointer}
button.solid{background:#b9101f;color:#fcf6e8}button:disabled{opacity:.5}input[type=password]{min-height:42px;padding:0 10px;border:2px solid #d9c2a0;border-radius:4px;width:min(320px,100%)}
:focus-visible{outline:3px solid #b9101f;outline-offset:2px}.muted{color:#7a5a50;font-size:14px}[hidden]{display:none!important}</style>`;

const ADMIN_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>album: jenna only</title>${STYLE}
<style>.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:18px}.card{background:#fcf6e8;border-radius:6px;padding:12px;box-shadow:2px 5px 12px #3a0a0d1f;display:grid;gap:6px;align-content:start}
.card img{width:100%;aspect-ratio:1/3;object-fit:contain;background:#efe3cc;border-radius:3px}.who{font-weight:800}.msg{white-space:pre-wrap;overflow-wrap:anywhere}.row{display:flex;flex-wrap:wrap;gap:6px}
.tag{display:inline-block;font-size:12px;font-weight:800;padding:2px 8px;border-radius:99px;text-transform:uppercase;letter-spacing:.04em}.pending{background:#ffe3a3}.approved{background:#cdeccf}.hidden{background:#e4dcd2}
.bar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-bottom:16px}</style></head><body><main>
<h1>shared album</h1>
<form id="login"><p><label for="pw">Password</label><br><input type="password" id="pw" autocomplete="current-password" required> <button class="solid">Sign in</button></p><p id="err" class="muted" role="alert"></p></form>
<section id="app" hidden><div class="bar"><p id="sum" class="muted" role="status"></p><div class="row"><button id="refresh">Refresh</button><button id="out">Sign out</button></div></div><div id="grid" class="grid"></div></section>
</main><script src="/admin.js"></script></body></html>`;

const ADMIN_JS = `(()=>{const $=i=>document.getElementById(i);let session=sessionStorage.getItem('album-session')||'';const urls=[];
const api=(p,o={})=>fetch(p,{...o,headers:{...(o.headers||{}),Authorization:'Bearer '+session}});
function show(signed){$('login').hidden=signed;$('app').hidden=!signed;if(!signed){$('pw').focus()}}
$('login').onsubmit=async e=>{e.preventDefault();$('err').textContent='';const r=await fetch('/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:$('pw').value})});
 const d=await r.json().catch(()=>({}));if(!r.ok){$('err').textContent=d.error||'could not sign in';return}session=d.session;sessionStorage.setItem('album-session',session);$('pw').value='';show(true);load()};
$('out').onclick=()=>{session='';sessionStorage.removeItem('album-session');show(false)};$('refresh').onclick=()=>load();
async function act(id,what,btn){if(what==='delete'&&!confirm('Delete this strip for good? The picture is removed too.'))return;btn.disabled=true;
 const r=await api('/admin/strips/'+id+'/'+what,{method:'POST'});if(r.status===401)return show(false);if(!r.ok)alert('That did not work. Try again.');load()}
async function load(){const r=await api('/admin/strips');if(r.status===401){session='';sessionStorage.removeItem('album-session');return show(false)}
 const {strips=[]}=await r.json();urls.splice(0).forEach(URL.revokeObjectURL);const g=$('grid');g.replaceChildren();
 const n=s=>strips.filter(x=>x.status===s).length;$('sum').textContent=strips.length+' strips: '+n('pending')+' waiting, '+n('approved')+' approved, '+n('hidden')+' hidden';
 for(const s of strips.sort((a,b)=>(b.status==='pending')-(a.status==='pending')||b.created-a.created)){
  const c=document.createElement('article');c.className='card';c.dataset.id=s.id;const im=document.createElement('img');im.alt='Strip from '+s.name;
  api('/admin/img/'+s.id).then(x=>x.ok?x.blob():null).then(b=>{if(b){const u=URL.createObjectURL(b);urls.push(u);im.src=u}});
  const tag=document.createElement('span');tag.className='tag '+s.status;tag.textContent=s.status==='pending'?'waiting':s.status;
  const who=document.createElement('div');who.className='who';who.textContent=s.name;const msg=document.createElement('div');msg.className='msg';msg.textContent=s.msg||'';
  const when=document.createElement('div');when.className='muted';when.textContent=new Date(s.created).toLocaleString();
  const row=document.createElement('div');row.className='row';for(const [what,label] of [['approve','Approve'],['hide','Hide'],['delete','Delete']]){
   if((what==='approve'&&s.status==='approved')||(what==='hide'&&s.status==='hidden'))continue;const b=document.createElement('button');b.textContent=label;if(what==='approve')b.className='solid';b.onclick=()=>act(s.id,what,b);row.append(b)}
  c.append(im,tag,who,msg,when,row);g.append(c)}
 if(!strips.length){const p=document.createElement('p');p.className='muted';p.textContent='No strips yet.';g.append(p)}}
show(!!session);if(session)load()})();`;

const DELETE_HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>delete your strip</title>${STYLE}</head><body><main>
<h1>delete your strip</h1><p id="ask">This removes your photo strip from the daydreaming december album for good.</p>
<p><button id="go" class="solid">Delete my strip</button></p><p id="msg" role="status"></p></main><script src="/delete.js"></script></body></html>`;
const DELETE_JS = `(()=>{const $=i=>document.getElementById(i),[id,token]=location.hash.slice(1).split('.');
if(!id||!token){$('go').hidden=true;$('msg').textContent='This link is missing its key. Use the full link you were given.';return}
$('go').onclick=async()=>{$('go').disabled=true;const r=await fetch('/strips/'+encodeURIComponent(id)+'/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
 const d=await r.json().catch(()=>({}));if(r.ok){$('ask').hidden=true;$('go').hidden=true;$('msg').textContent='Your strip is deleted. It can take a few minutes to vanish everywhere.'}else{$('go').disabled=false;$('msg').textContent=d.error||'That did not work. Try again.'}}})();`;

/* ---------- router ---------- */
export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname, m = req.method;
    try {
      if (m === 'OPTIONS') {
        const c = cors(req, env);
        return new Response(null, { status: c ? 204 : 403, headers: { ...(c || {}), 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '86400' } });
      }
      if (m === 'GET' && p === '/album') {
        const strips = (await readIndex(env, true)).map(({ id, name, msg, created }) => ({ id, name, msg, created }));
        return json({ strips }, 200, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=60' });
      }
      let r;
      if (m === 'GET' && (r = /^\/img\/([^/]+)$/.exec(p)) && ID_RE.test(r[1])) {
        const { value, metadata } = await env.ALBUM.getWithMetadata('img:' + r[1], { type: 'stream', cacheTtl: 60 });
        if (!value || metadata?.status !== 'approved') return new Response('not found', { status: 404 });
        return new Response(value, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=120', 'X-Content-Type-Options': 'nosniff' } });
      }
      if (m === 'POST' && p === '/strips') return postStrip(req, env);
      if (m === 'POST' && (r = /^\/strips\/([^/]+)\/delete$/.exec(p)) && ID_RE.test(r[1])) return deleteOwn(req, env, r[1]);
      if (m === 'GET' && p === '/delete') return new Response(DELETE_HTML, { headers: PAGE_HEADERS });
      if (m === 'GET' && p === '/delete.js') return new Response(DELETE_JS, { headers: JS_HEADERS });

      if (m === 'GET' && p === '/admin') return new Response(ADMIN_HTML, { headers: PAGE_HEADERS });
      if (m === 'GET' && p === '/admin.js') return new Response(ADMIN_JS, { headers: JS_HEADERS });
      if (m === 'POST' && p === '/admin/login') return login(req, env);
      if (p.startsWith('/admin/')) {
        if (!(await signedIn(req, env))) return json({ error: 'sign in again' }, 401);
        if (m === 'GET' && p === '/admin/strips') return json({ strips: await listAll(env) }, 200, { 'Cache-Control': 'no-store' });
        if (m === 'GET' && (r = /^\/admin\/img\/([^/]+)$/.exec(p)) && ID_RE.test(r[1])) {
          const v = await env.ALBUM.get('img:' + r[1], { type: 'stream' });
          return v ? new Response(v, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } }) : new Response('not found', { status: 404 });
        }
        if (m === 'POST' && (r = /^\/admin\/strips\/([^/]+)\/(approve|hide|delete)$/.exec(p)) && ID_RE.test(r[1])) {
          if (r[2] === 'delete') { await env.ALBUM.delete('img:' + r[1]); await removeFromIndex(env, r[1]); return json({ id: r[1], deleted: true }); }
          return setStatus(env, r[1], r[2] === 'approve' ? 'approved' : 'hidden');
        }
      }
      return new Response('not found', { status: 404 });
    } catch (e) {
      return json({ error: 'something went wrong' }, 500, cors(req, env) || {});
    }
  }
};
