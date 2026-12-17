import { Hono } from 'hono';
import type { AccountRow, Env } from '../types';
import { first } from '../db';
import { fail, notFound } from '../response';
import { hashShareToken } from '../utils/crypto';
import { fetchEmails } from '../graph';
import { getTokenAndRefresh } from './emails';

const share = new Hono<{ Bindings: Env }>();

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

// Public page shell: the bearer token is validated by the read-only data endpoint.
share.get('/:token', async (c) => {
  const assetUrl = new URL('/share.html', c.req.url);
  const response = await c.env.ASSETS.fetch(new Request(assetUrl));
  if (!response.ok) return notFound('收码页面不可用');
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"
  );
  return new Response(response.body, { status: response.status, headers });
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
    200,
    { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
  );
});

export default share;
