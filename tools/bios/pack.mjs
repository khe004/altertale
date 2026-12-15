// 导入脚本用：把某一卷要带的编年生平挑出来。每人只放进他所在的第一卷（开局时各卷都会载入）。
// 分卷包里的格式：bios: {人名: [一句定位, [[年, 月, 地点, 事]…], 家族, 存疑, 史料多寡, [出处…]]}
// 校验不过（bad）或史料「少」的不放：编纂提示对这些人保持原样。
export function biosOf(id, BIOS, people) {
  const out = {};
  for (const p of people) {
    const books = p.volumes.map(v => v.book);
    if (books[0] !== id) continue;
    const b = BIOS[`${p.name}|${books.join(',')}`];
    if (!b || b.bad || b.depth === '少') continue;
    out[p.name] = [b.line, b.years, b.kin, b.doubt, b.depth, b.src.map(s => s.title)];
  }
  return Object.keys(out).length ? out : null;
}
