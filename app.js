// 화면과 기록. 모든 데이터는 이 기기 안(IndexedDB)에만 저장된다.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CELLS = 5;       // O/X 칸 수 = 풀 수 있는 횟수
const HINT_AFTER = 3;  // 이만큼 틀리면 힌트를 쓸 수 있다
const PITCH = 34;      // 앱이 그려 넣는 칸의 크기(문제지 그림 기준)

const Store = (() => {
  const open = new Promise((ok, no) => {
    const r = indexedDB.open('math-helper', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  const run = async (mode, f) => {
    const db = await open;
    return new Promise((ok, no) => {
      const tx = db.transaction('kv', mode), q = f(tx.objectStore('kv'));
      tx.oncomplete = () => ok(q.result);
      tx.onerror = tx.onabort = () => no(tx.error);
    });
  };
  return {
    get: k => run('readonly', s => s.get(k)),
    set: (k, v) => run('readwrite', s => s.put(v, k)),
    del: k => run('readwrite', s => s.delete(k)),
    keys: () => run('readonly', s => s.getAllKeys())
  };
})();

// course: 배분표(단원별 하루 분량), round: 몇 차인지, begin: 앱으로 시작한 날(그 앞은 종이로 끝낸 날)
// books: 문제집들, log: 항목별 시도(지난 회차 포함), past: 지난 회차까지의 시도 수, read: 읽은 개념 쪽, plan: 부모님이 정한 분량(문제집별), hints: 준 힌트(항목별)
const S = { books: [], log: {}, past: {}, read: {}, plan: {}, hints: {}, key: '', pin: '', course: null, round: 1, begin: null };
let view = { name: 'home', set: null, parent: false, fresh: {}, notes: {}, busy: '', shots: [], frames: null, error: null, folds: {} };

const save = (...ks) => Promise.all(ks.map(k => Store.set(k, S[k])));
const niceDate = at => { const d = new Date(at); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };
const isToday = at => new Date(at).toDateString() === new Date().toDateString();

/* ---------- 문제와 항목 ----------
   문제(p)는 번호 하나, 항목(x)은 O/X를 따로 받는 단위다. 하위 문제가 없으면 문제가 곧 항목이다. */
const itemsOf = p => p.parts ? p.parts.map(t => ({ ...t, essay: p.essay, part: t.name })) : [p];
const logOf = x => S.log[x.id] || [];
const tries = x => logOf(x).slice(S.past[x.id] || 0);  // 이번 회차에 푼 것
const isRight = x => tries(x).some(t => t.r === 'O');
const isOut = x => !isRight(x) && tries(x).length >= CELLS;
const isOpen = x => !isRight(x) && !isOut(x);
const wrongs = x => tries(x).filter(t => t.r === 'X');
const solved = p => itemsOf(p).every(isRight);
const allItems = s => s.problems.flatMap(p => itemsOf(p).map(x => ({ ...x, p, name: x.part ? `${p.name} ${x.part}` : p.name })));
const openItems = s => allItems(s).filter(isOpen);
const isDone = s => !!s.before || !openItems(s).length;
const doneAt = s => Math.max(...allItems(s).flatMap(x => tries(x).map(t => t.at)));
const begun = s => allItems(s).some(x => tries(x).length);

// 채점과 힌트에 보낼 내용
const forAi = x => ({
  id: x.id, essay: !!x.essay, a: x.a, note: x.note, keys: x.keys,
  label: `${x.p.pageLabel} ${x.p.no}번${x.part ? ' ' + x.part : ''}`,
  q: x.p.q ? (x.part ? `${x.p.q} / 하위 문제: ${x.q}` : x.q) : '', aimg: x.aimg,
  wrongs: wrongs(x).map(t => t.read).filter(Boolean)
});

/* ---------- 분량 ---------- */
const bookKey = b => b.problems[0].id;
const pagesOf = b => [...new Set(b.problems.map(p => p.page))];
const label = (b, id) => b.pages[id].label;
const labelAt = (b, id) => { const at = pageAt(b, id); return (at.book === b ? '' : '실전책 ') + label(at.book, at.id); };
// 문제 앞에서 읽을 개념 쪽. 바로 뒤 문제 쪽에 붙어 다닌다.
const readsOf = (b, id) => (b.pages[id].reads || []).filter(r => b.pages[r]);
const spanOf = (b, ids) => { const all = ids.flatMap(id => [...readsOf(b, id), id]); return all.length > 1 ? `${label(b, all[0]).replace('쪽', '')}~${label(b, all[all.length - 1])}` : all.length ? label(b, all[0]) : ''; };
const planOf = b => S.plan[bookKey(b)] || {};

// 실전책의 서술형 평가는 같은 단원 개념책의 한 회가 끝날 때마다 몇 문제씩 이어서 푼다.
const ESSAY_PER = 2;
const isTest = p => p.essay && p.title === '서술형·논술형 평가';
const pairOf = (b, from, to) => b.title.startsWith(from) ? S.books.find(x => x.title === b.title.replace(from, to)) : undefined;
const testsFor = b => (pairOf(b, '개념책', '실전책')?.problems || []).filter(isTest);
const perOf = b => planOf(b).per ?? ESSAY_PER;
const isLent = (b, p) => { const c = isTest(p) && pairOf(b, '실전책', '개념책'); return !!c && perOf(c) > 0; };  // 개념책에서 푸는 문제
// 다른 문제집에서 가져온 쪽은 '문제집/쪽'으로 적는다.
const pageAt = (b, id) => { const i = id.lastIndexOf('/'), from = i > 0 && S.books.find(x => bookKey(x) === id.slice(0, i)); return from ? { book: from, id: id.slice(i + 1) } : { book: b, id }; };

function startsOf(b) {
  const all = pagesOf(b), mine = planOf(b).pages;
  return new Set([all[0], ...(mine ? mine.filter(id => all.includes(id)) : all)]);
}

// 쪽 단위로 끊고, 따로 지정한 서술형은 정한 분량으로 옮긴다.
function groupsOf(b) {
  const starts = startsOf(b), moved = planOf(b).essays || {}, groups = [], home = {};
  for (const id of pagesOf(b)) {
    if (starts.has(id)) groups.push({ start: id, pages: [], base: [], extra: [] });
    const g = groups[groups.length - 1];
    g.pages.push(id); home[id] = g;
  }
  for (const p of b.problems) {
    if (isLent(b, p)) continue;
    const to = p.essay && moved[p.id], g = home[p.page];
    if (to === 'own') groups.splice(groups.indexOf(g) + 1, 0, { start: 'own:' + p.id, pages: [], base: [], extra: [p] });
    else if (to && to !== g.start && groups.some(x => x.start === to)) groups.find(x => x.start === to).extra.push(p);
    else g.base.push(p);
  }
  const out = groups.filter(g => g.base.length + g.extra.length), n = perOf(b), tests = n > 0 ? testsFor(b) : [];
  if (tests.length) {
    const from = bookKey(pairOf(b, '개념책', '실전책')), rest = tests.map(p => ({ ...p, page: from + '/' + p.page, pageLabel: '서술형 ' + p.page.replace('p', '') + '쪽' }));
    for (const g of out) if (g.base.length) g.tests = rest.splice(0, n);
    // 회가 모자라면 남은 서술형만으로 회를 더 만든다.
    while (rest.length) out.push({ start: 'test:' + rest[0].id, pages: [], base: [], extra: [], tests: rest.splice(0, n) });
  }
  return out;
}

const testName = ps => ps.length ? `서술형 ${ps.map(p => +p.no).join(', ')}번` : '';

/* ---------- 배분표 ----------
   단원마다 개념책 쪽, 실전책 쪽을 차례로 늘어놓고 배분표의 쪽수만큼 하루씩 끊는다. 서술형 평가는 정한 문항 수만큼 하루 끝에 붙는다. */
const byKey = k => S.books.find(b => bookKey(b) === k);
const course = () => S.course?.units.every(u => byKey(u.main) && byKey(u.test)) ? S.course : null;
const inCourse = b => !!course()?.units.some(u => u.main === bookKey(b) || u.test === bookKey(b));
const shareOf = (u, r) => u.rounds[Math.min(r, u.rounds.length) - 1];
const sum = ns => ns.reduce((a, n) => a + n, 0);

// 단원의 쪽을 순서대로. 실전책의 핵심 복습은 쪽수에 세지 않고 쪽지 시험 앞에 붙인다.
function pagesIn(u) {
  const m = byKey(u.main), t = byKey(u.test);
  return [...pagesOf(m).flatMap(id => [...readsOf(m, id).map(r => ({ ids: [r], reads: [r] })), { ids: [id], reads: [], page: id }]),
    ...[...new Set(t.problems.filter(p => !isTest(p)).map(p => p.page))].map(id => { const rs = readsOf(t, id).map(r => u.test + '/' + r); return { ids: [...rs, u.test + '/' + id], reads: rs, page: u.test + '/' + id }; })];
}

function daysOf(c, r) {
  return c.units.flatMap((u, ui) => {
    const m = byKey(u.main), t = byKey(u.test), pages = pagesIn(u), tests = t.problems.filter(isTest), share = shareOf(u, r);
    return share.pages.map((n, di) => {
      const end = di === share.pages.length - 1, part = pages.splice(0, end ? pages.length : n), essays = tests.splice(0, end ? tests.length : share.essays[di] || 0);
      const own = part.filter(x => x.page).flatMap(({ page }) => {
        const at = pageAt(m, page);
        return at.book.problems.filter(p => p.page === at.id && !(at.book === t && isTest(p))).map(p => ({ ...p, page, pageLabel: labelAt(m, page) }));
      });
      const nos = own.map(p => p.no), twice = new Set(nos).size < nos.length;
      const last = essays.map(p => ({ ...p, page: u.test + '/' + p.page, pageLabel: '서술형 ' + label(t, p.page), name: '서술형 ' + p.no }));
      const ids = part.flatMap(x => x.ids), reads = part.flatMap(x => x.reads), problems = [...own.map(p => ({ ...p, name: twice ? `${p.pageLabel} ${p.no}` : p.no })), ...last];
      const span = (list, head) => { const ls = list.map(id => label(pageAt(m, id).book, pageAt(m, id).id)); return ls.length ? head + (ls.length > 1 ? `${ls[0].replace('쪽', '')}~${ls.at(-1)}` : ls[0]) : ''; };
      const counted = part.map(x => x.page || x.ids[0]), b = S.begin;
      return { id: `day/${r}/${ui}/${di}`, flow: 'course', unit: ui, day: di, name: `${r}차 ${u.name} ${di + 1}일차`, book: m, reads, twice, tests: last, extra: [], basePages: [], problems,
        before: !!b && b.round === r && (ui < b.unit || (ui === b.unit && di < b.day)),
        range: [span(counted.filter(id => !id.includes('/')), ''), span(counted.filter(id => id.includes('/')), '실전책 '), testName(last)].filter(Boolean).join(' + '),
        title: [...new Set([...reads.map(id => { const at = pageAt(m, id); return at.book.pages[at.id].title; }), ...problems.map(p => p.title)])].join(', '),
        pages: [...new Set([...ids, ...last.map(p => p.page)])] };
    });
  });
}

function sets() {
  const c = course();
  return [...(c ? daysOf(c, S.round) : []), ...bookSets(S.books.filter(b => !inCourse(b)))];
}

function bookSets(books) {
  return books.flatMap(b => groupsOf(b).map(g => {
    const ps = [...g.base, ...g.extra], nos = ps.map(p => p.no), twice = new Set(nos).size < nos.length;
    const basePages = g.pages.filter(id => g.base.some(p => p.page === id));
    const span = spanOf(b, basePages), reads = basePages.flatMap(id => readsOf(b, id));
    const tests = g.tests || [], all = [...ps, ...tests];
    return { reads, flow: bookKey(b), name: b.title, id: bookKey(b) + '/' + g.start, start: g.start, book: b, twice, basePages, extra: g.extra, tests,
      range: [span, ...g.extra.map(p => `${label(b, p.page)} ${p.no}번`), testName(tests)].filter(Boolean).join(' + '),
      title: [...new Set([...reads.map(id => b.pages[id].title), ...all.map(p => p.title)])].join(', '),
      pages: [...new Set(all.map(p => p.page))].flatMap(id => basePages.includes(id) ? [...readsOf(b, id), id] : [id]),
      problems: [...ps.map(p => ({ ...p, pageLabel: label(b, p.page), name: twice ? `${label(b, p.page)} ${p.no}` : p.no })), ...tests.map(p => ({ ...p, name: '서술형 ' + p.no }))] };
  }));
}
// 흐름(flow): 차례로 이어서 푸는 묶음. 배분표 전체가 하나이고, 배분표에 없는 문제집은 저마다 하나다.
const nextSet = flow => sets().find(s => s.flow === flow && !isDone(s));
const lastAt = s => Math.max(0, ...allItems(s).map(x => logOf(x).at(-1)?.at || 0));
// 지금 풀 분량. 가장 최근에 푼 흐름에서 고르고, 푼 적이 없으면 첫 흐름이다.
function nowSet(all) {
  const at = {};
  for (const s of all) at[s.flow] = Math.max(at[s.flow] || 0, lastAt(s));
  return Object.keys(at).sort((a, b) => at[b] - at[a]).map(f => all.find(s => s.flow === f && !isDone(s))).find(Boolean);
}const currentSet = () => sets().find(s => s.id === view.set);
const readKey = (s, id) => { const at = pageAt(s.book, id); return bookKey(at.book) + '/' + at.id; };
const toRead = s => begun(s) ? [] : s.reads.filter(id => !S.read[readKey(s, id)]);
const howMuch = s => `${s.reads.length ? '개념 읽기와 ' : ''}${s.problems.length}문제`;

/* ---------- 힌트를 쓸 수 있는지 ---------- */
const hintUsed = s => allItems(s).find(x => S.hints[x.id]);
const canHint = (s, x) => isOpen(x) && wrongs(x).length >= HINT_AFTER && !hintUsed(s);

/* ---------- 문제지 위의 칸과 O/X ---------- */
const pitchOf = x => +x.pitch || PITCH;
const EXTRA = 40;  // 도장 다섯 칸이 다 차면 오른쪽에 덧붙이는 칸의 크기

// i번째 표시의 자리와 크기. 도장 칸은 종이에 이미 있는 표시(prior) 다음부터 쓰고, 다 차면 덧붙인 칸에 쓴다.
function spot(x, i) {
  if (!x.cells) { const w = pitchOf(x); return [x.box[0] + w * (i + 0.5), x.box[1], w * 0.017]; }
  const n = i + (x.prior || 0);
  if (n < CELLS) return [...x.cells[n], 0.95];
  const m = n - CELLS, [lx, ly] = x.cells[CELLS - 1];
  // 하위 문제 칸이 오른쪽에 있으면 도장 위쪽에 붙인다.
  return x.parts ? [x.cells[0][0] - 11 + EXTRA * m, x.cells[0][1] - 54, 0.62, true] : [lx + 54 + EXTRA * (m % CELLS), ly - 12 + EXTRA * Math.floor(m / CELLS), 0.62, true];
}

function grid(x) {
  if (x.cells) return '';
  const [bx, by] = x.box, w = pitchOf(x), tag = x.tag ?? (x.part || '');
  return `<g class="grid"><rect x="${+bx}" y="${by - w / 2}" width="${w * CELLS}" height="${w}"/>
    <path d="${Array.from({ length: CELLS - 1 }, (_, i) => `M${bx + w * (i + 1)} ${by - w / 2}v${w}`).join('')}"/>
    ${tag ? `<text x="${bx - 4}" y="${by + w * 0.24}" style="font-size:${Math.min(21, w * 0.78)}px">${esc(tag)}</text>` : ''}</g>`;
}

function mark(x, i, r, fresh) {
  const [cx, cy, k, extra] = spot(x, i);
  const cell = extra ? `<g class="grid"><rect x="${cx - EXTRA / 2}" y="${cy - EXTRA / 2}" width="${EXTRA}" height="${EXTRA}"/></g>` : '';
  const shape = r === 'O'
    ? '<path d="M4-23C-14-26-25-12-23 3-21 18-7 25 8 21 22 17 27 1 20-12 15-21 5-25-6-21"/>'
    : '<path d="M-19-20C-8-8 6 6 20 21M20-21C8-8-7 6-20 20"/>';
  return cell + `<g transform="translate(${+cx} ${+cy}) scale(${k})"><g${fresh ? ' class="pop"' : ''}>${shape}</g></g>`;
}

// 하위 문제가 있는 번호의 도장 칸에는 전체 결과를 쓴다. 하위 문제가 모두 맞은 회차에 O가 된다.
function whole(p) {
  const xs = itemsOf(p), n = Math.max(...xs.map(x => tries(x).length)), out = [];
  for (let i = 0; i < n && out[out.length - 1] !== 'O'; i++) out.push(xs.every(x => tries(x).slice(0, i + 1).some(t => t.r === 'O')) ? 'O' : 'X');
  return out;
}

function marksOf(p) {
  // 앱이 그린 작은 칸은 다섯 개뿐이라 넘치면 최근 다섯 번을 보여 준다.
  const row = (x, rs, fresh) => (x.cells ? rs : rs.slice(-CELLS)).map((r, i, a) => mark(x, i, r, fresh && i === a.length - 1)).join('');
  const own = x => row(x, logOf(x).map(t => t.r), view.fresh[x.id]);
  if (!p.parts) return grid(p) + own(p);
  const xs = itemsOf(p);
  return (p.cells ? row(p, [...(S.past[p.id] || []), ...whole(p)], xs.some(x => view.fresh[x.id])) : '') + xs.map(x => grid(x) + own(x)).join('');
}

function pageView(set, id) {
  const at = pageAt(set.book, id), pg = at.book.pages[at.id], ps = at.book.problems.filter(p => p.page === at.id);
  return `<figure data-page="${esc(id)}"><img src="${esc(pg.img)}" width="${+pg.w}" height="${+pg.h}" alt="${esc(pg.label)}">
    ${Ink.canvas(`ink-${bookKey(at.book)}-${at.id}`, pg.w, pg.h)}
    <svg viewBox="0 0 ${+pg.w} ${+pg.h}" aria-hidden="true">${ps.map(marksOf).join('')}</svg></figure>`;
}

/* ---------- 푸는 화면 ---------- */
function rowView(set, x) {
  const t = tries(x), last = t[t.length - 1], note = view.notes[x.id], h = S.hints[x.id];
  const boxes = Array.from({ length: CELLS }, (_, i) => `<i class="${t[i] ? (t[i].r === 'O' ? 'o' : 'x') : ''}">${t[i] ? t[i].r : ''}</i>`).join('');
  const msg = [];
  if (isOut(x)) msg.push('다섯 번 풀었어요. 부모님과 함께 봐요.');
  if (note === 'not_found') msg.push('사진에서 못 찾았어요. 다시 찍어 주세요.');
  else if (note === 'other_problem') msg.push('다른 쪽 문제를 푼 것 같아요. 쪽수와 번호를 확인해 주세요.');
  else if (note === 'unreadable') msg.push('글씨가 잘 안 보였어요. 다시 찍어 주세요.');
  else {
    if (last?.r === 'X' && last.miss) msg.push(`다시 볼 곳: ${last.miss}`);
    if (last?.read) msg.push(`읽은 답: ${last.read}`);
  }
  const hint = h ? `<div class="hint"><b>힌트</b><p>${esc(h.text)}</p>${view.parent && h.work ? `<small>풀이를 본 내용: ${esc(h.work)}</small>` : ''}</div>`
    : canHint(set, x) && !view.busy ? `<button class="ask" data-hint="${esc(x.id)}">힌트 받기</button>` : '';
  const id = esc(x.id);
  const fix = view.parent ? `<div class="fix"><button data-fix="O" data-id="${id}">O로</button><button data-fix="X" data-id="${id}">X로</button><button data-fix="del" data-id="${id}">마지막 지우기</button>${h ? `<button data-fix="hint" data-id="${id}">힌트 지우기</button>` : ''}<button data-fix="show" data-id="${id}">정답 보기</button></div>` : '';
  return `<li class="${isRight(x) ? 'right' : ''}"><b>${esc(x.name)}</b><span class="cells" aria-label="${t.map(y => y.r).join(' ') || '아직 안 풀었어요'}">${boxes}</span>${msg.length ? `<p>${esc(msg.join('\n'))}</p>` : ''}${hint}${fix}</li>`;
}

function guide(set) {
  const left = openItems(set), again = left.filter(x => tries(x).length), first = left.filter(x => !tries(x).length);
  const names = xs => xs.map(x => esc(x.name)).join(', '), num = set.twice ? '<strong>쪽수와 문제 번호</strong>' : '문제 번호';
  if (!left.length) {
    const out = allItems(set).filter(isOut).length, next = nextSet(set.flow);
    return (out ? `<h2>이번 분량 끝!</h2><p>${out}개는 부모님과 함께 봐요.</p>` : '<h2>모두 맞았어요!</h2><p>이번 분량을 끝냈어요.</p>')
      + (next ? `<button class="main" data-open="${esc(next.id)}">다음 분량 하기</button><p>다음은 ${esc(next.range)}, ${howMuch(next)}예요.</p>` : set.flow === 'course' ? roundButton() : '')
      + '<button class="sub" data-act="again">이 분량 다시 풀기</button>';
  }
  const books = toRead(set);
  if (books.length) return `<h2>먼저 개념을 읽어요</h2><p>${esc(books.map(id => labelAt(set.book, id)).join(', '))}을 천천히 읽어요. 중요한 곳은 필기하기를 눌러 표시해도 돼요.</p><button class="main" data-act="read">다 읽었어요</button>`;
  if (!begun(set)) return `<h2>연습장에 ${set.problems.length}문제를 풀어요</h2><p>${esc(set.range)}이에요. ${num}를 꼭 쓰고, (1), (2)가 있으면 그것도 써요. 다 풀면 글씨가 잘 보이게 사진을 찍어요.</p>${set.tests.length ? `<p>맨 끝의 서술형은 <strong>${esc(testName(set.tests).replace('서술형 ', ''))}만</strong> 풀어요. 번호 앞에 '서술형'이라고 쓰고, 풀이 과정도 써요.</p>` : ''}`;
  if (!again.length) return `<h2>다시 찍을 문제</h2><p class="list">${names(first)}</p><p>아직 채점되지 않았어요.</p>`;
  const hintable = left.filter(x => canHint(set, x));
  return `<h2>다시 풀 문제</h2><p class="list">${names(again)}</p><p>연습장 새 자리에 ${num}를 쓰고 풀어요. 다시 푼 곳만 찍으면 돼요.</p>
    ${first.length ? `<p>${names(first)}은 아직 채점되지 않았으니 함께 찍어요.</p>` : ''}
    ${hintable.length ? '<p class="tip">세 번 틀린 문제는 아래에서 힌트를 받을 수 있어요. 이번 분량에서 딱 한 번이에요.</p>' : ''}`;
}

// 1차를 모두 끝내면 2차를 처음부터 시작한다.
const roundButton = () => `<p>${S.round}차를 모두 끝냈어요! 이제 ${S.round + 1}차로 처음부터 다시 풀어요.</p><button class="main" data-act="round">${S.round + 1}차 시작하기</button>`;

// 방금 찍은 사진. 연습장이 여러 쪽이면 더 찍어서 한 번에 채점한다.
function shotsView() {
  return `<div class="shots">${view.shots.map((s, i) => `<div><img src="${s.url}" alt="찍은 사진 ${i + 1}"><button data-drop="${i}">빼기</button></div>`).join('')}</div>
    <button class="main" data-act="grade">채점하기</button><button class="sub" data-act="shoot">한 장 더 찍기</button>`;
}
function dropShots(i) {
  for (const s of i === undefined ? view.shots.splice(0) : view.shots.splice(i, 1)) URL.revokeObjectURL(s.url);
}

function setScreen(set) {
  const left = toRead(set).length ? 0 : openItems(set).length;  // 개념을 읽기 전에는 찍기 단추를 숨긴다
  const actions = view.busy
    ? `<div class="busy" role="status"><span></span><p>${esc(view.busy)}</p></div>`
    : `${view.error ? `<p class="err" role="alert">${esc(view.error)}</p>` : ''}${left && view.shots.length ? shotsView() : left ? `
        ${view.frames ? '<button class="main" data-act="retry">다시 채점하기</button>' : ''}
        <button class="${view.frames ? 'sub' : 'main'}" data-act="shoot">연습장 찍기</button>
        <button class="sub" data-act="pick">찍어 둔 사진 올리기</button>` : ''}`;
  return `<div class="work" data-set="${esc(set.id)}">
    <div class="paper">${Ink.bar()}${set.pages.map(id => pageView(set, id)).join('')}</div>
    <aside>
      <header><button class="back" data-act="home">처음으로</button><span>${esc(set.range)}</span></header>
      <div class="todo">${guide(set)}${actions}</div>
      <ol>${allItems(set).map(x => rowView(set, x)).join('')}</ol>
    </aside></div>`;
}

/* ---------- 처음 화면 ---------- */
function homeScreen() {
  if (!S.books.length) return `<div class="home"><div class="hero"><h1>수학 도우미</h1><p>아직 문제집이 없어요. 부모님이 부모님 메뉴에서 문제집 파일과 API 키를 넣어 주세요.</p>
    ${view.parent ? '' : '<button class="main" data-act="parent">부모님 메뉴</button>'}</div>${view.parent ? parentPanel() : ''}</div>`;
  const all = sets(), s = nowSet(all), over = course() && !nextSet('course'), finished = all.filter(x => !x.before && isDone(x) && isToday(doneAt(x))).length;
  const where = s ? `${s.name}, ${s.range}` : '';
  let hero;
  if (over) hero = `<h1>${S.round}차 끝!</h1>${roundButton()}`;
  else if (!s) hero = '<h1>문제집을 다 풀었어요</h1><p>다시 풀고 싶으면 아래에서 분량을 골라요.</p>';
  else if (finished && !begun(s)) hero = `<h1>오늘 ${finished === 1 ? '분량을' : `${finished}번 분량을`} 끝냈어요</h1><p>더 하고 싶으면 다음 분량을 바로 할 수 있어요. 다음은 ${esc(where)}, ${howMuch(s)}예요.</p>
      <button class="main" data-open="${esc(s.id)}">다음 분량 하기</button>`;
  else hero = `<h1>${finished ? '이번은' : '오늘은'} ${esc(s.range)}</h1><p>${esc(s.name)} · ${begun(s) ? `${s.problems.filter(p => itemsOf(p).some(isOpen)).length}문제 남았어요` : howMuch(s)}</p>
      <button class="main" data-open="${esc(s.id)}">${begun(s) ? '이어서 하기' : '시작하기'}</button>`;
  const folds = [...(course()?.units.map((u, i) => ({ id: 'u:' + i, title: u.name, mine: all.filter(x => x.flow === 'course' && x.unit === i), unit: '일' })) || []),
    ...S.books.filter(b => !inCourse(b)).map(b => ({ id: 'b:' + bookKey(b), title: b.title, mine: all.filter(x => x.flow === bookKey(b)), unit: '회' }))];
  const books = folds.map(({ id, title, mine, unit }) => {
    const next = nextSet(mine[0]?.flow);
    const list = mine.map(x => {
      const done = isDone(x), turn = x.id === next?.id;
      return `<li><button data-open="${esc(x.id)}" ${done || turn || view.parent ? '' : 'disabled'}><b>${x.flow === 'course' ? `${x.day + 1}일차` : esc(x.range)}</b><span>${esc(x.flow === 'course' ? x.range : x.title)}</span><em>${x.before ? '' : `${x.problems.filter(solved).length}/${x.problems.length}`}</em><small>${x.before ? '종이로 끝' : done ? `${niceDate(doneAt(x))} 끝` : turn ? '할 차례' : '아직'}</small></button></li>`;
    }).join('');
    return `<details data-fold="${esc(id)}" ${view.folds[id] ?? (mine.some(x => x.id === s?.id) || folds.length === 1) ? 'open' : ''}><summary><b>${esc(title)}</b><small>${mine.filter(isDone).length}/${mine.length}${unit} 끝</small></summary><ul class="sets">${list}</ul></details>`;
  }).join('');  return `<div class="home"><div class="hero">${hero}</div>
    <section><h2>${course() ? `${S.round}차` : '문제집'}</h2>${books}
    <button class="link" data-act="${view.parent ? 'leave' : 'parent'}">${view.parent ? '부모님 메뉴 닫기' : '부모님 메뉴'}</button></section>
    ${view.parent ? parentPanel() : ''}</div>`;
}
/* ---------- 부모님 메뉴 ---------- */
// 배분표를 고치는 곳
function courseView() {
  const c = course(), days = sets().filter(s => s.flow === 'course'), next = nextSet('course');
  const row = (u, i, r) => `<form class="split days" data-unit="${i}" data-round="${r}"><b>${esc(u.name)}</b>
    <label>쪽수(모두 ${pagesIn(u).length}) <input id="d${r}-${i}" name="pages" style="width:210px" inputmode="text" value="${shareOf(u, r).pages.join(', ')}" required></label>
    <label>서술형(모두 ${byKey(u.test).problems.filter(isTest).length}) <input id="e${r}-${i}" name="essays" style="width:160px" inputmode="text" value="${shareOf(u, r).essays.join(', ')}" required></label><button class="sub">저장</button></form>`;
  const rounds = Math.max(...c.units.map(u => u.rounds.length));
  return `<h3>배분표</h3><p>지금 ${S.round}차입니다. ${S.round}차를 모두 끝내면 아이 화면에 "${S.round + 1}차 시작하기"가 나오고 1단원부터 다시 풉니다.</p>
    ${next ? `<label class="pick">지금 할 곳 <select id="begin">${days.map(s => `<option value="${s.unit}/${s.day}" ${s.id === next.id ? 'selected' : ''}>${esc(`${s.name} (${s.range})`)}</option>`).join('')}</select></label><p>고른 날보다 앞은 "종이로 끝"으로 둡니다. 이미 채점한 기록은 지워지지 않습니다.</p>` : ''}
    <p>하루 쪽수와 서술형 문항 수를 날짜 순서대로 쉼표로 적습니다. 개념책을 끝낸 뒤 실전책으로 이어집니다.</p>
    ${Array.from({ length: rounds }, (_, k) => { const id = 'c:' + (k + 1); return `<details class="plan" data-fold="${id}" ${view.folds[id] ? 'open' : ''}><summary><b>${k + 1}차 하루 분량</b><small>${sum(c.units.map(u => shareOf(u, k + 1).pages.length))}일</small></summary>${c.units.map((u, i) => row(u, i, k + 1)).join('')}</details>`; }).join('')}`;
}

async function saveDays(form) {
  const u = S.course.units[form.dataset.unit], r = +form.dataset.round, read = n => form.elements[n].value.split(/[\s,]+/).filter(Boolean).map(Number);
  const pages = read('pages'), essays = read('essays'), all = pagesIn(u).length, tests = byKey(u.test).problems.filter(isTest).length;
  const whole = ns => ns.length && ns.every(n => Number.isInteger(n) && n >= 0);
  if (!whole(pages) || !whole(essays) || pages.length !== essays.length) return tell('쪽수와 서술형을 같은 날수만큼 숫자로 적어 주세요.');
  if (pages.some((n, i) => !n && !essays[i])) return tell('쪽수와 서술형이 모두 0인 날이 있습니다.');
  if (sum(pages) !== all) return tell(`쪽수를 더하면 ${sum(pages)}쪽입니다. 모두 ${all}쪽이 되어야 합니다.`);
  if (sum(essays) !== tests) return tell(`서술형을 더하면 ${sum(essays)}문제입니다. 모두 ${tests}문제가 되어야 합니다.`);
  u.rounds[r - 1] = { pages, essays }; S.course.edited = true;
  await save('course'); render(); tell(`${u.name} ${r}차 분량을 저장했습니다.`);
}

function planView(b, i) {
  const mine = sets().filter(s => s.flow === bookKey(b)), starts = startsOf(b), essays = b.problems.filter(p => p.essay && !isLent(b, p)), hasTests = testsFor(b).length, moved = planOf(b).essays || {};
  const count = id => b.problems.filter(p => p.page === id).length;
  const name = id => spanOf(b, [id]);
  const rows = mine.map((s, n) => `<li><small>${n + 1}회 · ${s.problems.length}문제${isDone(s) ? ' · 끝' : ''}</small><div>${
    s.basePages.map(id => `<button data-cut="${esc(id)}" data-book="${i}" class="${starts.has(id) ? 'first' : ''}" aria-label="${esc(name(id))}${starts.has(id) ? ', 분량의 첫 쪽' : '부터 새 분량'}">${esc(name(id))}</button>`).join('')}${
    s.extra.map(p => `<span>서술형 ${esc(label(b, p.page))} ${esc(p.no)}번</span>`).join('')}${s.tests.length ? `<span>${esc(testName(s.tests))}</span>` : ''}</div></li>`).join('');
  const pick = p => {
    const own = groupsOf({ ...b }).find(g => g.pages.includes(p.page))?.start, now = moved[p.id] || '';
    const opts = [['', '그 쪽과 함께'], ['own', '따로 한 회로'], ...mine.map((s, n) => [s.start, `${n + 1}회에 넣기 (${s.basePages.map(id => label(b, id)).join(', ')})`]).filter(([v]) => !/^(own|test):/.test(v) && v !== own)];
    return `<label class="pick">${esc(label(b, p.page))} ${esc(p.no)}번 <select id="essay-${esc(p.id)}" data-essay="${esc(p.id)}" data-book="${i}">${opts.map(([v, t]) => `<option value="${esc(v)}" ${v === now ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
  };
  const fold = 'p:' + bookKey(b);
  return `<details class="plan" data-fold="${esc(fold)}" ${view.folds[fold] ?? S.books.length === 1 ? 'open' : ''}><summary><b>${esc(b.title)}</b><small>${mine.length}회</small></summary>
    <form class="split" data-book="${i}"><label>한 번에 <input id="per${i}" type="number" inputmode="numeric" min="1" max="30" value="${mine[0].basePages.length + mine[0].reads.length || 1}" required> 쪽씩</label>${hasTests ? `<label>한 회가 끝나면 서술형 <input id="tests${i}" name="tests" type="number" inputmode="numeric" min="0" max="10" value="${perOf(b)}" required> 문제씩</label>` : ''}<button class="sub">나누기</button></form>
    ${b.problems.some(p => isLent(b, p)) ? '<p>서술형·논술형 평가는 개념책 같은 단원의 각 회 끝에 들어 있습니다.</p>' : ''}
    <ol>${rows}</ol>
    ${essays.length ? `<p><b>쪽 안에 있는 서술형은 문항별로</b></p>${essays.map(pick).join('')}` : ''}</details>`;
}

function parentPanel() {
  return `<section class="parent"><h2>부모님 메뉴</h2>
    <h3>API 키</h3>
    <p>${S.key ? '저장되어 있습니다. 새 키를 넣으면 바뀝니다.' : '아직 없습니다. 키가 있어야 채점할 수 있습니다.'} 키는 이 기기에만 저장됩니다. 사용 한도를 정한 전용 키를 쓰세요.</p>
    <form id="keyform"><input id="key" type="password" autocomplete="off" placeholder="sk-ant-..." aria-label="API 키"><button class="sub">확인하고 저장</button></form>
    <p id="keymsg" role="status"></p>
    <h3>문제집</h3>
    <p>${S.books.length ? S.books.map(b => esc(b.title)).join('<br>') : '넣은 문제집이 없습니다.'}</p>
    <button class="sub" data-act="book">문제집 파일 넣기</button>
    ${course() ? courseView() : ''}
    ${S.books.some(b => !inCourse(b)) ? `<h3>분량 정하기</h3><p>몇 쪽씩 나눌지 정하거나, 쪽을 직접 누르세요. 누른 쪽부터 새 분량이 시작되고, 파란 쪽을 다시 누르면 앞 분량과 합쳐집니다. 개념 쪽은 바로 뒤 문제 쪽과 늘 함께 나옵니다. 개념책은 한 회가 끝날 때마다 실전책의 서술형·논술형 평가가 차례로 이어지고, 0으로 하면 넣지 않습니다. 채점한 기록은 그대로 남습니다.</p>${S.books.map((b, i) => inCourse(b) ? '' : planView(b, i)).join('')}` : ''}
    <h3>기존 O, X와 다시 풀기</h3><p>문제집에 이미 있던 O, X는 그대로 두고 그다음 칸부터 표시합니다. 끝낸 분량을 열면 "이 분량 다시 풀기"가 있고, 다시 풀어도 표시가 이어집니다. 다섯 칸이 다 차면 옆에 칸을 덧붙입니다.</p>
    <h3>채점 고치기</h3><p>이 메뉴가 열린 동안 위 목록에서 분량을 열면, O, X와 힌트를 고칠 수 있습니다. 정답은 화면에 나오지 않고, 문제마다 있는 "정답 보기"를 눌러야 보입니다. 채점을 시작하면 이 메뉴는 저절로 닫힙니다.</p>
  </section>`;
}

async function setPlan(b, change) {
  S.plan[bookKey(b)] = { ...planOf(b), ...change };
  await save('plan'); render();
}

function toggleCut(b, id) {
  if (id === pagesOf(b)[0]) return;
  const now = startsOf(b);
  now.has(id) ? now.delete(id) : now.add(id);
  return setPlan(b, { pages: [...now] });
}

function render() {
  Ink.finish();
  const set = view.name === 'set' && currentSet();
  const old = ['.paper', 'aside'].map(s => $(s)?.scrollTop || 0), same = $('.work')?.dataset.set === view.set;
  $('#app').innerHTML = set ? setScreen(set) : homeScreen();
  document.body.className = set ? 'on-work' : 'on-home';
  if (!set) return;
  if (same) ['.paper', 'aside'].forEach((s, i) => { $(s).scrollTop = old[i]; });
  Ink.mount();
}

function go(name, set = null) {
  dropShots();
  Ink.reset();
  Object.assign(view, { name, set, fresh: {}, notes: {}, frames: null, error: null });
  render();
  scrollTo(0, 0);
}

/* ---------- 대화상자 ---------- */
function ask(html) {
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog">${html}</form>`;
  d.returnValue = '';
  d.showModal();
  return new Promise(ok => d.addEventListener('close', () => ok(d.returnValue === 'ok' ? (d.querySelector('input')?.value ?? true) : null), { once: true }));
}
const tell = text => ask(`<p>${esc(text)}</p><div><button class="sub" value="ok">확인</button></div>`);
const PIN_INPUT = '<input type="password" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" required autocomplete="off" aria-label="비밀번호 네 자리">';
const BUTTONS = '<div><button class="link" value="no" formnovalidate>취소</button><button class="sub" value="ok">확인</button></div>';

async function enterParent() {
  if (!S.pin) {
    const p = await ask(`<h2>부모님 비밀번호 정하기</h2><p>숫자 네 자리입니다. 잊으면 다시 찾을 수 없습니다.</p>${PIN_INPUT}${BUTTONS}`);
    if (!p) return;
    S.pin = p; await save('pin');
  } else {
    const p = await ask(`<h2>부모님 비밀번호</h2>${PIN_INPUT}${BUTTONS}`);
    if (!p) return;
    if (p !== S.pin) return tell('비밀번호가 달라요.');
  }
  view.parent = true; render();
}

/* ---------- 문제집 넣기 ---------- */
function validBook(b) {
  const xy = v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
  const placed = x => x.cells ? x.cells.length === CELLS && x.cells.every(xy) : xy(x.box);
  return b?.kind === 'math-helper-book' && (b.version === 2 || b.version === 3) && b.title && b.problems?.length && b.problems.every(p =>
    p.id && p.no && /^data:image\/(jpeg|png|webp);base64,/.test(b.pages[p.page]?.img || '') &&
    (p.parts ? (!p.cells || placed(p)) && p.parts.length && p.parts.every(x => x.id && x.name && x.a && placed(x)) : p.a && placed(p)));
}

async function addBooks(files) {
  const added = [], bad = [];
  for (const file of files) {
    // 파일 하나에 문제집 하나가 있거나, 여러 문제집이 묶여 있다.
    let list = [], plan;
    try { const data = JSON.parse(await file.text()); plan = data?.schedule; list = data?.kind === 'math-helper-books' ? data.books : [data]; } catch (e) { /* 아래에서 안내 */ }
    if (!Array.isArray(list) || !list.length || !list.every(b => { try { return validBook(b); } catch (e) { return false; } })) { bad.push(file.name); continue; }
    for (const b of list) {
      // 같은 문제집을 다시 넣으면 기록은 두고 내용만 바꾼다.
      const at = S.books.findIndex(x => bookKey(x) === bookKey(b));
      if (at >= 0) S.books[at] = b; else S.books.push(b);
      added.push(b);
    }
    if (plan?.units?.length) {
      // 부모님이 고친 분량과 지금 할 곳은 파일을 다시 넣어도 그대로 둔다.
      if (!S.course?.edited) S.course = { units: plan.units };
      if (!S.begin) { S.begin = plan.begin; S.round = plan.begin.round; }
    }
  }
  if (added.length) {
    S.books.sort((a, b) => a.title.localeCompare(b.title, 'ko', { numeric: true }));
    try { await save('books', 'course', 'round', 'begin'); } catch (e) {
      console.error(e); S.books = (await Store.get('books') || []).filter(validBook); render();
      return tell('패드에 저장할 자리가 모자랍니다. 자리를 비우고 다시 넣어 주세요.');
    }
    navigator.storage?.persist?.().catch(() => {});
  }
  render();
  tell([...added.map(b => `${b.title}: ${pagesOf(b).length}쪽, ${b.problems.length}문제`), added.length ? `문제집을 넣었습니다. ${course() ? `배분표도 들어 있습니다. 지금 할 곳은 ${nextSet('course')?.name || '다음 차'}입니다.` : '분량은 부모님 메뉴에서 정할 수 있습니다.'}` : '',
    bad.length ? `문제집 파일이 아니거나 내용이 빠져 있습니다: ${bad.join(', ')}` : ''].filter(Boolean).join('\n'));
}

// 지금까지의 O, X를 지난 회차로 넘기고 개념 읽기와 힌트를 처음으로 돌린다.
function clearFor(set) {
  for (const p of set.problems) {
    if (p.parts) S.past[p.id] = [...(S.past[p.id] || []), ...whole(p)];
    for (const x of itemsOf(p)) { S.past[x.id] = logOf(x).length; delete S.hints[x.id]; }
  }
  for (const id of set.reads) delete S.read[readKey(set, id)];
}

async function nextRound() {
  if (view.busy || !course() || nextSet('course')) return;
  if (!await ask(`<h2>${S.round + 1}차 시작하기</h2><p>1단원부터 모두 다시 풀어요. 전에 받은 O, X는 남아 있고 그다음 칸부터 표시해요.</p><div><button class="link" value="no">아니요</button><button class="sub" value="ok">시작하기</button></div>`)) return;
  for (const s of sets()) if (s.flow === 'course') clearFor(s);
  S.round++;
  view.folds = {};
  await save('past', 'read', 'hints', 'round'); go('home'); await keepShots();
}

// 끝낸 분량을 새 회차로 다시 푼다. 전에 받은 O, X는 남고 그다음 칸부터 이어진다.
async function startAgain() {
  const set = currentSet();
  if (!set || view.busy || !isDone(set)) return;
  if (!await ask(`<h2>${esc(set.range)} 다시 풀기</h2><p>처음부터 모두 다시 풀어요. 전에 받은 O, X는 남아 있고 그다음 칸부터 표시해요.</p><div><button class="link" value="no">아니요</button><button class="sub" value="ok">다시 풀기</button></div>`)) return;
  clearFor(set);
  view.fresh = {}; view.notes = {};
  await save('past', 'read', 'hints'); render(); $('.paper').scrollTop = 0; await keepShots();
}
/* ---------- 채점과 힌트 ---------- */
const MESSAGES = {
  key: 'API 키가 맞지 않아요. 부모님께 말해 주세요.',
  credit: 'API 사용 금액이 다 떨어졌어요. 부모님께 말해 주세요.',
  busy: '지금 채점 선생님이 바빠요. 조금 있다가 다시 눌러 주세요.',
  offline: '인터넷이 끊겼어요. 와이파이를 확인하고 다시 눌러 주세요.',
  timeout: '시간이 너무 오래 걸렸어요. 다시 눌러 주세요.',
  answer: '결과를 제대로 받지 못했어요. 다시 눌러 주세요.',
  request: '보내지 못했어요. 부모님께 말해 주세요.',
  hint: '알맞은 힌트를 만들지 못했어요. 힌트는 쓰지 않은 것으로 할게요. 다시 눌러 주세요.',
  toomany: '한 번에 너무 많이 골랐어요. 16개까지만 골라 주세요.',
  media: '사진을 열 수 없어요. 다시 찍어 주세요.'
};

// 오래 걸리는 일을 하는 동안 화면이 꺼지지 않게 하고, 실패하면 이유를 보여 준다.
async function work(job) {
  if (view.busy) return;
  if (!S.key) { view.error = '부모님 메뉴에서 API 키를 먼저 넣어 주세요.'; return render(); }
  let lock;
  view.error = null;
  try {
    try { lock = await navigator.wakeLock?.request('screen'); } catch (e) { /* 없어도 된다 */ }
    await job();
  } catch (e) {
    console.error(e.code || e.message, e.detail || '');
    view.error = MESSAGES[e.code] || MESSAGES[e.message] || MESSAGES.media;
  } finally {
    view.busy = ''; lock?.release?.().catch(() => {});
    render();
  }
}
const busy = text => { view.busy = text; render(); };

// 문제를 읽을 수 있도록 문제집 쪽 그림과, 그림으로 답하는 문제의 정답 그림을 함께 보낸다.
async function refsFor(set, items) {
  const refs = [];
  for (const id of new Set(items.map(x => x.p.page))) {
    const at = pageAt(set.book, id), pg = at.book.pages[at.id], im = new Image();
    im.src = pg.img; await im.decode();
    const c = document.createElement('canvas'), k = Math.min(1, 1100 / pg.w);
    c.width = Math.round(pg.w * k); c.height = Math.round(pg.h * k);
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    refs.push({ text: `문제집 ${items.find(x => x.p.page === id).p.pageLabel} 그림:`, url: c.toDataURL('image/jpeg', 0.8) });
  }
  for (const x of items) if (x.aimg) refs.push({ text: `[id: ${x.id}]의 정답 그림:`, url: x.aimg });
  return refs;
}

function gradeFiles(files) {
  const set = currentSet(), items = set ? openItems(set) : [];
  if (!items.length) return;
  return work(async () => {
    view.fresh = {}; view.notes = {};
    view.parent = false;  // 채점한 뒤 아이가 볼 화면이므로 부모님 메뉴를 닫는다
    if (files) {
      view.frames = null;
      busy('사진을 살펴보고 있어요');
      view.frames = await Frames.extract(files, p => { const el = $('.busy p'); if (el) el.textContent = `영상을 살펴보고 있어요 ${Math.round(p * 100)}%`; });
      dropShots();
    }
    busy('채점하고 있어요. 1분쯤 걸려요');
    const res = await Grader.grade(S.key, view.frames, items.map(forAi), await refsFor(set, items)), at = Date.now();
    for (const r of res) {
      if (r.verdict === 'correct' || r.verdict === 'wrong') {
        S.log[r.id] = [...(S.log[r.id] || []), { r: r.verdict === 'correct' ? 'O' : 'X', read: r.read, miss: r.miss, at }];
        view.fresh[r.id] = true;
      } else view.notes[r.id] = r.verdict;
    }
    await save('log');
    await keepShots(at, view.frames);
    view.frames = null;
  });
}

// 힌트를 만들 때 아이의 풀이를 다시 볼 수 있도록, 힌트를 쓸 수 있는 문제의 마지막 장면만 남긴다.
async function keepShots(at, frames) {
  const need = new Set(sets().flatMap(s => allItems(s).filter(x => canHint(s, x)).map(x => 'shot-' + wrongs(x).at(-1).at)));
  try {
    if (frames && need.has('shot-' + at)) await Store.set('shot-' + at, frames);
    for (const k of await Store.keys()) if (String(k).startsWith('shot-') && !need.has(k)) await Store.del(k);
  } catch (e) { console.error('shots', e); }
}

async function giveHint(id) {
  const set = currentSet(), x = set && allItems(set).find(y => y.id === id);
  if (!x || view.busy || !canHint(set, x)) return;
  if (!await ask(`<h2>${esc(x.name)} 힌트</h2><p>힌트는 이번 분량에서 한 번만 쓸 수 있어요. 여기에 쓸까요?</p><div><button class="link" value="no">아니요</button><button class="sub" value="ok">힌트 쓰기</button></div>`)) return;
  return work(async () => {
    busy('풀이를 보고 힌트를 생각하고 있어요');
    const frames = await Store.get('shot-' + wrongs(x).at(-1).at) || [];
    const h = await Grader.hint(S.key, frames, forAi(x), await refsFor(set, [x]));
    S.hints[id] = { ...h, at: Date.now() };
    await save('hints');
    await keepShots();
  });
}

async function fixMark(id, how) {
  const t = [...(S.log[id] || [])], mine = t.length > (S.past[id] || 0);  // 지난 회차의 표시는 고치지 않는다
  if (how === 'hint') delete S.hints[id];
  else if (how === 'del') { if (mine) t.pop(); }
  else if (mine) t[t.length - 1] = { ...t[t.length - 1], r: how, miss: '' };
  else t.push({ r: how, read: '', at: Date.now() });
  S.log[id] = t;
  view.fresh = {};
  await save('log', 'hints'); render();
}

// 개념을 다 읽으면 첫 문제 쪽으로 옮겨 준다.
async function doneReading() {
  const set = currentSet();
  if (!set) return;
  for (const id of set.reads) S.read[readKey(set, id)] = Date.now();
  await save('read'); render();
  const first = set.pages.find(id => !set.reads.includes(id));
  document.querySelector(`[data-page="${CSS.escape(first)}"]`)?.scrollIntoView();
}

/* ---------- 누르기 ---------- */
document.addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b || b.closest('dialog')) return;
  const d = b.dataset;
  if (d.open) return view.busy || go('set', d.open);
  if (d.fix === 'show') { const x = view.parent && allItems(currentSet()).find(y => y.id === d.id); return x && tell(`${x.name} 정답: ${x.a}`); }
  if (d.fix) return view.busy || fixMark(d.id, d.fix);
  if (d.hint) return giveHint(d.hint);
  if (d.drop) { dropShots(+d.drop); return render(); }
  if (d.cut) return toggleCut(S.books[d.book], d.cut);
  switch (d.act) {
    case 'home': if (!view.busy) go('home'); break;
    case 'shoot': $('#shoot').click(); break;
    case 'grade': if (view.shots.length) gradeFiles(view.shots.map(s => s.file)); break;
    case 'pick': $('#pick').click(); break;
    case 'retry': gradeFiles(null); break;
    case 'again': startAgain(); break;
    case 'round': nextRound(); break;
    case 'read': doneReading(); break;
    case 'book': $('#book').click(); break;
    case 'parent': enterParent(); break;
    case 'leave': view.parent = false; render(); break;
  }
});
document.addEventListener('toggle', e => { const f = e.target.dataset?.fold; if (f) view.folds[f] = e.target.open; }, true);
document.addEventListener('change', e => {
  const d = e.target.dataset;
  if (e.target.id === 'begin') {
    const [unit, day] = e.target.value.split('/').map(Number);
    S.begin = { round: S.round, unit, day };
    return save('begin').then(render);
  }
  if (!d.essay) return;
  const b = S.books[d.book], essays = { ...planOf(b).essays };
  if (e.target.value) essays[d.essay] = e.target.value; else delete essays[d.essay];
  setPlan(b, { essays });
});
for (const id of ['shoot', 'pick', 'book']) $('#' + id).addEventListener('change', e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  if (id === 'book') return addBooks(files);
  if (id === 'pick') return gradeFiles(files);
  view.error = null;
  view.shots.push(...files.map(file => ({ file, url: URL.createObjectURL(file) })));
  render();
});
document.addEventListener('submit', async e => {
  if (e.target.matches('.days')) { e.preventDefault(); return saveDays(e.target); }
  if (e.target.matches('.split')) {
    e.preventDefault();
    const b = S.books[e.target.dataset.book], n = Math.max(1, Math.floor(+e.target.querySelector('input').value) || 1);
    // 개념 쪽도 쪽수에 넣어 센다. 개념과 바로 뒤 문제는 떼지 않는다.
    let sum = 0;
    const tests = e.target.elements.tests;
    return setPlan(b, { ...(tests ? { per: Math.max(0, Math.floor(+tests.value) || 0) } : {}), pages: pagesOf(b).filter(id => { const w = 1 + readsOf(b, id).length, cut = !sum || sum + w > n; sum = cut ? w : sum + w; return cut; }) });
  }
  if (e.target.id !== 'keyform') return;
  e.preventDefault();
  const key = $('#key').value.trim(), msg = $('#keymsg');
  if (!key) return;
  msg.textContent = '확인하고 있습니다.';
  try {
    await Grader.checkKey(key);
    S.key = key; await save('key'); render();
    $('#keymsg').textContent = '연결되었습니다. 저장했습니다.';
  } catch (err) {
    msg.textContent = err.code === 'offline' ? '인터넷 연결을 확인해 주세요.' : `이 키로 연결할 수 없습니다. (${err.detail || err.code})`;
  }
});
// 패드를 하룻밤 켜 두어도 날짜가 바뀌면 화면을 새로 그린다.
document.addEventListener('visibilitychange', () => { if (!document.hidden && view.name === 'home' && !view.parent && !$('#dlg').open) render(); });

(async () => {
  try {
    for (const k of Object.keys(S)) { const v = await Store.get(k); if (v !== undefined) S[k] = v; }
    S.books = S.books.filter(validBook);
    render();
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = '<div class="home"><div class="hero"><h1>기록을 열 수 없어요</h1><p>브라우저의 비공개 모드를 끄고 다시 열어 주세요.</p></div></div>';
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
