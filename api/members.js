// 팀원 명단 관리 (관리자만)
const L = require('./_lib');
const R = require('./_roster');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const u = L.session(req);
  if (!u?.admin) return res.status(u ? 403 : 401).json({ error: '관리자만 볼 수 있어요' });
  if (!R.hasStore()) return res.status(503).json({ error: '팀 저장소를 먼저 연결해 주세요' });
  try {
    if (req.method === 'GET') return res.status(200).json({ members: (await R.read()).list });
    if (req.method !== 'POST') return res.status(405).end();
    if (!L.sameOrigin(req)) return res.status(403).json({ error: '잘못된 요청이에요' });
    const b = req.body || {};
    let note = '';
    const members = await R.change((list) => {
      note = '';
      if (b.op === 'add') {
        const rows = (Array.isArray(b.rows) ? b.rows : []).map((r) => ({ name: R.text(r?.name), inst: R.inst(r?.inst) })).filter((r) => r.name);
        let n = 0;
        for (const r of rows) {
          if (list.length >= R.MAX || list.some((m) => !m.blocked && R.norm(m.name) === R.norm(r.name))) continue;
          list.push(R.row(r)); n++;
        }
        note = n === rows.length ? `${n}명을 넣었어요` : `${n}명을 넣었어요. 이미 있는 이름은 건너뛰었어요`;
        return n ? undefined : false;
      }
      const i = list.findIndex((m) => m.id === b.id);
      if (i < 0) return false;
      if (b.op === 'set') {
        if ('name' in b && R.text(b.name)) list[i].name = R.text(b.name);
        if ('inst' in b) list[i].inst = R.inst(b.inst);
        if ('blocked' in b) list[i].blocked = Boolean(b.blocked);
        return undefined;
      }
      if (b.op === 'delete') {
        if (list[i].kid) return false; // 들어온 사람은 지우지 않고 내보내기로 막음
        list.splice(i, 1);
        return undefined;
      }
      return false;
    });
    return res.status(200).json({ members, note });
  } catch (e) {
    console.error('members:', e);
    return res.status(500).json({ error: '명단을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요' });
  }
};
