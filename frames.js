// 동영상·사진에서 채점에 쓸 또렷한 장면을 골라 JPEG로 만든다.
const Frames = (() => {
  const MAX_EDGE = 1568;   // 보낼 이미지의 긴 변
  const MAX_FRAMES = 16;   // 한 번에 보낼 장면 수
  const STEP = 0.35;       // 후보 장면 간격(초)
  const MAX_CANDIDATES = 90;

  const wait = (target, event, ms) => new Promise((ok, no) => {
    const t = setTimeout(() => { off(); no(new Error('timeout:' + event)); }, ms);
    const done = () => { off(); ok(); };
    const fail = () => { off(); no(new Error('media')); };
    const off = () => { clearTimeout(t); target.removeEventListener(event, done); target.removeEventListener('error', fail); };
    target.addEventListener(event, done, { once: true });
    target.addEventListener('error', fail, { once: true });
  });

  function draw(src, w, h, edge) {
    const k = Math.min(1, edge / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d', { willReadFrequently: edge < 500 }).drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  const toJpeg = c => new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('jpeg')), 'image/jpeg', 0.86));

  // 작은 흑백 그림으로 선명도(라플라시안 분산)와 비교용 지문을 구한다.
  function measure(src, w, h) {
    const c = draw(src, w, h, 400);
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const W = c.width, H = c.height, g = new Float32Array(W * H);
    for (let i = 0; i < g.length; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
    let s = 0, s2 = 0, n = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x, v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - W] - g[i + W];
      s += v; s2 += v * v; n++;
    }
    const N = 24, sum = new Float32Array(N * N), cnt = new Float32Array(N * N);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = Math.floor(y * N / H) * N + Math.floor(x * N / W);
      sum[k] += g[y * W + x]; cnt[k]++;
    }
    return { sharp: s2 / n - (s / n) ** 2, print: sum.map((v, i) => v / (cnt[i] || 1)) };
  }

  const differ = (a, b) => a.reduce((t, v, i) => t + Math.abs(v - b[i]), 0) / a.length;

  async function seek(v, t) {
    if (Math.abs(v.currentTime - t) < 0.01 && v.readyState >= 2) return;
    const p = wait(v, 'seeked', 8000);
    v.currentTime = t;
    await p;
  }

  async function fromVideo(file, room, onProgress) {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.style.cssText = 'position:fixed;left:-9999px;width:2px;height:2px';
    document.body.append(v);
    try {
      const meta = wait(v, 'loadedmetadata', 20000);
      v.src = url; v.load();
      await meta;
      // 아이패드에서는 한 번 재생해야 장면을 꺼낼 수 있다.
      try { await v.play(); v.pause(); } catch (e) { /* 재생이 막혀도 계속 */ }
      if (!isFinite(v.duration)) { const p = wait(v, 'durationchange', 8000).catch(() => {}); v.currentTime = 1e7; await p; }
      const dur = isFinite(v.duration) ? v.duration : v.currentTime;
      if (!dur || !v.videoWidth) throw new Error('media');

      const count = Math.max(1, Math.min(MAX_CANDIDATES, Math.floor(dur / STEP)));
      const cand = [];
      for (let i = 0; i < count; i++) {
        const t = Math.min(dur - 0.05, (i + 0.5) * dur / count);
        try { await seek(v, Math.max(0, t)); } catch (e) { continue; }
        cand.push({ t, ...measure(v, v.videoWidth, v.videoHeight) });
        onProgress?.((i + 1) / count);
      }
      if (!cand.length) throw new Error('media');

      // 구간마다 가장 또렷한 장면을 고르고, 바로 앞과 거의 같은 장면은 버린다.
      const windows = Math.max(1, Math.min(room, Math.ceil(dur / 1.2), cand.length));
      const chosen = [];
      for (let w = 0; w < windows; w++) {
        const part = cand.slice(Math.floor(w * cand.length / windows), Math.floor((w + 1) * cand.length / windows));
        if (!part.length) continue;
        const best = part.reduce((a, b) => b.sharp > a.sharp ? b : a);
        const last = chosen[chosen.length - 1];
        if (last && differ(last.print, best.print) < 2.5) {
          if (best.sharp > last.sharp) chosen[chosen.length - 1] = best;
        } else chosen.push(best);
      }
      const out = [];
      for (const c of chosen) {
        await seek(v, Math.max(0, c.t));
        out.push(await toJpeg(draw(v, v.videoWidth, v.videoHeight, MAX_EDGE)));
      }
      return out;
    } finally {
      v.remove(); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url);
    }
  }

  async function fromImage(file) {
    const url = URL.createObjectURL(file);
    try {
      const im = new Image();
      im.src = url;
      await im.decode();
      return await toJpeg(draw(im, im.naturalWidth, im.naturalHeight, MAX_EDGE));
    } finally { URL.revokeObjectURL(url); }
  }

  async function extract(files, onProgress) {
    const out = [];
    const list = [...files];
    for (const [i, f] of list.entries()) {
      const room = Math.floor((MAX_FRAMES - out.length) / (list.length - i));
      if (room < 1) throw new Error('toomany');
      if (f.type.startsWith('image/')) out.push(await fromImage(f));
      else out.push(...await fromVideo(f, room, p => onProgress?.((i + p) / list.length)));
    }
    return out;
  }

  return { extract };
})();
