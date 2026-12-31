#!/usr/bin/env node
/**
 * 2027 年河北单招七科训练题库一键导入
 *
 * 用法：
 *   npm run seed:2027:preview                 # 只预览，不写入
 *   npm run seed:2027                         # 写入本地 SQLite（npm run dev:local 使用）
 *   node scripts/import-2027-bank.mjs --remote  # 写入 Cloudflare D1（需先 wrangler login）
 *
 * 说明：
 *   - 逐个文件调用 scripts/import-questions.mjs，保证校验规则与 API 完全一致
 *   - 默认跳过题库中已存在的相同题干，可重复执行而不会重复入库
 *   - 某科失败不会影响其它科目（例如远端未登录时会逐科提示失败原因）
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SEED_DIR = path.join('workers', 'api', 'seeds');
const DB_FILE = path.join('workers', 'api', '.local', 'quiz.sqlite');
const SUBJECTS = ['math', 'physics', 'chemistry', 'biology', 'politics', 'history', 'geography'];

const argv = process.argv.slice(2);
const preview = argv.includes('--preview');
const remote = argv.includes('--remote');

let failed = 0;
for (const subject of SUBJECTS) {
  const file = path.join(SEED_DIR, `2027-${subject}-80.json`);
  const args = ['scripts/import-questions.mjs', file, '--status', 'published'];
  if (!preview) args.push('--commit');
  if (remote) args.push('--remote', '--db', 'online-quiz');
  else args.push('--sqlite', DB_FILE);

  console.log(`\n===== ${subject} =====`);
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', env: process.env });
  if (result.status !== 0) {
    failed += 1;
    console.error(`✖ ${subject} 导入失败（退出码 ${result.status ?? 'null'}）`);
  }
}

if (failed > 0) {
  console.error(`\n${failed} 个科目导入失败，其余科目可能已成功。`);
  process.exit(1);
}
console.log('\n✔ 七科题库处理完成。');
