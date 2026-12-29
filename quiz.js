// 일요일 오답시험. 문제집을 모두 합쳐 최근 2주에서 15문제를 고른다.
// S.quiz: { start: 첫 시험 날, list: [{ day, at, ids: 문제 id들, why: 고른 까닭, res: 항목별 결과, done }] }
// S.old: 종이로 풀 때의 기록 { marks: 문제 id마다 'XXOT|OFT', seen: 문제 id마다 짐작한 푼 날, base: 책 제목마다 전에 푼 문제집의 이어지는 단원에서 틀린 문제의 비율(0~1) }. T는 오답시험에서 맞음, F는 틀림, |는 1차가 끝난 자리.
const QUIZ_SIZE = 15;
const QUIZ_DAYS = 14;     // 시험 보는 일요일부터 거꾸로 세는 날수
const QUIZ_AGAIN = 3;     // 오답시험에서 맞았어도 이만큼 틀렸던 문제는 다시 낼 수 있다
const QUIZ_AGAIN_MAX = 2; // 그런 문제를 한 시험에 넣는 수
const QUIZ_BASE = 0.3;    // 전에 푼 문제집의 기록이 점수에 드는 몫. 틀린 횟수로 정한 순서는 바꾸지 않는다
const QUIZ_WEAK = 0.35;   // 이만큼 틀렸던 단원이면 고른 까닭에 적는다
const LEVELS = { 'HIGH LEVEL': 1, 'C단계 응용 도전하기': 0.8, 'LEVEL UP TEST': 0.6, 'MATH TOPIC': 0.4 };

const midnight = at => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d; };
const sundayOf = at => { const d = midnight(at); d.setDate(d.getDate() - d.getDay()); return d; };                 // 그날이나 바로 앞의 일요일
const nextSunday = at => { const d = midnight(at); d.setDate(d.getDate() + (7 - d.getDay()) % 7); return d; };     // 그날이나 바로 뒤의 일요일
const count = (s, r) => [...s].filter(c => c === r).length;
const bookName = b => /^(개념책|실전책)/.test(b.title) ? '만점왕 ' + b.title.slice(0, 3) : b.title.split(' ')[0];

/* ---------- 결과와 칸의 표시 ---------- */
const quizNow = () => S.quiz.list.at(-1);
const quizOf = id => S.quiz.list.find(q => 'quiz/' + q.day === id);
// 문제의 시험 결과. 하위 문제는 모두 맞아야 맞은 것이다.
const testsOf = p => S.quiz.list.flatMap(q => { const rs = itemsOf(p).map(x => q.res[x.id]); return rs.every(Boolean) ? [{ r: rs.every(t => t.r === 'O') ? 'T' : 'F', at: Math.max(...rs.map(t => t.at)) }] : []; });
const testsOfItem = x => S.quiz.list.flatMap(q => q.res[x.id] ? [{ r: q.res[x.id].r === 'O' ? 'T' : 'F', at: q.res[x.id].at }] : []);
const withTests = x => [...logOf(x), ...testsOfItem(x)].sort((a, b) => a.at - b.at);
// 하위 문제가 있는 번호의 도장 칸에 아직 옮겨 적지 않은 시험 결과
const newTests = p => testsOf(p).map(t => t.r).slice((S.past[p.id] || []).filter(r => r === 'T' || r === 'F').length);

/* ---------- 문제 고르기 ---------- */
function pickQuiz(sunday) {
  const from = midnight(sunday); from.setDate(from.getDate() - QUIZ_DAYS);
  const since = +from, all = [];
  for (const b of S.books) {
    const rows = b.problems.map(p => {
      const old = S.old.marks[p.id] || '', logs = itemsOf(p).map(logOf);
      const first = [...old.split('|').filter(Boolean).map(s => s[0]), ...(logs.some(l => l.length) ? [logs.some(l => l[0]?.r === 'X') ? 'X' : 'O'] : [])];
      return { b, p, old, logs, first, known: first.length > 0, ever: count(old, 'X') + Math.max(0, ...logs.map(l => l.filter(t => t.r === 'X').length)) };
    });
    const rate = rs => { const k = rs.filter(r => r.known); return k.length ? k.filter(r => r.first.includes('X')).length / k.length : 0; }, unit = rate(rows), base = S.old.base?.[b.title] || 0;
    rows.forEach((r, i) => {
      const { p, old, logs } = r, xs = itemsOf(p), seen = S.old.seen[p.id] || 0, paper = seen >= since ? old.split('|').at(-1) : '';
      const recent = logs.map(l => l.filter(t => t.at >= since && t.r !== 'H')), last = testsOf(p).at(-1);
      const missedAt = Math.max(0, ...logs.flat().filter(t => t.r === 'X').map(t => t.at));
      const end = Math.max(old.lastIndexOf('T'), old.lastIndexOf('F')), oldPass = end >= 0 && old[end] === 'T' && end > old.lastIndexOf('X') && !old.slice(end).includes('|') && !missedAt;
      r.failed = last ? last.r === 'F' : end >= 0 && old[end] === 'F' && !missedAt;
      r.passed = last ? last.r === 'T' && last.at >= missedAt : oldPass;
      r.wrong = count(paper, 'X') + Math.max(0, ...recent.map(l => l.filter(t => t.r === 'X').length));
      r.busy = xs.some(x => tries(x).length && isOpen(x)) || (xs.some(x => tries(x).length) && xs.some(x => !tries(x).length));  // 아직 풀고 있는 문제
      r.fits = r.failed || !!paper || recent.some(l => l.length);
      r.at = Math.max(seen, ...logs.flat().map(t => t.at));
      r.near = rate(rows.slice(Math.max(0, i - 4), i + 5).filter(y => y !== r));
      r.hard = LEVELS[p.title] || 0;
      r.score = r.near * 0.4 + unit * 0.2 + r.hard * 0.2 + (r.ever ? 0.2 : 0) + base * QUIZ_BASE;
      r.weak = base >= QUIZ_WEAK;
    });
    all.push(...rows.filter(r => r.fits && !r.busy));
  }
  const sorted = (test, by) => all.filter(test).sort((a, b) => by(b) - by(a) || b.score - a.score || b.at - a.at);
  const out = [], add = (rs, why, max = QUIZ_SIZE) => { for (const r of rs.slice(0, max)) if (out.length < QUIZ_SIZE && !out.some(o => o.r === r)) out.push({ r, why: why(r) }); };
  add(sorted(r => r.failed, r => r.wrong), () => '지난 오답시험에서 틀림');
  add(sorted(r => !r.failed && !r.passed && r.wrong > 1, r => r.wrong), r => `${r.wrong}번 틀림`);
  add(sorted(r => !r.failed && r.passed && r.wrong >= QUIZ_AGAIN, r => r.wrong), r => `오답시험에서 맞았지만 ${r.wrong}번 틀렸던 문제`, QUIZ_AGAIN_MAX);
  add(sorted(r => !r.failed && !r.passed && r.wrong === 1, () => 0), () => '한 번 틀림');
  // 모자라면 맞은 문제로 채운다. 주변 문제를 자주 틀렸거나, 전에 틀린 적이 있거나, 어려운 단계인 것부터.
  add(sorted(r => !r.failed && !r.wrong, r => r.passed ? -1 : 0), r => '맞은 문제: ' + ([r.ever ? '전에 틀린 적이 있음' : '', r.near >= 0.3 ? '앞뒤 문제를 자주 틀림' : '', r.hard >= 0.6 ? '어려운 단계' : '', r.weak ? '전에 자주 틀린 단원' : ''].filter(Boolean).join(', ') || '다시 확인'));
  add(sorted(() => true, r => r.wrong), () => '오답시험에서 맞은 문제 다시 확인');
  return out.map(({ r, why }) => ({ id: r.p.id, why }));
}

const inBookOrder = picks => { const at = new Map(S.books.flatMap(b => b.problems).map((p, i) => [p.id, i])); return [...picks].sort((a, b) => at.get(a.id) - at.get(b.id)); };

// 일요일이 되면 시험을 만든다. 일요일에 앱을 안 열었으면 다음에 열 때 만든다. 하던 시험은 끝낼 때까지 둔다.
function quizTick(now = Date.now()) {
  if (!S.quiz.start) { S.quiz.start = dayKey(nextSunday(now)); save('quiz').catch(e => console.error('quiz', e)); }
  const sunday = sundayOf(now), day = dayKey(sunday), last = quizNow();
  if (!S.books.length || day < S.quiz.start || last && last.day >= day || last && !last.done && Object.keys(last.res).length) return;
  const picks = inBookOrder(pickQuiz(sunday));
  if (!picks.length) return;
  const q = { day, at: now, ids: picks.map(p => p.id), why: Object.fromEntries(picks.map(p => [p.id, p.why])), res: {}, done: 0 };
  S.quiz.list = [...S.quiz.list.filter(x => x.done || Object.keys(x.res).length), q];
  save('quiz').catch(e => console.error('quiz', e));
}

// 시험을 분량처럼 다룬다. 문제 번호는 시험 번호(1, 2, 3…)다.
function quizSet(q) {
  const problems = q.ids.flatMap((id, i) => {
    const b = S.books.find(y => y.problems.some(p => p.id === id)), p = b?.problems.find(y => y.id === id);
    return p ? [{ ...p, page: bookKey(b) + '/' + p.page, pageLabel: `${bookName(b)} ${label(b, p.page)}`, name: `${i + 1}` }] : [];
  });
  return { id: 'quiz/' + q.day, name: '오답시험', book: S.books[0], problems };
}
const quizItems = q => allItems(quizSet(q));
const quizName = x => `${x.p.name}번${x.part ? ' ' + x.part : ''}`;  // 1번, 1번 (2)
const quizLeft = q => quizItems(q).filter(x => !q.res[x.id]);
const quizScore = q => { const ps = quizSet(q).problems, bad = ps.filter(p => itemsOf(p).some(x => q.res[x.id]?.r === 'X')); return { total: ps.length, ok: ps.filter(p => itemsOf(p).every(x => q.res[x.id]?.r === 'O')).length, bad }; };

/* ---------- 문제만 잘라 보이기 ----------
   번호의 자리로 문제의 테두리를 짐작한다. 도장 자리의 빨강과 파랑은 지워서 전에 몇 번 틀렸는지 보이지 않게 한다. */
function cropBox(b, p) {
  const pg = b.pages[p.page], mine = numberAt(p), rest = b.problems.filter(y => y.page === p.page && y.id !== p.id).map(y => ({ y, n: numberAt(y) }));
  const topOf = ({ y, n }) => Math.min(n[1], ...(y.cells ? y.cells.map(c => c[1] - 34) : []));
  const below = rest.filter(o => o.n[1] > mine[1] + 20 && Math.abs(o.n[0] - mine[0]) < 160).map(topOf);
  const top = Math.max(0, mine[1] - 26), bottom = Math.max(top + 120, Math.min(pg.h * 0.96, ...below.map(y => y - 8)));
  // 오른쪽 단에 나란히 있는 문제가 있으면 그 앞에서 자른다.
  const right = rest.filter(o => o.n[0] > mine[0] + 300 && o.n[1] < bottom - 40 && !rest.some(z => z !== o && z.n[1] > o.n[1] + 20 && z.n[1] <= mine[1] + 10 && Math.abs(z.n[0] - o.n[0]) < 160)).map(o => Math.min(o.n[0], o.y.cells?.[0][0] - 34 || o.n[0]));
  const left = Math.max(0, mine[0] - 24);
  return { left, top, width: Math.max(300, Math.min(pg.w, ...right.map(x => x - 14)) - left), height: bottom - top };
}
async function cropUrl(id) {
  const b = S.books.find(y => y.problems.some(p => p.id === id)), p = b.problems.find(y => y.id === id), im = new Image(), box = cropBox(b, p);
  im.src = b.pages[p.page].img; await im.decode();
  const c = document.createElement('canvas'); c.width = Math.round(box.width); c.height = Math.round(box.height);
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, -box.left, -box.top);
  for (const y of b.problems.filter(y => y.page === p.page && y.cells)) {
    const xs = y.cells.map(q => q[0]), ys = y.cells.map(q => q[1]), wide = y.id === p.id ? 330 : 45;  // 왼쪽에 먼저 찍은 도장까지
    const x0 = Math.max(0, Math.round(Math.min(...xs) - wide - box.left)), y0 = Math.max(0, Math.round(Math.min(...ys) - 75 - box.top));
    const w = Math.min(c.width, Math.round(Math.max(...xs) + 190 - box.left)) - x0, h = Math.min(c.height, Math.round(Math.max(...ys) + 80 - box.top)) - y0;
    if (w <= 0 || h <= 0) continue;
    const d = g.getImageData(x0, y0, w, h), a = d.data;
    for (let i = 0; i < a.length; i += 4) {
      const [r, gr, bl] = [a[i], a[i + 1], a[i + 2]];
      if ((r - gr > 28 && r - bl > 18 && r > 120) || (bl - r > 28 && bl > 90)) a[i] = a[i + 1] = a[i + 2] = 255;
    }
    g.putImageData(d, x0, y0);
  }
  return new Promise(ok => c.toBlob(f => ok(URL.createObjectURL(f)), 'image/png'));
}
const crops = {};
async function mountCrops() {
  for (const el of document.querySelectorAll('img[data-crop]:not([src])')) {
    try { crops[el.dataset.crop] ||= cropUrl(el.dataset.crop); el.src = await crops[el.dataset.crop]; } catch (e) { console.error('crop', e); }
  }
}
function showPage(id) {
  const b = S.books.find(y => y.problems.some(p => p.id === id)), p = b.problems.find(y => y.id === id);
  return ask(`<p>${esc(bookName(b))} ${esc(label(b, p.page))} ${esc(p.no)}번</p><img class="big whole" src="${esc(b.pages[p.page].img)}" alt="문제집 쪽 전체"><div><button class="sub" value="ok">닫기</button></div>`);
}

/* ---------- 시험 화면 ---------- */
function quizRow(q, x) {
  const t = q.res[x.id], note = view.notes[x.id], id = esc(x.id), msg = [];
  if (!t && note) msg.push({ not_found: '사진에서 못 찾았어요.', other_problem: '다른 문제를 푼 것 같아요. 시험 번호를 확인해요.', unreadable: '글씨가 잘 안 보였어요.' }[note] + ' 다시 찍어 주세요.');
  if (t?.none) msg.push('못 푼 문제예요.');
  if (t?.r === 'X' && t.miss) msg.push(`다시 볼 곳: ${t.miss}`);
  if (t?.read) msg.push(`읽은 답: ${t.read}`);
  if (view.parent) msg.push(`${x.p.pageLabel} ${x.p.no}번 · ${q.why[x.p.id] || ''}`, ...(CAUSES[t?.cause] ? [`${CAUSES[t.cause]}${t.why ? ` (${t.why})` : ''}`] : []));
  const fix = view.parent ? `<div class="fix"><button data-qfix="O" data-id="${id}">맞음으로</button><button data-qfix="X" data-id="${id}">틀림으로</button>${t ? `<button data-qfix="del" data-id="${id}">결과 지우기</button>` : ''}<button data-qfix="show" data-id="${id}">정답 보기</button></div>` : '';
  return `<li><button class="num" data-qjump="${esc(x.p.id)}">${esc(quizName(x))}</button><b class="result ${t ? t.r.toLowerCase() : ''}">${t ? t.r === 'O' ? '맞음' : '틀림' : ''}</b>${msg.length ? `<p>${esc(msg.join('\n'))}</p>` : ''}${fix}</li>`;
}
function quizGuide(q, left) {
  const { total, ok, bad } = quizScore(q), begun = Object.keys(q.res).length;
  if (!left.length) return `<h2>${total}문제 중 ${ok}문제 맞았어요!</h2>${bad.length ? `<p class="names">틀린 문제: ${bad.map(p => p.name).join(', ')}번</p><p>연습장에 다시 풀어 보고, 엄마에게 어떻게 풀었는지 설명해요.</p>` : '<p>모두 맞았어요. 정말 잘했어요!</p>'}${smsLink()}`;
  if (begun) return `<h2>다시 찍을 문제 ${left.length}개</h2><p class="names">${left.map(x => esc(quizName(x))).join(', ')}</p><p>아직 채점되지 않았어요. 시험 번호가 잘 보이게 찍어요.</p>`;
  return `<h2>오답시험 ${total}문제</h2><p>연습장에 <strong>시험 번호(1~${total})</strong>를 쓰고 풀어요. (1), (2)가 있으면 그것도 써요. 서술형은 풀이 과정도 써요.</p><p>문제가 잘려 보이면 "쪽 전체 보기"를 눌러요. 다 풀면 사진을 찍어요.</p>`;
}
function quizScreen(q) {
  const set = quizSet(q), left = quizLeft(q), xs = quizItems(q);
  const actions = view.busy ? `<div class="busy" role="status"><span></span><p>${esc(view.busy)}</p></div>`
    : `${view.error ? `<p class="err" role="alert">${esc(view.error)}</p>` : ''}${!left.length ? '' : view.shots.length ? shotsView() : '<button class="main" data-act="shoot">연습장 찍기</button><button class="sub" data-act="pick">찍어 둔 사진 올리기</button>'}
      ${left.length && Object.keys(q.res).length && !view.shots.length ? '<button class="link" data-act="giveup">남은 문제는 못 풀었어요</button>' : ''}`;
  return `<div class="work" data-set="${esc(set.id)}">
    <div class="paper">${set.problems.map(p => `<figure class="crop" data-quiz="${esc(p.id)}"><figcaption><b>${esc(p.name)}번</b>${p.essay ? '<span>서술형</span>' : ''}<button class="link" data-whole="${esc(p.id)}">쪽 전체 보기</button></figcaption><img data-crop="${esc(p.id)}" alt="${esc(p.name)}번 문제"></figure>`).join('')}<button class="sub up" data-act="top">맨 위로</button></div>
    <aside><header><button class="back" data-act="home">처음으로</button><span>${esc(dayName(q.day))} 오답시험</span></header>
      <div class="todo">${quizGuide(q, left)}${actions}</div><div class="list">${Object.keys(q.res).length || view.parent ? `<ol>${xs.map(x => quizRow(q, x)).join('')}</ol>` : ''}</div></aside></div>`;
}

/* ---------- 처음 화면과 부모님 메뉴 ---------- */
function quizCard() {
  const q = quizNow();
  if (!q || q.done && !isToday(q.done)) return '';
  const { total, ok } = quizScore(q), left = quizLeft(q).length;
  return `<div class="picks quiz"><div><h2>오답시험${q.done ? ' <small>끝!</small>' : ''}</h2><p>${q.done ? `${total}문제 중 ${ok}문제 맞았어요.` : Object.keys(q.res).length ? `${left}개를 더 채점해야 해요.` : `최근에 푼 문제에서 고른 ${total}문제예요.`}</p>
    <button class="main" data-quizopen="${esc(q.day)}">${q.done ? '결과 보기' : Object.keys(q.res).length ? '이어서 하기' : '시험 보기'}</button></div></div>`;
}
const quizNames = (ids, why) => ids.map((id, i) => { const b = S.books.find(y => y.problems.some(p => p.id === id)), p = b?.problems.find(y => y.id === id); return p ? `<p>${i + 1}. ${esc(bookName(b))} ${esc(label(b, p.page))} ${esc(p.no)}번 <small>${esc(why[id] || '')}</small></p>` : ''; }).join('');
function quizParent() {
  const list = [...S.quiz.list].reverse().slice(0, 4), last = quizNow(), made = Object.keys(S.old.marks).length;
  if (!S.books.length) return '';
  const next = last && !last.done ? null : [nextSunday(Date.now()), new Date(S.quiz.start + 'T00:00')].reduce((a, b) => a > b ? a : b);
  if (next && last && dayKey(next) <= last.day) next.setDate(next.getDate() + 7);
  const picks = next && view.folds.quiz ? inBookOrder(pickQuiz(next)) : [];
  return `<h3>오답시험</h3><p>일요일마다 문제집을 모두 합쳐 최근 ${QUIZ_DAYS / 7}주에서 ${QUIZ_SIZE}문제를 고릅니다. 지난 오답시험에서 틀린 문제, 여러 번 틀린 문제, 한 번 틀린 문제 순이고 모자라면 맞은 문제로 채웁니다.${made ? ` 종이로 푼 기록 ${made}문제도 함께 봅니다.` : ''}${S.old.base ? ' 전에 푼 문제집에서 자주 틀린 단원과 이어지는 문제를 조금 더 먼저 고릅니다.' : ''}</p>
    ${list.map(q => { const { total, ok, bad } = quizScore(q); return `<div class="did"><b>${esc(dayName(q.day))} · ${q.done ? `${total}문제 중 ${ok}문제 맞음` : Object.keys(q.res).length ? '하는 중' : '아직 안 봄'}</b>${bad.map(p => `<p>${esc(p.name)}번 틀림: ${esc(p.pageLabel)} ${esc(p.no)}번</p>`).join('')}<button class="sub" data-quizopen="${esc(q.day)}">열어 보기</button></div>`; }).join('')}
    ${next ? `<details class="plan" data-fold="quiz" ${view.folds.quiz ? 'open' : ''}><summary><b>${esc(dayName(dayKey(next)))} 시험 문제 미리 보기</b><small>그날까지 푼 결과에 따라 바뀝니다</small></summary>${quizNames(picks.map(p => p.id), Object.fromEntries(picks.map(p => [p.id, p.why])))}</details>` : ''}`;
}

/* ---------- 채점 ---------- */
const QUIZ_RULE = '이번 풀이는 여러 문제집에서 고른 오답시험이다. 아이는 연습장에 문제집의 번호가 아니라 "시험 번호"를 썼다. 장면에서는 시험 번호로 풀이를 찾고, 문제의 내용은 항목에 적힌 문제집 쪽 그림에서 그 문제집 번호로 찾아 읽는다. 쪽수를 쓰지 않은 것은 문제 삼지 않는다.';
const quizAi = x => ({ ...forAi(x), label: `시험 ${quizName(x)} = ${x.p.pageLabel}의 ${x.p.no}번${x.part ? ' ' + x.part : ''}`, wrongs: [] });

async function quizSave(q) {
  q.done = quizLeft(q).length ? 0 : q.done || Date.now();
  await save('quiz');
}
function trackQuiz(q) {
  const now = Date.now(), { total, ok, bad } = quizScore(q), day = S.days[dayKey(now)] ||= { sets: {} }, r = day.sets['quiz/' + q.day] ||= { name: '오답시험', range: `${total}문제`, from: now };
  r.to = now; r.sum = { quiz: true, total, once: ok, fixed: 0, done: !!q.done, parked: false, begun: Object.keys(q.res).length > 0, bad: bad.map(p => `${p.name}번(${p.pageLabel} ${p.no}번)`) };
  return save('days').catch(e => console.error('days', e));
}
function gradeQuiz(picked) {
  const q = quizOf(view.set), items = q ? quizLeft(q) : [];
  if (!items.length) return;
  return work(async () => {
    view.notes = {}; view.parent = false;
    busy('사진을 살펴보고 있어요');
    if (picked) { view.shots.push(...(await Frames.extract(picked, () => {})).map(f => shotOf(f, true))); await savePhotos(view.set); }
    if (view.shots.length > 16) throw new Error('toomany');
    const frames = await Promise.all(view.shots.map(frameOf)), set = quizSet(q);
    busy('채점하고 있어요. 1분쯤 걸려요');
    const res = await Grader.grade(S.key, frames, items.map(quizAi), await refsFor(set, items), QUIZ_RULE), at = Date.now();
    for (const r of res) {
      if (r.verdict === 'correct' || r.verdict === 'wrong') q.res[r.id] = { r: r.verdict === 'correct' ? 'O' : 'X', read: r.read, miss: r.miss, at, ...(r.cause ? { cause: r.cause, why: r.why } : {}) };
      else view.notes[r.id] = r.verdict;
    }
    await quizSave(q);
    dropShots(); await savePhotos(view.set);
    await Store.set('done/' + at, { name: '오답시험', frames }).catch(e => console.error('done', e));
    await trackQuiz(q); await keepShots();
  });
}
async function giveUp() {
  const q = quizOf(view.set), left = q ? quizLeft(q) : [];
  if (view.busy || !left.length) return;
  if (!await ask(`<h2>시험 끝내기</h2><p>${left.map(x => esc(quizName(x))).join(', ')}은 못 푼 문제로 하고 시험을 끝낼까요?</p><div><button class="link" value="no">아니요</button><button class="sub" value="ok">끝내기</button></div>`)) return;
  for (const x of left) q.res[x.id] = { r: 'X', read: '', miss: '', at: Date.now(), none: true };
  view.notes = {};
  await quizSave(q); await trackQuiz(q); render();
}
async function fixQuiz(id, how) {
  const q = quizOf(view.set), x = q && quizItems(q).find(y => y.id === id);
  if (!view.parent || view.busy || !x) return;
  if (how === 'show') return tell(`${quizName(x)} 정답: ${x.a}`);
  if (how === 'del') delete q.res[id];
  else q.res[id] = { read: '', miss: '', at: Date.now(), ...q.res[id], r: how, none: false, checked: true };
  await quizSave(q); render();
}

/* ---------- 종이로 푼 지난 기록 넣기 ---------- */
const isBase = b => b === undefined || !!b && typeof b === 'object' && !Array.isArray(b) && Object.values(b).every(v => Number.isFinite(v) && v >= 0 && v <= 1);
const isPast = d => d?.kind === 'math-helper-past' && d.version === 1 && !!d.marks && !!d.seen && Object.values(d.marks).every(m => /^[OXHTF|]+$/.test(m)) && Object.values(d.seen).every(Number.isFinite) && isBase(d.base);
async function addPast(d) {
  S.old = { marks: { ...S.old.marks, ...d.marks }, seen: { ...S.old.seen, ...d.seen }, base: { ...S.old.base, ...d.base } };
  await save('old');
  return `지난 기록 ${Object.keys(d.marks).length}문제${d.base ? '와 전에 약했던 단원을' : '를'} 넣었습니다. 오답시험을 고를 때 씁니다.`;
}
