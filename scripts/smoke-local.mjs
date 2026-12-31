/**
 * 本地端到端烟测：登录 → 查看科目 → 开始刷题 → 本地判分 key → 提交 → 上传/读取图片 → 清理
 * 用法：node scripts/smoke-local.mjs [baseUrl] [username] [password]
 */
const base = process.argv[2] ?? 'http://127.0.0.1:8791';
const username = process.argv[3] ?? 'admin';
const password = process.argv[4];
if (!password) {
  console.error('用法：node scripts/smoke-local.mjs <baseUrl> <username> <pwd>');
  process.exit(1);
}

const cookies = new Map();
let csrf = null;

async function call(method, path, { json, form, raw = false } = {}) {
  const headers = new Headers({ 'cf-connecting-ip': '127.0.0.1' });
  if (json !== undefined) headers.set('content-type', 'application/json');
  if (cookies.size) headers.set('cookie', Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; '));
  if (csrf) headers.set('x-csrf-token', csrf);
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: json !== undefined ? JSON.stringify(json) : form,
  });
  for (const raw of response.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index === -1) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (/Max-Age=0/i.test(raw) || value === '') cookies.delete(name);
    else cookies.set(name, value);
  }
  if (raw) return response;
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (data?.data?.csrfToken) csrf = data.data.csrfToken;
  return { status: response.status, data };
}

function ok(label, condition, detail = '') {
  console.log(`${condition ? '✔' : '✖'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!condition) process.exitCode = 1;
}

const login = await call('POST', '/api/v1/auth/login', { json: { username, password } });
ok('登录', login.status === 200 && login.data?.ok === true, `HTTP ${login.status}`);
if (login.status !== 200) {
  console.error('请用正确的账号密码运行：node scripts/smoke-local.mjs <baseUrl> <username> <pwd>');
  process.exit(1);
}

const filters = await call('GET', '/api/v1/questions/filters');
const subjects = (filters.data?.data?.subjects ?? []).map((item) => item.subject ?? item);
ok('科目列表包含七科', ['数学', '物理', '化学', '生物学', '政治', '历史', '地理'].every((s) => subjects.includes(s)), subjects.join('/'));

const started = await call('POST', '/api/v1/practice/sessions', { json: { mode: 'random', count: 5 } });
const session = started.data?.data;
ok('开始随机练习', started.status === 200 || started.status === 201, `HTTP ${started.status}，${session?.questions?.length ?? 0} 题`);
ok('抽题数量符合要求', (session?.questions?.length ?? 0) >= 1 && (session?.questions?.length ?? 0) <= 5, `${session?.questions?.length} 题`);
ok('返回本地判分 key', session?.keys?.length === session?.questions?.length);
ok('练习题目不含答案字段', session?.questions?.[0] && !('answer' in session.questions[0]));

const first = session.questions[0];
const key = session.keys.find((item) => item.questionId === first.id);
const answer = await call('POST', `/api/v1/questions/${first.id}/answer`, {
  json: { answer: key.correctAnswer, sessionId: session.sessionId, timeSpentMs: 1200 },
});
ok('提交答案判分正确', answer.data?.data?.isCorrect === true, `duplicate=${answer.data?.data?.duplicate}`);

const again = await call('POST', `/api/v1/questions/${first.id}/answer`, {
  json: { answer: key.correctAnswer, sessionId: session.sessionId },
});
ok('重复提交幂等', again.data?.data?.duplicate === true && again.data?.data?.isCorrect === true);

const view = await call('GET', `/api/v1/practice/sessions/${session.sessionId}`);
ok('会话恢复：题目顺序一致', JSON.stringify(view.data?.data?.questions.map((q) => q.id)) === JSON.stringify(session.questions.map((q) => q.id)));
ok('会话恢复：已答记录可见', view.data?.data?.answers?.length === 1);

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const form = new FormData();
form.append('file', new File([png], 'smoke.png', { type: 'image/png' }));
const upload = await call('POST', '/api/v1/admin/media', { form });
const media = upload.data?.data;
ok('上传图片', upload.status === 201 && Boolean(media?.id), media?.url);

const image = await call('GET', media.url, { raw: true });
const bytes = new Uint8Array(await image.arrayBuffer());
ok('读取图片字节一致', image.status === 200 && bytes.byteLength === png.byteLength && image.headers.get('content-type') === 'image/png');
const cached = await call('GET', media.url, { raw: true });
ok('再次读取返回 200 且带 ETag', cached.status === 200 && Boolean(cached.headers.get('etag')));
const notModified = await fetch(`${base}${media.url}`, {
  headers: { cookie: Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; '), 'if-none-match': cached.headers.get('etag') },
});
ok('If-None-Match 命中返回 304', notModified.status === 304, `HTTP ${notModified.status}`);

const markdown = `![配图](${media.url})`;
const created = await call('POST', '/api/v1/admin/questions', {
  json: {
    type: 'single',
    subject: '地理',
    category: '地球与地图',
    knowledge_points: ['图片题'],
    difficulty: 1,
    stem: `看图判断：${markdown}`,
    options: [
      { key: 'A', text: '甲' },
      { key: 'B', text: `乙 ${markdown}` },
    ],
    answer: ['A'],
    explanation: `解析配图 ${markdown}`,
    source: 'smoke',
    status: 'draft',
  },
});
const questionId = created.data?.data?.id;
ok('创建带图片的题目', created.status === 200 || created.status === 201, questionId);

if (questionId) {
  const detail = await call('GET', `/api/v1/admin/questions/${questionId}`);
  ok('图片 Markdown 被完整保留', detail.data?.data?.stem?.includes(media.url) === true);
  const removed = await call('DELETE', `/api/v1/admin/questions/${questionId}`);
  ok('清理测试题目', removed.status === 200 || removed.status === 204, `${removed.status}`);
}
const removedMedia = await call('DELETE', `/api/v1/admin/media/${media.id}`);
ok('清理测试图片', removedMedia.status === 200);
