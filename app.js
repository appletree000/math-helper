// 화면과 기록. 모든 데이터는 이 기기 안(IndexedDB)에만 저장된다.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CELLS = 5;       // O/X 칸 수 = 풀 수 있는 횟수
const MAIN = 'course';  // 만점왕 배분표의 이름. 처음부터 쓰던 값이라 바꾸지 않는다
const HINT_AFTER = 2;  // 힌트가 있는 문제(쎈 C단계, 최상위 6-1의 1차)를 이만큼 틀리면 힌트나 영상을 쓸 수 있다
const HINT_PER = 2;    // 단원마다 생기는 힌트 수. 남으면 다음 단원에 쓴다
const HINT_MORE = 2;   // 힌트나 영상을 본 뒤에 더 풀 수 있는 횟수
const REPEAT = 2;      // 한 분량에서 같은 실수가 이만큼 나오면 주의 도장을 찍는다
const STAR_AFTER = 3;  // 한 문제를 이만큼 틀리면 별표 도장을 찍는다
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

// courses: 문제집마다의 배분표 { name, units: 단원별 하루 분량, round: 몇 차인지, begin: 앱으로 시작한 날(그 앞은 종이로 끝낸 날), first: 힌트를 세기 시작한 단원(1차 1단원이 0), help: 하루마다 생기는 힌트와 영상 { hint, video, rounds: 몇 차까지 } }, spent: 배분표마다 쓴 힌트 수(영상은 '배분표/video')
// books: 문제집들, log: 항목별 시도(지난 회차 포함), past: 지난 회차까지의 시도 수, read: 읽은 개념 쪽, plan: 부모님이 정한 분량(문제집별), hints: 준 힌트(항목별)
// tips: 풀기 전 알림 { set, kind, day: 마지막으로 보인 분량, 종류, 날, ok: 접었는지, seen: 종류마다 마지막으로 보인 날 }
// quiz: 일요일 오답시험, old: 종이로 푼 지난 기록(둘 다 quiz.js)
// days: 날짜별로 한 일, wait: 채점을 못 해 사진을 맡겨 둔 분량, note: 엄마의 한마디, phone: 엄마 번호, dad: 아빠 번호, backup: 마지막 백업 때
const S = { books: [], log: {}, past: {}, read: {}, plan: {}, hints: {}, days: {}, wait: {}, note: '', phone: '', dad: '', backup: 0, key: '', pin: '', courses: {}, spent: {}, quiz: { start: '', list: [] }, old: { marks: {}, seen: {} }, tips: {} };
let view = { name: 'home', set: null, parent: false, fresh: {}, notes: {}, busy: '', shots: [], list: false, error: null, park: false, concept: null, folds: {}, day: null, album: [], proof: [] };

const save = (...ks) => { if (ks.includes('log') || ks.includes('quiz')) Sync.soon(); return Promise.all(ks.map(k => Store.set(k, S[k]))); };
const niceDate = at => { const d = new Date(at); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };
const isToday = at => new Date(at).toDateString() === new Date().toDateString();

/* ---------- 문제와 항목 ----------
   문제(p)는 번호 하나, 항목(x)은 O/X를 따로 받는 단위다. 하위 문제가 없으면 문제가 곧 항목이다. */
const itemsOf = p => p.parts ? p.parts.map(t => ({ ...t, essay: p.essay, part: t.name })) : [p];
const logOf = x => S.log[x.id] || [];
const tries = x => logOf(x).slice(S.past[x.id] || 0);  // 이번 회차에 푼 것
const isAid = t => t.r === 'H' || t.r === 'V';  // H 힌트, V 영상. 푼 것이 아니다
const isRight = x => tries(x).some(t => t.r === 'O');
const isAsked = x => { const t = tries(x).at(-1); return !!t && t.r === 'X' && !!t.ask; };  // 아이가 채점을 확인해 달라고 한 문제
// 다섯 번 풀었거나, 힌트나 영상을 본 뒤 두 번 더 틀린 문제. 부모님과 함께 본다. 둘 다 봤으면 나중 것부터 센다.
const isOut = x => {
  if (isRight(x) || isAsked(x)) return false;
  const t = tries(x), h = t.findLastIndex(isAid);
  return h < 0 ? t.length >= CELLS : t.slice(h + 1).length >= HINT_MORE;
};
const isOpen = x => !isRight(x) && !isOut(x);
const wrongs = x => tries(x).filter(t => t.r === 'X');
const solved = p => itemsOf(p).every(isRight);
const allItems = s => s.problems.flatMap(p => itemsOf(p).map(x => ({ ...x, p, name: x.part ? `${p.name} ${x.part}` : p.name })));
const openItems = s => allItems(s).filter(isOpen);
const askedItems = s => allItems(s).filter(isAsked);
const toGrade = s => openItems(s).filter(x => !isAsked(x));  // 부모님 확인을 기다리는 문제는 다시 채점하지 않는다
// 확인을 부탁한 문제가 남아 있어도 다음 분량으로 갈 수 있다. 부모님이 X로 하거나 지우면 다시 풀 분량이 된다.
const isDone = s => !!s.before || !toGrade(s).length;
const isParked = s => !!S.wait[s.id] && !isDone(s);
const doneAt = s => Math.max(...allItems(s).flatMap(x => tries(x).map(t => t.at)));
const begun = s => allItems(s).some(x => tries(x).length);

// 채점과 힌트에 보낼 내용
const forAi = x => ({
  id: x.id, essay: !!x.essay, a: x.a, note: x.note, keys: x.keys,
  label: `${x.p.pageLabel} ${x.p.no}번${x.part ? ' ' + x.part : ''}`,
  q: x.p.q ? (x.part ? `${x.p.q} / 하위 문제: ${x.q}` : x.q) : '', aimg: x.aimg,
  wrongs: wrongs(x).map(t => t.read).filter(Boolean)
});

/* ---------- 도장 ----------
   채점할 때 틀린 까닭(cause)을 함께 받는다. 같은 실수가 되풀이되면 care(주의)를, 한 문제를 여러 번 틀리면 star(별표)를 앱이 바로 찍는다('yes').
   부모님이 지운 도장은 'no'가 되고 다시 찍지 않는다. O, X와 틀린 횟수는 바뀌지 않는다. */
const CAUSES = { calc: '단순 계산 실수', read: '문제를 잘못 읽음' };
// 부모님께만 보이는 틀린 까닭. 버전 18까지의 기록에는 자세한 종류(kind)가 없다.
const causeText = t => t?.r !== 'X' ? '' : [CAUSES[t.cause], Grader.KINDS[t.kind]?.[1]].filter(Boolean).join(', ') + (t.why ? ` (${t.why})` : '');
const STAMPS = { care: { name: '주의', say: '문제를 끝까지 읽고, 계산을 한 번 더 확인해요.' }, star: { name: '별표', say: '중요한 문제예요. 다시 한번 살펴봐요.' } };
const misses = x => logOf(x).filter(t => t.r === 'X');  // 지난 회차에서 아직 확인하지 않은 것도 남긴다
const isStamped = t => t.r === 'X' && (t.care === 'yes' || t.star === 'yes');
const stampsOf = x => ['care', 'star'].filter(k => misses(x).some(t => t[k] === 'yes'));
const newStamps = s => allItems(s).filter(x => logOf(x).some(t => isStamped(t) && t.unseen));

// 채점한 뒤에 도장을 찍는다. fixed: 부모님이 O, X를 고친 뒤이면 조건에 맞지 않게 된 도장을 거두고, 새로 찍은 것은 아이에게 알린다.
function flag(set, fixed = false) {
  const all = allItems(set), press = (t, k) => { if (!t[k]) { t[k] = 'yes'; if (fixed) t.unseen = true; } }, lift = (t, k) => { if (fixed && t[k] === 'yes') delete t[k]; };
  for (const c of Object.keys(CAUSES)) {
    const same = all.flatMap(x => wrongs(x).filter(t => t.cause === c));
    for (const t of same) same.length >= REPEAT ? press(t, 'care') : lift(t, 'care');
  }
  for (const x of all) {
    const w = wrongs(x);
    if (w.length < STAR_AFTER) for (const t of w) lift(t, 'star');
    else if (!w.some(t => t.star)) press(w.at(-1), 'star');
  }
}
// 버전 19까지 부모님 확인을 기다리던 도장('ask')도 찍는다. 바뀐 것이 있으면 true.
function pressOld(log) {
  let n = 0;
  for (const ts of Object.values(log)) for (const t of ts) for (const k of ['care', 'star']) if (t[k] === 'ask') { t[k] = 'yes'; if (t.r === 'X') t.unseen = true; n++; }
  return n > 0;
}
async function unstamp(id) {
  if (!view.parent || view.busy) return;
  S.log[id] = (S.log[id] || []).map(t => isStamped(t) ? { ...t, care: t.care === 'yes' ? 'no' : t.care, star: t.star === 'yes' ? 'no' : t.star, unseen: false } : t);
  await save('log'); render();
}

/* ---------- 분량 ---------- */
const bookKey = b => b.problems[0].id;
const pagesOf = b => [...new Set(b.problems.map(p => p.page))];
const label = (b, id) => b.pages[id].label;
const labelAt = (b, id) => { const at = pageAt(b, id); return (at.book !== b && at.book.title.startsWith('실전책') ? '실전책 ' : '') + label(at.book, at.id); };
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

const TAILS = { C: '응용', H: 'HIGH LEVEL' };  // 하루 끝에 따로 붙는 문제. C는 쎈, H는 최상위
const testName = ps => ps.length ? `${TAILS[ps[0].level] || '서술형'} ${ps.map(p => +p.no).join(', ')}번` : '';

/* ---------- 배분표 ----------
   문제집마다 하나씩 있다. 단원의 쪽을 차례로 늘어놓고 배분표의 쪽수만큼 하루씩 끊는다. 만점왕의 서술형 평가, 쎈의 C단계, 최상위의 HIGH LEVEL은 정한 문항 수만큼 하루 끝에 붙는다.
   최상위는 하루에 BASIC, TOPIC, LEVEL UP을 조금씩 푼다. 그래서 문제집 파일에 쪽이 푸는 차례대로 들어 있다(책의 쪽 순서가 아니다).
   link가 있는 단원의 첫날은 앞 단원의 마지막 날과 하루로 묶는다. */
const byKey = k => S.books.find(b => bookKey(b) === k);
const course = id => S.courses[id]?.units.every(u => byKey(u.main) && (!u.test || byKey(u.test))) ? S.courses[id] : null;
const courses = () => Object.keys(S.courses).filter(course).sort((a, b) => (b === MAIN) - (a === MAIN));
const inCourse = b => courses().some(id => course(id).units.some(u => u.main === bookKey(b) || u.test === bookKey(b)));
const shareOf = (u, r) => u.rounds[Math.min(r, u.rounds.length) - 1];
const sum = ns => ns.reduce((a, n) => a + n, 0);
const isHard = p => p.level === 'C';  // 힌트를 쓸 수 있는 문제
const isTail = p => !!TAILS[p.level];
const lastOf = u => u.test ? byKey(u.test).problems.filter(isTest) : byKey(u.main).problems.filter(isTail);  // 하루 끝에 붙는 문제

// 단원의 쪽을 순서대로. 실전책의 핵심 복습은 쪽수에 세지 않고 쪽지 시험 앞에 붙인다.
function pagesIn(u) {
  const m = byKey(u.main), t = u.test && byKey(u.test), own = new Set(m.problems.filter(p => !isTail(p)).map(p => p.page));
  return [...pagesOf(m).filter(id => own.has(id)).flatMap(id => [...readsOf(m, id).map(r => ({ ids: [r], reads: [r] })), { ids: [id], reads: [], page: id }]),
    ...(t ? [...new Set(t.problems.filter(p => !isTest(p)).map(p => p.page))].map(id => { const rs = readsOf(t, id).map(r => u.test + '/' + r); return { ids: [...rs, u.test + '/' + id], reads: rs, page: u.test + '/' + id }; }) : [])];
}

function daysOf(cid) {
  const c = course(cid), r = c.round, b = c.begin, days = [], many = courses().length > 1;
  c.units.forEach((u, ui) => {
    const pages = pagesIn(u), tests = lastOf(u), share = shareOf(u, r);
    share.pages.forEach((n, di) => {
      const end = di === share.pages.length - 1, piece = { u, ui, di, part: pages.splice(0, end ? pages.length : n), tests: tests.splice(0, end ? tests.length : share.essays[di] || 0) };
      if (!di && share.link && days.length) days.at(-1).push(piece); else days.push([piece]);
    });
  });
  return days.map((pieces, n) => {
    const m = byKey(pieces[0].u.main), { ui, di } = pieces[0];
    const ref = (u, id) => u.main === bookKey(m) || id.includes('/') ? id : u.main + '/' + id;  // 묶은 날의 둘째 단원은 다른 책이다
    // 최상위는 하루에 떨어진 쪽을 풀어서, 이어진 쪽끼리 묶어 적는다.
    const runs = ids => ids.reduce((a, id) => { const n = parseInt(label(pageAt(m, id).book, pageAt(m, id).id)), last = a.at(-1); if (last && last.n + 1 === n) { last.ids.push(id); last.n = n; } else a.push({ ids: [id], n }); return a; }, []).map(x => span(x.ids, '')).join(', ');
    const span = (list, head) => { const ls = list.map(id => label(pageAt(m, id).book, pageAt(m, id).id)); return ls.length ? head + (ls.length > 1 ? `${ls[0].replace('쪽', '')}~${ls.at(-1)}` : ls[0]) : ''; };
    const made = pieces.map(({ u, ui, part, tests }) => {
      const own = part.filter(x => x.page).flatMap(x => {
        const page = ref(u, x.page), at = pageAt(m, page);
        return at.book.problems.filter(p => p.page === at.id && !isTail(p) && !(u.test && at.book === byKey(u.test) && isTest(p))).map(p => ({ ...p, unit: ui, page, pageLabel: labelAt(m, page) }));
      });
      const last = tests.map(p => u.test ? { ...p, unit: ui, page: u.test + '/' + p.page, pageLabel: '서술형 ' + label(byKey(u.test), p.page), name: '서술형 ' + p.no } : { ...p, unit: ui, page: ref(u, p.page), pageLabel: label(byKey(u.main), p.page), name: p.no });
      const counted = part.map(x => x.page || x.ids[0]), inTest = id => !!u.test && id.startsWith(u.test + '/');
      return { own, last, ids: part.flatMap(x => x.ids).map(id => ref(u, id)), reads: part.flatMap(x => x.reads).map(id => ref(u, id)),
        range: [(lastOf(u)[0]?.level === 'H' ? runs : span)(counted.filter(id => !inTest(id)).map(id => ref(u, id)), ''), span(counted.filter(inTest), '실전책 '), testName(last)] };
    });
    const nos = made.flatMap(x => [...x.own, ...x.last.filter(isTail)].map(p => p.no)), twice = new Set(nos).size < nos.length, reads = made.flatMap(x => x.reads);
    const problems = made.flatMap(x => [...x.own, ...x.last].map(p => p.name && !isTail(p) ? p : { ...p, name: twice ? `${p.pageLabel} ${p.no}` : p.no }));
    const no = c.running ? n + 1 : di + 1;  // 쎈과 최상위의 일차는 단원이 바뀌어도 이어서 센다
    return { id: `${cid === MAIN ? 'day' : 'day:' + cid}/${r}/${ui}/${di}`, flow: cid, unit: ui, units: pieces.map(x => x.ui), day: di, dayNo: no,
      name: `${many ? c.name + ' ' : ''}${r}차 ${pieces.map(x => x.u.name).join('·')} ${no}일차`, book: m, reads, twice, tests: made.flatMap(x => x.last), extra: [], basePages: [], problems,
      before: !!b && b.round === r && pieces.every(x => x.ui < b.unit || (x.ui === b.unit && x.di < b.day)),
      range: made.flatMap(x => x.range).filter(Boolean).join(' + '),
      title: [...new Set([...reads.map(id => { const at = pageAt(m, id); return at.book.pages[at.id].title; }), ...problems.map(p => p.title)])].join(', '),
      pages: [...new Set(made.flatMap(x => [...x.ids, ...x.last.map(p => p.page)]))] };
  });
}

function sets() {
  return [...courses().flatMap(daysOf), ...bookSets(S.books.filter(b => !inCourse(b)))];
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
// 흐름(flow): 차례로 이어서 푸는 묶음. 배분표마다 하나이고, 배분표에 없는 문제집은 저마다 하나다.
// 사진을 맡겨 둔 분량은 건너뛰고, 그것만 남으면 그 분량을 고른다.
const firstOf = (all, flow) => { const left = all.filter(s => s.flow === flow && !isDone(s)); return left.find(s => !isParked(s)) || left[0]; };
const nextSet = flow => firstOf(sets(), flow);
const lastAt = s => Math.max(0, ...allItems(s).map(x => logOf(x).at(-1)?.at || 0));
// 지금 풀 분량. 가장 최근에 푼 흐름에서 고르고, 푼 적이 없으면 첫 흐름이다.
function nowSet(all) {
  const at = {};
  for (const s of all) at[s.flow] = Math.max(at[s.flow] || 0, lastAt(s));
  return Object.keys(at).sort((a, b) => at[b] - at[a]).map(f => firstOf(all, f)).filter(Boolean).sort((a, b) => isParked(a) - isParked(b))[0];
}
const currentSet = () => sets().find(s => s.id === view.set);
const readKey = (s, id) => { const at = pageAt(s.book, id); return bookKey(at.book) + '/' + at.id; };
const toRead = s => begun(s) ? [] : s.reads.filter(id => !S.read[readKey(s, id)]);
const howMuch = s => `${s.reads.length ? '개념 읽기와 ' : ''}${s.problems.length}문제`;

/* ---------- 힌트를 쓸 수 있는지 ----------
   쎈은 C단계에만 있다. 앱으로 시작한 단원부터 HINT_PER개씩 생기고 남으면 저축된다(종이로 끝낸 단원의 것은 없다). 한 문제에 하나만 쓰고, 쓰면 칸에 H를 적는다.
   배분표에 help가 있는 문제집(최상위 6-1)은 1차에만 있다. 채점을 받은 날마다 힌트와 영상이 하나씩 생기고(지금 연 날 포함) 남으면 다음 날에 쓴다. 영상은 주소(video)가 있는 문제에만 있고 칸에 V를 적는다. */
const helpOf = flow => { const c = course(flow); return c?.help && c.round <= c.help.rounds ? c.help : null; };
const hasHints = s => s.problems.some(isHard);
function hintsLeft(s, unit = 0, kind = 'hint') {
  const flow = s.flow, c = course(flow), h = helpOf(flow);
  if (!c) return 0;
  if (h) return Math.max(0, h[kind] * sets().filter(d => d.flow === flow && !d.before && (d.id === s.id || begun(d))).length - (S.spent[kind === 'video' ? flow + '/video' : flow] || 0));
  const seen = sets().filter(s => s.flow === flow).flatMap(s => s.before ? s.units : s.problems.filter(p => itemsOf(p).some(x => tries(x).length)).map(p => p.unit));
  return Math.max(0, HINT_PER * ((c.round - 1) * c.units.length + Math.max(unit, ...seen) + 1 - (c.first || 0)) - (S.spent[flow] || 0));
}
const unitsIn = s => Math.max(...s.problems.map(p => p.unit ?? 0));
const wantsHint = (s, x) => (helpOf(s.flow) || isHard(x.p)) && isOpen(x) && wrongs(x).length >= HINT_AFTER && !itemsOf(x.p).some(y => S.hints[y.id]);
const mayHint = (s, x) => wantsHint(s, x) && hintsLeft(s, x.p.unit) > 0;
const canHint = (s, x) => mayHint(s, x) && !isAsked(x);
const sawVideo = p => itemsOf(p).some(y => tries(y).some(t => t.r === 'V'));
const wantsVideo = (s, x) => !!helpOf(s.flow) && !!x.p.video && isOpen(x) && wrongs(x).length >= HINT_AFTER && !sawVideo(x.p);
const canVideo = (s, x) => wantsVideo(s, x) && !isAsked(x) && hintsLeft(s, 0, 'video') > 0;
const laterDay = s => helpOf(s.flow) ? '다음 날' : '다음 단원';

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
  // 오답시험에서 맞으면 동그라미 안에 '오', 틀리면 '오' 밑에 X
  if (r === 'T' || r === 'F') return cell + `<g transform="translate(${+cx} ${+cy}) scale(${k})"><g class="test${fresh ? ' pop' : ''}">${r === 'T' ? '<circle r="24"/><text y="12">오</text>' : '<path d="M-17-10C-7 0 6 10 18 24M18-11C7 0-7 12-18 24"/><circle cy="-27" r="14"/><text class="small" y="-20">오</text>'}</g></g>`;
  const shape = r === 'H' ? '<path d="M-17-21V21M17-21V21M-17 0H17"/>' : r === 'V' ? '<path d="M-19-21L0 21L19-21"/>' : r === 'O'
    ? '<path d="M4-23C-14-26-25-12-23 3-21 18-7 25 8 21 22 17 27 1 20-12 15-21 5-25-6-21"/>'
    : '<path d="M-19-20C-8-8 6 6 20 21M20-21C8-8-7 6-20 20"/>';
  return cell + `<g transform="translate(${+cx} ${+cy}) scale(${k})"><g${fresh ? ' class="pop"' : ''}>${shape}</g></g>`;
}

// 하위 문제가 있는 번호의 도장 칸에는 전체 결과를 쓴다. 하위 문제가 모두 맞은 회차에 O가 된다.
function whole(p) {
  const xs = itemsOf(p), done = xs.map(x => tries(x).filter(t => !isAid(t))), n = Math.max(...done.map(t => t.length)), out = [];
  for (let i = 0; i < n && out[out.length - 1] !== 'O'; i++) out.push(done.every(ts => ts.slice(0, i + 1).some(t => t.r === 'O')) ? 'O' : 'X');
  for (const x of xs) tries(x).forEach((t, i) => { if (isAid(t)) out.splice(i, 0, t.r); });
  return out;
}

// 부모님이 찍은 도장. 별표는 문제 번호의 왼쪽, 주의는 번호 밑에 찍는다. 하위 문제가 받은 도장도 문제 번호에 한 번만 찍는다.
// 번호의 자리를 모르는 문제집은 칸의 자리로 짐작한다.
function numberAt(p) {
  if (NUMBERS[p.id]) return NUMBERS[p.id];
  const x = p.cells ? p : itemsOf(p)[0], w = pitchOf(x);
  return x.cells ? [x.cells[0][0] - 10, x.cells[0][1] + 40, 42, 30] : [x.box[0], x.box[1] - w / 2, w, w];
}
function stampMarks(p, width) {
  const ks = new Set(itemsOf(p).flatMap(stampsOf));
  if (!ks.size) return '';
  const [x, y, w, h] = numberAt(p);
  let out = '';
  if (ks.has('star')) {
    const r = Math.max(20, Math.min(30, (x - 8) / 2)), cx = Math.max(r + 2, x - r - 4), cy = y + h / 2;  // 왼쪽 여백이 좁으면 조금 줄인다
    out += `<path class="star" d="${Array.from({ length: 10 }, (_, i) => { const a = Math.PI * (i / 5 - 0.5), d = i % 2 ? r * 0.45 : r; return `${i ? 'L' : 'M'}${(cx + d * Math.cos(a)).toFixed(1)} ${(cy + d * Math.sin(a)).toFixed(1)}`; }).join('')}Z"/>`;
  }
  if (ks.has('care')) {
    const wide = 58, at = Math.max(4, Math.min(x + w / 2 - wide / 2, width - wide - 4)), top = y + h + 9;
    out += `<g class="care"><rect x="${at}" y="${top}" width="${wide}" height="32" rx="8"/><text x="${at + wide / 2}" y="${top + 23}">${STAMPS.care.name}</text></g>`;
  }
  return out;
}

function marksOf(p, width) {
  // 앱이 그린 작은 칸은 다섯 개뿐이라 넘치면 최근 다섯 번을 보여 준다.
  const row = (x, rs, fresh) => (x.cells ? rs : rs.slice(-CELLS)).map((r, i, a) => mark(x, i, r, fresh && i === a.length - 1)).join('');
  const own = x => row(x, withTests(x).map(t => t.r), view.fresh[x.id]);
  if (!p.parts) return grid(p) + own(p) + stampMarks(p, width);
  const xs = itemsOf(p);
  return (p.cells ? row(p, [...(S.past[p.id] || []), ...whole(p), ...newTests(p)], xs.some(x => view.fresh[x.id])) : '') + xs.map(x => grid(x) + own(x)).join('') + stampMarks(p, width);
}

function pageView(set, id) {
  const at = pageAt(set.book, id), pg = at.book.pages[at.id], ps = at.book.problems.filter(p => p.page === at.id);
  return `<figure data-page="${esc(id)}"><img src="${esc(pg.img)}" width="${+pg.w}" height="${+pg.h}" alt="${esc(pg.label)}">
    ${Ink.canvas(`ink-${bookKey(at.book)}-${at.id}`, pg.w, pg.h)}
    <svg viewBox="0 0 ${+pg.w} ${+pg.h}" aria-hidden="true">${ps.map(p => marksOf(p, +pg.w)).join('')}</svg></figure>`;
}

/* ---------- 개념 보기 ----------
   문제를 풀면서 같은 단원의 개념 쪽을 언제든 나란히 펼쳐 본다. 분량에 개념 쪽이 없어도 단원의 것을 모두 보여 준다. 표시해 둔 필기도 보이지만 여기서는 쓰지 않는다.
   view.concept: { open, id: 보고 있는 쪽, picked: 아이가 고른 쪽인지 } */
function conceptsOf(set) {
  const used = [...new Set(set.pages.map(id => pageAt(set.book, id).book))];
  const books = [...new Set(used.flatMap(b => [pairOf(b, '실전책', '개념책'), b]))].filter(Boolean);
  return books.flatMap(b => [...new Set(pagesOf(b).flatMap(id => readsOf(b, id)))].map(id => ({ key: bookKey(b) + '/' + id, b, id, name: (b.title.startsWith('실전책') ? '실전책 ' : '') + label(b, id) })));
}
// 지금 보고 있는 문제 쪽의 바로 앞 개념
function nearConcept(set, page) {
  const all = conceptsOf(set), at = page && pageAt(set.book, page);
  if (!at) return all[0];
  const own = pagesOf(at.book), i = own.indexOf(at.id), ids = (i < 0 ? [at.id] : own.slice(0, i + 1).flatMap(id => readsOf(at.book, id)));
  return all.findLast(c => c.b === at.book && ids.includes(c.id)) || all[0];
}
const conceptNow = set => view.concept?.open ? conceptsOf(set).find(c => c.key === view.concept.id) : null;
function conceptView(set, now) {
  const pg = now.b.pages[now.id];
  return `<section class="concept" aria-label="개념 보기"><div class="tabs">${conceptsOf(set).map(c => `<button data-concept="${esc(c.key)}" aria-pressed="${c.key === now.key}">${esc(c.name)}</button>`).join('')}<button class="shut" data-act="concept">닫기</button></div>
    <div class="sheet" tabindex="0"><figure><img src="${esc(pg.img)}" width="${+pg.w}" height="${+pg.h}" alt="${esc(now.name)}">${Ink.canvas(`ink-${bookKey(now.b)}-${now.id}`, pg.w, pg.h)}</figure></div></section>`;
}
// 화면 위쪽에 걸친 문제지 쪽
const LINE = 80;
const topFigure = () => [...document.querySelectorAll('.paper figure')].find(f => f.getBoundingClientRect().bottom > LINE);
function toggleConcept() {
  const set = currentSet(), fig = topFigure(), page = fig?.dataset.page, r = fig?.getBoundingClientRect();
  if (!set) return;
  const c = view.concept;
  view.concept = c?.open ? { ...c, open: false } : { open: true, id: c?.picked ? c.id : nearConcept(set, page)?.key, picked: !!c?.picked };
  render();
  // 문제지의 너비가 달라져도 보던 자리를 지킨다
  const f = page && document.querySelector(`.paper [data-page="${CSS.escape(page)}"]`), n = f?.getBoundingClientRect(), paper = $('.paper');
  if (n && r.top < LINE) { const by = n.top + (LINE - r.top) / r.height * n.height - LINE; (getComputedStyle(paper).overflowY === 'auto' ? paper : window).scrollBy(0, by); }
  $('[data-act="concept"]')?.focus({ preventScroll: true });
}

/* ---------- 푸는 화면 ---------- */
function rowView(set, x) {
  const t = tries(x), last = t.filter(y => !isAid(y)).at(-1), note = view.notes[x.id], h = S.hints[x.id];
  const boxes = Array.from({ length: Math.max(CELLS, t.length) }, (_, i) => `<i class="${t[i] ? t[i].r.toLowerCase() : ''}">${t[i] ? t[i].r : ''}</i>`).join('');
  const msg = [];
  if (isAsked(x)) msg.push('부모님께 확인을 부탁했어요.');
  if (isOut(x)) msg.push(h ? '힌트를 보고도 어려웠던 문제예요. 엄마와 함께 봐요.' : t.some(isAid) ? '영상을 보고도 어려웠던 문제예요. 엄마와 함께 봐요.' : '다섯 번 풀었어요. 부모님과 함께 봐요.');
  if (note === 'not_found') msg.push('사진에서 못 찾았어요. 다시 찍어 주세요.');
  else if (note === 'other_problem') msg.push('다른 쪽 문제를 푼 것 같아요. 쪽수와 번호를 확인해 주세요.');
  else if (note === 'unreadable') msg.push('글씨가 잘 안 보였어요. 다시 찍어 주세요.');
  else {
    if (last?.r === 'X' && last.miss) msg.push(`다시 볼 곳: ${last.miss}`);
    if (last?.read) msg.push(`읽은 답: ${last.read}`);
  }
  const got = stampsOf(x), seal = k => got.includes(k) ? `<b class="seal ${k}">${k === 'star' ? '<span aria-label="별표">★</span>' : STAMPS[k].name}</b>` : '';
  const stamps = got.map(k => `<p class="say">${STAMPS[k].say}</p>`).join('');
  const hint = h ? `<div class="hint"><b>힌트</b><p>${esc(h.text)}</p>${view.parent && h.work ? `<small>풀이를 본 내용: ${esc(h.work)}</small>` : ''}</div>`
    : canHint(set, x) && !view.busy ? `<button class="ask" data-hint="${esc(x.id)}">힌트 쓰기 (${hintsLeft(set, x.p.unit)}개 남음)</button>` : '';
  const video = t.some(y => y.r === 'V') && x.p.video ? `<a class="ask" href="${esc(x.p.video)}" target="_blank" rel="noopener">영상 다시 보기</a>`
    : canVideo(set, x) && !view.busy ? `<button class="ask" data-video="${esc(x.id)}">영상 보기 (${hintsLeft(set, 0, 'video')}개 남음)</button>` : '';
  const id = esc(x.id);
  const doubt = view.parent || view.busy || t.at(-1)?.r !== 'X' || last.checked ? '' : `<button class="doubt" data-ask="${id}">${last.ask ? '확인받지 않고 다시 풀게요' : last.read ? '내가 쓴 답과 달라요' : '채점을 확인해 주세요'}</button>`;
  const fix = view.parent ? `<div class="fix"><button data-fix="O" data-id="${id}">O로</button><button data-fix="X" data-id="${id}">X로</button><button data-fix="del" data-id="${id}">마지막 지우기</button>${h ? `<button data-fix="hint" data-id="${id}">힌트 지우기</button>` : ''}${t.some(y => y.r === 'V') ? `<button data-fix="video" data-id="${id}">영상 지우기</button>` : ''}${got.length ? `<button data-unstamp="${id}">도장 지우기</button>` : ''}<button data-fix="show" data-id="${id}">정답 보기</button></div>` : '';
  return `<li class="${isRight(x) ? 'right' : ''}"><span class="name"><span>${seal('star')}<button class="num" data-jump="${id}" aria-label="${esc(x.name)} 문제 보기">${esc(x.name)}</button></span>${seal('care')}</span><span class="cells" aria-label="${t.map(y => y.r).join(' ') || '아직 안 풀었어요'}">${boxes}</span>${msg.length ? `<p>${esc(msg.join('\n'))}</p>` : ''}${stamps}${doubt}${hint}${video}${fix}</li>`;
}

// 문제 목록. 다시 풀 문제를 맨 위에 두고 맞은 문제는 접는다. 세로 화면에서는 .rest를 단추로 펼친다.
function listView(set) {
  const all = allItems(set), rows = xs => `<ol>${xs.map(x => rowView(set, x)).join('')}</ol>`;
  const part = (title, xs) => xs.length ? `<h3>${title}</h3>${rows(xs)}` : '';
  const open = toGrade(set), again = open.filter(x => tries(x).length), first = open.filter(x => !tries(x).length), right = all.filter(isRight), fold = 'r:' + set.id;
  const rest = (begun(set) ? part('아직 채점되지 않은 문제', first) : rows(first))
    + (right.length ? `<details data-fold="${esc(fold)}" ${view.folds[fold] ? 'open' : ''}><summary><b>맞은 문제</b><small>${right.length}개</small></summary>${rows(right)}</details>` : '');
  return `<div class="list">${again.length ? rows(again) : ''}${part('부모님이 확인할 문제', askedItems(set))}${part('부모님과 함께 볼 문제', all.filter(isOut))}
    ${rest ? `<button class="sub more" data-act="list" aria-expanded="${view.list}">${view.list ? '문제 목록 닫기' : '문제 목록 보기'}</button><div class="rest${view.list ? ' open' : ''}">${rest}</div>` : ''}</div>`;
}

/* ---------- 하루에 한 일 ----------
   아이가 분량을 열거나 찍거나 채점할 때마다 그날의 시각과 결과를 적는다. 부모님 메뉴의 "한 일"과 문자에 쓴다. */
const KEEP_DAYS = 7;  // 채점한 사진을 남기는 날수
const dayKey = (at = Date.now()) => { const d = new Date(at), two = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const dayName = k => { const [, m, d] = k.split('-').map(Number); return `${m}월 ${d}일`; };
const clock = at => new Date(at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });

function score(set) {
  const all = allItems(set), ok = set.problems.filter(solved), fixed = ok.filter(p => itemsOf(p).some(x => wrongs(x).length)).length, names = xs => xs.map(x => x.name);
  return { total: set.problems.length, once: ok.length - fixed, fixed, done: isDone(set), parked: isParked(set), begun: begun(set),
    hard: names(all.filter(x => wrongs(x).length > 1)), out: names(all.filter(isOut)), asked: names(all.filter(isAsked)), hint: names(all.filter(x => S.hints[x.id])), video: names(all.filter(x => tries(x).some(t => t.r === 'V'))),
    care: names(all.filter(x => wrongs(x).some(t => t.care === 'yes'))), star: names(all.filter(x => wrongs(x).some(t => t.star === 'yes'))) };
}

function track(set) {
  if (!set || set.before || view.parent) return;
  const now = Date.now(), day = S.days[dayKey(now)] ||= { sets: {} }, r = day.sets[set.id] ||= { name: set.name, range: set.range, from: now };
  r.to = now; r.sum = score(set);
  for (const k of Object.keys(S.days).sort().slice(0, -60)) delete S.days[k];
  return save('days').catch(e => console.error('days', e));
}

// 그날의 분량들. 오늘 것은 부모님이 고친 결과까지 바로 보인다.
function dayRows(k) {
  const live = k === dayKey() ? sets() : [];
  return Object.entries(S.days[k]?.sets || {}).map(([id, r]) => { const s = live.find(x => x.id === id); return { id, ...r, sum: s ? score(s) : r.sum }; }).sort((a, b) => a.from - b.from);
}
const stateOf = m => m.done ? '끝' : m.parked ? '사진 맡김, 채점 기다림' : m.begun ? '하는 중' : '채점 전';
function linesOf(r) {
  if (r.sum.quiz) return [`${clock(r.from)}~${clock(r.to)}`, `${r.sum.total}문제 중 맞음 ${r.sum.once}`, ...(r.sum.bad.length ? [`틀림: ${r.sum.bad.join(', ')}`] : [])];
  const m = r.sum, left = m.total - m.once - m.fixed, some = (t, xs) => xs?.length ? [`${t}: ${xs.join(', ')}`] : [];
  return [`${clock(r.from)}~${clock(r.to)}`, ...(m.begun ? [`${m.total}문제 중 한 번에 맞힘 ${m.once}, 고쳐서 맞힘 ${m.fixed}${left ? `, 남음 ${left}` : ''}`] : [`${m.total}문제`]),
    ...some('두 번 이상 틀림', m.hard), ...some('엄마와 함께 볼 문제', m.out), ...some('힌트 씀', m.hint), ...some('영상 봄', m.video), ...some('확인할 문제', m.asked),
    ...some('주의 도장(같은 실수 반복)', m.care), ...some('별표 도장(3번 이상 틀림)', m.star)];
}
const report = k => [`[수학] ${dayName(k)}`, ...dayRows(k).map(r => `\n${r.name} ${stateOf(r.sum)}\n${r.range}\n${linesOf(r).join('\n')}`)].join('\n');

// 문자 앱을 열고 내용을 채운다. 보내기는 문자 앱에서 누른다.
const FOLKS = [['phone', '엄마'], ['dad', '아빠']];
const folks = () => FOLKS.filter(([k]) => S[k]);
// 받는 사람이 둘이면 한 문자에 함께 넣는다. 아이패드와 아이폰은 여러 번호를 적는 주소가 다르다.
const isApple = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
function smsHref(text) {
  const to = folks().map(([k]) => S[k]), body = encodeURIComponent(text);
  return to.length > 1 && isApple() ? `sms:/open?addresses=${to.join(',')}&body=${body}` : `sms:${to.join(',')}?&body=${body}`;
}
const smsLink = () => folks().length && dayRows(dayKey()).some(r => r.sum.done || r.sum.parked) ? `<a class="sub sms" href="${esc(smsHref(report(dayKey())))}">${folks().map(f => f[1]).join(', ')}에게 문자 보내기</a>` : '';

// 끝낸 분량의 칭찬. 고쳐서 맞힌 문제를 먼저 알아준다.
function praise(set) {
  const { total, once, fixed } = score(set);
  const box = (n, text, big) => `<div class="${big ? 'big' : ''}"><b>${n}</b><span>${text}</span></div>`;
  return `<div class="praise">${fixed ? box(fixed, '고쳐서 맞힌 문제', true) : ''}${once ? box(once, '한 번에 맞힌 문제', !fixed) : ''}</div>${fixed ? '<p>틀린 문제를 포기하지 않고 다시 풀었어요. 정말 잘했어요!</p>' : once === total ? '<p>한 문제도 틀리지 않았어요. 차근차근 잘 풀었어요!</p>' : ''}`;
}

/* ---------- 풀기 전 알림 ----------
   분량을 처음 열 때 도움이 될 말을 하나만 보인다(tips.js). 매번 나오지 않게 날을 띄운다. */
const TIP_GAP = 2;   // 알림을 보인 뒤 이만큼 지나야 다음 알림이 나온다(2면 하루 걸러)
const TIP_SAME = 5;  // 같은 알림은 이만큼 지나야 다시 나온다
const daysFrom = k => k ? Math.round((new Date(dayKey() + 'T12:00') - new Date(k + 'T12:00')) / 864e5) : Infinity;
const tipItems = (set, kind) => set.problems.filter(p => Tips.KINDS[kind].ids.has(p.id)).map(p => allItems(set).find(x => x.p === p));
const tipOf = set => !view.parent && !set.before && !begun(set) && !toRead(set).length && S.tips.set === set.id && daysFrom(S.tips.day) < TIP_SAME && Tips.KINDS[S.tips.kind] ? S.tips.kind : '';
function pickTip(set) {
  if (!set || view.parent || set.before || begun(set) || toRead(set).length || tipOf(set) || daysFrom(S.tips.day) < TIP_GAP) return;
  const seen = S.tips.seen || {}, kind = Object.keys(Tips.KINDS).filter(k => daysFrom(seen[k]) >= TIP_SAME && tipItems(set, k).length).sort((a, b) => (seen[a] || '').localeCompare(seen[b] || ''))[0];
  if (!kind) return;
  S.tips = { set: set.id, kind, day: dayKey(), ok: false, seen: { ...seen, [kind]: dayKey() } };
  save('tips').catch(e => console.error('tips', e));
}
function tipView(set) {
  const kind = tipOf(set);
  if (!kind) return '';
  if (S.tips.ok) return '<button class="link tipopen" data-act="tip">풀기 전 알림 다시 보기</button>';
  const { title, say } = Tips.KINDS[kind], xs = tipItems(set, kind);
  return `<div class="tip"><b>풀기 전에 잠깐! ${title}</b>${say.map(s => `<p>${s}</p>`).join('')}<div><span>이런 문제:</span>${xs.slice(0, 3).map(x => `<button data-jump="${esc(x.id)}">${esc(x.p.name)}</button>`).join('')}${xs.length > 3 ? `<span>외 ${xs.length - 3}개</span>` : ''}</div><button class="sub" data-act="tip">알겠어요</button></div>`;
}

function guide(set) {
  const left = toGrade(set), asked = askedItems(set).length, again = left.filter(x => tries(x).length), first = left.filter(x => !tries(x).length);
  const names = xs => xs.map(x => esc(x.name)).join(', '), num = set.twice ? '<strong>쪽수와 문제 번호</strong>' : '문제 번호';
  if (!left.length) {
    const out = allItems(set).filter(isOut).length, next = nextSet(set.flow);
    return (out || asked ? `<h2>이번 분량 끝!</h2>${out ? `<p>${out}개는 부모님과 함께 봐요.</p>` : ''}${asked ? `<p>${asked}개는 부모님이 집에 오시면 확인해 주실 거예요. 연습장을 잘 두어요.</p>` : ''}` : '<h2>모두 맞았어요!</h2>') + (set.before ? '' : praise(set))
      + (next ? `<button class="main" data-open="${esc(next.id)}">다음 분량 하기</button><p>다음은 ${esc(next.range)}, ${howMuch(next)}예요.</p>` : course(set.flow) ? roundButton(set.flow) : '')
      + (set.before ? '' : smsLink()) + (asked ? '' : '<button class="sub" data-act="again">이 분량 다시 풀기</button>');
  }
  const books = toRead(set);
  if (books.length) return `<h2>먼저 개념을 읽어요</h2><p>${esc(books.map(id => labelAt(set.book, id)).join(', '))}을 천천히 읽어요. 중요한 곳은 필기하기를 눌러 표시해도 돼요.</p><button class="main" data-act="read">다 읽었어요</button>`;
  if (!begun(set)) return `${tipView(set)}<h2>연습장에 ${set.problems.length}문제를 풀어요</h2><p>${esc(set.range)}이에요. ${num}를 꼭 쓰고, (1), (2)가 있으면 그것도 써요. 다 풀면 글씨가 잘 보이게 사진을 찍어요.</p>${hasHints(set) ? `<p>맨 끝의 응용 문제는 <strong>${esc(testName(set.tests).replace('응용 ', ''))}만</strong> 풀어요. 응용 문제를 두 번 틀리면 힌트를 쓸 수 있어요. 지금 힌트는 ${hintsLeft(set, unitsIn(set))}개예요.</p>` : set.tests.some(isTail) ? `<p>맨 끝의 HIGH LEVEL은 <strong>${esc(testName(set.tests).replace('HIGH LEVEL ', ''))}만</strong> 풀어요.</p>` : set.tests.length ? `<p>맨 끝의 서술형은 <strong>${esc(testName(set.tests).replace('서술형 ', ''))}만</strong> 풀어요. 번호 앞에 '서술형'이라고 쓰고, 풀이 과정도 써요.</p>` : ''}${helpOf(set.flow) ? `<p>두 번 틀린 문제에는 힌트를 쓸 수 있어요. LEVEL UP과 HIGH LEVEL은 풀이 영상도 볼 수 있어요. 지금 힌트는 ${hintsLeft(set)}개, 영상은 ${hintsLeft(set, 0, 'video')}개예요.</p>` : ''}`;
  if (!again.length) return `<h2>다시 찍을 문제</h2><p class="names">${names(first)}</p><p>아직 채점되지 않았어요.</p>`;
  const wants = left.filter(x => wantsHint(set, x)), films = left.filter(x => canVideo(set, x)), hintable = wants.filter(x => canHint(set, x)), fixedNow = allItems(set).filter(x => view.fresh[x.id] && isRight(x) && wrongs(x).length).length;
  return `${fixedNow ? `<p class="cheer">${fixedNow}개를 고쳐서 맞혔어요!</p>` : ''}<h2>다시 풀 문제 ${again.length}개</h2><p>아래에서 번호를 누르면 그 문제가 나와요. 연습장 새 자리에 ${num}를 쓰고 풀어요. 다시 푼 곳만 찍으면 돼요.</p>
    ${first.length ? `<p>${names(first)}은 아직 채점되지 않았으니 함께 찍어요.</p>` : ''}
    ${hintable.length ? `<p>${names(hintable)}번에 힌트를 쓸 수 있어요. 남은 힌트는 ${hintsLeft(set, unitsIn(set))}개예요. 안 쓰면 ${laterDay(set)}에 쓸 수 있어요.</p>` : wants.length ? '<p>힌트를 다 썼어요. 문제를 천천히 다시 읽어 봐요.</p>' : ''}
    ${films.length ? `<p>${names(films)}번은 풀이 영상을 볼 수 있어요. 남은 영상은 ${hintsLeft(set, 0, 'video')}개예요. 안 쓰면 다음 날에 쓸 수 있어요.</p>` : ''}`;
}

// 1차를 모두 끝내면 2차를 처음부터 시작한다.
const roundButton = flow => {
  const c = course(flow), r = c.round, who = courses().length > 1 ? c.name + ' ' : '';
  return sets().some(s => s.flow === flow && askedItems(s).length) ? `<p>${esc(who)}${r}차를 모두 풀었어요! 부모님이 확인할 문제를 봐 주시면 ${r + 1}차를 시작할 수 있어요.</p>` : `<p>${esc(who)}${r}차를 모두 끝냈어요! 이제 ${r + 1}차로 처음부터 다시 풀어요.</p><button class="main" data-act="round" data-flow="${esc(flow)}">${r + 1}차 시작하기</button>`;
};

// 방금 찍은 사진. 연습장이 여러 쪽이면 더 찍어서 한 번에 채점한다.
function shotsView() {
  return `<div class="shots">${view.shots.map((s, i) => `<div><img src="${s.url}" alt="찍은 사진 ${i + 1}"><button data-drop="${i}">빼기</button></div>`).join('')}</div>
    <button class="main" data-act="grade">채점하기</button><button class="sub" data-act="shoot">한 장 더 찍기</button>
    ${view.park && view.name === 'set' ? '<button class="sub" data-act="park">사진 맡기고 다음 분량 하기</button><p>사진은 잘 두었다가 나중에 채점할 수 있어요.</p>' : ''}`;
}
// 찍은 사진은 채점이 끝날 때까지 분량별로 저장해 둔다. 저장은 차례대로 한다.
let saving = Promise.resolve();
const shotOf = (file, ready) => ({ file, url: URL.createObjectURL(file), frame: ready ? Promise.resolve(file) : null });
const frameOf = s => s.frame ||= Frames.extract([s.file]).then(a => a[0]);
function savePhotos(id = view.set) {
  const list = [...view.shots];
  return saving = saving.then(async () => {
    const frames = await Promise.all(list.map(frameOf));
    await (frames.length ? Store.set('photo/' + id, frames) : Store.del('photo/' + id));
  }).catch(e => {
    console.error('photo', e);
    if (view.set === id && !view.busy) { view.error = '사진을 저장하지 못했어요. 나가지 말고 바로 채점해 주세요.'; render(); }
  });
}
async function loadPhotos(id) {
  await saving;
  const frames = await Store.get('photo/' + id).catch(e => console.error('photo', e));
  if (view.set !== id || view.busy || !frames?.length || view.shots.length) return;
  view.shots = frames.map(f => shotOf(f, true)); render();
}
function dropShots(i) {
  for (const s of i === undefined ? view.shots.splice(0) : view.shots.splice(i, 1)) URL.revokeObjectURL(s.url);
}

function setScreen(set) {
  const left = toRead(set).length ? 0 : toGrade(set).length;  // 개념을 읽기 전에는 찍기 단추를 숨긴다
  const actions = view.busy
    ? `<div class="busy" role="status"><span></span><p>${esc(view.busy)}</p></div>`
    : `${view.error ? `<p class="err" role="alert">${esc(view.error)}</p>` : ''}${left && view.shots.length ? shotsView() : left ? `
        <button class="main" data-act="shoot">연습장 찍기</button>
        <button class="sub" data-act="pick">찍어 둔 사진 올리기</button>` : ''}`;
  const concept = conceptNow(set);
  return `<div class="work${concept ? ' both' : ''}" data-set="${esc(set.id)}">
    <div class="paper"><div class="tools">${Ink.bar()}${conceptsOf(set).length ? `<button class="see" data-act="concept" aria-expanded="${!!concept}">${concept ? '개념 닫기' : '개념 보기'}</button>` : ''}</div>${set.pages.map(id => pageView(set, id)).join('')}<button class="sub up" data-act="top">맨 위로</button></div>
    <aside>
      <header><button class="back" data-act="home">처음으로</button><span>${esc(set.range)}</span></header>
      <div class="todo">${guide(set)}${actions}</div>
      ${listView(set)}
    </aside>${concept ? conceptView(set, concept) : ''}</div>`;
}

/* ---------- 처음 화면 ---------- */
function homeScreen() {
  if (!S.books.length) return `<div class="home">${Sync.line()}<div class="hero"><h1>수학 도우미</h1><p>아직 문제집이 없어요. 부모님이 부모님 메뉴에서 문제집 파일과 API 키를 넣어 주세요.</p>
    ${view.parent ? '' : '<button class="main" data-act="parent">부모님 메뉴</button>'}</div>${view.parent ? parentPanel() : ''}</div>`;
  quizTick();
  const all = sets(), cs = courses(), many = cs.length > 1, s = nowSet(all);
  const asked = sum(all.map(x => askedItems(x).length)), parked = all.filter(isParked);
  const endedToday = f => all.filter(x => (!f || x.flow === f) && !x.before && isDone(x) && isToday(doneAt(x))).length, finished = endedToday();
  const left = x => `${x.problems.filter(p => itemsOf(p).some(y => isOpen(y) && !isAsked(y))).length}문제 남았어요`;
  let hero;
  // 문제집을 나란히 할 때는 문제집마다 오늘 할 것을 보여 주고 아이가 고른다.
  if (many) hero = `<h1>오늘 할 것</h1><div class="picks">${[...new Set(all.map(x => x.flow))].map(f => {
    const x = firstOf(all, f), c = course(f), n = endedToday(f), title = c ? c.name : byKey(f).title;
    if (!x) return `<div><h2>${esc(title)}</h2>${c ? roundButton(f) : '<p>다 풀었어요.</p>'}</div>`;
    return `<div><h2>${esc(title)}${n && !begun(x) ? ' <small>오늘 끝!</small>' : ''}</h2><p>${n && !begun(x) ? '다음은 ' : ''}${esc(x.name.replace(title + ' ', ''))}<br>${esc(x.range)}<br>${begun(x) ? left(x) : howMuch(x)}</p>
      <button class="main" data-open="${esc(x.id)}">${begun(x) ? '이어서 하기' : n ? '더 하기' : '시작하기'}</button></div>`;
  }).join('')}</div>`;
  else if (cs.length && !nextSet(cs[0])) hero = `<h1>${course(cs[0]).round}차 끝!</h1>${roundButton(cs[0])}`;
  else if (!s) hero = '<h1>문제집을 다 풀었어요</h1><p>다시 풀고 싶으면 아래에서 분량을 골라요.</p>';
  else if (finished && !begun(s)) hero = `<h1>오늘 ${finished === 1 ? '분량을' : `${finished}번 분량을`} 끝냈어요</h1><p>더 하고 싶으면 다음 분량을 바로 할 수 있어요. 다음은 ${esc(`${s.name}, ${s.range}`)}, ${howMuch(s)}예요.</p>
      <button class="main" data-open="${esc(s.id)}">다음 분량 하기</button>`;
  else hero = `<h1>${finished ? '이번은' : '오늘은'} ${esc(s.range)}</h1><p>${esc(s.name)} · ${begun(s) ? left(s) : howMuch(s)}</p>
      <button class="main" data-open="${esc(s.id)}">${begun(s) ? '이어서 하기' : '시작하기'}</button>`;
  const folds = [...cs.flatMap(id => course(id).units.map((u, i) => ({ id: id === MAIN ? 'u:' + i : `u:${id}:${i}`, title: (many ? course(id).name + ' ' : '') + u.name, mine: all.filter(x => x.flow === id && x.units.includes(i)), unit: '일' }))),
    ...S.books.filter(b => !inCourse(b)).map(b => ({ id: 'b:' + bookKey(b), title: b.title, mine: all.filter(x => x.flow === bookKey(b)), unit: '회' }))];
  const cur = new Set(many ? cs.map(f => firstOf(all, f)?.id) : [s?.id]);
  const isNow = f => f.mine.some(x => cur.has(x.id)), now = folds.filter(isNow), others = folds.filter(f => !isNow(f));
  const foldView = ({ id, title, mine, unit }) => {
    const next = nextSet(mine[0]?.flow);
    const list = mine.map(x => {
      const done = isDone(x), turn = x.id === next?.id;
      return `<li><button data-open="${esc(x.id)}" ${done || turn || isParked(x) || view.parent ? '' : 'disabled'}><b>${x.dayNo ? `${x.dayNo}일차` : esc(x.range)}</b><span>${esc(x.dayNo ? x.range : x.title)}</span><em>${x.before ? '' : `${x.problems.filter(solved).length}/${x.problems.length}`}</em><small>${x.before ? '종이로 끝' : isParked(x) ? '채점 기다림' : done && askedItems(x).length ? '확인 기다림' : done ? `${niceDate(doneAt(x))} 끝` : turn ? '할 차례' : '아직'}</small></button></li>`;
    }).join('');
    return `<details data-fold="${esc(id)}" ${view.folds[id] ? 'open' : ''}><summary><b>${esc(title)}</b><small>${mine.filter(isDone).length}/${mine.length}${unit} 끝</small></summary><ul class="sets">${list}</ul></details>`;
  };
  // 지금 하는 단원만 보이고 나머지는 한데 접는다.
  const books = now.map(foldView).join('') + (now.length && others.length ? `<details class="others" data-fold="others" ${view.folds.others ? 'open' : ''}><summary><b>${cs.length ? '다른 단원 보기' : '다른 문제집 보기'}</b></summary>${others.map(foldView).join('')}</details>` : others.map(foldView).join(''));
  const late = parked.map(x => `<button class="sub" data-late="${esc(x.id)}">맡겨 둔 사진 채점하기 (${esc(x.name)})</button>`).join('');
  const fresh = view.parent ? [] : all.filter(x => newStamps(x).length);
  const got = fresh.map(x => `<button class="sub" data-open="${esc(x.id)}">새 도장 보기 (${esc(x.name)})</button>`).join('');
  const extra = late + got + (finished || parked.length ? smsLink() : '');
  return `<div class="home">${Sync.line()}<div class="hero">${S.note ? `<div class="note"><b>엄마의 한마디</b><p>${esc(S.note)}</p></div>` : ''}${quizCard()}${hero}${extra ? `<div class="extra">${extra}</div>` : ''}</div>
    <section><h2>${many ? '지금 하는 단원' : cs.length ? `${course(cs[0]).round}차` : '문제집'}</h2>${books}
    ${asked ? `<p class="asked">부모님이 확인할 문제가 ${asked}개 있어요.</p>` : ''}
    <button class="link" data-act="${view.parent ? 'leave' : 'parent'}">${view.parent ? '부모님 메뉴 닫기' : '부모님 메뉴'}</button></section>
    ${view.parent ? parentPanel() : ''}</div>`;
}
/* ---------- 부모님 메뉴 ---------- */
// 배분표를 고치는 곳
function courseView(cid) {
  const c = course(cid), days = sets().filter(s => s.flow === cid), next = nextSet(cid), kind = c.units[0].test ? '서술형' : lastOf(c.units[0])[0]?.level === 'H' ? 'HIGH LEVEL' : '응용(C단계)', r0 = c.round;
  const row = (u, i, r) => `<form class="split days" data-flow="${esc(cid)}" data-unit="${i}" data-round="${r}"><b>${esc(u.name)}</b>
    <label>쪽수(모두 ${pagesIn(u).length}) <input id="d${cid}${r}-${i}" name="pages" style="width:210px" inputmode="text" value="${shareOf(u, r).pages.join(', ')}" required></label>
    <label>${kind}(모두 ${lastOf(u).length}) <input id="e${cid}${r}-${i}" name="essays" style="width:160px" inputmode="text" value="${shareOf(u, r).essays.join(', ')}" required></label><button class="sub">저장</button>${shareOf(u, r).link ? '<small>첫날은 앞 단원의 마지막 날과 하루로 묶입니다.</small>' : ''}</form>`;
  const rounds = Math.max(...c.units.map(u => u.rounds.length));
  return `<h3>${esc(c.name)} 배분표</h3><p>지금 ${r0}차입니다. ${r0}차를 모두 끝내면 아이 화면에 "${r0 + 1}차 시작하기"가 나오고 1단원부터 다시 풉니다.</p>
    ${next ? `<label class="pick">지금 할 곳 <select data-begin="${esc(cid)}">${days.map(s => `<option value="${s.unit}/${s.day}" ${s.id === next.id ? 'selected' : ''}>${esc(`${s.name} (${s.range})`)}</option>`).join('')}</select></label><p>고른 날보다 앞은 "종이로 끝"으로 둡니다. 이미 채점한 기록은 지워지지 않습니다.</p>` : ''}
    <p>하루 쪽수와 ${kind} 문항 수를 날짜 순서대로 쉼표로 적습니다.${c.units[0].test ? ' 개념책을 끝낸 뒤 실전책으로 이어집니다.' : ''}</p>
    ${Array.from({ length: rounds }, (_, k) => { const id = `c:${cid}:${k + 1}`; return `<details class="plan" data-fold="${esc(id)}" ${view.folds[id] ? 'open' : ''}><summary><b>${k + 1}차 하루 분량</b><small>${sum(c.units.map(u => shareOf(u, k + 1).pages.length - (shareOf(u, k + 1).link ? 1 : 0)))}일</small></summary>${c.units.map((u, i) => row(u, i, k + 1)).join('')}</details>`; }).join('')}`;
}

async function saveDays(form) {
  const c = S.courses[form.dataset.flow], u = c.units[form.dataset.unit], r = +form.dataset.round, read = n => form.elements[n].value.split(/[\s,]+/).filter(Boolean).map(Number), kind = u.test ? '서술형' : TAILS[lastOf(u)[0]?.level] || '응용';
  const pages = read('pages'), essays = read('essays'), all = pagesIn(u).length, tests = lastOf(u).length;
  const whole = ns => ns.length && ns.every(n => Number.isInteger(n) && n >= 0);
  if (!whole(pages) || !whole(essays) || pages.length !== essays.length) return tell(`쪽수와 ${kind}을 같은 날수만큼 숫자로 적어 주세요.`);
  if (pages.some((n, i) => !n && !essays[i])) return tell(`쪽수와 ${kind}이 모두 0인 날이 있습니다.`);
  if (sum(pages) !== all) return tell(`쪽수를 더하면 ${sum(pages)}쪽입니다. 모두 ${all}쪽이 되어야 합니다.`);
  if (sum(essays) !== tests) return tell(`${kind}을 더하면 ${sum(essays)}문제입니다. 모두 ${tests}문제가 되어야 합니다.`);
  u.rounds[r - 1] = { ...u.rounds[r - 1], pages, essays }; c.edited = true;
  await save('courses'); render(); tell(`${c.name} ${u.name} ${r}차 분량을 저장했습니다.`);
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
  const asked = sets().filter(s => askedItems(s).length);
  const late = sets().filter(isParked), setup = view.folds.setup ?? (!S.key || !S.books.length);
  return `<section class="parent"><h2>부모님 메뉴</h2>
    ${togetherView()}
    ${quizParent()}
    ${dayView()}
    ${stampView()}
    ${asked.length ? `<h3>확인할 문제</h3><p>아이가 채점을 확인해 달라고 한 문제입니다. 열어서 연습장과 견주어 보고, 맞았으면 "O로", 틀렸으면 "X로", 다시 풀게 하려면 "마지막 지우기"를 누르세요. "마지막 지우기"를 누르면 틀린 횟수에서도 빠집니다.</p>${asked.map(s => `<button class="sub" data-open="${esc(s.id)}">${esc(s.name)}: ${esc(askedItems(s).map(x => x.name).join(', '))}</button>`).join('')}` : ''}
    ${late.length ? `<h3>채점을 기다리는 사진</h3><p>${esc(late.map(s => s.name).join(', '))}. 인터넷과 API 요금을 확인한 뒤 처음 화면 위의 "맡겨 둔 사진 채점하기"를 누르세요.</p>` : ''}
    <h3>엄마의 한마디</h3><p>아이의 처음 화면 맨 위에 보입니다. 비우고 저장하면 사라집니다.</p>
    <form id="noteform" class="line"><textarea id="note" rows="2" maxlength="200" aria-label="엄마의 한마디">${esc(S.note)}</textarea><button class="sub">저장</button></form>
    <h3>문자 받기</h3><p>번호를 넣으면 분량을 끝냈을 때 아이 화면에 "엄마, 아빠에게 문자 보내기"가 나옵니다. 한 번 보내면 번호를 넣은 사람 모두에게 갑니다. 누르면 문자 앱이 열리고, 아이가 거기서 보내기를 눌러야 갑니다. 번호는 이 기기에만 저장됩니다.</p>
    <form id="phoneform" class="line">${FOLKS.map(([k, who]) => `<b>${who}</b><input name="${k}" type="tel" autocomplete="off" value="${esc(S[k])}" placeholder="전화번호" aria-label="${who} 전화번호">`).join('')}<button class="sub">저장</button>${folks().length ? `<a class="sub" href="${esc(smsHref('[수학] 시험 문자입니다.'))}">시험 문자 열기</a>` : ''}</form>
    <h3>기록 백업</h3><p>${S.backup ? `마지막 백업: ${niceDate(S.backup)}.` : '아직 백업한 적이 없습니다.'}${Date.now() - S.backup > 7 * 864e5 ? ' <b>지금 한 번 저장해 두세요.</b>' : ''} O, X와 필기, 분량, 한 일이 파일 하나에 담깁니다. 문제집과 사진, API 키, 비밀번호, 전화번호는 담기지 않습니다.</p>
    <div class="line"><button class="sub" data-act="backup">백업 파일 저장</button><button class="sub" data-act="restore">백업에서 되살리기</button></div>
    <details class="plan" data-fold="setup" ${setup ? 'open' : ''}><summary><b>설정</b><small>API 키, 문제집, 배분표</small></summary><div class="setup">
    <h3>API 키</h3>
    <p>${S.key ? '저장되어 있습니다. 새 키를 넣으면 바뀝니다.' : '아직 없습니다. 키가 있어야 채점할 수 있습니다.'} 키는 이 기기에만 저장됩니다. 사용 한도를 정한 전용 키를 쓰세요.</p>
    <form id="keyform"><input id="key" type="password" autocomplete="off" placeholder="sk-ant-..." aria-label="API 키"><button class="sub">확인하고 저장</button></form>
    <p id="keymsg" role="status"></p>
    <h3>문제집</h3>
    <p>${S.books.length ? S.books.map(b => esc(b.title)).join('<br>') : '넣은 문제집이 없습니다.'}</p>
    <p>종이로 푼 결과를 담은 파일도 여기로 넣습니다.</p>
    <button class="sub" data-act="book">문제집 파일 넣기</button>
    ${Sync.menu('h3')}
    ${courses().map(courseView).join('')}
    ${S.books.some(b => !inCourse(b)) ? `<h3>분량 정하기</h3><p>몇 쪽씩 나눌지 정하거나, 쪽을 직접 누르세요. 누른 쪽부터 새 분량이 시작되고, 파란 쪽을 다시 누르면 앞 분량과 합쳐집니다. 개념 쪽은 바로 뒤 문제 쪽과 늘 함께 나옵니다. 개념책은 한 회가 끝날 때마다 실전책의 서술형·논술형 평가가 차례로 이어지고, 0으로 하면 넣지 않습니다. 채점한 기록은 그대로 남습니다.</p>${S.books.map((b, i) => inCourse(b) ? '' : planView(b, i)).join('')}` : ''}
    </div></details>
    <h3>기존 O, X와 다시 풀기</h3><p>문제집에 이미 있던 O, X는 그대로 두고 그다음 칸부터 표시합니다. 끝낸 분량을 열면 "이 분량 다시 풀기"가 있고, 다시 풀어도 표시가 이어집니다. 다섯 칸이 다 차면 옆에 칸을 덧붙입니다.</p>
    <h3>채점 고치기</h3><p>이 메뉴가 열린 동안 위 목록에서 분량을 열면, O, X와 힌트를 고칠 수 있습니다. 정답은 화면에 나오지 않고, 문제마다 있는 "정답 보기"를 눌러야 보입니다. 채점을 시작하면 이 메뉴는 저절로 닫힙니다.</p>
  </section>`;
}

// 아이가 끝내 못 푼 문제. 풀이 사진과 힌트를 모아 보여 준다.
const togetherItems = s => allItems(s).filter(x => isOut(x) && !tries(x).at(-1).seen);
function togetherView() {
  const rows = sets().flatMap(s => togetherItems(s).map(x => ({ s, x })));
  if (!rows.length) return '';
  return `<h3>엄마와 함께 볼 문제</h3><p>힌트나 영상을 보고 두 번 더 풀었거나 다섯 번 풀었는데도 틀린 문제입니다. 함께 본 뒤 "함께 봤어요"를 누르면 여기에서 사라집니다.</p>
    ${rows.map(({ s, x }) => {
      const ats = new Set(wrongs(x).map(t => t.at)), pics = view.proof.map((a, i) => ({ ...a, i })).filter(a => ats.has(a.at)), h = S.hints[x.id];
      return `<div class="did"><b>${esc(s.name)} · ${esc(x.name)}</b><p>${tries(x).map(t => t.r).join(' ')}</p>
        ${wrongs(x).map(t => `<p>${niceDate(t.at)} 쓴 답: ${esc(t.read || '없음')}${causeText(t) ? ` · ${esc(causeText(t))}` : ''}</p>`).join('')}
        ${h ? `<p>받은 힌트: ${esc(h.text)}</p>${h.work ? `<p>풀이를 본 내용: ${esc(h.work)}</p>` : ''}` : ''}
        ${pics.length ? `<div class="album">${pics.map(a => `<button data-proof="${a.i}"><img src="${a.url}" alt="연습장 사진"><small>${niceDate(a.at)} ${clock(a.at)}</small></button>`).join('')}</div>` : ''}
        <div class="line"><button class="sub" data-seen="${esc(x.id)}">함께 봤어요</button><button class="link" data-open="${esc(s.id)}">문제 열어 보기</button></div></div>`;
    }).join('')}`;
}
async function markSeen(id) {
  if (!view.parent || view.busy) return;
  const t = [...logOf({ id })];
  t[t.length - 1] = { ...t.at(-1), seen: true }; S.log[id] = t;
  await save('log'); render();
}

// 요즘 찍은 도장. 까닭은 앱이 짐작한 것이므로, 잘못 찍힌 것은 부모님이 사진을 보고 지울 수 있다.
const stampedItems = s => allItems(s).filter(x => misses(x).some(t => isStamped(t) && Date.now() - t.at < KEEP_DAYS * 864e5));
function stampView() {
  const rows = sets().flatMap(s => stampedItems(s).map(x => ({ s, x })));
  if (!rows.length) return '';
  return `<details data-fold="stamps" ${view.folds.stamps ? 'open' : ''}><summary><b>찍은 도장</b><small>최근 ${KEEP_DAYS}일 ${rows.length}문제</small></summary><p>한 분량에서 같은 실수를 ${REPEAT}번 이상 하면 주의, 한 문제를 ${STAR_AFTER}번 이상 틀리면 별표를 앱이 찍습니다. 따로 하실 일은 없고, 잘못 찍힌 것만 지우면 됩니다.</p>
    ${rows.map(({ s, x }) => {
      const got = stampsOf(x), ts = got.includes('star') ? misses(x) : misses(x).filter(isStamped), ats = new Set(ts.map(t => t.at)), pics = view.proof.map((a, i) => ({ ...a, i })).filter(a => ats.has(a.at));
      return `<div class="did"><b>${esc(s.name)} · ${esc(x.name)} (${got.map(k => STAMPS[k].name).join(', ')})</b>
        ${ts.map(t => `<p>${niceDate(t.at)} 쓴 답: ${esc(t.read || '없음')}${causeText(t) ? ` · ${esc(causeText(t))}` : ''}</p>`).join('')}
        ${pics.length ? `<div class="album">${pics.map(a => `<button data-proof="${a.i}"><img src="${a.url}" alt="연습장 사진"><small>${niceDate(a.at)} ${clock(a.at)}</small></button>`).join('')}</div>` : ''}
        <div class="line"><button class="link" data-unstamp="${esc(x.id)}">도장 지우기</button><button class="link" data-open="${esc(s.id)}">문제 열어 보기</button></div></div>`;
    }).join('')}</details>`;
}
const proofTimes = () => new Set(sets().flatMap(s => [...stampedItems(s).flatMap(misses), ...togetherItems(s).flatMap(wrongs)].map(t => t.at)));
async function loadProof() {
  const list = [];
  try { for (const at of proofTimes()) for (const f of (await Store.get('done/' + at))?.frames || []) list.push({ at, file: f }); } catch (e) { console.error('proof', e); }
  for (const a of view.proof) URL.revokeObjectURL(a.url);
  view.proof = list.map(a => ({ at: a.at, url: URL.createObjectURL(a.file) }));
  if (view.parent && view.name === 'home') render();
}

// 하루에 한 일과 그날 채점한 사진
function dayView() {
  const today = dayKey(), k = view.day || today, days = [...new Set([today, ...Object.keys(S.days).sort().reverse()])].slice(0, 7), rows = dayRows(k);
  return `<h3>${k === today ? '오늘' : dayName(k)} 한 일</h3>
    ${days.length > 1 ? `<div class="line">${days.map(d => `<button class="day" data-day="${d}" aria-pressed="${d === k}">${d === today ? '오늘' : dayName(d)}</button>`).join('')}</div>` : ''}
    ${rows.length ? rows.map(r => `<div class="did"><b>${esc(r.name)} · ${stateOf(r.sum)}</b><span>${esc(r.range)}</span>${linesOf(r).map(l => `<p>${esc(l)}</p>`).join('')}${sets().some(s => s.id === r.id) ? `<button class="sub" data-open="${esc(r.id)}">열어 보기</button>` : ''}</div>`).join('') : '<p>아직 한 것이 없습니다.</p>'}
    ${view.album.length ? `<p>채점한 연습장 사진입니다. 누르면 크게 보입니다. ${KEEP_DAYS}일 동안 남습니다.</p><div class="album">${view.album.map((a, i) => `<button data-photo="${i}"><img src="${a.url}" alt="${esc(a.name)} 연습장"><small>${clock(a.at)}</small></button>`).join('')}</div>` : ''}`;
}

async function loadAlbum() {
  const day = view.day || dayKey(), list = [];
  try {
    for (const k of (await Store.keys()).filter(k => String(k).startsWith('done/') && dayKey(+k.slice(5)) === day)) {
      const v = await Store.get(k);
      for (const f of v?.frames || []) list.push({ at: +k.slice(5), name: v.name, file: f });
    }
  } catch (e) { console.error('album', e); }
  if (day !== (view.day || dayKey())) return;
  for (const a of view.album) URL.revokeObjectURL(a.url);
  view.album = list.map(a => ({ ...a, url: URL.createObjectURL(a.file) }));
  if (view.parent && view.name === 'home') render();
}

/* ---------- 백업 ---------- */
const BACKUP = ['log', 'past', 'read', 'plan', 'hints', 'days', 'note', 'courses', 'spent', 'quiz', 'old'];
// 배분표가 하나뿐이던 때의 기록을 지금 모양으로 옮긴다.
const fromOld = d => d.courses ? d : { ...d, spent: {}, courses: d.course ? { [MAIN]: { name: '만점왕', units: d.course.units, edited: !!d.course.edited, round: d.round || 1, begin: d.begin || null } } : {} };
async function makeBackup() {
  const ink = {};
  for (const k of await Store.keys()) if (String(k).startsWith('ink-')) ink[k] = await Store.get(k);
  return { kind: 'math-helper-backup', version: 2, at: Date.now(), data: Object.fromEntries(BACKUP.map(k => [k, S[k]])), ink };
}
async function saveBackup() {
  const file = new File([JSON.stringify(await makeBackup())], `수학기록_${dayKey()}.json`, { type: 'application/json' });
  let sent = false;
  // 아이패드에서는 공유 창의 "파일에 저장"을 쓰고, 안 되면 내려받는다.
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); sent = true; } catch (e) { if (e.name === 'AbortError') return; }
  }
  if (!sent) {
    const a = document.createElement('a'), url = URL.createObjectURL(file);
    a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  S.backup = Date.now(); await save('backup'); render();
}
function validBackup(b) {
  const d = b?.data, map = v => !!v && typeof v === 'object' && !Array.isArray(v), num = Number.isFinite;
  return b?.kind === 'math-helper-backup' && (b.version === 1 || b.version === 2) && num(b.at) && map(d) && map(b.ink) && ['log', 'past', 'read', 'plan', 'hints', 'days', 'courses', 'spent'].every(k => map(d[k]))
    && Object.values(d.log).every(t => Array.isArray(t) && t.every(x => ['O', 'X', 'H', 'V'].includes(x.r) && num(x.at)))
    && Object.entries(d.days).every(([k, v]) => /^\d{4}-\d\d-\d\d$/.test(k) && map(v.sets) && Object.values(v.sets).every(r => num(r.from) && num(r.to) && map(r.sum)))
    && (!d.quiz || Array.isArray(d.quiz.list) && d.quiz.list.every(q => Array.isArray(q.ids) && map(q.res) && map(q.why))) && (!d.old || map(d.old.marks) && map(d.old.seen) && isBase(d.old.base))
    && Object.values(b.ink).every(Array.isArray) && typeof d.note === 'string' && Object.values(d.spent).every(num)
    && Object.values(d.courses).every(c => num(c.round) && c.units.every(u => u.rounds.every(r => [...r.pages, ...r.essays].every(num))));
}
async function restoreBackup(file) {
  let b, ok = false;
  try { b = JSON.parse(await file.text()); b.data = fromOld(b.data); ok = validBackup(b); } catch (e) { /* 아래에서 안내 */ }
  if (!ok) return tell('백업 파일이 아니거나 내용이 깨져 있습니다. 기록은 그대로입니다.');
  if (!await ask(`<h2>${niceDate(b.at)} 백업으로 되살리기</h2><p>지금 이 패드의 O, X와 필기, 분량이 백업한 때의 것으로 바뀝니다. 그 뒤에 푼 기록은 사라집니다.</p>${BUTTONS}`)) return;
  b.data.courses = { ...S.courses, ...b.data.courses };  // 백업한 뒤에 넣은 문제집의 배분표는 남긴다
  for (const k of BACKUP) if (b.data[k] !== undefined) S[k] = b.data[k];  // 오답시험이 없던 때의 백업이면 지금 것을 둔다
  S.wait = {}; pressOld(S.log);
  await save(...BACKUP, 'wait');
  for (const k of await Store.keys()) if (String(k).startsWith('ink-') && !(k in b.ink)) await Store.del(k);
  for (const [k, v] of Object.entries(b.ink)) if (k.startsWith('ink-')) await Store.set(k, v);
  await tell('기록을 되살렸습니다.' + (S.books.length ? '' : ' 이제 문제집 파일을 넣어 주세요.'));
  location.reload();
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
  const set = view.name === 'set' && currentSet(), quiz = view.name === 'quiz' && quizOf(view.set);
  const old = ['.paper', 'aside', '.sheet'].map(s => $(s)?.scrollTop || 0), same = $('.work')?.dataset.set === view.set;
  $('#app').innerHTML = set ? setScreen(set) : quiz ? quizScreen(quiz) : homeScreen();
  document.body.className = set || quiz ? 'on-work' : 'on-home';
  if (quiz) mountCrops();
  if (!set && !quiz) return;
  if (same) ['.paper', 'aside', '.sheet'].forEach((s, i) => { if ($(s)) $(s).scrollTop = old[i]; });
  if (set) Ink.mount();
}

function go(name, set = null) {
  dropShots();
  Ink.reset();
  Object.assign(view, { name, set, fresh: {}, notes: {}, list: false, error: null, park: false, concept: null });
  if (name === 'set') pickTip(currentSet());
  render();
  scrollTo(0, 0);
  if (view.parent && !set) { loadAlbum(); loadProof(); }
  if (!set) return;
  const now = currentSet();
  if (now && !view.parent && newStamps(now).length) {  // 아이가 열어 보면 처음 화면의 알림을 지운다
    for (const x of newStamps(now)) S.log[x.id] = logOf(x).map(t => t.unseen ? { ...t, unseen: false } : t);
    save('log').catch(e => console.error('log', e));
  }
  if (now && !isDone(now)) track(now);
  return loadPhotos(set);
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
  view.parent = true; view.day = null; render(); $('.parent')?.scrollIntoView(); loadAlbum(); loadProof();
}

/* ---------- 문제집 넣기 ---------- */
function validBook(b) {
  const xy = v => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
  const placed = x => x.cells ? x.cells.length === CELLS && x.cells.every(xy) : xy(x.box);
  return b?.kind === 'math-helper-book' && (b.version === 2 || b.version === 3) && b.title && b.problems?.length && b.problems.every(p =>
    p.id && p.no && /^data:image\/(jpeg|png|webp);base64,/.test(b.pages[p.page]?.img || '') &&
    (p.parts ? (!p.cells || placed(p)) && p.parts.length && p.parts.every(x => x.id && x.name && x.a && placed(x)) : p.a && placed(p)));
}

/* 종이로 풀고 부모님이 채점한 결과를 담은 파일. marks는 문항 id마다 푼 차례대로 적은 O, X이고, begin은 그다음에 할 곳이다.
   이번 회차에 이미 표시가 있는 문제는 건너뛰므로 같은 파일을 두 번 넣어도 표시가 겹치지 않는다. */
const isPaper = d => d?.kind === 'math-helper-paper' && d.version === 1 && !!d.flow && Number.isFinite(d.at) && !!d.marks && Object.values(d.marks).every(m => /^X{0,4}[OX]$/.test(m));
async function addPaper(d) {
  const c = course(d.flow), who = c?.name || d.name || '';
  if (!c) return `${who} 문제집을 먼저 넣은 뒤 종이 기록 파일을 다시 넣어 주세요.`;
  if (c.round !== d.round) return `이 종이 기록은 ${who} ${d.round}차의 것인데 지금은 ${c.round}차라서 넣지 않았습니다.`;
  const all = new Map(daysOf(d.flow).flatMap(allItems).map(x => [x.id, x])), ids = Object.keys(d.marks), fit = ids.filter(id => all.has(id) && !tries(all.get(id)).length);
  for (const id of fit) S.log[id] = [...logOf({ id }), ...[...d.marks[id]].map((r, i) => ({ r, read: '', miss: '', at: d.at + i, paper: true, checked: true }))];
  const b = d.begin, now = c.begin?.round === c.round ? c.begin : null;
  if (b && (!now || b.unit > now.unit || (b.unit === now.unit && b.day > now.day))) S.courses[d.flow] = { ...c, begin: { round: c.round, unit: b.unit, day: b.day } };
  await save('log', 'courses');
  const none = ids.filter(id => !all.has(id)).length, kept = ids.length - fit.length - none;
  return [`${who} 종이 기록 ${fit.length}문제를 넣었습니다.`, kept ? `이미 표시가 있는 ${kept}문제는 그대로 두었습니다.` : '', none ? `문제집에 없는 ${none}문제는 넣지 못했습니다.` : '', `지금 할 곳은 ${nextSet(d.flow)?.name || '다음 차'}입니다.`].filter(Boolean).join(' ');
}

// auto: 저절로 받은 것. 물어보는 창을 띄우지 않고, 넣지 못하면 까닭을 담은 오류를 낸다.
async function addBooks(files, auto) {
  const added = [], bad = [], came = [], papers = [], pasts = [], had = S.courses;
  for (const file of files) {
    // 파일 하나에 문제집 하나가 있거나, 여러 문제집이 묶여 있다.
    let list = [], plan;
    try { const data = JSON.parse(await file.text()); if (isPaper(data)) { papers.push(data); continue; } if (isPast(data)) { pasts.push(data); continue; } plan = data?.schedule; list = data?.kind === 'math-helper-books' ? data.books : [data]; } catch (e) { /* 아래에서 안내 */ }
    if (!Array.isArray(list) || !list.length || !list.every(b => { try { return validBook(b); } catch (e) { return false; } })) { if (auto) throw new Error('kind'); bad.push(file.name); continue; }
    if (auto) {   // 아이가 푼 문제가 새 파일에 없으면 그 기록을 볼 수 없게 되므로 바꾸지 않는다
      const next = new Set(list.flatMap(b => b.problems).flatMap(p => [p.id, ...itemsOf(p).map(x => x.id)]));
      const gone = S.books.filter(b => b.problems.some(p => next.has(p.id))).flatMap(b => b.problems.filter(p => itemsOf(p).some(x => logOf(x).length && !next.has(x.id))).map(p => `${b.title} ${label(b, p.page)} ${p.no}번`));
      if (gone.length) throw Sync.wrong('gone', { gone });
    }
    for (const b of list) {
      // 같은 문제집을 다시 넣으면 기록은 두고 내용만 바꾼다. 빠진 쪽을 더하면 첫 문제가 달라질 수 있어 문항 id가 하나라도 겹치면 같은 책으로 본다.
      const ids = new Set(b.problems.map(p => p.id));
      S.books = [...S.books.filter(x => !x.problems.some(p => ids.has(p.id))), b];
      added.push(b);
    }
    if (plan?.units?.length) {
      // 부모님이 고친 분량과 지금 할 곳은 파일을 다시 넣어도 그대로 둔다.
      const cid = plan.id || MAIN, old = S.courses[cid];
      S.courses = { ...S.courses, [cid]: { name: plan.name || '만점왕', running: !!plan.running, units: old?.edited ? old.units : plan.units, edited: !!old?.edited, round: old?.round ?? plan.begin.round, begin: old?.begin ?? plan.begin, first: old?.first ?? (plan.begin.round - 1) * plan.units.length + plan.begin.unit, ...(plan.help ? { help: plan.help } : {}) } };
      came.push(cid);
    }
  }
  if (added.length) {
    S.books.sort((a, b) => a.title.localeCompare(b.title, 'ko', { numeric: true }));
    try { await save('books', 'courses'); } catch (e) {
      console.error(e); S.courses = had; S.books = (await Store.get('books') || []).filter(validBook); render();
      if (auto) throw Sync.wrong('save', { cause: e });
      return tell('패드에 저장할 자리가 모자랍니다. 자리를 비우고 다시 넣어 주세요.');
    }
    navigator.storage?.persist?.().catch(() => {});
  }
  const wrote = [];
  for (const d of pasts) wrote.push(await addPast(d));
  for (const d of papers) wrote.push(await addPaper(d));  // 함께 고른 문제집을 다 넣은 뒤에 적는다
  render();
  if (auto) return;
  tell([...added.map(b => `${b.title}: ${pagesOf(b).length}쪽, ${b.problems.length}문제`), added.length ? `문제집을 넣었습니다. ${came.some(course) ? `배분표도 들어 있습니다. 지금 할 곳은 ${came.filter(course).map(f => nextSet(f)?.name || '다음 차').join(', ')}입니다.` : '분량은 부모님 메뉴에서 정할 수 있습니다.'}` : '',
    ...wrote, bad.length ? `문제집 파일이 아니거나 내용이 빠져 있습니다: ${bad.join(', ')}` : ''].filter(Boolean).join('\n'));
}

// 지금까지의 O, X를 지난 회차로 넘기고 개념 읽기와 힌트를 처음으로 돌린다.
function clearFor(set) {
  for (const p of set.problems) {
    if (p.parts) S.past[p.id] = [...(S.past[p.id] || []), ...whole(p), ...newTests(p)];
    for (const x of itemsOf(p)) { S.past[x.id] = logOf(x).length; delete S.hints[x.id]; }
  }
  for (const id of set.reads) delete S.read[readKey(set, id)];
}

async function nextRound(flow) {
  const c = course(flow);
  if (view.busy || !c || nextSet(flow)) return;
  if (!await ask(`<h2>${courses().length > 1 ? esc(c.name) + ' ' : ''}${c.round + 1}차 시작하기</h2><p>1단원부터 모두 다시 풀어요. 전에 받은 O, X는 남아 있고 그다음 칸부터 표시해요.</p><div><button class="link" value="no">아니요</button><button class="sub" value="ok">시작하기</button></div>`)) return;
  for (const s of sets()) if (s.flow === flow) clearFor(s);
  c.round++;
  view.folds = {};
  await save('past', 'read', 'hints', 'courses'); go('home'); await keepShots();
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
  if (!S.key) { view.error = '부모님 메뉴에서 API 키를 먼저 넣어 주세요.'; view.park = true; return render(); }
  let lock;
  view.error = null; view.park = false; view.busy = '잠깐만 기다려 주세요';  // 두 번 눌러도 한 번만 한다
  try {
    try { lock = await navigator.wakeLock?.request('screen'); } catch (e) { /* 없어도 된다 */ }
    await job();
  } catch (e) {
    console.error(e.code || e.message, e.detail || '');
    view.error = MESSAGES[e.code] || MESSAGES[e.message] || MESSAGES.media;
    view.park = e instanceof Grader.GradeError;  // 사진은 괜찮은데 채점을 못 한 때는 맡기고 갈 수 있다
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

// picked: 저장된 사진이나 영상. 없으면 찍어 둔 사진을 채점한다. 채점에 실패하면 사진이 남아 다시 누를 수 있다.
function gradeFiles(picked) {
  const set = currentSet(), items = set ? toGrade(set) : [];
  if (!items.length) return;
  return work(async () => {
    view.fresh = {}; view.notes = {};
    view.parent = false;  // 채점한 뒤 아이가 볼 화면이므로 부모님 메뉴를 닫는다
    busy('사진을 살펴보고 있어요');
    if (picked) {
      const found = await Frames.extract(picked, p => { const el = $('.busy p'); if (el) el.textContent = `영상을 살펴보고 있어요 ${Math.round(p * 100)}%`; });
      view.shots.push(...found.map(f => shotOf(f, true)));
      await savePhotos(set.id);
    }
    if (view.shots.length > 16) throw new Error('toomany');
    const frames = await Promise.all(view.shots.map(frameOf));
    busy('채점하고 있어요. 1분쯤 걸려요');
    const res = await Grader.grade(S.key, frames, items.map(forAi), await refsFor(set, items)), at = Date.now();
    for (const r of res) {
      if (r.verdict === 'correct' || r.verdict === 'wrong') {
        S.log[r.id] = [...(S.log[r.id] || []), { r: r.verdict === 'correct' ? 'O' : 'X', read: r.read, miss: r.miss, at, ...(r.cause ? { cause: r.cause, kind: r.kind, why: r.why } : {}) }];
        view.fresh[r.id] = true;
      } else view.notes[r.id] = r.verdict;
    }
    flag(set);
    await save('log');
    delete S.wait[set.id]; await save('wait');
    dropShots(); await savePhotos(set.id);
    await Store.set('done/' + at, { name: set.name, frames }).catch(e => console.error('done', e));  // 부모님이 볼 사진
    await track(set);
    await keepShots(at, frames);
  });
}

// 힌트를 만들 때 아이의 풀이를 다시 볼 수 있도록, 힌트를 쓸 수 있는 문제의 마지막 장면만 남긴다.
async function keepShots(at, frames) {
  const need = new Set(sets().flatMap(s => allItems(s).filter(x => mayHint(s, x)).map(x => 'shot-' + wrongs(x).at(-1).at)));
  try {
    if (frames && need.has('shot-' + at)) await Store.set('shot-' + at, frames);
    for (const k of await Store.keys()) if (String(k).startsWith('shot-') && !need.has(k)) await Store.del(k);
    const live = new Set(sets().filter(s => !isDone(s)).map(s => 'photo/' + s.id));
    for (const q of S.quiz.list) if (!q.done) live.add('photo/quiz/' + q.day);
    for (const k of await Store.keys()) if (String(k).startsWith('photo/') && !live.has(k)) await Store.del(k);
    const proof = proofTimes();  // 요즘 도장을 찍은 문제와 함께 볼 문제의 사진은 7일이 지나도 남긴다
    for (const k of await Store.keys()) if (String(k).startsWith('done/') && !proof.has(+k.slice(5)) && Date.now() - k.slice(5) > KEEP_DAYS * 864e5) await Store.del(k);
  } catch (e) { console.error('shots', e); }
}

// 채점을 못 하면 사진을 맡겨 두고 다음 분량으로 간다.
async function park() {
  const set = currentSet();
  if (!set || view.busy || !view.shots.length) return;
  await savePhotos(set.id);
  if (view.error && !view.park) return;
  S.wait[set.id] = Date.now();
  await save('wait'); await track(set);
  const next = nextSet(set.flow);
  next && next.id !== set.id && !isParked(next) ? go('set', next.id) : go('home');
}
async function gradeLate(id) {
  await go('set', id);
  if (view.set === id && view.shots.length) return gradeFiles();
}

async function giveHint(id) {
  const set = currentSet(), x = set && allItems(set).find(y => y.id === id);
  if (!x || view.busy || !canHint(set, x)) return;
  if (!await ask(`<h2>${esc(x.name)} 힌트</h2><p>힌트가 ${hintsLeft(set, x.p.unit)}개 남았어요. 한 문제에 하나만 쓸 수 있고, 안 쓴 힌트는 ${laterDay(set)}에 쓸 수 있어요. 이 문제에 쓸까요?</p><div><button class="link" value="no">아니요</button><button class="sub" value="ok">힌트 쓰기</button></div>`)) return;
  return work(async () => {
    busy('풀이를 보고 힌트를 생각하고 있어요');
    const frames = await Store.get('shot-' + wrongs(x).at(-1).at) || [];
    const h = await Grader.hint(S.key, frames, forAi(x), await refsFor(set, [x]));
    S.hints[id] = { ...h, at: Date.now() };
    S.log[id] = [...logOf(x), { r: 'H', at: Date.now() }];
    S.spent[set.flow] = (S.spent[set.flow] || 0) + 1;
    view.fresh = { [id]: true };
    await save('hints', 'log', 'spent'); await track(set);
    await keepShots();
  });
}

// 풀이 영상은 출판사 화면을 새로 연다. 아이가 누른 순간에 열어야 막히지 않아서, 묻는 창의 단추가 곧 영상 주소다.
async function watchVideo(id) {
  const set = currentSet(), x = set && allItems(set).find(y => y.id === id);
  if (!x || view.busy || !canVideo(set, x)) return;
  const said = ask(`<h2>${esc(x.name)} 풀이 영상</h2><p>영상이 ${hintsLeft(set, 0, 'video')}개 남았어요. 안 쓴 영상은 다음 날에 쓸 수 있어요. 영상을 본 뒤에는 연습장에 혼자 다시 풀어요. 이 문제에 쓸까요?</p><div><button class="link" value="no">아니요</button><a class="sub" href="${esc(x.p.video)}" target="_blank" rel="noopener">영상 보기</a></div>`);
  $('#dlg a').addEventListener('click', () => setTimeout(() => $('#dlg').close('ok')));
  if (!await said) return;
  S.log[id] = [...logOf(x), { r: 'V', at: Date.now() }];
  S.spent[set.flow + '/video'] = (S.spent[set.flow + '/video'] || 0) + 1;
  view.fresh = { [id]: true };
  await save('log', 'spent'); await track(set); render();
}

async function fixMark(id, how) {
  const t = [...(S.log[id] || [])], mine = t.length > (S.past[id] || 0);  // 지난 회차의 표시는 고치지 않는다
  const h = t.findLastIndex(y => y.r === 'H'), v = t.findLastIndex(y => y.r === 'V'), flow = currentSet()?.flow;
  if (how === 'hint' || (how === 'del' && mine && t.at(-1).r === 'H')) {  // 힌트를 지우면 쓴 힌트를 돌려준다
    delete S.hints[id];
    if (h >= (S.past[id] || 0)) { t.splice(h, 1); S.spent[flow] = Math.max(0, (S.spent[flow] || 0) - 1); }
  }
  else if (how === 'video' || (how === 'del' && mine && t.at(-1).r === 'V')) {
    if (v >= (S.past[id] || 0)) { t.splice(v, 1); S.spent[flow + '/video'] = Math.max(0, (S.spent[flow + '/video'] || 0) - 1); }
  }
  else if (how === 'del') { if (mine) t.pop(); }
  else if (mine && !isAid(t.at(-1))) t[t.length - 1] = { ...t[t.length - 1], r: how, miss: '', ask: false, checked: true, ...(how === 'O' && t[t.length - 1].ask ? { read: '' } : {}) };
  else t.push({ r: how, read: '', at: Date.now(), checked: true });
  S.log[id] = t;
  if (currentSet()) flag(currentSet(), true);
  view.fresh = {};
  await save('log', 'hints', 'spent'); render();
}

// 아이가 채점을 확인해 달라고 하거나, 그 부탁을 거둔다. O, X는 부모님만 바꾼다.
async function askCheck(id) {
  const x = allItems(currentSet()).find(y => y.id === id), t = [...logOf(x)], last = t.at(-1);
  if (view.busy || !tries(x).length || last.r !== 'X' || last.checked) return;
  t[t.length - 1] = { ...last, ask: !last.ask };
  S.log[id] = t;
  await save('log'); track(currentSet()); render();
}

// 문제지에서 그 문제로 옮기고 자리를 잠깐 밝힌다.
function jump(id) {
  const set = currentSet(), x = allItems(set).find(y => y.id === id), fig = document.querySelector(`[data-page="${CSS.escape(x.p.page)}"]`);
  if (!fig) return;
  const at = pageAt(set.book, x.p.page), pg = at.book.pages[at.id], own = x.cells ? x.cells[0] : x.box, top = Math.min(own[1], x.p.cells?.[0][1] ?? own[1]);
  const paper = $('.paper'), inner = getComputedStyle(paper).overflowY === 'auto', r = fig.getBoundingClientRect();
  (inner ? paper : window).scrollBy({ top: r.top + top / pg.h * r.height - 110 - (inner ? paper.getBoundingClientRect().top : 0), behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
  $('.flash')?.remove();
  const f = document.createElement('i');
  f.className = 'flash'; f.style.top = `${(top - 34) / pg.h * 100}%`;
  f.addEventListener('animationend', () => f.remove());
  fig.append(f);
}

// 개념을 다 읽으면 첫 문제 쪽으로 옮겨 준다.
async function doneReading() {
  const set = currentSet();
  if (!set) return;
  for (const id of set.reads) S.read[readKey(set, id)] = Date.now();
  await save('read'); track(set); pickTip(set); render();
  const first = set.pages.find(id => !set.reads.includes(id));
  document.querySelector(`[data-page="${CSS.escape(first)}"]`)?.scrollIntoView();
}

/* ---------- 결과 모으기 ----------
   주마다 푼 것을 드라이브로 보낸다(sync.js). 연습장 사진과 필기, 이름, 전화번호는 보내지 않는다.
   tries: 푼 차례대로. nth는 그 문제를 이번 회차에 몇 번째 푼 것인지(1이 처음). quiz: 오답시험, days: 날짜마다 한 일 */
function results() {
  const out = {}, info = new Map(S.books.flatMap(b => b.problems.flatMap(p => itemsOf(p).map(x => [x.id, { book: b.title, page: label(b, p.page), no: p.no + (x.part ? ' ' + x.part : ''), title: p.title, level: p.level }]))));
  const weekOf = at => out[Sync.week(at)] ||= { kind: 'math-helper-result', version: 1, tries: [], quiz: [], days: {} };
  const keep = t => ({ r: t.r, at: t.at, read: t.read || undefined, miss: t.miss || undefined, cause: t.cause, kind: t.kind || undefined, why: t.why || undefined, ask: t.ask || undefined, checked: t.checked, paper: t.paper });
  for (const id of Object.keys(S.log).sort()) {
    const past = S.past[id] || 0; let n = 0;
    S.log[id].forEach((t, i, all) => {
      if (i === past || i && i < past && all[i - 1].r === 'O') n = 0;
      if (!isAid(t)) n++;
      weekOf(t.at).tries.push({ id, ...info.get(id), nth: n, ...keep(t) });
    });
  }
  for (const q of S.quiz.list) for (const [id, t] of Object.entries(q.res)) weekOf(new Date(q.day + 'T12:00')).quiz.push({ id, ...info.get(id), day: q.day, none: t.none || undefined, ...keep(t) });
  for (const [k, d] of Object.entries(S.days)) weekOf(new Date(k + 'T12:00')).days[k] = Object.values(d.sets).map(r => ({ name: r.name, range: r.range, from: r.from, to: r.to, done: !!r.sum?.done }));
  return out;
}

/* ---------- 누르기 ---------- */
document.addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (b?.dataset.day) { view.day = b.dataset.day; view.album = []; render(); return loadAlbum(); }
  if (b?.dataset.photo) return ask(`<img class="big" src="${view.album[b.dataset.photo].url}" alt="연습장 사진"><div><button class="sub" value="ok">닫기</button></div>`);
  if (b?.dataset.proof) return ask(`<img class="big" src="${view.proof[b.dataset.proof].url}" alt="연습장 사진"><div><button class="sub" value="ok">닫기</button></div>`);
  if (b?.dataset.late) return view.busy || gradeLate(b.dataset.late);
  if (!b || b.closest('dialog')) return;
  const d = b.dataset;
  if (d.open) return view.busy || go('set', d.open);
  if (d.quizopen) return view.busy || go('quiz', 'quiz/' + d.quizopen);
  if (d.whole) return showPage(d.whole);
  if (d.qfix) return fixQuiz(d.id, d.qfix);
  if (d.qjump) return document.querySelector(`[data-quiz="${CSS.escape(d.qjump)}"]`)?.scrollIntoView({ block: 'start' });
  if (d.fix === 'show') { const x = view.parent && allItems(currentSet()).find(y => y.id === d.id); return x && tell(`${x.name} 정답: ${x.a}`); }
  if (d.fix) return view.busy || fixMark(d.id, d.fix);
  if (d.unstamp) return unstamp(d.unstamp);
  if (d.hint) return giveHint(d.hint);
  if (d.video) return watchVideo(d.video);
  if (d.seen) return markSeen(d.seen);
  if (d.jump) return jump(d.jump);
  if (d.concept) { view.concept = { open: true, id: d.concept, picked: true }; render(); $('.sheet').scrollTop = 0; return; }
  if (d.ask) return askCheck(d.ask);
  if (d.drop) { dropShots(+d.drop); render(); return savePhotos(); }
  if (d.cut) return toggleCut(S.books[d.book], d.cut);
  switch (d.act) {
    case 'home': if (!view.busy) go('home'); break;
    case 'shoot': $('#shoot').click(); break;
    case 'grade': if (view.shots.length) view.name === 'quiz' ? gradeQuiz() : gradeFiles(); break;
    case 'giveup': giveUp(); break;
    case 'pick': $('#pick').click(); break;
    case 'park': park(); break;
    case 'backup': saveBackup(); break;
    case 'restore': $('#restore').click(); break;
    case 'list': view.list = !view.list; render(); break;
    case 'top': scrollTo({ top: 0, behavior: 'smooth' }); break;
    case 'again': startAgain(); break;
    case 'round': nextRound(d.flow); break;
    case 'read': doneReading(); break;
    case 'concept': toggleConcept(); break;
    case 'tip': S.tips.ok = !S.tips.ok; save('tips'); render(); break;
    case 'book': $('#book').click(); break;
    case 'parent': enterParent(); break;
    case 'leave': view.parent = false; render(); break;
  }
});
document.addEventListener('toggle', e => { const f = e.target.dataset?.fold; if (!f) return; const was = view.folds[f]; view.folds[f] = e.target.open; if (f === 'quiz' && e.target.open && !was) render(); }, true);  // 미리 보기는 열 때 고른다
document.addEventListener('change', e => {
  const d = e.target.dataset;
  if (d.begin) {
    const [unit, day] = e.target.value.split('/').map(Number);
    const c = S.courses[d.begin];
    c.begin = { round: c.round, unit, day }; c.first = Math.min(c.first ?? 0, (c.round - 1) * c.units.length + unit);
    return save('courses').then(render);
  }
  if (!d.essay) return;
  const b = S.books[d.book], essays = { ...planOf(b).essays };
  if (e.target.value) essays[d.essay] = e.target.value; else delete essays[d.essay];
  setPlan(b, { essays });
});
for (const id of ['shoot', 'pick', 'book', 'restore']) $('#' + id).addEventListener('change', e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  if (id === 'book') return addBooks(files);
  if (id === 'restore') return restoreBackup(files[0]);
  if (id === 'pick') return view.name === 'quiz' ? gradeQuiz(files) : gradeFiles(files);
  view.error = null;
  view.shots.push(...files.map(file => shotOf(file)));
  render(); savePhotos(); track(currentSet());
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
  if (e.target.id === 'noteform') { e.preventDefault(); S.note = $('#note').value.trim(); await save('note'); render(); return tell(S.note ? '한마디를 저장했습니다.' : '한마디를 지웠습니다.'); }
  if (e.target.id === 'phoneform') {
    e.preventDefault();
    const got = FOLKS.map(([k, who]) => [k, who, e.target.elements[k].value.replace(/[^\d+]/g, '')]);
    const bad = got.find(([, , n]) => n && !/^\+?\d{8,15}$/.test(n));
    if (bad) return tell(`${bad[1]} 전화번호를 다시 확인해 주세요.`);
    for (const [k, , n] of got) S[k] = n;
    await save(...got.map(g => g[0])); render();
    return tell(folks().length ? `${folks().map(f => f[1]).join(', ')} 번호를 저장했습니다. "시험 문자 열기"로 이 패드에서 문자가 되는지 확인해 주세요.` : '번호를 지웠습니다.');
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
    if (pressOld(S.log)) await save('log');
    if (!Object.keys(S.courses).length) {
      const [course, round, begin] = await Promise.all(['course', 'round', 'begin'].map(Store.get));
      if (course) { S.courses = fromOld({ course, round, begin }).courses; await save('courses'); }
    }
    Sync.start({ name: 'math-helper', files: ['만점왕6-2_전체.json', '쎈6-2_전체.json', '최상위5-2_전체.json', '최상위6-1_전체.json', '지난기록_12월29일_만점왕6-1추가.json'],
      report: results, calm: () => view.name === 'home' && !view.busy, put: f => addBooks([f], true) });
    render();
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = '<div class="home"><div class="hero"><h1>기록을 열 수 없어요</h1><p>브라우저의 비공개 모드를 끄고 다시 열어 주세요.</p></div></div>';
  }
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
