// /api/auth — регистрация, вход, выход, текущая сессия.
import { Router } from 'express';
import { config } from '../../core/config.ts';
import { parse } from '../../core/validation.ts';
import { login, logout, register } from '../../application/auth/auth-service.ts';
import { loginSchema, registerSchema } from '../../application/auth/credentials.ts';
import { getUserProfile } from '../../application/users/profile.ts';
import { rateLimit } from '../middleware/rate-limit.ts';
import { clearSessionCookie, getAuth, setSessionCookie } from '../middleware/session.ts';

export const authRouter = Router();

const authLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: config.authRateLimit, name: 'auth' });

/** GET /api/auth/session — кто сейчас вошёл. Для гостя user = null (не 401). */
authRouter.get('/session', async (_req, res) => {
  const current = getAuth(res);
  res.json({ user: current ? await getUserProfile(current.userId) : null });
});

/** POST /api/auth/register — создание аккаунта со стартовым бонусом и сразу вход. */
authRouter.post('/register', authLimiter, async (req, res) => {
  const created = await register(parse(registerSchema, req.body), req.get('user-agent'));
  setSessionCookie(res, created.session);
  res.status(201).json({ user: await getUserProfile(created.userId) });
});

/** POST /api/auth/login — вход по логину или почте. */
authRouter.post('/login', authLimiter, async (req, res) => {
  const { userId, session } = await login(parse(loginSchema, req.body), req.get('user-agent'));
  setSessionCookie(res, session);
  res.json({ user: await getUserProfile(userId) });
});

/** POST /api/auth/logout — завершает текущую сессию. */
authRouter.post('/logout', async (_req, res) => {
  const current = getAuth(res);
  if (current) await logout(current.sessionId);
  clearSessionCookie(res);
  res.status(204).end();
});
