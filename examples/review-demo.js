// A disposable example. No ledger is created in the current working directory.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli/main.js';
import { initLedger, planDecision, getDecision } from '../src/core/index.js';

const root = await mkdtemp(join(tmpdir(), 'agent-beat-demo-'));
try {
  await initLedger({ root, name: 'agent-beat · 临时示例' });
  const options = JSON.parse(await readFile(new URL('./options.json', import.meta.url), 'utf8'));
  await writeFile(join(root, 'requirements.txt'), '当前驱动 v4，新功能需要 v5。');
  console.log('本次演示只操作临时账本，退出后删除示例。不会改动项目文件或安装驱动。');
  if (process.argv.includes('--auto')) {
    const code = await main(['auto', '--kind', 'dependency', '--paths', '["package.json"]',
      '--entity', 'repo.dependency', '--key', 'db-driver', '--root', root]);
    if (code) throw new Error('请在本地交互终端运行自动模式示例');
  }
  const { decision, automation } = await planDecision(root, {
    evidence: [{ id: 'e-1', kind: 'file', path: 'requirements.txt', quote: '新功能需要 v5' }],
    paths: ['package.json'],
    title: '升级数据库驱动', question: '现在切换到 v5，还是暂时保留 v4？', kind: 'dependency', options,
  });
  if (automation.applied) {
    console.log(`按授权 ${automation.delegationId} 自动选择了 ${decision.chosen.label}。回查依据和事实历史。`);
    process.exitCode = await main(['history', '--entity', 'repo.dependency', '--key', 'db-driver', '--root', root]);
  } else {
    process.exitCode = await main(['decide', '--id', decision.id, '--root', root]);
  }
  if (!process.exitCode) {
    const { decision: result } = await getDecision(root, decision.id);
    if (result.draft?.customText && result.status === 'answered') {
      console.log('已保留自定原文。正式项目可补充差分后再审阅，示例不会猜测你的改动。');
    }
    process.exitCode = await main(['show', '--id', decision.id, '--root', root]);
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
