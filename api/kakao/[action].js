// 카카오 로그인 (Vercel 서버 함수). 키는 코드가 아니라 환경변수에 넣습니다.
const crypto = require('crypto');
const L = require('../_lib');
const R = require('../_roster');
const E = process.env;
const MONTH = 30 * 86400;

module.exports = async (req, res) => {
  const action = req.query.action;
  res.setHeader('Cache-Control', 'no-store');

  if (action === 'me') {
    const u = L.session(req);
    let a = { member: u?.member };
    if (u) try { a = await R.admit(u); } catch (e) { console.error('roster:', e); }
    return res.status(200).json({
      configured: L.ready(),
      storage: R.hasStore(),
      user: u && { id: u.id, name: u.name, admin: u.admin, member: Boolean(a.member), blocked: Boolean(a.blocked), inst: a.inst || '' },
    });
  }
  if (!L.ready()) return res.status(503).json({ error: '환경변수를 먼저 설정해 주세요' });

  const redirect = E.SITE_URL.replace(/\/$/, '') + '/api/kakao/callback';

  if (action === 'login') {
    const state = crypto.randomBytes(24).toString('base64url');
    res.setHeader('Set-Cookie', L.cookie('sg_state', state, 600));
    const q = new URLSearchParams({
      client_id: E.KAKAO_REST_KEY, redirect_uri: redirect, response_type: 'code', state,
    });
    if (req.query.switch) q.set('prompt', 'select_account'); // 다른 계정 고르기
    return res.redirect(302, 'https://kauth.kakao.com/oauth/authorize?' + q);
  }

  if (action === 'callback') {
    const { code, state } = req.query;
    const saved = L.readCookie(req, 'sg_state');
    try {
      if (!code || !state || !saved || !L.same(state, saved)) throw new Error('state');
      const form = new URLSearchParams({
        grant_type: 'authorization_code', client_id: E.KAKAO_REST_KEY, redirect_uri: redirect, code,
      });
      if (E.KAKAO_CLIENT_SECRET) form.set('client_secret', E.KAKAO_CLIENT_SECRET);
      const t = await fetch('https://kauth.kakao.com/oauth/token', { method: 'POST', body: form });
      if (!t.ok) throw new Error('token ' + t.status);
      const { access_token } = await t.json();
      const p = await fetch('https://kapi.kakao.com/v2/user/me', {
        headers: { Authorization: 'Bearer ' + access_token },
      });
      if (!p.ok) throw new Error('profile ' + p.status);
      const me = await p.json();
      const user = {
        id: String(me.id),
        name: me.kakao_account?.profile?.nickname || '팀원',
        exp: Math.floor(Date.now() / 1000) + MONTH,
      };
      res.setHeader('Set-Cookie', [L.cookie('sg_user', L.seal(user), MONTH), L.cookie('sg_state', '', 0)]);
      return res.redirect(302, '/');
    } catch (e) {
      console.error('kakao login:', e.message);
      res.setHeader('Set-Cookie', L.cookie('sg_state', '', 0));
      return res.redirect(302, '/?login=fail');
    }
  }

  if (req.method === 'POST' && !L.sameOrigin(req)) return res.status(403).json({ error: '잘못된 요청이에요' });

  if (action === 'join' && req.method === 'POST') {
    const u = L.session(req), tag = L.codeTag();
    if (!u) return res.status(401).json({ error: '먼저 로그인해 주세요' });
    if (!tag) return res.status(403).json({ error: '관리자가 아직 팀 코드를 정하지 않았어요' });
    await new Promise((r) => setTimeout(r, 700)); // 코드 추측을 느리게
    if (!L.same(String(req.body?.code || '').trim(), E.TEAM_CODE)) {
      return res.status(403).json({ error: '팀 코드가 맞지 않아요' });
    }
    try {
      if (!(await R.admit(u, true)).member) return res.status(403).json({ error: '이 팀에 들어올 수 없어요. 관리자에게 문의해 주세요' });
    } catch (e) {
      console.error('roster:', e);
      return res.status(500).json({ error: '명단을 확인하지 못했어요. 잠시 뒤 다시 눌러 주세요' });
    }
    res.setHeader('Set-Cookie', L.cookie('sg_user', L.seal({ ...u.raw, team: tag }), MONTH));
    return res.status(200).json({ ok: true });
  }

  if (action === 'admin' && req.method === 'POST') {
    const tag = L.adminTag();
    if (!tag) return res.status(403).json({ error: '관리자 비밀번호가 아직 설정되지 않았어요. ADMIN_PASSWORD를 10자 이상으로 넣어 주세요' });
    await new Promise((r) => setTimeout(r, 1200)); // 비밀번호 추측을 느리게
    if (!L.same(String(req.body?.password || ''), E.ADMIN_PASSWORD)) {
      return res.status(403).json({ error: '비밀번호가 맞지 않아요' });
    }
    const u = L.session(req);
    const raw = u ? u.raw : { id: 'admin', name: '관리자' };
    const exp = Math.floor(Date.now() / 1000) + MONTH;
    res.setHeader('Set-Cookie', L.cookie('sg_user', L.seal({ ...raw, adm: tag, exp }), MONTH));
    return res.status(200).json({ ok: true });
  }

  if (action === 'logout' && req.method === 'POST') {
    res.setHeader('Set-Cookie', L.cookie('sg_user', '', 0));
    return res.status(200).json({ ok: true });
  }
  return res.status(404).json({ error: 'not found' });
};
