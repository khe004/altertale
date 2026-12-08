# AlterTale · 天命未定

（中文名原为“异章”，2026 年 10 月改为“天命未定”。）

> 改变一个选择，让故事重新演化。

AlterTale 是一个以小说为世界基线的剧情反事实游戏项目。玩家扮演故事中的角色，在关键决策点改变选择；系统根据当前世界状态、人物目标、认知与行动条件，逐步推演后续事件。

玩家操作的主要粒度是战略和剧情决策，例如北伐、撤军、调遣、谈判与结盟。

## 第一个 demo：荆州（当时名为《异章：荆州》）

以《三国演义》的“关羽北伐襄樊—荆州危机—败走麦城”作为局部测试窗口，玩家首先扮演刘备。

比较两种起点：

- 原著基线：采用所选原著版本中这一时期的部署。
- 反事实起点：设定诸葛亮已提前留守荆州，重新推演后续事件。

第二种起点是实验性世界设定；诸葛亮到任的时间和调遣过程需要在模型中说明。模型需要计算留守对防御、外交、人员配置与其他地区的影响，不预设关羽必胜或荆州必然安全。

详细范围与验收标准见 [荆州 demo 说明](docs/jingzhou-demo.md)。

## 工作原则

- 世界状态负责记录事实，角色认知允许不完整或错误。
- 原著事件需要检查前置条件；条件变化后可以保留、变形或失效。
- 新事件需要有可追溯的行动条件、角色动机和状态变化。
- 每次推演推进到下一个重要事件或玩家决策点，再根据新状态继续。
- 原文事实、对原文的解释和实验模型假设分别记录，事实引用保留章节及版本定位。
- 小说是故事基线；反事实结果是模型下的可能发展。

## 路线图

刘备线按时代推进，现已有入川、汉中、荆州三段，可以连打。原著是默认走向：一路照原著下令就照演义展开，偏离之后自由推演；每个时代的结局决定下一段世界线怎么分叉。机制、世界线规划、决策点、原著事件池、测试方法和里程碑见 [路线图](docs/roadmap.md)。[荆州 demo 说明](docs/jingzhou-demo.md) 是早期的规格，已由路线图取代。

## 待评估的参考项目

| 项目 | 评估重点 |
| --- | --- |
| [Sabre](https://github.com/sgware/sabre) | 已定义行动、人物目标与认知下的事件序列规划 |
| [StoryWorld Engine](https://github.com/MaxfanO/storyworld-engine) | 世界状态、分支隔离、检查点与因果链记录 |
| [There and Back Again](https://github.com/alex-calderwood/there-and-back) | 从自然语言提取形式化故事模型的方法 |

采用依赖或复制代码之前，检查实现、接口、运行条件和许可证。技术栈与引擎尚未确定。

## 当前状态

已有一个可玩原型：[`web/index.html`](web/index.html)。

- 玩家扮演刘备，可从入川、汉中、荆州、北伐任一时代开局，也可以一路连打；第一回为预写内容。“孔明留守荆州”早先是荆州的一个独立起点，现已从开局页撤下：连着打时在入川只召张飞、赵云即可得到这个局面。
- 每回分两步：先**推演**（Claude 只输出结构化的事件与局势：谁在哪做了什么、为什么、结果、刘备是否得知，以及兵马、城池、选项），立即存档；再**说书**（另一次调用把已定事件写成章回体，不得改动事实）。
- 推演的记忆是事件记录而非小说原文；玩家可设方略与授权，前方将帅据此自决；命令按驿马时日在途。
- 可以回到任一回另作决断，形成分支；约八到十二回收束到结局，并与原著对照。
- 在 claude.ai 中作为 Artifact 打开时直接调用 Claude；本地用浏览器打开 `web/index.html` 时，在开局页底部填写 API（只存在本机浏览器）：
  - Anthropic API Key：推演、说书用 `claude-sonnet-5-5`，拆令、预检等小活用 `claude-haiku-5-5`；
  - 或勾选"改用 OpenAI 兼容接口"，填接口地址（如 `https://api.deepseek.com/v1`、本地 Ollama 的 `http://localhost:11434/v1`）、Key、主模型名与小活模型名。推演规则按 Claude 调校，换用别家模型时效果要自行试；不允许网页直接调用（跨域）的接口会被浏览器拦下。

测试：`node tools/playtest.js --starts canon --strategies prudent,delegate` 只跑推演、不说书，用本机 `claude` CLI 自动打完整局，结果写入 `playtest-out/`。

## AGY 后端与 Antigravity 插件（`agy-plugin` 分支）

本分支新增了基于本机 `agy` CLI 的流式故事后端，以及可直接安装到 Antigravity 的 MCP App 前端插件：

- **Antigravity 插件安装与构建**：
  ```bash
  cd plugin && npm install && npm run build
  ln -sfn "$(pwd)" ~/.gemini/config/plugins/altertale
  ```
  之后可在 Antigravity 左侧边栏或右侧面板 `+` 菜单打开「天命未定」，或直接对助手说“打开天命未定”。存档与书架数据持久化在 `${PLUGIN_DATA}`（默认 `~/.gemini/antigravity/plugin_data/altertale`），可在「存档与设置」中自由切换推演 / 拆令 / 军师拟令对应的 AGY 模型。
- **独立本地网页模式（零 API Key）**：
  ```bash
  node tools/agy-server.mjs --port 8787
  ```
  浏览器打开 `http://127.0.0.1:8787` 即可直接连接本机 `agy` 后端游玩。
- **用 AGY 后端跑自动化对局测试**：
  ```bash
  node tools/playtest.js --backend agy --era jingzhou --starts canon --strategies delegate --turns 1
  ```

原型以“故事好看”为先，暂不包含上文开发顺序中的规划器与形式化世界模型。
