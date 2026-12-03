// Redis — только ускорение: общий rate limit и кэш публичного каталога кейсов.
// Источник истины остаётся PostgreSQL. Если Redis недоступен, сервер продолжает
// работать: лимит становится локальным (в памяти процесса), кэш отключается.

import { createHash } from 'node:crypto';
import { createClient, type RedisClientType } from 'redis';
import { config } from '../core/config.ts';

// Ключи изолированы по строке подключения: тестовая база не переиспользует
// кэш рабочей (и наоборот), даже если оба процесса видят один Redis.
const namespace = `scrumdrop:${createHash('sha256').update(config.databaseUrl).digest('hex').slice(0, 12)}`;

export const REDIS_KEYS = {
  cases: `${namespace}:cases:v1`,
  rateLimit: `${namespace}:rl`,
} as const;

let client: RedisClientType | null = null;
let connecting: Promise<RedisClientType | null> | null = null;
let disabledUntil = 0;
let warnedAt = 0;

/** Сообщаем о проблеме с Redis не чаще раза в минуту. */
function warnOnce(error: unknown): void {
  const now = Date.now();
  if (now - warnedAt < 60_000) return;
  warnedAt = now;
  console.warn('Redis недоступен, работаем без кэша и общего rate limit:', error instanceof Error ? error.message : error);
}

/** Ленивое подключение: Redis не обязателен для старта сервера. */
export function getRedis(): Promise<RedisClientType | null> {
  if (client?.isOpen) return Promise.resolve(client);
  // Недолгий «перерыв» после ошибки: не создаём новый клиент на каждый запрос.
  if (Date.now() < disabledUntil) return Promise.resolve(null);
  if (connecting) return connecting;

  connecting = (async () => {
    const created = createClient({ url: config.redisUrl, socket: { connectTimeout: 1000 } });
    created.on('error', warnOnce);

    // connect() при недоступном сервере может долго пытаться переподключиться.
    // Ограничиваем ожидание, чтобы запросы не висели, когда Redis выключен.
    const attempt = created.connect().then(
      () => true,
      () => false,
    );
    const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1200).unref());

    try {
      if (!(await Promise.race([attempt, timeout]))) {
        created.destroy();
        disabledUntil = Date.now() + 30_000;
        warnOnce(new Error('не удалось подключиться за 1.2 с'));
        return null;
      }
      client = created;
      return created;
    } finally {
      connecting = null;
    }
  })();

  return connecting;
}

/** При ошибке команды забываем клиента — следующая попытка переподключится. */
function dropClient(error: unknown): void {
  warnOnce(error);
  disabledUntil = Date.now() + 10_000;
  const old = client;
  client = null;
  if (old?.isOpen) old.destroy();
}

export async function redisGet(key: string): Promise<string | null> {
  const redis = await getRedis();
  if (!redis) return null;
  try {
    return await redis.get(key);
  } catch (error) {
    dropClient(error);
    return null;
  }
}

export async function redisSet(key: string, value: string, ttlSeconds: number): Promise<void> {
  const redis = await getRedis();
  if (!redis) return;
  try {
    await redis.set(key, value, { expiration: { type: 'EX', value: ttlSeconds } });
  } catch (error) {
    dropClient(error);
  }
}

export async function redisDel(key: string): Promise<void> {
  const redis = await getRedis();
  if (!redis) return;
  try {
    await redis.del(key);
  } catch (error) {
    dropClient(error);
  }
}

/**
 * Счётчик с TTL для фиксированного окна. null — Redis недоступен,
 * вызывающий должен перейти на локальный fallback.
 */
export async function redisIncrWithTtl(key: string, windowMs: number): Promise<number | null> {
  const redis = await getRedis();
  if (!redis) return null;
  try {
    const count = await redis.incr(key);
    if (count === 1) await redis.pExpire(key, windowMs);
    return count;
  } catch (error) {
    dropClient(error);
    return null;
  }
}

export async function closeRedis(): Promise<void> {
  const old = client;
  client = null;
  if (!old?.isOpen) return;

  // quit() может зависнуть, если соединение уже рванулось — не блокируем shutdown.
  const closed = await Promise.race([
    old.quit().then(
      () => true,
      () => false,
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500).unref()),
  ]);
  if (!closed) old.destroy();
}
