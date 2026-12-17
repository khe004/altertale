// 第三步：把维基正文、舆图简介与亲历事件交给模型，浓缩成编年生平，存进 tools/bios/{huaxia,west}.json。
// 需要环境变量 ANTHROPIC_API_KEY（或 ant auth login）。先在 tools/bios 里 npm install。
// 用法：
//   node tools/bios/condense.mjs submit [--pilot | --ids … | --names … | --all | --redo-bad] [--direct] [--model claude-sonnet-5-5]
//       默认走批处理（半价，一般一小时内完成）；--direct 逐个直调，试点时快些
//       --exec '命令' 不用 API：提示从标准输入交给本机命令行模型（如 'agy -p'），可加 --jobs 3、--force
//   node tools/bios/condense.mjs collect <批次编号>     取回批处理结果、校验、记账
//   node tools/bios/condense.mjs check                   只校验已有结果
import { join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { ROOT, WORK, OUT, loadRoster, readJSON, writeJSON, problems, PILOT } from './lib.mjs';

const args = process.argv.slice(2), cmd = args[0], opt = k => { const i = args.indexOf(k); return i < 0 ? null : args[i + 1]; };
const MODEL = opt('--model') || 'claude-sonnet-5-5';
const PRICE = { 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-opus-5-5': [4, 20] }; // 美元/百万 token：输入、输出
const R = loadRoster(), byId = Object.fromEntries(R.map(p => [p.id, p]));
const store = { huaxia: readJSON(OUT.huaxia, {}), west: readJSON(OUT.west, {}) };
const save = () => { writeJSON(OUT.huaxia, sortKeys(store.huaxia)); writeJSON(OUT.west, sortKeys(store.west)); };
const sortKeys = o => Object.fromEntries(Object.entries(o).sort((a, b) => a[1].id.localeCompare(b[1].id)));

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['match', 'line', 'years', 'kin', 'doubt', 'depth'],
  properties: {
    match: { type: 'string', enum: ['相符', '不符', '无条目'] },
    line: { type: 'string' },
    years: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['y', 'm', 'place', 'what'],
      properties: { y: { type: 'integer' }, m: { type: 'integer' }, place: { type: 'string' }, what: { type: 'string' } } } },
    kin: { type: 'string' }, doubt: { type: 'string' }, depth: { type: 'string', enum: ['多', '中', '少'] }
  }
};

const yr = y => y < 0 ? `前${-y}年` : `${y}年`;
function prompt(p, F) {
  const west = p.civ === 'west';
  const src = F && F.src.length ? F.src.map((s, i) => `【来源${i + 1}：${s.lang === 'zh' ? '中文' : '英文'}维基百科「${s.title}」】\n${s.text}`).join('\n\n') : '（没有找到可靠对应的维基条目）';
  return `你在为一个历史推演游戏整理人物的编年生平。游戏开局时，这份生平会作为史实交给编纂者，用来排出此人一生照史发生的节点，所以每一条都必须有来源可依。

【此人】${p.name}${p.zi ? `（${west ? '原名' : '字'}${p.zi}）` : ''}，${p.life || '生卒不详'}。
所在卷：${p.bookTitles.join('；')}
舆图简介：${p.bio}
舆图所载亲历之事：${p.events.map(e => `${yr(e[0])}${e[1] ? e[1] + '月' : ''}「${e[2]}」`).join('；')}

${src}

要求：
1. 先判断来源条目写的是不是此人（对照生卒、朝代或时代、所在卷、舆图简介与亲历之事；同名的人很多）。是就 match 写"相符"；不是就写"不符"，此后完全不用来源条目；没有来源写"无条目"。不符或无条目时，只依据舆图简介与亲历之事整理。
2. 只写来源条目、舆图简介、亲历之事里明确写到的事，不得凭自己的记忆补充。小说、戏曲、演义、民间传说里的情节不收（来源里注明出自小说戏曲的也不收）。
3. years：按时间先后排一生的经历，八到二十条；来源少时可以少，但至少两条。要覆盖出身或早年、入仕或起事、每次任职调动与封爵、关键事件、家中大事、结局。与亲历之事重复的照样写，年份以舆图为准。每条：
   - y：公历年，公元前写负数。只知大概的取最可能的一年，并在 what 里写"约"。
   - m：月份。${west ? '写公历月。' : '写史书所用的农历月；来源只给公历日期而没有把握换算成农历的，写 0。'}不详写 0。
   - place：${west ? '当时所在之地，用通行中译名。' : '当时的地名（如"代州""益都""晋阳"），不用今名。'}不详写"不详"。
   - what：四十字以内，写他做了什么或遭遇什么，带上当时的官职或身份。
   只收他在世时的经历与死亡；身后的追赠、迁葬、平反不进 years（可写进 doubt 或略去）。
4. line：一句话定位此人一生，四十字以内。kin：父母、妻、子、师友，四十字以内，不详写"不详"。doubt：各书说法不一、只见于一处、来源与舆图冲突之处，六十字以内，没有写"无"。
5. depth：能排出十条以上有确切年份的经历写"多"，五到九条写"中"，不足五条写"少"。
6. 全部用简体中文，不得出现任何外文字母。${west ? '人名、地名用通行中译名，与舆图简介和亲历之事里的译名一致（如"恺撒""乌提卡"）。' : '人名、地名与舆图简介的写法一致。'}`;
}

function params(p) {
  const F = readJSON(join(WORK, 'fetch', p.id + '.json'), null);
  return { F, body: {
    model: MODEL, max_tokens: 8000,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: prompt(p, F) }]
  } };
}

function accept(p, F, msg, by = MODEL) {
  if (msg.stop_reason === 'refusal') return { err: '模型拒答' };
  if (msg.stop_reason === 'max_tokens') return { err: '输出被截断' };
  const t = msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
  let j; try { j = JSON.parse(t); } catch { return { err: 'JSON 解析失败' }; }
  // 半角标点改全角（模型常混用）
  const zh = t => String(t || '').replace(/,/g, '，').replace(/;/g, '；').replace(/:/g, '：').replace(/\(/g, '（').replace(/\)/g, '）').replace(/!/g, '！').replace(/\?/g, '？').trim();
  const b = {
    id: p.id, match: j.match, line: zh(j.line), years: j.years.map(r => [r.y, r.m, zh(r.place), zh(r.what)]),
    kin: zh(j.kin), doubt: zh(j.doubt), depth: j.depth,
    src: j.match === '相符' && F ? F.src.map(s => ({ title: `${s.lang === 'zh' ? '中文' : '英文'}维基·${s.title}`, url: s.url })) : [],
    model: by, at: new Date().toISOString().slice(0, 10)
  };
  if (b.match !== '相符') b.src = [];
  b.src.push({ title: p.civ === 'west' ? '西方舆图' : '华夏舆图' });
  const bad = problems(p, b);
  if (bad.length) b.bad = bad;
  store[p.civ][p.key] = b;
  return { b };
}

const cost = (u, batch) => { const [i, o] = PRICE[MODEL] || PRICE['claude-sonnet-5-5']; return ((u.input_tokens + (u.cache_read_input_tokens || 0)) * i + u.output_tokens * o) / 1e6 * (batch ? 0.5 : 1); };
function ledger(label, calls, usd) {
  const f = join(ROOT, 'tools', 'spend.json'), L = readJSON(f, { total: 0, runs: [] });
  L.runs.push({ date: new Date().toISOString().slice(0, 16).replace('T', ' '), args: label, calls, usd: +usd.toFixed(4) });
  L.total = +(L.total + usd).toFixed(4); writeJSON(f, L);
  console.log(`本次 ${calls} 次调用，约 $${usd.toFixed(2)}；账本累计 $${L.total.toFixed(2)}`);
}
const report = ids => {
  const rows = ids.map(id => { const p = byId[id], b = store[p.civ][p.key]; return b ? `${id} ${p.name}：${b.match}，${b.depth}，${b.years.length} 条${b.bad ? `；问题：${b.bad.join('、')}` : ''}` : `${id} ${p.name}：没有结果`; });
  console.log(rows.join('\n'));
};

let _c; const client = new Proxy({}, { get: (_, k) => { if (!_c) throw new Error('先 await sdk()'); return _c[k]; } });
const sdk = async () => { if (!_c) { const { default: Anthropic } = await import('@anthropic-ai/sdk'); _c = new Anthropic(); } };

// --exec：不用 API，把提示从标准输入交给本机的命令行模型（如 'agy -p'、'claude -p'），从标准输出里取 JSON
const SHAPE = `

只输出一个 JSON 对象，不要任何其他文字，不加代码块标记，格式：
{"match":"相符|不符|无条目","line":"…","years":[{"y":公历年整数,"m":月整数,"place":"…","what":"…"}],"kin":"…","doubt":"…","depth":"多|中|少"}`;
function runExec(command, input, ms = 600000) {
  return new Promise((ok, no) => {
    const ch = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = ''; const t = setTimeout(() => { ch.kill('SIGKILL'); no(new Error('超时')); }, ms);
    ch.stdout.on('data', d => out += d); ch.stderr.on('data', d => err += d);
    ch.on('close', code => { clearTimeout(t); code === 0 ? ok(out) : no(new Error(`退出码 ${code}：${err.slice(-300)}`)); });
    ch.stdin.end(input);
  });
}
if (cmd === 'submit') {
  const pick = args.includes('--all') ? R
    : args.includes('--pilot') ? R.filter(p => PILOT.includes(p.key))
    : args.includes('--redo-bad') ? R.filter(p => { const b = store[p.civ][p.key]; return b && b.bad; })
    : args.includes('--redo-mismatch') ? R.filter(p => { const b = store[p.civ][p.key]; return b && b.match === '不符'; })
    : opt('--ids') ? R.filter(p => opt('--ids').split(',').includes(p.id))
    : opt('--names') ? R.filter(p => opt('--names').split(',').includes(p.name)) : null;
  if (!pick || !pick.length) { console.log('要指定 --pilot、--ids、--names、--redo-bad 或 --all'); process.exit(1); }
  const miss = pick.filter(p => !existsSync(join(WORK, 'fetch', p.id + '.json')));
  if (miss.length) console.log(`注意：${miss.length} 人还没抓过条目（如 ${miss.slice(0, 5).map(p => p.name).join('、')}），只按舆图整理`);
  if (opt('--exec')) {
    // 已有合格结果的跳过（加 --force 重做），每人做完就存，断了重跑接着做
    const todo = args.includes('--force') ? pick : pick.filter(p => { const b = store[p.civ][p.key]; return !b || b.bad; });
    const queue = todo.slice(), jobs = +(opt('--jobs') || 3); let n = 0, done = 0;
    console.log(`用「${opt('--exec')}」整理 ${todo.length} 人（跳过已有 ${pick.length - todo.length}），并发 ${jobs}`);
    await Promise.all(Array.from({ length: jobs }, async () => {
      for (let p; (p = queue.shift());) {
        const { F, body } = params(p);
        try {
          const out = await runExec(opt('--exec'), body.messages[0].content + SHAPE);
          const a = out.indexOf('{'), z = out.lastIndexOf('}'); n++;
          const r = accept(p, F, { stop_reason: 'end_turn', content: [{ type: 'text', text: a >= 0 ? out.slice(a, z + 1) : out }] }, opt('--exec'));
          console.log(`${++done}/${todo.length} ${p.id} ${p.name}：${r.err || `${r.b.match}，${r.b.depth}，${r.b.years.length} 条${r.b.bad ? `；问题：${r.b.bad.join('、')}` : ''}`}`);
          save();
        } catch (e) { console.log(`${++done}/${todo.length} ${p.id} ${p.name}：调用出错 ${e.message}`); }
      }
    }));
    save(); ledger(`bios condense --exec "${opt('--exec')}" ${todo.length} 人（本机命令行，不计 API 费用）`, n, 0);
  } else if (args.includes('--direct')) {
    await sdk();
    let usd = 0, n = 0;
    const queue = pick.slice();
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let p; (p = queue.shift());) {
        const { F, body } = params(p);
        try {
          const msg = await client.messages.create(body);
          usd += cost(msg.usage, false); n++;
          const r = accept(p, F, msg); if (r.err) console.log(`${p.id} ${p.name}：${r.err}`);
        } catch (e) { console.log(`${p.id} ${p.name}：调用出错 ${e.message}`); }
      }
    }));
    save(); report(pick.map(p => p.id)); ledger(`bios condense --direct ${MODEL} ${pick.length} 人`, n, usd);
  } else {
    await sdk();
    const reqs = pick.map(p => ({ custom_id: p.id, params: params(p).body }));
    const batch = await client.messages.batches.create({ requests: reqs });
    writeJSON(join(WORK, 'batches', batch.id + '.json'), { id: batch.id, model: MODEL, ids: pick.map(p => p.id), created: batch.created_at });
    console.log(`已提交批处理 ${batch.id}，${reqs.length} 人。一般一小时内完成，之后跑：node tools/bios/condense.mjs collect ${batch.id}`);
  }
} else if (cmd === 'collect') {
  await sdk();
  const id = args[1] || readdirSync(join(WORK, 'batches')).sort().pop().replace(/\.json$/, '');
  const b = await client.messages.batches.retrieve(id);
  if (b.processing_status !== 'ended') { console.log(`批处理 ${id} 还在跑：${JSON.stringify(b.request_counts)}`); process.exit(0); }
  let usd = 0, n = 0; const ids = [];
  for await (const r of await client.messages.batches.results(id)) {
    const p = byId[r.custom_id]; ids.push(r.custom_id);
    if (r.result.type !== 'succeeded') { console.log(`${p.id} ${p.name}：${r.result.type}`); continue; }
    n++; usd += cost(r.result.message.usage, true);
    const res = accept(p, readJSON(join(WORK, 'fetch', p.id + '.json'), null), r.result.message);
    if (res.err) console.log(`${p.id} ${p.name}：${res.err}`);
  }
  save(); report(ids); ledger(`bios condense batch ${id} ${MODEL}`, n, usd);
} else if (cmd === 'check') {
  let bad = 0, n = 0; const depth = { 多: 0, 中: 0, 少: 0 }, match = {};
  for (const p of R) { const b = store[p.civ][p.key]; if (!b) continue; n++; depth[b.depth]++; match[b.match] = (match[b.match] || 0) + 1; const pr = problems(p, b); if (pr.length) { bad++; console.log(`${p.id} ${p.name}：${pr.join('、')}`); } }
  console.log(`已整理 ${n}/${R.length} 人，有问题 ${bad}；史料 ${JSON.stringify(depth)}；条目 ${JSON.stringify(match)}`);
} else console.log('用法见文件开头');
