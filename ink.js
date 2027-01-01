// 문제지 위의 필기. 쪽마다 이 기기에 저장하고, 채점에는 쓰지 않는다.
const Ink = (() => {
  const TOOLS = { pen: '연필', hi: '형광펜', erase: '지우개' };
  const LOOK = { pen: { w: 5, c: '#16243a' }, hi: { w: 34, c: 'rgba(255,45,45,.38)' } };
  const REACH = 16;          // 지우개가 닿는 거리(문제지 그림 기준)
  const pages = new Map();   // 저장 이름 → 획 목록. 획: { t: 도구, p: [x, y, x, y, ...] }
  let on = false, tool = 'hi';
  let penOnly = false;       // 터치펜을 한 번이라도 알아보면 손가락은 화면을 넘기는 데만 쓴다
  let undo = [], cur = null, frame = 0;

  const canvases = () => [...document.querySelectorAll('canvas.ink')];

  function bar() {
    const b = (name, label, pressed, off) => `<button data-ink="${name}" ${pressed === null ? '' : `aria-pressed="${pressed}"`} ${off ? 'disabled' : ''}>${label}</button>`;
    return `<div class="inkbar" role="toolbar" aria-label="필기 도구">${b('toggle', on ? '필기 끝내기' : '필기하기', null)}${
      on ? Object.entries(TOOLS).map(([k, v]) => b(k, v, tool === k)).join('') + b('undo', '되돌리기', null, !undo.length) : ''}</div>`;
  }
  const canvas = (key, w, h) => `<canvas class="ink" data-key="${esc(key)}" width="${+w}" height="${+h}"></canvas>`;

  function refresh() {
    const el = document.querySelector('.inkbar');
    if (el) el.outerHTML = bar();
    const paper = document.querySelector('.paper');
    paper?.classList.toggle('writing', on);
    paper?.classList.toggle('penonly', penOnly);
  }

  /* ---------- 그리기 ---------- */
  function trace(g, s) {
    const p = s.p;
    g.lineCap = g.lineJoin = 'round';
    g.lineWidth = LOOK[s.t].w; g.strokeStyle = LOOK[s.t].c;
    g.beginPath(); g.moveTo(p[0], p[1]);
    if (p.length === 2) g.lineTo(p[0] + 0.1, p[1]);
    for (let i = 2; i < p.length - 2; i += 2) g.quadraticCurveTo(p[i], p[i + 1], (p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2);
    if (p.length > 2) g.lineTo(p[p.length - 2], p[p.length - 1]);
    g.stroke();
  }
  function draw(c) {
    const g = c.getContext('2d'), list = pages.get(c.dataset.key) || [];
    g.clearRect(0, 0, c.width, c.height);
    // 형광펜은 늘 글씨 아래에 깔리게 먼저 그린다.
    for (const t of ['hi', 'pen']) {
      for (const s of list) if (s.t === t) trace(g, s);
      if (cur?.c === c && cur.s?.t === t) trace(g, cur.s);
    }
  }
  const redraw = key => canvases().filter(c => c.dataset.key === key).forEach(draw);
  const later = c => { frame ||= requestAnimationFrame(() => { frame = 0; draw(c); }); };

  // 화면을 새로 그린 뒤 저장된 필기를 다시 올린다.
  async function mount() {
    refresh();
    for (const c of canvases()) {
      const key = c.dataset.key;
      try { if (!pages.has(key)) { const v = await Store.get(key); if (!pages.has(key)) pages.set(key, v || []); } }
      catch (e) { console.error('ink', e); }
      if (c.isConnected) draw(c);
    }
  }

  function put(key, list) {
    pages.set(key, list);
    Store.set(key, list).catch(e => { console.error('ink', e); tell('필기를 저장하지 못했어요. 패드의 저장 공간을 확인해 주세요.'); });
  }

  /* ---------- 쓰기와 지우기 ---------- */
  const at = (c, e) => {
    const r = c.getBoundingClientRect();
    return [Math.round((e.clientX - r.left) * c.width / r.width * 10) / 10, Math.round((e.clientY - r.top) * c.height / r.height * 10) / 10];
  };
  function gap(x, y, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, k = dx || dy ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) : 0;
    return Math.hypot(x - ax - k * dx, y - ay - k * dy);
  }
  function touches(s, x, y) {
    const p = s.p, near = REACH + LOOK[s.t].w / 2;
    if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) < near;
    for (let i = 0; i < p.length - 2; i += 2) if (gap(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) < near) return true;
    return false;
  }
  // 빠르게 문질러도 빠지는 곳이 없게 지나온 길을 촘촘히 살핀다.
  function wipe(x, y) {
    const [px, py] = cur.last, n = Math.ceil(Math.hypot(x - px, y - py) / REACH) || 1, key = cur.key;
    let list = pages.get(key);
    for (let i = 1; i <= n; i++) list = list.filter(s => !touches(s, px + (x - px) * i / n, py + (y - py) * i / n));
    if (list.length < pages.get(key).length) { pages.set(key, list); later(cur.c); }
  }

  function start(e) {
    const c = e.target.closest?.('canvas.ink');
    if (!on || !c || cur || e.button > 0) return;
    if (e.pointerType === 'pen' && !penOnly) { penOnly = true; refresh(); }
    if (penOnly && e.pointerType === 'touch') return;
    const key = c.dataset.key;
    if (!pages.has(key)) return;
    e.preventDefault();
    const [x, y] = at(c, e);
    cur = { c, key, id: e.pointerId, before: pages.get(key), last: [x, y], s: tool === 'erase' ? null : { t: tool, p: [x, y] } };
    try { c.setPointerCapture(e.pointerId); } catch (err) { /* 없어도 된다 */ }
    if (cur.s) later(c); else wipe(x, y);
  }
  function move(e) {
    if (!cur || e.pointerId !== cur.id) return;
    const all = e.getCoalescedEvents?.() || [];
    for (const ev of all.length ? all : [e]) {
      const [x, y] = at(cur.c, ev);
      if (!cur.s) wipe(x, y);
      else if (Math.hypot(x - cur.last[0], y - cur.last[1]) < 1.5) continue;
      else cur.s.p.push(x, y);
      cur.last = [x, y];
    }
    if (cur.s) later(cur.c);
  }
  function finish() {
    if (!cur) return;
    const { key, before, s } = cur;
    cur = null;
    const list = s ? [...before, s] : pages.get(key);
    if (list === before) return;
    put(key, list);
    undo.push([key, before]);
    if (undo.length > 100) undo.shift();
    redraw(key);
    refresh();
  }
  const end = e => { if (cur && e.pointerId === cur.id) finish(); };

  function press(name) {
    finish();
    if (name === 'toggle') on = !on;
    else if (name === 'undo') {
      const last = undo.pop();
      if (last) { put(...last); redraw(last[0]); }
    } else tool = name;
    refresh();
    document.querySelector(`[data-ink="${name}"]`)?.focus({ preventScroll: true });
  }

  document.addEventListener('pointerdown', start);
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  // 펜으로 쓰는 동안에는 화면이 밀리지 않게 한다. 손가락으로 넘기는 것은 그대로 둔다.
  document.addEventListener('touchstart', e => {
    if (on && e.target.closest?.('canvas.ink') && (cur || !penOnly || e.changedTouches[0]?.touchType === 'stylus')) e.preventDefault();
  }, { passive: false });
  document.addEventListener('click', e => { const b = e.target.closest('[data-ink]'); if (b) press(b.dataset.ink); });

  return { bar, canvas, mount, finish, reset: () => { finish(); undo = []; on = false; } };
})();
