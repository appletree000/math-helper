// 새 파일 자동 받기와 결과 보내기. 여러 학습앱이 똑같이 쓴다. 원본은 "0. 패드 자동받기\sync.js"이고, 고치면 앱마다 다시 복사한다.
// 앱은 Sync.start(...)를 부르고, 처음 화면에 Sync.line(), 부모님 메뉴에 Sync.menu()를 넣는다.
// 연결 주소와 받는 중인 조각은 앱의 기록과 다른 저장소('앱이름-sync')에 둔다. 백업에는 담기지 않는다.
const Sync = (() => {
  const err = code => Object.assign(new Error(code), { code });
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = s => document.querySelector(s);
  const ERR = { offline: '연결하지 못했습니다. 인터넷이 되면 다시 확인합니다.', code: '비밀 코드가 맞지 않습니다. 연결 주소를 다시 넣어 주세요.', conn: '연결 주소가 맞지 않습니다.', server: '구글에서 파일을 받지 못했습니다. 잠시 뒤에 다시 확인합니다.', broken: '받은 파일이 온전하지 않아 넣지 않았습니다. 다음에 다시 받습니다.', save: '저장하지 못했습니다. 패드의 저장 공간을 확인해 주세요.' };
  let app = null, db = null;
  // pad: 이 기기의 이름(아무 글자), sent: 주마다 보낸 결과의 확인값, told: 마지막으로 보낸 때
  // conn: 연결 주소, got: 넣은 파일의 확인값, bad: 넣지 못한 파일의 확인값(같은 것을 되풀이해 받지 않는다), looked: 마지막 확인
  let mem = { conn: '', got: {}, bad: {}, looked: 0, pad: '', sent: {}, told: 0 };
  const now = { on: false, put: false, kid: '', text: '', failed: false };

  /* ---------- 저장 ---------- */
  const run = async (mode, f) => {
    const d = await db;
    return new Promise((ok, no) => { const t = d.transaction('kv', mode), q = f(t.objectStore('kv')); t.oncomplete = () => ok(q?.result); t.onerror = t.onabort = () => no(t.error); });
  };
  const get = k => run('readonly', s => s.get(k)), set = (k, v) => run('readwrite', s => s.put(v, k)), keys = () => run('readonly', s => s.getAllKeys());
  const drop = ks => run('readwrite', s => { ks.forEach(k => s.delete(k)); });
  const save = () => set('state', mem);
  const parts = async () => (await keys()).filter(k => k.startsWith('part/'));

  /* ---------- 연결 ---------- */
  // 연결 주소: https://script.google.com/macros/s/…/exec#비밀코드
  function parse(text) {
    const m = /^(https:\/\/script\.google\.com\/(?:a\/)?macros\/[\w./-]+\/exec)#(\w{20,})$/.exec(text.trim());
    return m && { url: m[1], code: m[2] };
  }
  async function call(conn, body) {
    const c = parse(conn);
    if (!c) throw err('conn');
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 90000);
    let r;
    // 글로 보내야 다른 주소로 바로 보낼 수 있다(미리 묻는 요청에 구글이 답하지 않는다). 구글 로그인 정보는 보내지 않는다.
    try { r = await (await fetch(c.url, { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, code: c.code }), signal: stop.signal })).text(); }
    catch (e) { throw err('offline'); } finally { clearTimeout(t); }
    try { r = JSON.parse(r); } catch (e) { throw err('server'); }
    if (!r.ok) throw err(r.why === 'code' ? 'code' : 'server');
    return r;
  }
  const list = async conn => (await call(conn, { do: 'list', names: app.files })).files;
  function bytes(b64) { const s = atob(b64), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a.buffer; }
  // 받은 조각은 저장해 두어, 앱을 닫았다가 열어도 이어서 받는다. 다 받으면 내용이 온전한지 확인한다.
  async function load(f, step) {
    const head = `part/${f.sha}/`, old = await parts(), all = [];
    await drop(old.filter(k => !k.startsWith(head)));
    let at = 0;
    while (at < f.size) {
      step(Math.floor(100 * at / f.size));
      let p = old.includes(head + at) ? await get(head + at) : null;
      if (!p) {
        p = bytes((await call(mem.conn, { do: 'part', id: f.id, from: at })).data);
        if (!p.byteLength) throw err('server');
        await set(head + at, p);
      }
      all.push(p); at += p.byteLength;
    }
    const blob = new Blob(all), sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('');
    if (sum !== f.sha) { await drop(await parts()); throw err('broken'); }
    return blob;
  }

  /* ---------- 화면 ---------- */
  const clock = at => { const d = new Date(at); return `${d.getMonth() + 1}월 ${d.getDate()}일 ${d.getHours()}시 ${String(d.getMinutes()).padStart(2, '0')}분`; };
  const text = () => now.text || (mem.looked && app.files.length ? `마지막 확인: ${clock(mem.looked)}. 새 파일이 없습니다.` : '');
  function show(kid, parent = kid) { now.kid = kid; now.text = parent; if ($('#sync')) $('#sync').textContent = kid; if ($('#syncnow')) $('#syncnow').textContent = text(); if ($('#syncsent')) $('#syncsent').textContent = sentText(); }
  const sentText = () => !app.report || !mem.conn ? '' : sending.bad ? '결과를 보내지 못했습니다. 다음에 다시 보냅니다.' : mem.told ? `마지막으로 결과를 보낸 때: ${clock(mem.told)}` : '아직 보낸 결과가 없습니다.';
  const box = () => `<p>${mem.conn ? '연결되어 있습니다.' : '연결 주소를 한 번 넣으면 됩니다.'}${app.files.length ? ' PC에서 공유폴더의 파일을 바꾸면 앱을 열 때 저절로 받습니다.' : ''}${app.report ? ' 채점 결과는 부모님 드라이브로 저절로 보냅니다. 글씨와 사진, 이름은 보내지 않습니다.' : ''}</p><p id="syncnow" role="status">${esc(text())}</p>${app.report ? `<p id="syncsent" role="status">${esc(sentText())}</p>` : ''}
    ${mem.conn ? `<div class="line row"><button type="button" class="sub" data-sync="look">${app.files.length ? '지금 확인하기' : '지금 보내기'}</button><button type="button" class="link" data-sync="cut">연결 끊기</button></div>`
      : '<form id="syncform" class="line row"><input name="conn" type="password" autocomplete="off" placeholder="https://script.google.com/..." aria-label="연결 주소"><button class="sub">연결하기</button></form>'}`;
  const redraw = () => { if ($('#syncbox')) $('#syncbox').innerHTML = box(); };
  const menu = (h = 'h2') => app ? `<${h}>${!app.files.length ? '결과 보내기' : app.report ? '새 파일 받기와 결과 보내기' : '새 파일 자동 받기'}</${h}><div id="syncbox">${box()}</div>` : '';
  const line = () => app ? `<p id="sync" role="status">${esc(now.kid)}</p>` : '';

  /* ---------- 받아서 넣기 ---------- */
  // 아이가 풀고 있거나 무엇을 적고 있을 때는 기다렸다가 처음 화면에서 바꾼다.
  const calm = () => app.calm() && !$('dialog[open]') && !document.activeElement?.matches('input,select,textarea');
  // hand: 부모님이 "지금 확인하기"를 누른 것. 넣지 못했던 파일과 기기에서 지운 파일도 다시 받는다.
  async function look(hand) {
    if (!app || !mem.conn || now.on) return;
    if (hand) mem.sent = {};   // 드라이브에서 지운 것도 다시 보낸다
    if (!app.files.length) { show('', ''); return report(); }
    now.on = true; now.failed = false;
    if (hand) { mem.bad = {}; show('', '새 파일이 있는지 확인하고 있습니다.'); }
    try {
      const files = await list(mem.conn), news = [], held = [];
      for (const name of app.files) {
        const f = files.find(x => x.name === name);
        if (!f || mem.bad[name] === f.sha || mem.got[name] === f.sha && !(hand && app.have && !app.have(name))) continue;
        const blob = await load(f, n => show(`새 파일을 받고 있어요. ${n}% (그동안 공부해도 돼요)`));
        if (!calm()) show('', '새 파일을 다 받았습니다. 처음 화면에서 넣습니다.');
        while (!calm()) await new Promise(ok => setTimeout(ok, 500));
        now.put = true;   // 넣는 동안에는 누르는 것을 막아 다른 화면을 열지 않는다
        show('새 파일을 넣고 있어요. 잠깐만 기다려요.');
        try { await app.put(blob); mem.got[name] = f.sha; news.push(name); }
        catch (e) {
          if (e.code === 'save') throw e;
          console.error(e); mem.bad[name] = f.sha;
          held.push(e.gone ? `${name}: 아이가 이미 한 ${e.gone.slice(0, 5).join(', ')}이(가) 새 파일에 없어 바꾸지 않았습니다.` : `${name}: 이 앱의 파일이 아니어서 넣지 않았습니다.`);
        } finally { now.put = false; }
        await save(); await drop(await parts());
      }
      mem.looked = Date.now(); await save();
      show('', [news.length ? `${clock(mem.looked)}에 새 파일을 넣었습니다: ${news.join(', ')}.` : '', ...held, files.length ? '' : '공유폴더에 이 앱의 파일이 아직 없습니다.'].filter(Boolean).join(' '));
      if (news.length) app.say?.('새 파일이 들어왔어요.');
    } catch (e) { console.error('sync', e); now.failed = true; show('', ERR[e.code] || ERR.save); }
    finally { now.on = false; }
    await report();
  }

  /* ---------- 결과 보내기 ---------- */
  // 한 주(월요일~일요일)의 결과를 통째로 보낸다. 보낸 뒤 달라진 주만 다시 보내므로, 못 보낸 것도 다음에 저절로 간다.
  const sending = { on: false, bad: false, again: false, timer: 0 };
  const two = n => String(n).padStart(2, '0');
  function week(at) { const d = new Date(at); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; }
  function sum(s) { let a = 5381, b = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a, 33) ^ c; b = Math.imul(b, 31) + c | 0; } return `${s.length}.${a >>> 0}.${b >>> 0}`; }
  async function report() {
    if (!app?.report || !mem.conn) return;
    if (sending.on) { sending.again = true; return; }
    sending.on = true; sending.bad = false;
    try {
      for (const [w, data] of Object.entries(app.report())) {
        const text = JSON.stringify(data), s = sum(text);
        if (mem.sent[w] === s) continue;
        await call(mem.conn, { do: 'save', app: app.name, pad: mem.pad, week: w, data: text });
        mem.sent[w] = s; mem.told = Date.now(); await save();
      }
    } catch (e) { console.error('report', e); sending.bad = true; }
    finally { sending.on = false; if ($('#syncsent')) $('#syncsent').textContent = sentText(); }
    if (sending.again) { sending.again = false; if (!sending.bad) return report(); }
  }
  // 기록이 바뀔 때마다 앱이 부른다. 잇달아 바뀌면 마지막에 한 번만 보낸다.
  function soon() { clearTimeout(sending.timer); if (app?.report && mem.conn) sending.timer = setTimeout(report, 5000); }

  document.addEventListener('click', e => { if (now.put) { e.preventDefault(); e.stopPropagation(); } }, true);
  document.addEventListener('click', async e => {
    const how = e.target.closest?.('[data-sync]')?.dataset.sync;
    if (how === 'look') look(true);
    if (how === 'cut' && confirm('자동 받기 연결을 끊을까요? 넣은 파일과 기록은 그대로 남습니다.')) { mem.conn = ''; now.text = ''; await save(); redraw(); }
  });
  document.addEventListener('submit', async e => {
    if (e.target.id !== 'syncform') return;
    e.preventDefault();
    const conn = e.target.elements.conn.value.trim();
    if (!parse(conn)) return show('', ERR.conn);
    show('', '연결하고 있습니다.');
    try { await list(conn); } catch (x) { return show('', ERR[x.code] || ERR.server); }
    try { mem.conn = conn; mem.sent = {}; await save(); } catch (x) { mem.conn = ''; return show('', ERR.save); }
    document.activeElement?.blur(); redraw(); look(true);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && (now.failed || Date.now() - mem.looked > 36e5)) look(); else if (!document.hidden && sending.bad) report(); });

  /* o.name 앱 이름, o.files 받을 파일 이름들(받을 것이 없으면 빈 목록), o.report() 보낼 결과를 { 주의 월요일: 내용 }으로 준다(없어도 됨), o.calm 처음 화면에 있고 바쁘지 않은지, o.say 알림(없어도 됨), o.have 이 파일이 기기에 있는지(없어도 됨)
     o.put(blob) 파일을 넣는다. 기록은 건드리지 않는다. 저장하지 못하면 code가 'save'인 오류, 아이가 한 것이 빠졌으면 gone에 그 이름들을 담은 오류, 이 앱의 파일이 아니면 다른 오류를 낸다. */
  async function start(o) {
    db = new Promise((ok, no) => { const r = indexedDB.open(o.name + '-sync', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    app = o;
    const st = document.createElement('style'); st.textContent = '#sync{margin:12px 0}#sync:empty{display:none}#syncform input{flex:1 1 130px;min-height:46px;font:inherit;padding:6px 12px}'; document.head.append(st);
    try { mem = { ...mem, ...await get('state') }; if (!mem.pad) { mem.pad = Array.from(crypto.getRandomValues(new Uint8Array(8)), n => (n % 36).toString(36)).join(''); await save(); } redraw(); await look(); } catch (e) { console.error('sync', e); }
  }
  return { start, menu, line, look, report, soon, week, sending, parse, now, state: () => mem, wrong: (code, more) => Object.assign(err(code), more) };
})();
