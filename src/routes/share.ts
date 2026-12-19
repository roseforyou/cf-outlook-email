import { Hono } from 'hono';
import type { AccountRow, Env } from '../types';
import { first } from '../db';
import { fail, notFound } from '../response';
import { hashShareToken } from '../utils/crypto';
import { fetchEmailDetail, fetchEmails } from '../graph';
import { getTokenAndRefresh } from './emails';

const share = new Hono<{ Bindings: Env }>();

share.use('*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Robots-Tag', 'noindex, nofollow, noarchive');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), clipboard-write=(self)');
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'"
  );
});

export function extractVerificationCode(text: string): string | null {
  const contextual =
    /(?:验证码|校验码|动态码|安全码|验证代码|verification\s*code|security\s*code|one[\s-]*time\s*password|passcode|otp|code)\D{0,24}(\d{4,8})/i;
  const reverseContext =
    /(\d{4,8})\D{0,16}(?:验证码|校验码|动态码|安全码|verification\s*code|security\s*code|passcode|otp)/i;
  return text.match(contextual)?.[1] ?? text.match(reverseContext)?.[1] ?? text.match(/\b\d{4,8}\b/)?.[0] ?? null;
}

async function resolveAccount(db: D1Database, token: string): Promise<AccountRow | null> {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  return first<AccountRow>(
    db,
    `SELECT a.* FROM account_share_links sl
     JOIN accounts a ON a.id = sl.account_id
     WHERE sl.token_hash = ?`,
    [await hashShareToken(token)]
  );
}

// Public page shell. Sensitive data remains behind token validation in the API.
share.get('/:token', async (c) => {
  const assetUrl = new URL('/share.html', c.req.url);
  const response = await c.env.ASSETS.fetch(new Request(assetUrl));
  if (!response.ok) return notFound('收码页面不可用');
  return new Response(response.body, { status: response.status, headers: response.headers });
});

// Public endpoint is intentionally GET-only and returns only a fixed mailbox/email shape.
share.get('/:token/data', async (c) => {
  const account = await resolveAccount(c.env.DB, c.req.param('token'));
  if (!account || account.status === 'disabled') return notFound('收码链接无效或已禁用');

  const tokenResult = await getTokenAndRefresh(c.env.DB, account);
  if (!tokenResult.token) return fail('MAIL_AUTH_FAILED', '邮箱授权暂不可用，请稍后重试', 502);

  const result = await fetchEmails(tokenResult.token, { folder: 'inbox', top: 20, includeBody: true });
  if (result.error) {
    return fail('MAIL_FETCH_FAILED', '暂时无法读取邮件，请稍后重试', 502);
  }

  const items = (result.items ?? []).map((email) => {
    const body = email.body?.content ?? email.bodyPreview ?? '';
    return {
      id: email.id,
      subject: email.subject || '(无主题)',
      from: {
        name: email.from?.emailAddress?.name ?? '',
        address: email.from?.emailAddress?.address ?? '未知',
      },
      receivedDateTime: email.receivedDateTime,
      bodyPreview: (email.bodyPreview || body).slice(0, 500),
      verificationCode: extractVerificationCode(`${email.subject ?? ''}\n${body}`),
    };
  });

  return c.json(
    { success: true, data: { email: account.email, items } },
    200
  );
});

// Details are restricted to message IDs in the latest 20 inbox messages for this link's mailbox.
share.get('/:token/email', async (c) => {
  const account = await resolveAccount(c.env.DB, c.req.param('token'));
  if (!account || account.status === 'disabled') return notFound('收码链接无效或已禁用');

  const messageId = c.req.query('id');
  if (!messageId || messageId.length > 2048) return notFound('邮件不存在');

  const tokenResult = await getTokenAndRefresh(c.env.DB, account);
  if (!tokenResult.token) return fail('MAIL_AUTH_FAILED', '邮箱授权暂不可用，请稍后重试', 502);

  const inbox = await fetchEmails(tokenResult.token, { folder: 'inbox', top: 20 });
  if (inbox.error) return fail('MAIL_FETCH_FAILED', '暂时无法读取邮件，请稍后重试', 502);
  if (!(inbox.items ?? []).some((email) => email.id === messageId)) return notFound('邮件不存在');

  const result = await fetchEmailDetail(tokenResult.token, messageId);
  if (result.error || !result.item) return notFound('邮件不存在');

  const email = result.item;
  return c.json({
    success: true,
    data: {
      subject: email.subject || '(无主题)',
      from: {
        name: email.from?.emailAddress?.name ?? '',
        address: email.from?.emailAddress?.address ?? '未知',
      },
      receivedDateTime: email.receivedDateTime,
      body: (email.body?.content ?? email.bodyPreview ?? '').slice(0, 20000),
      bodyContentType: email.body?.contentType ?? 'text',
    },
  });
});

export default share;
