import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { api, as, createUser, resetDb, TEST_PASSWORD } from './helpers.js';

beforeEach(resetDb);

const cookieOf = (response: { headers: Record<string, unknown> }) => {
  const header = response.headers['set-cookie'] as string[] | undefined;
  return header?.[0] ?? '';
};

describe('POST /api/auth/register', () => {
  it('creates a customer, starts a session and never returns the password hash', async () => {
    const response = await api()
      .post('/api/auth/register')
      .send({ name: 'Ada Lovelace', email: 'Ada@Example.com', password: 'correct horse' });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ name: 'Ada Lovelace', email: 'ada@example.com', role: 'customer' });
    expect(response.body.data).not.toHaveProperty('passwordHash');

    const cookie = cookieOf(response);
    expect(cookie).toMatch(/^token=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);

    const me = await api().get('/api/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe('ada@example.com');
  });

  it('ignores an attempt to self-register as admin', async () => {
    const response = await api()
      .post('/api/auth/register')
      .send({ name: 'Mallory', email: 'mallory@example.com', password: 'long enough', role: 'admin' });
    expect(response.body.data.role).toBe('customer');
  });

  it('rejects a duplicate email regardless of letter case', async () => {
    await createUser({ email: 'taken@example.com' });
    const response = await api()
      .post('/api/auth/register')
      .send({ name: 'Someone', email: 'TAKEN@example.com', password: 'long enough' });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('reports every invalid field', async () => {
    const response = await api().post('/api/auth/register').send({ name: '', email: 'nope', password: 'short' });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(['email', 'name', 'password']);
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with the right password', async () => {
    const user = await createUser();
    const response = await api().post('/api/auth/login').send({ email: user.email, password: TEST_PASSWORD });
    expect(response.status).toBe(200);
    expect(cookieOf(response)).toMatch(/^token=/);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const user = await createUser();
    const wrongPassword = await api().post('/api/auth/login').send({ email: user.email, password: 'wrong-password' });
    const unknownEmail = await api().post('/api/auth/login').send({ email: 'nobody@example.com', password: TEST_PASSWORD });

    for (const response of [wrongPassword, unknownEmail]) {
      expect(response.status).toBe(401);
      expect(response.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Incorrect email or password' });
    }
  });
});

describe('sessions', () => {
  it('requires authentication', async () => {
    const response = await api().get('/api/auth/me');
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects a tampered token', async () => {
    const user = await createUser();
    const { Authorization } = as(user);
    const response = await api().get('/api/auth/me').set('Authorization', `${Authorization}x`);
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('INVALID_TOKEN');
  });

  it('keeps sessions signed with the previous secret valid during a rotation', async () => {
    const user = await createUser();
    const sign = (secret: string) =>
      jwt.sign({ role: user.role }, secret, { algorithm: 'HS256', subject: String(user.id), issuer: 'support-backend', audience: 'support-app', expiresIn: 60 });
    const previous = 'previous-secret-'.padEnd(40, 'x');
    const me = (token: string) => api().get('/api/auth/me').set('Authorization', `Bearer ${token}`);

    expect((await me(sign(previous))).status).toBe(401); // not accepted unless configured

    const original = env.JWT_SECRET_PREVIOUS;
    env.JWT_SECRET_PREVIOUS = previous;
    try {
      expect((await me(sign(previous))).status).toBe(200);
      expect((await me(sign(env.JWT_SECRET))).status).toBe(200);
      expect((await me(sign('some-other-secret-'.padEnd(40, 'y')))).status).toBe(401);
    } finally {
      env.JWT_SECRET_PREVIOUS = original;
    }
  });

  it('clears the cookie on logout', async () => {
    const response = await api().post('/api/auth/logout');
    expect(response.status).toBe(204);
    expect(cookieOf(response)).toMatch(/^token=;/);
  });

  it('returns a request id on every response, reusing a well-formed incoming one', async () => {
    const generated = await api().get('/health');
    expect(generated.headers['x-request-id']).toMatch(/^[\w-]{8,64}$/);

    const echoed = await api().get('/api/auth/me').set('X-Request-ID', 'trace-abc-12345');
    expect(echoed.headers['x-request-id']).toBe('trace-abc-12345');
    expect(echoed.body.requestId).toBe('trace-abc-12345');
  });
});
