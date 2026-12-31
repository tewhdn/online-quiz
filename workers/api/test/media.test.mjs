import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEnv,
  createClient,
  expectOk,
  expectStatus,
  setupAdmin,
  createInvite,
  registerUser,
  worker,
} from './harness.mjs';

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function cookieHeader(client) {
  return Array.from(client.cookies.entries()).map(([key, value]) => `${key}=${value}`).join('; ');
}

function pngForm(name = 'diagram.png', bytes = PNG_BYTES, type = 'image/png') {
  const form = new FormData();
  form.append('file', new File([bytes], name, { type }));
  return form;
}

test('媒体上传：管理员可上传图片，登录用户读取到原始字节且支持 ETag/304', async () => {
  const env = buildEnv();
  const admin = await setupAdmin(env);

  const uploaded = expectOk(await admin.post('/api/v1/admin/media', pngForm()), '上传图片');
  assert.match(uploaded.id, /^img_[A-Za-z0-9]+$/);
  assert.equal(uploaded.mime, 'image/png');
  assert.equal(uploaded.sizeBytes, PNG_BYTES.byteLength);
  assert.equal(uploaded.url, `/api/v1/media/${uploaded.id}`);

  const response = await worker.fetch(
    new Request(`http://localhost${uploaded.url}`, { headers: { cookie: cookieHeader(admin) } }),
    env,
    { waitUntil() {}, passThroughOnException() {} },
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.match(response.headers.get('cache-control') ?? '', /private.*immutable/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array(PNG_BYTES));

  const etag = response.headers.get('etag');
  assert.ok(etag);
  const cached = await worker.fetch(
    new Request(`http://localhost${uploaded.url}`, {
      headers: { cookie: cookieHeader(admin), 'if-none-match': etag },
    }),
    env,
    { waitUntil() {}, passThroughOnException() {} },
  );
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('etag'), etag);
});

test('媒体权限：未登录不能读取，普通用户不能上传或删除', async () => {
  const env = buildEnv();
  const admin = await setupAdmin(env);
  const uploaded = expectOk(await admin.post('/api/v1/admin/media', pngForm()), '上传图片');

  const anonymous = await worker.fetch(
    new Request(`http://localhost${uploaded.url}`),
    env,
    { waitUntil() {}, passThroughOnException() {} },
  );
  assert.equal(anonymous.status, 401);

  const code = await createInvite(admin, { maxUses: 1 });
  const { client: user } = await registerUser(env, code);
  expectStatus(await user.post('/api/v1/admin/media', pngForm()), 403);
  expectStatus(await user.del(`/api/v1/admin/media/${uploaded.id}`), 403);

  const readable = await worker.fetch(
    new Request(`http://localhost${uploaded.url}`, { headers: { cookie: cookieHeader(user) } }),
    env,
    { waitUntil() {}, passThroughOnException() {} },
  );
  assert.equal(readable.status, 200);
});

test('媒体校验：拒绝 SVG、伪装成 PNG 的文本，以及管理员删除后访问 404', async () => {
  const env = buildEnv();
  const admin = await setupAdmin(env);

  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  expectStatus(await admin.post('/api/v1/admin/media', pngForm('x.svg', Buffer.from(svg), 'image/svg+xml')), 400);
  expectStatus(await admin.post('/api/v1/admin/media', pngForm('fake.png', Buffer.from('<html>not an image</html>'), 'image/png')), 400);
  expectStatus(
    await admin.post('/api/v1/admin/media', pngForm('empty.png', Buffer.alloc(0), 'image/png')),
    400,
  );

  const uploaded = expectOk(await admin.post('/api/v1/admin/media', pngForm()), '上传图片');
  expectOk(await admin.del(`/api/v1/admin/media/${uploaded.id}`), '删除图片');
  const after = await worker.fetch(
    new Request(`http://localhost${uploaded.url}`, { headers: { cookie: cookieHeader(admin) } }),
    env,
    { waitUntil() {}, passThroughOnException() {} },
  );
  assert.equal(after.status, 404);
});
