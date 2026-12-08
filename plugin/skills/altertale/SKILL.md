---
name: altertale
description: >-
  Open and drive the AlterTale (天命未定) interactive counterfactual history game
  panel in Antigravity (三国蜀汉线、千里走单骑、随机一生与持久化书架). Use when the user asks
  to open 天命未定 / AlterTale, play counterfactual history stories, or check
  their AlterTale shelf/saves.
---

# 天命未定 · AlterTale 插件工作流

当用户要求打开 **天命未定** / **AlterTale**、开始三国反事实推演或随机一生、或查看书架存档时：

1. 直接调用 `altertale_open({})`（如果用户明确提到想看书架，可传 `view: "shelf"`）。
2. **不要**重复调用文件或命令行工具去探查游戏内容，一切交互与故事推演均由面板内的 AGY 后端自动完成。
3. 面板打开后，用一两句简体中文简短告知用户面板已就绪即可。
