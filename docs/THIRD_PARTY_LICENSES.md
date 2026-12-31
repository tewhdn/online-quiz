# 第三方许可证说明

本项目通过 npm 依赖使用以下开源项目，未复制其源码到业务目录。

| 项目 | 版本 | 许可证 | 用途 |
| --- | --- | --- | --- |
| [Naive UI](https://github.com/tusen-ai/naive-ui) | 2.45.3 | MIT | Vue 3 组件库：菜单、下拉、弹窗、消息、分页、加载、进度、表格、主题 |
| [Lucide](https://github.com/lucide-icons/lucide) / `@lucide/vue` | 1.61.0 | ISC | 界面图标 |
| [jsonrepair](https://github.com/josdejong/jsonrepair) | 3.15.0 | ISC | 修复 AI 返回的轻微非法 JSON（尾逗号、未闭合括号等） |
| [Vue](https://github.com/vuejs/core) | 3.5.44 | MIT | 前端框架 |
| [Vue Router](https://github.com/vuejs/router) | 4.5.1 | MIT | 路由 |
| [Pinia](https://github.com/vuejs/pinia) | 3.0.4 | MIT | 状态管理 |
| [Vite](https://github.com/vitejs/vite) | 7.3.7 | MIT | 构建工具 |

## 评估但未采用

| 项目 | 许可证 | 原因 |
| --- | --- | --- |
| [shadcn-vue](https://github.com/unovue/shadcn-vue) | MIT | 需要 Tailwind，会与现有 CSS 体系冲突，改动范围过大 |
| [Vue Vben Admin](https://github.com/vbenjs/vue-vben-admin) | MIT | 完整后台框架，会替换现有工程架构 |

许可证原文可在对应仓库的 `LICENSE` 文件查看：

- Naive UI：https://github.com/tusen-ai/naive-ui/blob/main/LICENSE
- Lucide：https://github.com/lucide-icons/lucide/blob/main/LICENSE
- shadcn-vue：https://github.com/unovue/shadcn-vue/blob/main/LICENSE
- Vben Admin：https://github.com/vbenjs/vue-vben-admin/blob/main/LICENSE

## 形象素材

「大肥鱼 / 鲸鱼娘」是 DeepSeek 社区自发形成的去中心化形象，**与深度求索公司无隶属关系，也不代表其官方立场**。

| 素材 | 来源 | 许可证 | 用途 |
| --- | --- | --- | --- |
| Q 版大肥鱼角色设定图 | [TreapGoGo/deepseek-whale-girl](https://github.com/TreapGoGo/deepseek-whale-girl)（[资产库](https://treapgogo.github.io/deepseek-whale-girl/)） | MIT | 裁剪为 `apps/web/public/whale-avatar-96.png` 与 `whale-avatar-256.png`，用作聊天头像与悬浮按钮 |

- 本项目只取该设定图的**面部特写**做圆形头像，未使用社区画廊中的其它作品（画廊内作品署名与许可各不相同，部分为 CC BY-NC-SA 4.0，需单独确认）
- 仓库整体为 MIT，其 `LICENSE` 原文：https://github.com/TreapGoGo/deepseek-whale-girl/blob/main/LICENSE
- 若需商用或二次分发，请自行复核上游许可与素材的原始作者（该资产库为社区整理，是否覆盖全部画作授权以其仓库说明为准）
