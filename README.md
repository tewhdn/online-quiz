# 在线智能答题系统

一个可实际部署到 **Cloudflare Workers + D1** 的完整在线答题系统，包含邀请码注册、日常刷题、错题本、收藏、模拟考试、**大肥鱼 AI 桌宠**、DeepSeek AI 出题与人工审核、管理后台和自动化测试。

> 面向约 50 名用户、2000+ 道题的轻量部署场景，优先使用 Cloudflare 免费额度，不依赖 VPS、Docker、SMTP 或付费鉴权服务。

---

## 目录

- [功能概览](#功能概览)
- [技术栈](#技术栈)
- [项目结构](#项目结构)
- [快速开始](#快速开始)
- [常用命令](#常用命令)
- [部署到 Cloudflare](#部署到-cloudflare)
- [题库导入](#题库导入)
- [AI 出题](#ai-出题)
- [AI 桌宠（大肥鱼）](#ai-桌宠大肥鱼)
- [测试](#测试)
- [安全设计](#安全设计)
- [已知限制与取舍](#已知限制与取舍)
- [文档索引](#文档索引)

---

## 功能概览

### 普通用户

- 邀请码注册、用户名密码登录、修改密码
- 首页学习数据：今日/累计答题量与正确率、错题数、收藏数、最近考试
- 九种刷题方式：随机、顺序、按科目、按分类、按知识点、按题型、按难度、错题重练、收藏练习
- 内置 500 道十类信息技术自编题（单选 300 / 多选 100 / 判断 100），覆盖考纲 8 个模块
- 内置 **七科 2027 单招题库 560 道**（数学、物理、化学、生物、政治、历史、地理各 80 题，见 [题库说明](docs/QUESTION_BANK_2027.md)）
- **零延迟判分**：练习会话开始时一次性下发题目与判分 key，点击即为答案，答案在后台静默同步（离线/失败自动重试，结束前校验）；考试仍由服务端判分
- **题目图片**：题干、选项、解析都支持插图（Markdown `![说明](/api/v1/media/<id>)`），点击可放大；支持收藏、进度恢复、防重复提交
- 错题本：自动收录、累计答错次数、标记掌握、再次答错自动回到待复习
- 收藏列表与收藏练习
- 模拟考试：服务端计时与截止时间、答题卡、标记疑问、暂存答案、断网恢复、自动/手动交卷、成绩分析（题型得分、知识点表现、错题回顾）
- 系统公告与个人学习档案
- **大肥鱼 AI 桌宠**：一只鲸鱼娘站在页面角落，会眨眼、会晃、答对会跳，戳她就说话；刷题/考试页面自动带上当前题目，考试模式只讲思路不给答案；每日配额、调用失败自动返还次数、聊天内容不落库

### 管理员

- 仪表盘：用户、题库、考试、AI 调用、Token 用量、最近操作日志
- 用户管理：搜索、禁用/恢复、软删除、重置一次性初始密码、查看学习统计
- 邀请码：单个/批量生成、次数与有效期、禁用、使用记录（数据库只保存哈希）
- 题库：增删改查、发布/归档、批量修改分类、JSON/CSV 导入导出、多维筛选
- **题目插图**：题干/选项/解析编辑器内一键上传图片（自动压缩到 WebP、超大图拒绝），插入 Markdown 图片语法并即时预览
- 模拟考试：抽题规则（题型/难度/分类/知识点）、分值、时长、开放时间、成绩导出
- 公告管理
- AI 出题：大纲/资料/自定义主题三种模式，结果全部进入待审核队列；支持编辑、通过、拒绝、重新生成、批量审核
- 操作日志：关键管理操作可追溯

---

## 技术栈

| 层 | 技术 |
| --- | --- |
| 前端 | Vue 3（Composition API）+ TypeScript + Vite + Vue Router + Pinia + Naive UI 2 + Lucide 图标 + 统一 CSS 设计令牌 |
| 后端 | Cloudflare Workers（TypeScript，模块化路由/中间件/服务/仓储） |
| 数据库 | Cloudflare D1（SQLite），SQL 迁移文件管理 |
| 文件存储 | 图片默认存 D1（base64，单张 ≤ 700KB）；绑定 R2 后优先存 R2（单张 ≤ 8MB）；可选 R2 保存原始资料 |
| AI | DeepSeek Chat Completions API（出题用 JSON 输出模式，助手用纯文本），API Key 存 Worker Secret |
| 形象素材 | 大肥鱼 / 鲸鱼娘角色设定图（社区开源资产，MIT），抠成透明立绘，另生成眨眼帧 |
| 部署 | `wrangler deploy`，Worker 同时托管前端静态资源与 `/api/*` |
| UI 重构 | 见 [docs/UI_REFACTOR.md](docs/UI_REFACTOR.md) 与 [docs/THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md) |
| 测试 | Node 24 内置 `node:test` + `node:sqlite` 驱动的 D1 模拟层，直接调用 Worker 入口 |

### 为什么测试使用 Node 运行时？

`wrangler dev` / `vitest-pool-workers` 依赖 workerd。本项目在部分受限环境（如 Android 容器、arm64 受限地址空间）中 workerd 无法分配内存，因此提供了一套 **Node 24 + `node:sqlite`** 的 D1 兼容层：

- 加载真实 `migrations/*.sql`
- 使用**同一份 Worker 源码**（`src/index.ts` 的 `fetch` 入口）
- 覆盖认证、权限、判分、考试、AI、导入、AI 桌宠、题目图片、练习本地判分等 68 项集成测试

生产部署仍使用标准 Wrangler + D1，见 [docs/DEPLOY.md](docs/DEPLOY.md)。

---

## 项目结构

```
online-quiz/
├── apps/web/                     # Vue 3 前端
│   ├── src/
│   │   ├── api/                  # fetch 封装与类型化接口
│   │   ├── assets/               # 全局设计系统样式
│   │   ├── components/           # 通用组件（选项、分页、弹窗、提示、大肥鱼桌宠等）
│   │   ├── composables/          # Toast、主题等组合式函数
│   │   ├── layouts/              # 用户端 / 管理端 / 登录布局
│   │   ├── router/               # 路由与守卫
│   │   ├── stores/               # Pinia 认证状态 + 桌宠状态
│   │   ├── types/                # 前端类型定义
│   │   ├── utils/                # 格式化工具
│   │   ├── views/                # 页面（auth/dashboard/practice/exams/mistakes/favorites/profile/admin）
│   │   ├── App.vue
│   │   └── main.ts
│   ├── public/                   # favicon、安全响应头、桌宠立绘（pet-idle.png / pet-blink.png）
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   └── vite.config.ts
├── workers/api/                  # Cloudflare Worker 后端
│   ├── seeds/                    # 演示题库 + 500 道十类信息技术题库
│   ├── src/
│   │   ├── routes/               # 路由（含 admin/）
│   │   ├── middleware/           # 认证、CSRF、限流
│   │   ├── services/             # 业务逻辑（认证、题目、考试、AI 出题、AI 桌宠、文本提取、统计）
│   │   ├── repositories/         # D1 数据访问
│   │   ├── validators/           # 输入校验、题目结构校验与判分
│   │   ├── utils/                # 加密、HTTP、CSV、日志、错误
│   │   ├── types/                # 环境与模型类型
│   │   ├── router.ts
│   │   └── index.ts              # Worker 入口（API + 静态资源）
│   ├── migrations/0001_init.sql  # 建表、索引、初始配置
│   ├── migrations/0002_ai_chat.sql # 桌宠每日用量表
│   ├── migrations/0003_media.sql # 题目图片媒体表（media_assets）
│   ├── seeds/demo-questions.json # 演示题库（23 题）
│   ├── seeds/ten-category-it-500.json # 十类信息技术题库（500 题）
│   ├── seeds/2027-*-80.json      # 七科 2027 单招题库（各 80 题，共 560 题）
│   ├── test/                     # 68 项自动化测试
│   ├── wrangler.toml
│   └── package.json
├── scripts/                      # 运维脚本（Node 运行）
│   ├── create-admin.mjs          # 初始化管理员（SQLite / D1 / API）
│   ├── import-questions.mjs      # 批量导入 2000+ 题
│   ├── import-2027-bank.mjs      # 一键导入七科 2027 题库
│   ├── validate-questions.mjs    # 题库文件校验
│   ├── smoke-local.mjs           # 本地端到端冒烟验证（含图片与幂等）
│   ├── check-security.mjs        # 密钥与日志安全自检
│   ├── dev-server.mjs            # Node 本地运行（D1 模拟）
│   ├── dev-all.mjs               # 同时启动 API 与 Vite
│   └── node-runtime/             # D1 兼容层与迁移工具
├── docs/                         # 安装、部署、数据库、安全、格式、API、故障排查
├── .env.example                  # 仅占位符
├── .gitignore
├── package.json                  # npm workspaces
└── README.md
```

---

## 快速开始

### 环境要求

- Node.js **22+**（推荐 24）
- npm **10+**
- 部署时需要 Cloudflare 账号与 `wrangler`（随依赖安装）

```bash
npm install
```

### 方式 A：Node 本地运行（无需 workerd，推荐在此类受限环境使用）

```bash
# 1. 初始化数据库并创建管理员
node scripts/create-admin.mjs --sqlite workers/api/.local/quiz.sqlite --username admin --password 'YourPass123'

# 2. 导入演示题库（23 题）
npm run seed:demo

# 3. 构建前端（首次必须执行）
npm run build

# 4. 启动 API + 前端（同一端口，访问 http://127.0.0.1:8787）
npm run dev:local
```

登录：`admin` / 你设置的密码。

> 前端开发热更新：另开终端运行 `npm run dev:web`，Vite 在 5173 端口并把 `/api` 代理到 8787。

#### 没有 DeepSeek Key 也能先看效果

`scripts/dev-server.mjs` 支持一个只在本地生效的模拟开关（Worker 代码与线上部署不受影响）：

```bash
# workers/api/.dev.vars
DEEPSEEK_API_KEY=sk-local-mock-not-a-real-key
DEEPSEEK_MOCK=1
```

开启后「大肥鱼」的回复由本地生成（会带一行「本地模拟回复」提示），可以完整体验：桌宠出现并站立、眨眼、带上当前题目、考试模式只讲思路、每日配额递减、失败重试。AI 出题仍走真实接口，需要真 Key。

### 方式 B：标准 Cloudflare 本地开发（wrangler）

```bash
# 需要 workerd 能在本机运行
npm run db:migrate:local
npm run build
npm run dev:api          # wrangler dev，默认 http://127.0.0.1:8787
```

初始化管理员（本地 D1）：

```bash
node scripts/create-admin.mjs --username admin --sqlite .wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite
```

或使用带 `ADMIN_SETUP_TOKEN` 的初始化接口：

```bash
# workers/api/.dev.vars 中设置 ADMIN_SETUP_TOKEN=your-token
curl -X POST http://127.0.0.1:8787/api/v1/admin/bootstrap \
  -H 'content-type: application/json' -H 'x-setup-token: your-token' \
  -d '{"username":"admin","password":"YourPass123"}'
```

---

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run dev:local` | Node 运行时启动 API + Vite（同端口 8787） |
| `npm run dev:web` | 仅启动 Vite 前端（5173） |
| `npm run dev:api` | `wrangler dev`（需要 workerd） |
| `npm run build` | 构建前端到 `apps/web/dist` |
| `npm run check` | 前后端 TypeScript 类型检查 |
| `npm test` | 运行 68 项自动化测试 |
| `npm run seed:demo` | 向本地数据库导入演示题库 |
| `npm run seed:2027` | 向本地数据库导入七科 2027 单招题库（各 80 题） |
| `npm run seed:2027:preview` | 仅校验七科 2027 题库并预览导入结果，不写入 |
| `npm run smoke:local` | 对本地运行的实例做端到端冒烟验证（需先启动 dev-server） |
| `npm run questions:validate -- 文件` | 校验题库文件 |
| `npm run questions:import -- 文件 --commit --remote` | 批量导入到 D1 |
| `npm run admin:create -- --username admin --remote` | 创建管理员 |
| `npm run security:check` | 扫描密钥泄露与敏感日志 |
| `npm run db:migrate:local` | 本地应用 D1 迁移（wrangler） |
| `npm run db:migrate:remote` | 生产 D1 应用迁移 |
| `npm run deploy` | 构建前端并部署 Worker |

---

## 部署到 Cloudflare

完整步骤见 [docs/DEPLOY.md](docs/DEPLOY.md)，核心流程：

```bash
npx wrangler login
npx wrangler d1 create online-quiz          # 复制 database_id 到 wrangler.toml

npm run build
npm run db:migrate:remote

npx wrangler secret put DEEPSEEK_API_KEY    # AI 出题必需
npx wrangler secret put ADMIN_SETUP_TOKEN   # 可选，用于初始化接口

npm run deploy
```

部署后在 `https://<worker>.workers.dev` 验证：

```bash
curl https://<worker>.workers.dev/api/v1/health
```

初始化管理员（二选一）：

```bash
# 通过 API
node scripts/create-admin.mjs --username admin --api https://<worker>.workers.dev --setup-token <token>

# 或通过 wrangler 直接写 D1
node scripts/create-admin.mjs --username admin --remote --db online-quiz
```

> DeepSeek API 费用与 Cloudflare 无关；Cloudflare 免费额度也可能调整，详见部署文档。

---

## 题库导入

项目内置三套种子题库：

- `workers/api/seeds/demo-questions.json`：23 道演示题
- `workers/api/seeds/ten-category-it-500.json`：**500 道十类信息技术自编题**（见 [题库说明](docs/QUESTION_BANK_500.md)）
- `workers/api/seeds/2027-*-80.json`：**七科 2027 单招训练题库 560 道**（数学/物理/化学/生物/政治/历史/地理各 80 题，见 [题库说明](docs/QUESTION_BANK_2027.md)）

一键导入本地库：

```bash
npm run seed:demo            # 23 道演示题
npm run seed:ten-category    # 500 道十类信息技术题
npm run seed:2027            # 560 道七科 2027 单招题（先 preview 再写入）
npm run seed:2027:preview    # 只校验与预览，不写库
```

导入到生产 D1（先应用迁移，再导入并发布）：

```bash
npm run db:migrate:remote
node scripts/import-2027-bank.mjs --remote --commit
```

支持 JSON 与 CSV，先预览再写入：

```bash
# 预览
npm run questions:validate -- questions.json
npm run questions:import -- questions.json --remote

# 写入
npm run questions:import -- questions.json --commit --remote --status published
```

- 单条题目使用与 API 完全相同的校验规则
- 默认跳过与现有题库题干完全相同的题目（`--allow-duplicates` 可强制）
- 自动创建缺失分类，不会清空题库
- 格式说明与完整示例：[docs/QUESTION_FORMAT.md](docs/QUESTION_FORMAT.md)

---

## 题目图片

题干、选项、解析都支持插图（数学公式图、化学结构、历史地图、地理示意图等）。

- **存储**：图片存在 `media_assets` 表。绑定 R2 时优先写 R2（单张 ≤ 8MB）；未绑定 R2 时以 base64 存 D1（单张 ≤ 700KB，前端上传前会自动压缩到 WebP）。
- **引用方式**：题目的文本字段里写标准 Markdown 图片语法 `![说明](/api/v1/media/img_xxx)`，其余文字照常；不需要改数据库结构，导入/导出/CSV 都能带上图片。
- **上传**：管理后台「题库 → 编辑题目」的题干/选项/解析旁都有「插入图片」按钮，选图后自动压缩并插入 Markdown，编辑区即时预览。
- **显示**：练习、考试、错题本、收藏、成绩复盘等页面用统一的 `RichContent` 组件渲染，只解析图片语法、其余文本转义（不注入任意 HTML），图片点击可放大。
- **安全**：只接受 PNG/JPEG/WebP/GIF/AVIF 位图（按文件魔数识别，**拒绝 SVG** 等可执行内容）；上传限管理员、限流；读取需登录；响应带 `private, max-age=31536000, immutable` 与 ETag，命中回 304。

接口细节见 [docs/API.md](docs/API.md#题目图片媒体)。

---

## 刷题性能

「把刷题速度优化到极致」落到三处：

1. **会话只需要一次往返**：开始练习时把题目、收藏状态、以及判分所需的 key 一起返回；进入练习页直接渲染缓存，不再二次 GET。
2. **点击即出答案（本地判分）**：判分规则与服务端完全一致（多选集合相等、判断题归一化），作答后立即显示对错与解析，网络请求在后台静默发送；失败自动重试，结束练习前会校验全部同步完成。考试保持服务端判分。
3. **后端批量查询**：错题/收藏抽题、建会话、统计计数、提交作答等关键路径改为 D1 `batch` 单次往返（含幂等 `INSERT OR IGNORE`），会话视图的 4 条查询合并为一次 batch。

> 说明：练习模式为了零延迟判分，会把正确答案提前下发到前端；如需「作答前绝对不下发答案」的强约束场景，请使用**考试**模式，考试全程服务端判分。

---

## AI 出题

1. 管理员在 **管理后台 → AI 出题中心** 选择模式：
   - **大纲出题**：粘贴大纲/知识点范围
   - **资料出题**：上传 TXT/PDF/DOCX，或粘贴正文
   - **自定义主题**：输入主题与要求
2. Worker 调用 DeepSeek（JSON 输出模式），服务端校验结构、答案、选项与重复
3. 合法题目进入 **待审核队列**，管理员编辑/通过/拒绝/重新生成
4. 通过后才写入正式题库（默认发布）

安全与费用控制：

- API Key 只存在 Worker Secret，前端不可见
- 仅管理员可调用；每日任务上限、单次生成上限、输入字符上限可配置
- 记录模型、Token 用量、任务状态；失败不写入题库
- AI 返回内容一律视为不可信数据，先校验后入库

---

## AI 桌宠（大肥鱼）

登录后页面角落会站着一只鲸鱼娘桌宠（形象来自社区开源的「大肥鱼 / 鲸鱼娘」资产，见 [docs/THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md)）。

**怎么用**：戳她 → 头顶冒出一句话输入条 → 打字回车，她就在气泡里回你。她会自己眨眼、呼吸、轻轻晃；答对了会跳，答错了会低头记下来。按住可以拖到屏幕任意角落，位置会被记住。

- **随处可聊**：任意页面都能问知识点、学习方法、题目思路
- **会主动搭话**：你搭理过她之后，换新题时会问一句「要我一起看看吗」（每 2 分钟最多一次，可静音）
- **答题页自动带题**：刷题与考试页面会把当前题干、选项、知识点一并交给 AI，不用手动粘贴
- **考试保护**：考试模式下她会先说明「只讲思路，不给答案」，输入框提示也会变；服务端强制剔除正确答案与解析，系统提示词也要求不得给最终答案
- **不存聊天记录**：对话只存在浏览器内存里，刷新即清空；服务端只记录「当天问了几条 + token 用量」（`ai_chat_usage` 表），用于配额与成本统计
- **配额与容错**：默认每人每天 80 条、每 5 分钟 20 条；上游调用失败会自动返还次数
- **无障碍**：桌宠是 `role="button"`，可 Tab 聚焦、回车/空格叫出输入条；气泡是 `aria-live` 区域；Esc 收起；尊重 `prefers-reduced-motion`（关掉呼吸与摇晃动画）

相关配置（`wrangler.toml [vars]` 或 `.dev.vars`）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `AI_CHAT_ENABLED` | `true` | 设为 `false` 整体关闭，桌宠自动消失 |
| `AI_CHAT_DAILY_LIMIT` | `80` | 每用户每天最多提问条数（1-1000） |
| `AI_CHAT_MAX_OUTPUT_TOKENS` | `700` | 单条回复 token 上限（128-4096），越小越省钱 |

> 桌宠与 AI 出题共用 `DEEPSEEK_API_KEY`；管理后台把「AI 出题」总开关关掉时，桌宠也会同步停用。管理端可在 **AI 出题 → 用量** 里看到每日对话条数与 token 消耗。

---

## 测试

```bash
npm test
```

覆盖范围：

- 注册/登录/退出、邀请码并发上限、用户名重复、禁用账号、密码重置与强制改密、登录限流、CSRF
- 权限：普通用户访问管理接口、伪造角色、读取答案、跨用户数据隔离
- 判分：单选/多选（顺序无关）/判断/非法答案、重复提交幂等、客户端伪造分数无效
- 考试：题目不足报错、试卷不含答案、服务端计时与自动交卷、重复交卷、历史快照
- AI：合法/非法 JSON、轻微 JSON 修复、自动分批、单批失败 partial、缺失答案、错误题型、默认待审核、每日限额、功能开关、Key 不泄露
- AI 桌宠：普通用户可用、考试模式剔除答案与解析、提示词防注入、历史截断与 system 伪造拦截、每日配额、失败返还配额、开关联动、用量统计不含聊天内容
- 导入：预览不落库、非法 JSON、缺失字段行号、重复策略（跳过/更新/新建）、CSV、部分失败、不覆盖题库
- 题目图片：上传/读取字节一致、ETag 与 304、权限（未登录/普通用户）、拒绝 SVG 与伪装图片、删除后 404
- 练习极速判分：start/get 下发 keys 与题目一一对应、重复提交幂等、错题重练、收藏练习

---

## 安全设计

- 密码：PBKDF2-HMAC-SHA256（WebCrypto 原生实现）+ 16 字节随机盐；格式 `pbkdf2$sha256$iter$salt$hash`，禁止明文/Base64/MD5/单次 SHA-256
- 会话：32 字节随机令牌，只保存 SHA-256；HttpOnly + SameSite=Strict + Secure（HTTPS）
- CSRF：会话绑定令牌 + `X-CSRF-Token` + 同源校验
- 权限：所有管理接口在服务端校验角色；前端守卫仅改善体验
- 限流：D1 原子计数，登录/注册/答题/AI/导入分级限制
- 邀请码：60 bit 随机、只存哈希、掩码展示、原子占用名额
- 答案保密：作答前不下发答案/解析；考试试卷不含答案；成绩由服务端计算
- 审计：关键管理操作写入 `admin_audit_logs`，不含密码/令牌/密钥
- 上传：类型、大小、解压上限校验；扫描版 PDF 明确提示 OCR；资料按数据而非指令处理
- 响应头：CSP、nosniff、Referrer-Policy、frame-ancestors 等

细节与取舍：[docs/SECURITY.md](docs/SECURITY.md)。

---

## 已知限制与取舍

1. **密码哈希使用 PBKDF2 而非 Argon2id**：Workers 无原生 Argon2id，WASM 实现的 CPU/内存开销不适合免费计划。默认 100000 次迭代，可通过 `PASSWORD_ITERATIONS` 调整；若触发 Worker CPU 限制（1102），请下调迭代次数或升级 Workers Paid。详见安全文档。
2. **PDF/DOCX 文本提取为内置轻量实现**：不依赖第三方库；扫描版 PDF、加密 PDF、特殊 CID 字体的 PDF 无法提取时会明确报错并提示 OCR。DOCX 仅读取正文 XML，不包含批注/页眉。
3. **workerd 本地开发**：部分受限 ARM/Android 容器无法运行 workerd（tcmalloc 内存分配失败）。本项目提供 Node 运行时用于本地验收，生产仍走标准 Wrangler。
4. **测试方式**：使用 Node + `node:sqlite` 驱动真实 Worker 代码，而非 `vitest-pool-workers`。D1 的 SQL 与事务语义已尽量对齐，但极端并发行为建议在真实 D1 上复测。
5. **AI 出题为同步请求**：单次最多 50 题；系统会按每批最多 10 题自动拆分并汇总，总耗时随题量增加，仍受 Worker 执行时间限制。
6. **未在真实 Cloudflare 账号上验证部署**：本仓库交付时无法访问你的 Cloudflare 账号，部署步骤按官方 Wrangler 流程编写；首次部署请按 [docs/DEPLOY.md](docs/DEPLOY.md) 逐项验证。
7. **软删除策略**：用户与题目均为软删除，历史答题/成绩保留；不提供物理删除入口。
8. **无 SMTP**：不提供邮件验证与找回密码，忘记密码由管理员重置。
9. **桌宠对话是同步 JSON 响应**：暂未做流式输出（Node 本地运行时会把响应整体缓冲，做流式会让本地与线上行为不一致）。单条回复上限 700 token，通常 2-5 秒返回。
10. **桌宠无法彻底防作弊**：考试模式下服务端已剔除答案与解析、提示词也禁止给答案，但大模型仍可能从题干直接推断出答案。若考试诚信要求更高，请把 `AI_CHAT_ENABLED` 设为 `false`。
11. **题目图片默认存 D1**：单张上限 700KB（前端会自动压缩），若需要更大原图，请在 `wrangler.toml` 打开 R2 绑定（`[[r2_buckets]]`，binding 名 `R2`），上限提升到 8MB；本地 Node 运行时没有 R2，走 D1 兜底。
12. **练习模式答案随会话下发**：为了零延迟本地判分，练习接口会返回判分 key（正确答案+解析），属于以「快」为优先的取舍；考试接口不下发答案。

---

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [docs/INSTALL.md](docs/INSTALL.md) | 安装、本地开发、初始化管理员 |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Cloudflare 部署、D1 迁移、Secret、验证 |
| [docs/DATABASE.md](docs/DATABASE.md) | 表结构、索引、关系、数据保留 |
| [docs/SECURITY.md](docs/SECURITY.md) | 安全措施、密码哈希取舍、威胁模型 |
| [docs/QUESTION_FORMAT.md](docs/QUESTION_FORMAT.md) | JSON/CSV 题库格式与示例 |
| [docs/QUESTION_BANK_2027.md](docs/QUESTION_BANK_2027.md) | 七科 2027 单招训练题库说明（560 题） |
| [docs/API.md](docs/API.md) | 完整 API 清单与响应格式 |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | 常见问题与排查 |
| [docs/THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md) | 依赖与形象素材许可 |

---

## License

本项目代码可自由用于学习与自建部署；演示题库仅用于格式示例，不代表任何官方考试原题。
