// 팀원 명단 (비공개 Blob의 roster.json)
//   { id, name: 관리자가 적은 이름, inst: 배정한 악기, kid: 연결된 카카오 회원번호, nick: 카카오 닉네임, at: 들어온 때, blocked }
const crypto = require('crypto');
const B = require('@vercel/blob');

const PATH = 'roster.json', MAX = 300;
const hasStore = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
const norm = (s) => String(s || '').normalize('NFC').replace(/\s+/g, '').toLowerCase();
const text = (s, n = 30) => String(s ?? '').normalize('NFC').replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);
const inst = (s) => (/^[a-z]{2,8}$/.test(s || '') ? s : '');
const row = (o) => ({ id: crypto.randomBytes(5).toString('hex'), name: '', inst: '', kid: '', nick: '', at: 0, blocked: false, ...o });

let memo = null; // 같은 서버가 연달아 읽을 때만 잠깐 재사용
const read = async () => {
  let r = null;
  try { r = await B.get(PATH, { access: 'private', useCache: false }); }
  catch (e) { if (!(e instanceof B.BlobNotFoundError)) throw e; }
  const list = r?.stream ? await new Response(r.stream).json() : [];
  memo = { at: Date.now(), list };
  return { list, etag: r?.blob?.etag?.replace(/^W\//, '') };
};
const cached = async () => (memo && Date.now() - memo.at < 20000 ? memo.list : (await read()).list);

// 여러 명이 동시에 들어와도 서로의 기록을 덮어쓰지 않도록, 그사이 바뀌었으면 다시 읽고 고침
const change = async (fn) => {
  for (let i = 0; ; i++) {
    const { list, etag } = await read();
    const out = fn(list);
    if (out === false) return list;
    const guard = i >= 6 ? { allowOverwrite: true } : etag ? { allowOverwrite: true, ifMatch: etag } : { allowOverwrite: false };
    try {
      await B.put(PATH, JSON.stringify(list), {
        access: 'private', addRandomSuffix: false, contentType: 'application/json', cacheControlMaxAge: 60, ...guard,
      });
      memo = { at: Date.now(), list };
      return list;
    } catch (e) {
      if (i >= 6) throw e;
      await new Promise((r) => setTimeout(r, 60 + Math.random() * 200 * (i + 1)));
    }
  }
};

const byKakao = (list, u) => list.find((m) => m.kid === u.id);
// 아직 아무도 연결되지 않은 이름과 닉네임이 딱 하나만 같을 때 통과
const byName = (list, u) => {
  const n = norm(u.name), hit = n ? list.filter((m) => !m.kid && !m.blocked && norm(m.name) === n) : [];
  return hit.length === 1 ? hit[0] : null;
};
const bind = (m, u) => Object.assign(m, { kid: u.id, nick: text(u.name), at: Date.now() });

// 로그인한 사람이 팀원인지 확인하고, 처음이면 명단에 연결
const admit = async (u, viaCode = false) => {
  if (!hasStore() || !/^\d+$/.test(u.id)) return { member: u.member || viaCode };
  let m = byKakao((await read()).list, u);
  const code = (viaCode || u.code) && !u.admin;
  if (!m) {
    const list = await change((l) => {
      if (byKakao(l, u)) return false;
      const named = byName(l, u);
      if (named) return void bind(named, u);
      if (!code || l.length >= MAX) return false;
      l.push(bind(row({ name: text(u.name) }), u));
    });
    m = byKakao(list, u);
  }
  return { member: u.admin || Boolean(m && !m.blocked), blocked: Boolean(m?.blocked) && !u.admin, inst: m?.inst || '', name: m?.name || '' };
};
// 곡을 받을 때마다 하는 확인 (최대 20초 늦게 반영)
const allowed = async (u) => {
  if (u.admin || !hasStore()) return u.member;
  const m = byKakao(await cached(), u) || byKakao((await read()).list, u);
  return m ? !m.blocked : false;
};

module.exports = { hasStore, read, change, row, text, inst, norm, admit, allowed, MAX };
