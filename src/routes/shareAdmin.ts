import { Hono } from 'hono';
import type { AccountRow, Env } from '../types';
import { first, run } from '../db';
import { notFound, ok } from '../response';
import { hashShareToken } from '../utils/crypto';

const shareAdmin = new Hono<{ Bindings: Env }>();

function createToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

shareAdmin.post('/:id', async (c) => {
  const accountId = Number.parseInt(c.req.param('id'), 10);
  if (!Number.isInteger(accountId) || accountId < 1) return notFound('账号不存在');
  const account = await first<AccountRow>(c.env.DB, 'SELECT * FROM accounts WHERE id = ?', [accountId]);
  if (!account) return notFound('账号不存在');

  const token = createToken();
  await run(
    c.env.DB,
    `INSERT INTO account_share_links (account_id, token_hash)
     VALUES (?, ?)
     ON CONFLICT(account_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = CURRENT_TIMESTAMP`,
    [accountId, await hashShareToken(token)]
  );
  return ok({ url: `${new URL(c.req.url).origin}/s/${token}` }, '收码链接已生成');
});

shareAdmin.delete('/:id', async (c) => {
  const accountId = Number.parseInt(c.req.param('id'), 10);
  if (!Number.isInteger(accountId) || accountId < 1) return notFound('账号不存在');
  const account = await first<AccountRow>(c.env.DB, 'SELECT id FROM accounts WHERE id = ?', [accountId]);
  if (!account) return notFound('账号不存在');
  await run(c.env.DB, 'DELETE FROM account_share_links WHERE account_id = ?', [accountId]);
  return ok(null, '收码链接已禁用');
});

export default shareAdmin;
