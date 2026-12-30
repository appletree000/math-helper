// Claude API로 채점하고 힌트를 만든다.
const Grader = (() => {
  const API = 'https://api.anthropic.com/v1/';
  const MODEL = 'claude-opus-5-6';

  const headers = key => ({
    'content-type': 'application/json',
    'x-api-key': key,
    'anthropic-version': '2026-10-21',
    'anthropic-dangerous-direct-browser-access': 'true'
  });

  class GradeError extends Error {
    constructor(code, detail) { super(code); this.code = code; this.detail = detail || ''; }
  }

  function codeFor(status, message) {
    if (/credit balance/i.test(message)) return 'credit';
    if (status === 401 || status === 403) return 'key';
    if (status === 429) return 'busy';
    if (status >= 500) return 'busy';
    return 'request';
  }

  async function post(path, key, init) {
    let r;
    try { r = await fetch(API + path, { ...init, headers: headers(key) }); }
    catch (e) { throw new GradeError(e.name === 'AbortError' ? 'timeout' : 'offline'); }
    if (!r.ok) {
      let m = '';
      try { m = (await r.json()).error?.message || ''; } catch (e) { /* 본문 없음 */ }
      throw new GradeError(codeFor(r.status, m), r.status + ' ' + m);
    }
    return r;
  }

  const checkKey = async key => { await post('models/' + MODEL, key, { method: 'GET' }); };

  const b64 = blob => new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result.split(',')[1]);
    r.onerror = no;
    r.readAsDataURL(blob);
  });

  async function readStream(res) {
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '', text = '', stop = null;
    for (;;) {
      let step;
      try { step = await reader.read(); } catch (e) { throw new GradeError(e.name === 'AbortError' ? 'timeout' : 'offline'); }
      if (step.done) break;
      buf += dec.decode(step.value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const ev = JSON.parse(line.slice(5));
        if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') text += ev.delta.text;
        else if (ev.type === 'message_delta') stop = ev.delta.stop_reason || stop;
        else if (ev.type === 'error') throw new GradeError('busy', ev.error?.message);
      }
    }
    return { text, stop };
  }

  // 장면들과 지시문을 보내고 정해진 모양의 JSON을 받는다.
  async function askJson(key, blobs, prompt, properties, refs = []) {
    const content = [];
    for (const r of refs) {
      const [, type, data] = r.url.match(/^data:(image\/\w+);base64,(.+)$/);
      content.push({ type: 'text', text: r.text });
      content.push({ type: 'image', source: { type: 'base64', media_type: type, data } });
    }
    for (const [i, b] of blobs.entries()) {
      content.push({ type: 'text', text: `장면 ${i + 1}:` });
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await b64(b) } });
    }
    content.push({ type: 'text', text: prompt });
    const schema = { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 300000);
    try {
      const res = await post('messages', key, {
        method: 'POST', signal: ctl.signal,
        body: JSON.stringify({
          model: MODEL, max_tokens: 32000, stream: true,
          output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
          messages: [{ role: 'user', content }]
        })
      });
      const { text, stop } = await readStream(res);
      if (stop !== 'end_turn') throw new GradeError('answer', 'stop: ' + stop);
      try { return JSON.parse(text); } catch (e) { throw new GradeError('answer', 'json'); }
    } finally { clearTimeout(timer); }
  }

  const SCENES = '"장면"이라고 적힌 이미지들은 아이가 연습장에 손으로 푼 풀이를 찍은 사진이거나 동영상에서 뽑은 장면이고, 찍은 순서대로 있다. 같은 쪽이 여러 장면에 나올 수 있고, 옆으로 돌아가 있거나 일부만 보일 수 있다. 여러 장면을 합쳐서 읽어라.';
  const BOOK = '"문제집 N쪽 그림"은 인쇄된 문제집이다. 문제의 내용과 보기, 그림은 여기서 읽는다. 거기에 인쇄된 글과 수는 아이의 답이 아니고, 빨간 O, X는 전에 채점한 표시이니 무시한다. "정답 그림"은 답지에서 잘라 낸 것이라 옆 문제의 일부가 함께 보일 수 있다. 아이의 답은 "장면" 이미지에서만 찾는다.';

  // 틀린 까닭의 자세한 종류: [큰 까닭, 부모님께 보일 이름]. 저장된 기록에 쓰이므로 이름표(왼쪽)는 바꾸지 않는다.
  const KINDS = {
    sum: ['calc', '덧셈, 뺄셈 실수'], times: ['calc', '곱셈, 나눗셈 실수'], point: ['calc', '소수점 자리 실수'], zero: ['calc', '자릿값이나 0 실수'], frac: ['calc', '약분, 통분 실수'],
    copy: ['read', '수를 잘못 옮김'], cond: ['read', '조건을 놓침'], asked: ['read', '묻는 것과 다른 답'],
    way: ['other', '식이나 푸는 방법이 다름'], idea: ['other', '개념을 헷갈림'], part: ['other', '끝까지 풀지 않음'],
    nowork: ['unknown', '풀이가 안 보임'], unsure: ['unknown', '까닭이 분명하지 않음']
  };

  const RULES = `너는 초등학교 6학년 수학 문제집을 채점하는 꼼꼼한 채점자다.
${SCENES}
${BOOK}

채점할 항목과 답지의 정답은 아래에 있다. 아래 항목만 채점한다. (1), (2)처럼 하위 문제가 있으면 하위 문제마다 항목이 따로 있다. 서로 영향을 주지 않게 하나씩 따로 판정한다.

판정 방법
- 먼저 아이가 쓴 문제 번호와 하위 번호를 찾고, 그 항목의 최종 답을 보이는 그대로 읽는다. 정답에 맞추어 짐작해서 읽지 않는다.
- 아이가 하위 번호를 안 쓰고 답만 차례로 썼으면, 문제의 순서대로 하위 문제의 답으로 읽는다. 어느 하위 문제의 답인지 알 수 없으면 unreadable로 한다.
- correct: 답이 정답과 같다. 단위(cm, 배)를 빠뜨렸거나, 3.14와 3.140처럼 값이 같거나, ㉠을 ㄱ으로 쓴 것처럼 표기만 다르면 정답으로 본다.
- wrong: 답이 분명히 보이고 정답과 다르다. 한 항목에 빈칸이 여럿이면 모두 맞아야 correct이다. 그 문제의 풀이 전체가 분명히 보이는데 이 항목만 쓰지 않은 것이 확실한 때도 wrong이다.
- unreadable: 문제 번호는 보이지만 답이 흐리거나 잘려서 확실히 읽을 수 없다.
- not_found: 어느 장면에서도 그 항목의 풀이를 찾을 수 없다.
- other_problem: 번호는 같지만 다른 쪽의 문제를 푼 것이다. 풀이에 나온 수, 이름, 단위, 묻는 것이 이 문제와 전혀 맞지 않을 때만 고른다. 이 문제의 수를 한두 개 잘못 옮겼거나 계산이나 식이 틀린 것은 wrong이다.
- 확실하지 않으면 wrong으로 하지 말고 unreadable로 한다.
- 연습장에 빨간 펜으로 된 동그라미, 빗금, 세모, 밑줄은 전에 어른이 채점한 표시이다. 판정의 근거로 쓰지 말고 아이가 쓴 답만 보고 새로 판정한다.
- 줄을 긋거나 까맣게 칠해 지운 것은 답으로 읽지 않는다. 여백의 낱개 계산은 연습이므로 답으로 읽지 않는다.
- 고쳐 쓴 답이 있으면 고친 답을 채점한다. 같은 번호의 풀이가 두 번 있으면 나중에 다시 푼 것을 채점한다.
- 같은 번호가 여러 쪽에 있을 수 있다. 아이가 쓴 쪽수로 구분하고, 어느 쪽 문제인지 알 수 없으면 unreadable로 한다.
- 정답에 (예시)가 있으면 답지와 똑같지 않아도 문제의 조건에 맞고 수학적으로 옳으면 correct이다. 괄호 안에 (=17/7)처럼 적힌 것은 같은 값의 다른 표현이다. 대분수, 가분수, 약분하지 않은 분수는 값이 같으면 정답으로 본다. 문제에서 기약분수나 대분수로 쓰라고 한 때만 그 모양을 따진다.
- 정답이 "이해하기"부터 "되돌아보기"까지 나뉘거나 (1), (2)로 나뉜 항목은 문제집 그림에서 같은 이름의 칸을 찾아 무엇을 쓰는 자리인지 확인한다. "/"는 빈칸이나 줄을 나눈 표시이고, 쉼표로 나눈 답은 순서대로이다. 모두 고르는 문제는 순서가 달라도 된다.
- 선으로 잇는 문제는 어느 것끼리 이었는지를 본다. 아이가 기호나 낱말로 짝을 적었어도 짝이 맞으면 correct이다. ○표를 하는 문제도 고른 것을 글로 적었으면 그것으로 채점한다.
- 정답 그림이 있는 항목은 아이가 그린 그림의 칸 배치나 모양이 정답 그림과 같은지 한 칸씩 비교한다. 선이 비뚤거나 칠이 고르지 않은 것은 상관없다. 그림이 흐려 비교할 수 없으면 unreadable로 한다.
- 서술형이 아닌 항목은 풀이 과정을 채점하지 않고 최종 답만 채점한다.
- [서술형] 표시가 있는 항목은 아이가 쓴 문장도 채점한다. 답지의 문장은 예시이므로 뜻이 맞으면 표현이 달라도 정답이다. 맞춤법, 말투, 문장 길이는 감점하지 않는다. 채점 메모에서 요구하는 내용을 빠뜨렸거나, 내용이 수학적으로 틀렸거나, 문제와 상관없는 말이면 wrong이다.

read에는 아이가 쓴 최종 답을 읽은 그대로 짧게 적는다. 읽을 수 없거나 못 찾았으면 빈 문자열로 둔다.
miss에는 서술형 항목이 wrong일 때만 무엇이 모자란지 짧게 적는다. 예: "안 씀", "고른 까닭이 없음". 그 밖에는 빈 문자열로 둔다.
read와 miss는 아이에게 보인다. 아이는 틀린 문제를 다시 풀어야 하므로 정답이나 힌트, 맞는 답과 비교한 말을 절대 적지 않는다. read에는 틀린 답도 아이가 쓴 그대로만 적는다.
cause에는 판정을 마친 뒤, wrong인 항목의 틀린 까닭을 아이의 풀이 과정에서 찾아 하나만 고른다. 까닭을 찾느라 판정을 바꾸지 않는다. 이때만 여백의 계산도 함께 본다.
- calc: 푸는 방법과 식은 맞는데 더하기, 빼기, 곱하기, 나누기, 약분, 소수점 같은 단순 계산이 틀렸다.
- read: 문제를 제대로 읽지 않았다. 문제의 수나 조건을 잘못 옮겼거나 빠뜨렸거나, 묻는 것과 다른 것을 답했다.
- other: 푸는 방법이나 개념을 잘못 알았거나 그 밖의 까닭이다.
- unknown: 풀이 과정이 보이지 않거나 까닭이 확실하지 않다. 짐작해서 calc나 read, other로 하지 않는다. 다만 풀이가 보이면 식을 한 줄씩 따라가며 처음 어긋난 곳을 찾아본 뒤에 고른다.
- none: wrong이 아닌 항목이다.
kind에는 고른 cause에 딸린 자세한 종류를 하나만 고른다.
- calc이면: sum(덧셈, 뺄셈, 받아올림, 받아내림), times(곱셈, 나눗셈), point(소수점을 빠뜨리거나 잘못 찍음), zero(몫이나 곱의 0을 빠뜨리거나 더 씀, 자리를 밀려 씀), frac(약분, 통분)
- read이면: copy(문제나 풀이의 수를 잘못 옮겨 씀), cond(조건을 놓치거나 다르게 읽음), asked(묻는 것과 다른 것을 답함)
- other이면: way(식을 잘못 세우거나 푸는 방법이 다름), idea(개념이나 낱말의 뜻을 잘못 앎), part(맞게 풀다가 멈추거나 일부만 답함)
- unknown이면: nowork(답만 있고 풀이가 보이지 않음), unsure(풀이는 보이지만 까닭이 분명하지 않음)
- none이면: none
why에는 wrong인 항목마다 풀이의 어디에서 어긋났는지 부모님이 볼 수 있게 한 문장으로 짧게 적는다. unknown이면 무엇이 보이지 않거나 분명하지 않은지 적고, 짐작한 것을 사실처럼 적지 않는다. 정답은 적지 않는다. wrong이 아니면 빈 문자열로 둔다.
모든 항목을 하나씩 빠짐없이 results에 넣는다.`;

  function describe(x) {
    let s = `[id: ${x.id}] ${x.label}${x.essay ? ' [서술형]' : ''}\n문제: ${x.q || '문제집 그림에서 이 쪽의 이 번호를 읽는다.'}\n정답: ${x.a}`;
    if (x.note) s += `\n채점 메모: ${x.note}`;
    if (x.wrongs.length) s += `\n다시 푼 항목이다. 지난번에 틀린 답: ${x.wrongs.at(-1)}`;
    return s;
  }

  async function grade(key, blobs, items, refs, extra = '') {
    const data = await askJson(key, blobs, RULES + (extra ? '\n\n' + extra : '') + '\n\n채점할 항목\n\n' + items.map(describe).join('\n\n'), {
      results: { type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['id', 'read', 'verdict', 'miss', 'cause', 'kind', 'why'],
        properties: {
          id: { type: 'string', enum: items.map(x => x.id) },
          read: { type: 'string' },
          verdict: { type: 'string', enum: ['correct', 'wrong', 'unreadable', 'not_found', 'other_problem'] },
          miss: { type: 'string' },
          cause: { type: 'string', enum: ['calc', 'read', 'other', 'unknown', 'none'] },
          kind: { type: 'string', enum: [...Object.keys(KINDS), 'none'] },
          why: { type: 'string' }
        }
      } }
    }, refs);
    return tidy(data.results, items);
  }

  // 빠진 항목이나 서로 어긋난 판정은 X로 만들지 않고 "안 보임"으로 돌린다.
  function tidy(rows, items) {
    const ok = ['correct', 'wrong', 'unreadable', 'not_found', 'other_problem'];
    return items.map(x => {
      const mine = (Array.isArray(rows) ? rows : []).filter(r => r && r.id === x.id && ok.includes(r.verdict));
      const none = { id: x.id, read: '', miss: '' };
      if (!mine.length) return { ...none, verdict: 'not_found' };
      if (mine.some(r => r.verdict !== mine[0].verdict)) return { ...none, verdict: 'unreadable' };
      const r = { id: x.id, verdict: mine[0].verdict, read: String(mine[0].read || '').slice(0, x.essay ? 300 : 80), miss: x.essay ? String(mine[0].miss || '').slice(0, 80) : '' };
      // 틀린 문제에 정답이 섞여 나오면 화면에 싣지 않는다.
      if (r.verdict === 'wrong') {
        r.cause = ['calc', 'read', 'other'].includes(mine[0].cause) ? mine[0].cause : 'unknown';
        r.kind = KINDS[mine[0].kind]?.[0] === r.cause ? mine[0].kind : '';  // 큰 까닭과 어긋나면 비워 둔다
        r.why = String(mine[0].why || '').slice(0, 120);
        const flat = s => s.replace(/\s+/g, ''), a = flat(x.a);
        if (/정답|맞는\s*답|답지/.test(r.read) || flat(r.read) === a) r.read = '';
        if (/정답|답지/.test(r.miss) || flat(r.miss).includes(a) || leaks(r.miss, x)) r.miss = '풀이와 답을 다시 살펴봐요';
      }
      return r;
    });
  }

  /* ---------- 힌트 ---------- */
  const HINT = `너는 초등학교 6학년 아이의 수학 공부를 돕는 선생님이다. 아이가 아래 문제를 여러 번 틀렸다. 이 힌트를 보고 두 번 더 풀 수 있다. 답을 알려 주지 말고, 아이가 스스로 고칠 수 있게 힌트를 하나 준다.

만드는 방법
- 이미지가 있으면 아이의 풀이에서 이 문제를 찾아, 어디까지 맞게 생각했고 어디에서 어긋났는지 먼저 살핀다. 그 내용을 work에 부모님이 볼 수 있게 한두 문장으로 적는다. 풀이 과정이 안 보이면 안 보인다고 적고, 지금까지 쓴 틀린 답으로 짐작한다.
- hint는 아이의 풀이에서 어긋난 바로 그 지점을 다시 보게 한다. 아이가 실제로 쓴 것을 짚어 말한다. 보이지 않는 것을 보았다고 하지 않는다.
- 다음에 생각할 것 한 가지만 묻거나 알려 준다. 2~3문장, 아이에게 말하는 쉬운 "해요"체로 쓴다. 기호나 서식 없이 문장만 쓴다.

지켜야 할 것
- 정답을 말하지 않는다. 빈칸이 여럿이면 그중 하나도 말하지 않는다.
- 정답을 돌려 말하지 않는다. 그대로 계산만 하면 답이 되는 완성된 식, 보기 중 무엇이 맞거나 틀리다는 말, 답의 첫 글자나 글자 수, "그보다 1 큰 수" 같은 말도 안 된다.
- 낱말을 쓰는 문제이면 그 낱말을 쓰지 않고 뜻이나 배운 장면을 떠올리게 한다.
다 쓴 뒤 hint만 읽고 답을 바로 쓸 수 있는지 스스로 확인해 gives_answer에 적는다.`;

  // 문제에 이미 나온 말은 빼고, 정답이 힌트에 그대로 들어갔는지 본다.
  function leaks(hint, x) {
    const flat = s => s.replace(/\s+/g, '');
    return (x.keys || []).some(k => {
      if (flat(x.q).includes(flat(k)) && !/^[\d.]+$/.test(k)) return false;
      if (/^[\d.]+$/.test(k)) return new RegExp(`(^|[^\\d.])${k.replace('.', '\\.')}(?![\\d]|\\.\\d)`).test(hint);
      return flat(hint).includes(flat(k));
    });
  }

  async function hint(key, blobs, x, refs) {
    let prompt = `${blobs.length ? SCENES + '\n' : ''}${BOOK}\n\n${HINT}\n\n${x.label}\n문제: ${x.q || '문제집 그림에서 이 쪽의 이 번호를 읽는다.'}\n정답(아이에게 절대 알려 주지 않는다): ${x.a}`;
    if (x.wrongs.length) prompt += `\n지금까지 쓴 틀린 답(차례대로): ${x.wrongs.join(' → ')}`;
    if (x.keys?.length) prompt += `\nhint에 쓰면 안 되는 말: ${x.keys.join(' | ')}`;
    for (let i = 0; i < 2; i++) {
      const r = await askJson(key, blobs, prompt, { work: { type: 'string' }, hint: { type: 'string' }, gives_answer: { type: 'boolean' } }, refs);
      const text = String(r.hint || '').trim();
      if (text && r.gives_answer === false && !leaks(text, x)) return { text: text.slice(0, 400), work: String(r.work || '').slice(0, 400) };
      prompt += `\n\n앞서 만든 힌트는 답이 드러나서 쓸 수 없다: "${text}"\n답이 드러나지 않게 다른 힌트를 만든다.`;
    }
    throw new GradeError('hint');
  }

  return { grade, hint, checkKey, leaks, GradeError, KINDS };
})();
