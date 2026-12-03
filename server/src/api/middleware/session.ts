// Сессия в cookie: middleware loadSession кладёт { userId, sessionId } в res.locals, auth(res) требует вход.
import type { RequestHandler, Response } from 'express';
import { config } from '../../core/config.ts';
import { AppError } from '../../core/errors.ts';
import { findSession, type NewSession } from '../../application/auth/sessions.ts';

export interface Auth {
  userId: number;
  sessionId: number;
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function setSessionCookie(res: Response, session: NewSession) {
  res.cookie(config.sessionCookie, session.token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    expires: session.expiresAt,
    path: '/',
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(config.sessionCookie, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' });
}

/** Читает cookie сессии и, если она действующая, кладёт { userId, sessionId } в res.locals.auth. */
export const loadSession: RequestHandler = async (req, res, next) => {
  const token = readCookie(req.headers.cookie, config.sessionCookie);
  if (token && token.length <= 128) {
    const session = await findSession(token);
    if (session) res.locals.auth = session satisfies Auth;
  }
  next();
};

export function getAuth(res: Response): Auth | undefined {
  return res.locals.auth as Auth | undefined;
}

/** Текущий пользователь или 401. */
export function auth(res: Response): Auth {
  const value = getAuth(res);
  if (!value) throw new AppError(401, 'unauthorized', 'Войдите в аккаунт, чтобы продолжить');
  return value;
}

export const requireAuth: RequestHandler = (_req, res, next) => {
  auth(res);
  next();
};
