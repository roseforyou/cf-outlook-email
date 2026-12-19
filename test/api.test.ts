import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock D1 database
function createMockDB() {
  const mockStmt = {
    bind: vi.fn().mockReturnThis(),
    all: vi.fn().mockResolvedValue({ results: [] }),
    first: vi.fn().mockResolvedValue(null),
    run: vi.fn().mockResolvedValue({ meta: { last_row_id: 1 } }),
  };
  return {
    prepare: vi.fn(() => mockStmt),
    _stmt: mockStmt,
  };
}

// Test crypto utilities
describe('crypto utils', () => {
  it('hashPassword produces consistent hex output', async () => {
    // Web Crypto is available in vitest with happy-dom or jsdom
    const { hashPassword } = await import('../src/utils/crypto');
    const hash1 = await hashPassword('test123');
    const hash2 = await hashPassword('test123');
    expect(hash1).toBe(hash2);
    expect(hash1).toMatch(/^[0-9a-f]{64}$/); // SHA-256 = 64 hex chars
  });

  it('hashShareToken stores only a deterministic SHA-256 digest', async () => {
    const { hashShareToken } = await import('../src/utils/crypto');
    const digest = await hashShareToken('a'.repeat(64));
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toBe('a'.repeat(64));
  });

  it('hmacSign and hmacVerify roundtrip', async () => {
    const { hmacSign, hmacVerify } = await import('../src/utils/crypto');
    const secret = 'test-secret-key';
    const payload = 'admin:1234567890';
    const sig = await hmacSign(payload, secret);
    expect(sig).toMatch(/^[0-9a-f]+$/);
    const valid = await hmacVerify(payload, sig, secret);
    expect(valid).toBe(true);
    const invalid = await hmacVerify(payload, sig + 'x', secret);
    expect(invalid).toBe(false);
  });

});

describe('independent mailbox links', () => {
  it('extracts contextual verification codes from Chinese and English mail', async () => {
    const { extractVerificationCode } = await import('../src/routes/share');
    expect(extractVerificationCode('您的验证码是 582041')).toBe('582041');
    expect(extractVerificationCode('Your one-time password: 731905')).toBe('731905');
    expect(extractVerificationCode('No code in this message')).toBeNull();
  });

  it('generates a high-entropy URL while persisting only its hash', async () => {
    const shareAdmin = (await import('../src/routes/shareAdmin')).default;
    const mockDB = createMockDB();
    mockDB._stmt.first.mockResolvedValue({
      id: 5, email: 'a@b.c', client_id: 'client', refresh_token: 'refresh', status: 'active',
    });
    const res = await shareAdmin.request('/5', { method: 'POST' }, { DB: mockDB } as any);
    const body = await res.json() as { data: { url: string } };
    const token = new URL(body.data.url).pathname.split('/').pop()!;
    const { hashShareToken } = await import('../src/utils/crypto');
    expect(res.status).toBe(200);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(mockDB._stmt.bind).toHaveBeenLastCalledWith(5, await hashShareToken(token));
    expect(JSON.stringify(mockDB._stmt.bind.mock.calls)).not.toContain(token);
  });

  it('rejects malformed public tokens without querying mailbox data', async () => {
    const share = (await import('../src/routes/share')).default;
    const mockDB = createMockDB();
    const res = await share.request('/not-a-token/data', { method: 'GET' }, { DB: mockDB } as any);
    expect(res.status).toBe(404);
    expect(mockDB.prepare).not.toHaveBeenCalled();
  });

  it('sets no-cache and browser security headers on the public page', async () => {
    const share = (await import('../src/routes/share')).default;
    const mockDB = createMockDB();
    const res = await share.request(
      `/${'a'.repeat(64)}`,
      { method: 'GET' },
      {
        DB: mockDB,
        ASSETS: { fetch: vi.fn().mockResolvedValue(new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } })) },
      } as any
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(mockDB.prepare).not.toHaveBeenCalled();
  });

  it('returns only one linked mailbox and safe recent-mail fields', async () => {
    const share = (await import('../src/routes/share')).default;
    const mockDB = createMockDB();
    mockDB._stmt.first.mockResolvedValue({
      id: 5,
      email: 'a@b.c',
      client_id: 'private-client',
      refresh_token: 'private-refresh-token',
      password: 'private-password',
      status: 'active',
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'graph-access-token' }))
      .mockResolvedValueOnce(Response.json({
        value: [{
          id: 'mail-id',
          subject: 'Sign in',
          from: { emailAddress: { name: 'Sender', address: 'sender@example.com' } },
          receivedDateTime: '2026-01-01T00:00:00Z',
          bodyPreview: 'Your code is 482913',
          body: { contentType: 'text', content: 'Your code is 482913' },
        }],
      }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const res = await share.request(
        `/${'a'.repeat(64)}/data`,
        { method: 'GET' },
        { DB: mockDB } as any
      );
      const body = await res.json() as { data: { email: string; items: Array<Record<string, unknown>> } };
      expect(res.status).toBe(200);
      expect(body.data.email).toBe('a@b.c');
      expect(body.data.items[0]).toMatchObject({
        subject: 'Sign in',
        from: { name: 'Sender', address: 'sender@example.com' },
        bodyPreview: 'Your code is 482913',
        verificationCode: '482913',
      });
      expect(JSON.stringify(body)).not.toContain('private-refresh-token');
      expect(JSON.stringify(body)).not.toContain('private-password');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('only serves detail for a message in that link mailbox recent inbox', async () => {
    const share = (await import('../src/routes/share')).default;
    const mockDB = createMockDB();
    mockDB._stmt.first.mockResolvedValue({
      id: 5,
      email: 'a@b.c',
      client_id: 'private-client',
      refresh_token: 'private-refresh-token',
      status: 'active',
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'graph-access-token' }))
      .mockResolvedValueOnce(Response.json({ value: [{ id: 'listed-message' }] }))
      .mockResolvedValueOnce(Response.json({
        id: 'listed-message',
        subject: 'Verification',
        from: { emailAddress: { name: 'Sender', address: 'sender@example.com' } },
        receivedDateTime: '2026-01-01T00:00:00Z',
        body: { contentType: 'html', content: '<p>Code: 123456</p><script>alert(1)</script>' },
      }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const res = await share.request(
        `/${'a'.repeat(64)}/email?id=listed-message`,
        { method: 'GET' },
        { DB: mockDB } as any
      );
      const body = await res.json() as { data: Record<string, unknown> };
      expect(res.status).toBe(200);
      expect(body.data).toMatchObject({
        subject: 'Verification',
        bodyContentType: 'html',
        body: '<p>Code: 123456</p><script>alert(1)</script>',
      });
      expect(body.data).not.toHaveProperty('id');
      expect(body.data).not.toHaveProperty('refresh_token');
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not request Graph detail for an email outside the recent inbox', async () => {
    const share = (await import('../src/routes/share')).default;
    const mockDB = createMockDB();
    mockDB._stmt.first.mockResolvedValue({
      id: 5, email: 'a@b.c', client_id: 'client', refresh_token: 'refresh', status: 'active',
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'graph-access-token' }))
      .mockResolvedValueOnce(Response.json({ value: [{ id: 'allowed-message' }] }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const res = await share.request(
        `/${'a'.repeat(64)}/email?id=other-message`,
        { method: 'GET' },
        { DB: mockDB } as any
      );
      expect(res.status).toBe(404);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requires an admin session to generate a share link', async () => {
    const app = (await import('../src/index')).default;
    const mockDB = createMockDB();
    const res = await app.fetch(
      new Request('https://example.test/api/share-links/5', { method: 'POST' }),
      { DB: mockDB } as any,
      {} as any
    );
    expect(res.status).toBe(401);
    expect(mockDB.prepare).not.toHaveBeenCalled();
  });
});

// Test validation utilities
describe('validation utils', () => {
  it('isValidEmail accepts valid emails', async () => {
    const { isValidEmail } = await import('../src/utils/validation');
    expect(isValidEmail('user@outlook.com')).toBe(true);
    expect(isValidEmail('a.b@c.d')).toBe(true);
  });

  it('isValidEmail rejects invalid emails', async () => {
    const { isValidEmail } = await import('../src/utils/validation');
    expect(isValidEmail('')).toBe(false);
    expect(isValidEmail('not-email')).toBe(false);
    expect(isValidEmail('@no-user.com')).toBe(false);
  });

  it('maskToken masks long strings', async () => {
    const { maskToken } = await import('../src/utils/validation');
    expect(maskToken('abcdefghijklmnop')).toBe('abcd****mnop');
    expect(maskToken('short')).toBe('****');
  });
});

// Test auth session
describe('auth session', () => {
  it('issueSessionCookie and verifySession roundtrip', async () => {
    const { issueSessionCookie, verifySession } = await import('../src/auth');
    const secret = 'my-test-secret';
    const cookie = await issueSessionCookie(secret);
    expect(cookie).toContain('admin:');
    const valid = await verifySession(cookie, secret);
    expect(valid).toBe(true);
  });

  it('verifySession rejects tampered cookie', async () => {
    const { issueSessionCookie, verifySession } = await import('../src/auth');
    const secret = 'my-test-secret';
    const cookie = await issueSessionCookie(secret);
    const tampered = cookie.slice(0, -4) + 'xxxx';
    const valid = await verifySession(tampered, secret);
    expect(valid).toBe(false);
  });

  it('verifySession rejects wrong secret', async () => {
    const { issueSessionCookie, verifySession } = await import('../src/auth');
    const cookie = await issueSessionCookie('secret-a');
    const valid = await verifySession(cookie, 'secret-b');
    expect(valid).toBe(false);
  });
});

// Test response helpers
describe('response helpers', () => {
  it('ok returns success JSON', async () => {
    const { ok } = await import('../src/response');
    const res = ok({ id: 1 }, 'created');
    const body = await res.json() as { success: boolean; data: { id: number }; message: string };
    expect(body.success).toBe(true);
    expect(body.data.id).toBe(1);
    expect(body.message).toBe('created');
  });

  it('fail returns error JSON with status', async () => {
    const { fail } = await import('../src/response');
    const res = fail('NOT_FOUND', 'not found', 404);
    expect(res.status).toBe(404);
    const body = await res.json() as { success: boolean; error: { code: string } };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('NOT_FOUND');
  });
});

// Test password verification logic
describe('verifyPassword', () => {
  it('verifies against ADMIN_PASSWORD when no hash stored', async () => {
    const { verifyPassword } = await import('../src/auth');
    const mockDB = createMockDB();
    mockDB._stmt.first.mockResolvedValue(null); // No hash in DB
    mockDB._stmt.run.mockResolvedValue({}); // Store hash

    const result = await verifyPassword(mockDB as any, 'admin123', 'admin123');
    expect(result).toBe(true);
  });

  it('rejects wrong password', async () => {
    const { verifyPassword } = await import('../src/auth');
    const mockDB = createMockDB();
    mockDB._stmt.first.mockResolvedValue(null);

    const result = await verifyPassword(mockDB as any, 'wrong', 'admin123');
    expect(result).toBe(false);
  });
});

// Regression: saving a new refresh_token must clear a stale 'error' status
// (the error verdict referred to the old token), while a deliberate
// 'disabled' status must never be auto-changed.
describe('accounts route: status recovery on token update', () => {
  const baseAccount = {
    id: 5,
    email: 'a@b.c',
    password: '',
    client_id: 'cid',
    refresh_token: 'old-token',
    group_id: 1,
    remark: '',
    status: 'error',
  };

  async function putAccount(body: object, account: Record<string, unknown> = baseAccount) {
    const accountsRoute = (await import('../src/routes/accounts')).default;
    const mockDB = createMockDB();
    mockDB._stmt.first.mockResolvedValue(account);
    const res = await accountsRoute.request(
      `/${account.id}`,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      { DB: mockDB } as any
    );
    // The full UPDATE binds 8 params:
    // [email, password, client_id, refresh_token, group_id, remark, status, id]
    const updateCall = mockDB._stmt.bind.mock.calls.find((args) => args.length === 8);
    return { res, updateCall };
  }

  it('resets error to active when a new refresh_token is saved', async () => {
    const { res, updateCall } = await putAccount({ refresh_token: 'brand-new-token' });
    expect(res.status).toBe(200);
    expect(updateCall).toBeDefined();
    expect(updateCall![3]).toBe('brand-new-token');
    expect(updateCall![6]).toBe('active');
  });

  it('keeps error status when no new token is provided', async () => {
    const { updateCall } = await putAccount({ remark: 'note' });
    expect(updateCall![6]).toBe('error');
  });

  it('does not re-enable a disabled account on token save', async () => {
    const { updateCall } = await putAccount(
      { refresh_token: 'brand-new-token' },
      { ...baseAccount, status: 'disabled' }
    );
    expect(updateCall![6]).toBe('disabled');
  });
});

describe('accounts route: bulk import', () => {
  it('imports valid accounts in bounded batches and reports duplicates and invalid rows', async () => {
    const accountsRoute = (await import('../src/routes/accounts')).default;
    const mockDB = createMockDB() as ReturnType<typeof createMockDB> & {
      batch: ReturnType<typeof vi.fn>;
    };
    let statementIndex = 0;
    mockDB.batch = vi.fn(async (statements: unknown[]) =>
      statements.map(() => ({ meta: { changes: statementIndex++ === 1 ? 0 : 1 } }))
    );
    const rows = Array.from({ length: 121 }, (_, i) =>
      `user${i}@example.com----password----client----refresh${i}`
    );
    rows.splice(3, 0, 'not-an-email----password----client----refresh');

    const res = await accountsRoute.request(
      '/',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account_string: rows.join('\n') }),
      },
      { DB: mockDB } as any
    );
    const body = await res.json() as { data: { added: number; duplicates: number; invalid: number; processed: number } };

    expect(res.status).toBe(200);
    expect(mockDB.batch).toHaveBeenCalledTimes(3);
    expect(mockDB.batch.mock.calls.map(([statements]) => statements.length)).toEqual([50, 50, 21]);
    expect(body.data).toEqual({ added: 120, duplicates: 1, invalid: 1, processed: 122 });
  });
});
