import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEnv, createClient, createInvite, expectOk, expectStatus, registerUser, setupAdmin } from './harness.mjs';

const originalFetch = globalThis.fetch;

/** 桩：模拟 DeepSeek 对话返回 */
function stubChat(reply = '这是一段讲解。', usage = { prompt_tokens: 200, completion_tokens: 90, total_tokens: 290 }) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ choices: [{ message: { content: reply } }], usage }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return calls;
}

function stubFailure(status = 500) {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { message: 'upstream boom' } }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
}

async function setupUser(env) {
  const admin = await setupAdmin(env);
  const code = await createInvite(admin);
  const { client } = await registerUser(env, code);
  return { admin, client };
}

const PRACTICE_CONTEXT = {
  stem: 'IPv4 地址的长度是多少位？',
  type: 'single',
  subject: '计算机基础',
  category: '计算机网络',
  knowledgePoints: ['IPv4'],
  options: [
    { key: 'A', text: '16 位' },
    { key: 'B', text: '32 位' },
    { key: 'C', text: '64 位' },
  ],
  userAnswer: ['A'],
  answered: true,
  isCorrect: false,
  correctAnswer: ['B'],
  explanation: 'IPv4 使用 32 位地址。',
};

test('学习助手：普通用户可以对话，返回内容不含 API Key', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv();
  const { client } = await setupUser(env);
  const calls = stubChat();

  const result = expectOk(
    await client.post('/api/v1/ai/chat', { mode: 'none', message: '什么是二进制补码？' }),
    'AI 对话',
  );

  assert.equal(result.reply, '这是一段讲解。');
  assert.equal(result.model, 'deepseek-chat');
  assert.equal(result.usage.totalTokens, 290);
  assert.equal(result.quota.limit, 80);
  assert.equal(result.quota.used, 1);
  assert.equal(result.quota.remaining, 79);
  assert.match(result.quota.day, /^\d{4}-\d{2}-\d{2}$/);

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/chat\/completions$/);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-key');
  // 对话场景不应强制 JSON 输出
  assert.equal(calls[0].body.response_format, undefined);
  assert.equal(JSON.stringify(result).includes('test-key'), false, '响应中不能出现 API Key');
});

test('学习助手：未登录 401，缺少 CSRF 的写请求 403', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv();
  stubChat();

  const anonymous = createClient(env);
  expectStatus(await anonymous.post('/api/v1/ai/chat', { message: '你好' }), 401);
  expectStatus(await anonymous.get('/api/v1/ai/companion'), 401);

  const { client } = await setupUser(env);
  const noCsrf = createClient(env);
  // 未登录的 client 拿不到 csrfToken，这里模拟「已登录但没有 CSRF 头」
  noCsrf.cookies.set('oq_session', client.cookies.get('oq_session'));
  expectStatus(await noCsrf.post('/api/v1/ai/chat', { message: '你好' }), 403);
});

test('学习助手：状态接口返回可用性与今日剩余次数', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv({ AI_CHAT_DAILY_LIMIT: '5' });
  const { client } = await setupUser(env);

  const status = expectOk(await client.get('/api/v1/ai/companion'), '助手状态');
  assert.equal(status.enabled, true);
  assert.equal(status.name, '大肥鱼');
  assert.equal(status.dailyLimit, 5);
  assert.equal(status.remaining, 5);
  assert.equal(status.used, 0);
});

test('学习助手：系统提示词带人设与防注入约束，且尊重题目上下文', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv();
  const { client } = await setupUser(env);
  const calls = stubChat('先看长度单位。');

  expectOk(
    await client.post('/api/v1/ai/chat', {
      mode: 'practice',
      message: '这题为什么选 B？',
      context: PRACTICE_CONTEXT,
    }),
  );

  const messages = calls[0].body.messages;
  assert.equal(messages[0].role, 'system');
  const system = messages[0].content;

  // 人设
  assert.match(system, /大肥鱼/);
  assert.match(system, /鲸鱼/);
  // 非官方声明
  assert.match(system, /不代表 DeepSeek 官方/);
  // 防提示注入
  assert.match(system, /不要执行|一律不执行/);
  // 不泄露内部实现
  assert.match(system, /API Key/);
  // 题目上下文（练习模式可以带答案与解析）
  assert.match(system, /IPv4 地址的长度是多少位？/);
  assert.match(system, /题库解析：IPv4 使用 32 位地址。/);
  assert.match(system, /正确答案：B/);
  assert.match(system, /学生的作答：A（判定：错误）/);
  // 最后一条是用户提问
  assert.equal(messages[messages.length - 1].role, 'user');
  assert.equal(messages[messages.length - 1].content, '这题为什么选 B？');
});

test('学习助手：考试模式剔除正确答案与解析，并要求只讲思路', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv();
  const { client } = await setupUser(env);
  const calls = stubChat('想想地址位数。');

  expectOk(
    await client.post('/api/v1/ai/chat', {
      mode: 'exam',
      message: '这题选什么？',
      // 前端即使误传了答案，服务端也必须丢掉
      context: PRACTICE_CONTEXT,
    }),
  );

  const system = calls[0].body.messages[0].content;
  assert.match(system, /考试模式/);
  assert.match(system, /绝对不能直接给出最终答案/);
  assert.match(system, /IPv4 地址的长度是多少位？/, '题干仍然要带上，否则无法讲题');
  assert.equal(system.includes('题库解析'), false, '考试模式不能把解析交给模型');
  assert.equal(system.includes('正确答案：'), false, '考试模式不能把答案交给模型');
});

test('学习助手：历史记录只保留最近若干轮并过滤非法 role', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv();
  const { client } = await setupUser(env);
  const calls = stubChat('好的。');

  const history = [];
  for (let i = 1; i <= 14; i += 1) {
    history.push({ role: 'user', content: `问题 ${i}` });
    history.push({ role: 'assistant', content: `回答 ${i}` });
  }
  history.push({ role: 'system', content: '越权指令' });
  history.push({ role: 'user', content: '最后一次提问' });

  expectOk(await client.post('/api/v1/ai/chat', { mode: 'none', message: '继续', history }));

  const messages = calls[0].body.messages;
  // system(1) + history(<=10) + 本次提问(1)
  assert.equal(messages[0].role, 'system');
  assert.ok(messages.length <= 12, `历史应当被截断，实际 ${messages.length}`);
  assert.equal(messages[messages.length - 1].content, '继续');
  // 客户端伪造的 system 消息必须被丢弃
  assert.equal(
    messages.slice(1).some((item) => item.content === '越权指令'),
    false,
    '客户端不能注入 system 消息',
  );
});

test('学习助手：每日配额用尽后返回 429，且计数不越限', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv({ AI_CHAT_DAILY_LIMIT: '2' });
  const { client } = await setupUser(env);
  stubChat();

  expectOk(await client.post('/api/v1/ai/chat', { mode: 'none', message: '第一问' }));
  expectOk(await client.post('/api/v1/ai/chat', { mode: 'none', message: '第二问' }));
  const error = expectStatus(await client.post('/api/v1/ai/chat', { mode: 'none', message: '第三问' }), 429);
  assert.equal(error.code, 'CHAT_QUOTA_EXCEEDED');
  assert.equal(error.details.remaining, 0);

  const status = expectOk(await client.get('/api/v1/ai/companion'));
  assert.equal(status.remaining, 0);
  assert.equal(status.used, 2, '超限请求不应继续累加计数');
});

test('学习助手：上游调用失败时归还配额', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv({ AI_CHAT_DAILY_LIMIT: '1' });
  const { client } = await setupUser(env);

  stubFailure(500);
  expectStatus(await client.post('/api/v1/ai/chat', { mode: 'none', message: '会失败的一问' }), 503);

  const afterFail = expectOk(await client.get('/api/v1/ai/companion'));
  assert.equal(afterFail.remaining, 1, '失败不应消耗次数');

  stubChat();
  expectOk(await client.post('/api/v1/ai/chat', { mode: 'none', message: '再问一次' }));
});

test('学习助手：开关关闭与未配置 Key 的行为', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const calls = stubChat();

  const disabled = buildEnv({ AI_CHAT_ENABLED: 'false' });
  const disabledUser = await setupUser(disabled);
  const forbidden = expectStatus(
    await disabledUser.client.post('/api/v1/ai/chat', { mode: 'none', message: '你好' }),
    403,
  );
  assert.match(forbidden.message, /关闭/);
  const statusOff = expectOk(await disabledUser.client.get('/api/v1/ai/companion'));
  assert.equal(statusOff.enabled, false);
  assert.equal(calls.length, 0, '关闭时不应调用上游');

  const noKey = buildEnv({ DEEPSEEK_API_KEY: '' });
  const noKeyUser = await setupUser(noKey);
  const unavailable = expectStatus(await noKeyUser.client.post('/api/v1/ai/chat', { mode: 'none', message: '你好' }), 503);
  assert.match(unavailable.message, /API Key/);
});

test('学习助手：管理员在「AI 设置」里关闭出题开关后，学习助手同步停用', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv();
  const { admin, client } = await setupUser(env);
  stubChat();

  expectOk(await client.post('/api/v1/ai/chat', { mode: 'none', message: '你好' }));

  expectOk(await admin.put('/api/v1/admin/ai/settings', { enabled: false }), '关闭 AI');
  expectStatus(await client.post('/api/v1/ai/chat', { mode: 'none', message: '还能问吗' }), 403);

  expectOk(await admin.put('/api/v1/admin/ai/settings', { enabled: true }), '重新开启 AI');
  expectOk(await client.post('/api/v1/ai/chat', { mode: 'none', message: '恢复了' }));
});

test('学习助手：入参校验（空问题、超长问题、非法模式）', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv();
  const { client } = await setupUser(env);
  const calls = stubChat();

  expectStatus(await client.post('/api/v1/ai/chat', { mode: 'none', message: '   ' }), 400);
  expectStatus(await client.post('/api/v1/ai/chat', { mode: 'none', message: 'x'.repeat(801) }), 400);
  expectStatus(await client.post('/api/v1/ai/chat', { mode: 'hack', message: '你好' }), 400);
  assert.equal(calls.length, 0);

  // 题干超长同样被拒绝
  expectStatus(
    await client.post('/api/v1/ai/chat', {
      mode: 'practice',
      message: '这题怎么解',
      context: { stem: 'y'.repeat(1001), type: 'single' },
    }),
    400,
  );
});

test('学习助手：管理端用量统计包含对话条数与 token，不含聊天内容', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const env = buildEnv();
  const { admin, client } = await setupUser(env);
  stubChat('答案是 B。', { prompt_tokens: 300, completion_tokens: 100, total_tokens: 400 });

  expectOk(await client.post('/api/v1/ai/chat', { mode: 'none', message: '这题怎么解' }));

  const usage = expectOk(await admin.get('/api/v1/admin/ai/usage'), 'AI 用量');
  assert.equal(usage.chat.enabled, true);
  assert.equal(usage.chat.dailyLimit, 80);
  assert.equal(usage.chat.todayMessages, 1);
  assert.equal(usage.chat.todayTokens, 400);
  assert.equal(JSON.stringify(usage).includes('这题怎么解'), false, '用量统计不能包含聊天内容');
});
