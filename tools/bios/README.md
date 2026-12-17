# 人物编年生平（随机一生）

给随机一生抽签池里的人（华夏、西方，在世亲历 ≥2 件，约 3600 人）各整理一份编年生平。开局编纂时，生平作为【生平】一节交给模型。史料稀少的人可以把生平里有年份的经历排成照史的节点（`fulfills: ["生平"]`，原著轨上不算演绎），演绎只填空档。

方案与样例：https://claude.ai/artifact/KaHitMySBa85YsjRvtnUCT

## 产出

- `huaxia.json`、`west.json`：每人一条，键为 `人名|卷,卷`（西方的卷带 `west/`），同名异人靠卷区分。
  `{id, match, line, years: [[公历年, 月, 地点, 事]…], kin, doubt, depth: 多|中|少, src: [{title, url}], model, at, bad?}`
  华夏的月份是农历，西方的是公历，0 表示不详。可以手改；改完跑 `node tools/bios/condense.mjs check`。
- 导入：`tools/import-huaxia.mjs`、`tools/import-west.mjs` 会把生平并进此人第一卷的分卷包（`bios` 字段）。
  有 `bad`（校验没过）或 `depth` 为「少」的人不放，他们的编纂提示与原来逐字相同。

## 跑法

可以在 Kai 的 Mac 上跑（网络不受限，浓缩用 `--exec` 调本机命令行模型），或在「altertale（维基与 API）」云环境里跑：它放行了 zh/en.wikipedia.org、www.wikidata.org、api.anthropic.com，环境变量里要有 `ANTHROPIC_API_KEY`。

```sh
# 0. 准备：舆图数据与依赖
(cd ../huaxia_map && node build-series.mjs && YUTU_SERIES=series/west node build-series.mjs)
(cd tools/bios && npm install)

# 1. 名单 → tools/bios/work/roster.json
node tools/bios/roster.mjs

# 2. 认人、抓维基正文 → tools/bios/work/fetch/<编号>.json（每秒数次请求，全量约一小时）
node tools/bios/fetch.mjs --pilot          # 试点二十人；全量用 --all，断了重跑会跳过已抓的
# 维基限流：每次请求隔 0.7 秒（BIOS_GAP_MS），429 按 retry-after 等；BIOS_UA 可写上自己的联系方式，限得松些

# 3. 浓缩成生平（Sonnet 5.5）
node tools/bios/condense.mjs submit --pilot --direct   # 试点直调，几分钟
node tools/bios/condense.mjs submit --all              # 全量走批处理（半价），记下批次编号
node tools/bios/condense.mjs collect <批次编号>         # 取回、校验、记账到 tools/spend.json
node tools/bios/condense.mjs submit --redo-bad --direct # 校验没过的重跑一次

# 3'. 不用 API：在本机用命令行模型浓缩（提示从标准输入进，JSON 从标准输出取），每人做完就存，断了重跑接着做
node tools/bios/condense.mjs submit --pilot --exec '~/claude/altertale-bios/agy-stdin.sh claude-sonnet-5-5-medium' --jobs 3
# agy -p 只从参数读提示：agy-stdin.sh 把标准输入读进变量再传给 agy。补跑校验没过的用 --redo-bad（只选 bad 的人）或 --ids … --force

# 4. 导入分卷包
node tools/import-huaxia.mjs && node tools/import-west.mjs
```

`work/` 里是抓取缓存与批次记录，不提交。

## 认人规则（防同名异人）

维基数据按名字（西方用原名）取候选，再加维基百科「名字 + 朝代」全文搜索的前五条。逐个打分：不是人物、没有对应语种条目、生卒差三年以上、生于第一件事之后、卒于最后一件事之前的，一律剔除。生卒相符各加 3 分，只知在世期间相符加 1 分，名字相同加 1 分，说明里有朝代加 1 分。最高分要 ≥3（只剩一个候选时 ≥2），而且不能与第二名同分，否则记「无条目」。模型还会再判一次条目是不是此人（`match`），不符就只用舆图。
