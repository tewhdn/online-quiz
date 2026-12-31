import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEnv, expectOk, setupAdmin, createInvite, registerUser, createQuestion } from './harness.mjs';

test('练习接口返回本地判分 keys，且 GET 会话视图保持一致', async () => {
  const env = buildEnv();
  const admin = await setupAdmin(env);
  const single = await createQuestion(admin, {
    stem: '练习本地判分：单选题',
    answer: ['B'],
    options: [
      { key: 'A', text: '错误项' },
      { key: 'B', text: '正确项' },
    ],
  });
  const multiple = await createQuestion(admin, {
    type: 'multiple',
    stem: '练习本地判分：多选题',
    answer: ['A', 'C'],
    options: [
      { key: 'A', text: '正确项一' },
      { key: 'B', text: '错误项' },
      { key: 'C', text: '正确项二' },
    ],
  });

  const code = await createInvite(admin, { maxUses: 1 });
  const { client: user } = await registerUser(env, code);
  const startedSession = expectOk(
    await user.post('/api/v1/practice/sessions', { mode: 'random', count: 5 }),
    '开始混合练习',
  );
  assert.equal(startedSession.questions.length, 2);
  assert.equal(startedSession.keys.length, 2);
  const expected = new Map([
    [single.id, ['B']],
    [multiple.id, ['A', 'C']],
  ]);
  const questionIds = new Set(startedSession.questions.map((question) => question.id));
  for (const key of startedSession.keys) {
    assert.deepEqual(key.correctAnswer, expected.get(key.questionId));
    assert.ok(key.explanation.length > 0);
    assert.ok(questionIds.has(key.questionId));
  }

  const view = expectOk(await user.get(`/api/v1/practice/sessions/${startedSession.sessionId}`), '读取练习会话');
  assert.deepEqual(
    view.keys.map((key) => key.questionId).sort(),
    startedSession.keys.map((key) => key.questionId).sort(),
  );
  assert.deepEqual(
    view.questions.map((question) => question.id),
    startedSession.questions.map((question) => question.id),
    '刷新后题目顺序必须与会话一致',
  );

  const submitted = expectOk(
    await user.post(`/api/v1/questions/${single.id}/answer`, {
      answer: ['B'],
      sessionId: startedSession.sessionId,
    }),
    '提交答案',
  );
  assert.equal(submitted.isCorrect, true);
  assert.equal(submitted.duplicate, false);
  const duplicate = expectOk(
    await user.post(`/api/v1/questions/${single.id}/answer`, {
      answer: ['A'],
      sessionId: startedSession.sessionId,
    }),
    '重复提交',
  );
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.isCorrect, true);
});

test('错题重练：会话与错题 ID 一次往返取回，题目与判分 key 一致', async () => {
  const env = buildEnv();
  const admin = await setupAdmin(env);
  const question = await createQuestion(admin, { stem: '错题重练流程测试', answer: ['B'] });

  const code = await createInvite(admin, { maxUses: 1 });
  const { client: user } = await registerUser(env, code);

  // 先答错一次，让题目进入错题本
  expectOk(await user.post(`/api/v1/questions/${question.id}/answer`, { answer: ['A'] }), '答错一次');

  const mistakes = expectOk(await user.get('/api/v1/mistakes'), '错题本列表');
  const items = Array.isArray(mistakes) ? mistakes : mistakes.items;
  assert.equal(items.length, 1);

  const session = expectOk(await user.post('/api/v1/practice/sessions', { mode: 'mistake', count: 10 }), '开始错题重练');
  assert.equal(session.sessionId.length > 0, true);
  assert.equal(session.questions.length, 1);
  assert.deepEqual(session.keys.map((key) => key.questionId), [question.id]);

  const view = expectOk(await user.get(`/api/v1/practice/sessions/${session.sessionId}`), '读取错题会话');
  assert.deepEqual(view.questions.map((item) => item.id), [question.id]);
  assert.equal(view.session.mode, 'mistake');
  assert.equal(view.session.totalQuestions, 1);

  expectOk(
    await user.post(`/api/v1/questions/${question.id}/answer`, { answer: ['B'], sessionId: session.sessionId }),
    '重练答对',
  );
  const finished = expectOk(await user.post(`/api/v1/practice/sessions/${session.sessionId}/submit`, {}), '结束练习');
  assert.equal(finished.answeredCount, 1);
  assert.equal(finished.correctCount, 1);

  const empty = await user.post('/api/v1/practice/sessions', { mode: 'mistake', count: 10 });
  if (empty.status === 409) {
    // 答对后若错题被标记为已掌握，则没有可重练题目
    assert.match(empty.data?.error?.message ?? '', /错题本/);
  } else {
    // 仍有一道（答对后错题保留，可继续巩固）
    const retried = expectOk(empty, '再次错题练习');
    assert.equal(retried.questions.length, 1);
    assert.equal(retried.keys[0].questionId, question.id);
  }
});
