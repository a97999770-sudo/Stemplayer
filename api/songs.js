// 팀 곡 보관함 (Vercel Blob, 비공개). 관리자만 쓰고, 팀원은 읽기만 합니다.
//   index.json            곡 목록 [{id,title,rev,bytes}]
//   songs/<id>/meta.json  스템 이름, 구간, 악보 맵핑
//   songs/<id>/<파일>      MP3, 악보
const { Readable } = require('stream');
const B = require('@vercel/blob');
const L = require('./_lib');
const R = require('./_roster');

const ID = /^[a-z0-9]{6,16}$/, FILE = /^[a-z0-9]{6,20}\.(mp3|xml|jpg|png|webp)$/;
const MAX_FILE = 60e6;
const LIMIT = (Number(process.env.STORAGE_LIMIT_MB) || 950) * 1e6; // 무료 1GB를 넘지 않게
const priv = { access: 'private' };

const readJson = async (path, fallback) => {
  let r;
  try { r = await B.get(path, { ...priv, useCache: false }); }
  catch (e) { if (e instanceof B.BlobNotFoundError) return fallback; throw e; }
  return r?.stream ? new Response(r.stream).json() : fallback;
};
const writeJson = (path, o) => B.put(path, JSON.stringify(o), {
  ...priv, allowOverwrite: true, addRandomSuffix: false, contentType: 'application/json', cacheControlMaxAge: 60,
});
const num = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const str = (v, n) => String(v ?? '').slice(0, n);
const filesOf = (m) => [...m.stems.map((s) => s.file), ...m.pages, ...(m.xml ? [m.xml] : [])];

const clean = (m) => {
  if (!m || !Array.isArray(m.stems) || !m.stems.length || m.stems.length > 40) throw new Error('bad');
  const o = {
    title: str(m.title, 60) || '제목 없음',
    dur: num(m.dur, 0, 7200, 0), bpm: num(m.bpm, 0, 300, 0), curH: num(m.curH, 0.02, 0.5, 0.1),
    stems: m.stems.map((s) => ({
      file: str(s.file, 40), name: str(s.name, 40), type: str(s.type, 12),
      vol: num(s.vol, 0, 1, 0.8), pan: num(s.pan, -1, 1, 0), mute: Boolean(s.mute),
    })),
    pages: (m.pages || []).slice(0, 60).map((f) => str(f, 40)),
    xml: m.xml ? str(m.xml, 40) : null,
    parts: (m.parts || []).slice(0, 200).map((p) => ({ name: str(p.name, 20), t: num(p.t, 0, 7200, 0) })),
    marks: (m.marks || []).slice(0, 5000).map((k) => {
      const r = { t: num(k.t, -60, 7200, 0) };
      for (const f of ['p', 'x', 'y', 'b', 'q', 'a']) if (Number.isFinite(k[f])) r[f] = k[f];
      return r;
    }),
    texts: (m.texts || []).slice(0, 1000).map((x) => ({
      p: num(x.p, 0, 200, 0), x: num(x.x, 0, 1, 0), y: num(x.y, 0, 1, 0), s: num(x.s, 0.005, 0.2, 0.026), t: str(x.t, 120),
    })),
  };
  if (!filesOf(o).every((f) => FILE.test(f))) throw new Error('bad');
  return o;
};

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const u = L.session(req);
  if (!u) return res.status(401).json({ error: '로그인이 필요해요' });

  try {
    if (!(await R.allowed(u))) return res.status(403).json({ error: '팀 명단에 없어요. 앱을 새로고침하고 다시 들어와 주세요' });
    if (req.method === 'GET') {
      const { id, file } = req.query;
      if (!id) {
        const songs = await readJson('index.json', []);
        return res.status(200).json({ songs, used: songs.reduce((a, s) => a + s.bytes, 0), limit: LIMIT });
      }
      if (!ID.test(id)) return res.status(400).json({ error: '잘못된 곡이에요' });
      if (file) { // 직접 받기가 막힌 브라우저용 우회로
        if (!FILE.test(file)) return res.status(400).end();
        const r = await B.get(`songs/${id}/${file}`, priv);
        if (!r?.stream) return res.status(404).end();
        res.setHeader('Content-Type', r.blob.contentType);
        return Readable.fromWeb(r.stream).on('error', () => res.destroy()).pipe(res);
      }
      const meta = await readJson(`songs/${id}/meta.json`, null);
      if (!meta) return res.status(404).json({ error: '삭제된 곡이에요' });
      const until = Date.now() + 3600e3;
      const token = await B.issueSignedToken({ operations: ['get'], validUntil: until });
      const urls = {};
      for (const f of filesOf(meta)) {
        urls[f] = (await B.presignUrl(token, { ...priv, operation: 'get', pathname: `songs/${id}/${f}`, validUntil: until })).presignedUrl;
      }
      return res.status(200).json({ meta, urls });
    }

    if (req.method !== 'POST') return res.status(405).end();
    if (!L.sameOrigin(req)) return res.status(403).json({ error: '잘못된 요청이에요' });
    if (!u.admin) return res.status(403).json({ error: '관리자만 할 수 있어요' });
    const b = req.body || {};
    if (!ID.test(b.id || '')) return res.status(400).json({ error: '잘못된 곡이에요' });
    const index = await readJson('index.json', []);
    const others = index.filter((s) => s.id !== b.id);

    if (b.op === 'sign') {
      const files = Array.isArray(b.files) ? b.files : [];
      if (!files.length || files.length > 100 || !files.every((f) => FILE.test(f.name) && f.size > 0 && f.size <= MAX_FILE)) {
        return res.status(400).json({ error: '파일 하나는 60MB까지 올릴 수 있어요' });
      }
      const used = index.reduce((a, s) => a + s.bytes, 0), add = files.reduce((a, f) => a + f.size, 0);
      if (used + add > LIMIT) return res.status(413).json({ error: '팀 저장 공간이 부족해요. 안 쓰는 곡을 삭제해 주세요' });
      const until = Date.now() + 3600e3;
      const token = await B.issueSignedToken({ operations: ['put'], validUntil: until, maximumSizeInBytes: MAX_FILE });
      const urls = {};
      for (const f of files) {
        urls[f.name] = (await B.presignUrl(token, {
          ...priv, operation: 'put', pathname: `songs/${b.id}/${f.name}`, validUntil: until,
          maximumSizeInBytes: f.size, allowOverwrite: true, addRandomSuffix: false,
        })).presignedUrl;
      }
      return res.status(200).json({ urls });
    }

    const old = await readJson(`songs/${b.id}/meta.json`, null);

    if (b.op === 'commit') {
      let meta;
      try { meta = clean(b.meta); } catch { return res.status(400).json({ error: '곡 정보가 올바르지 않아요' }); }
      const sizes = await Promise.all(filesOf(meta).map((f) => B.head(`songs/${b.id}/${f}`).then((h) => h.size)));
      meta.rev = Date.now();
      await writeJson(`songs/${b.id}/meta.json`, meta);
      await writeJson('index.json', [...others, {
        id: b.id, title: meta.title, rev: meta.rev, bytes: sizes.reduce((a, n) => a + n, 0),
      }]);
      const keep = new Set(filesOf(meta)), gone = old ? filesOf(old).filter((f) => !keep.has(f)) : [];
      if (gone.length) await B.del(gone.map((f) => `songs/${b.id}/${f}`));
      return res.status(200).json({ rev: meta.rev });
    }

    if (b.op === 'delete') {
      await writeJson('index.json', others);
      if (old) await B.del([...filesOf(old), 'meta.json'].map((f) => `songs/${b.id}/${f}`));
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: '알 수 없는 요청이에요' });
  } catch (e) {
    console.error('songs:', e);
    return res.status(500).json({ error: '팀 저장소에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요' });
  }
};
