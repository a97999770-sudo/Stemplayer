// 로그인 쿠키와 권한 확인 (api 함수들이 함께 씀)
const crypto = require('crypto');
const E = process.env;

const sign = (s) => crypto.createHmac('sha256', E.SESSION_SECRET).update(s).digest('base64url');
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const seal = (o) => {
  const body = Buffer.from(JSON.stringify(o)).toString('base64url');
  return body + '.' + sign(body);
};
const unseal = (v) => {
  try {
    const [body, mac] = v.split('.');
    if (!same(mac, sign(body))) return null;
    const o = JSON.parse(Buffer.from(body, 'base64url').toString());
    return o.exp > Date.now() / 1000 ? o : null;
  } catch { return null; }
};
const cookie = (k, v, age) => `${k}=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const readCookie = (req, k) =>
  (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(k + '='))?.slice(k.length + 1) || '';

const ready = () => Boolean(E.KAKAO_REST_KEY && E.SITE_URL && (E.SESSION_SECRET || '').length >= 32);
// 팀 코드. 명단에 이미 연결된 사람은 코드가 바뀌어도 그대로 들어옵니다.
const codeTag = () => ((E.TEAM_CODE || '').length >= 6 ? sign('team:' + E.TEAM_CODE) : null);
// 관리자 비밀번호. 바꾸면 이전 비밀번호로 들어온 관리자는 모두 풀립니다.
const adminTag = () => ((E.ADMIN_PASSWORD || '').length >= 10 ? sign('admin:' + E.ADMIN_PASSWORD) : null);
const session = (req) => {
  const raw = ready() ? unseal(readCookie(req, 'sg_user')) : null;
  if (!raw) return null;
  const at = adminTag();
  const admin = Boolean(at && raw.adm && same(raw.adm, at)) || (E.ADMIN_KAKAO_IDS || '').split(',').map((s) => s.trim()).filter(Boolean).includes(raw.id);
  const tag = codeTag();
  const code = Boolean(tag && raw.team && same(raw.team, tag)); // 팀 코드를 넣은 적이 있는지
  return { raw, id: raw.id, name: raw.name, admin, code, member: admin || code };
};
// 다른 사이트가 보낸 변경 요청은 거절
const sameOrigin = (req) => {
  try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
};

module.exports = { same, seal, cookie, readCookie, ready, codeTag, adminTag, session, sameOrigin };
