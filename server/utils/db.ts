import mariadb, { type Pool, type PoolConnection } from 'mariadb';
import type { H3Event } from 'h3';
import { getDbConfig } from './config';

let pool: Pool | null = null;

function getPool(event?: H3Event): Pool {
  if (pool) {
    return pool;
  }

  const db = getDbConfig(event);

  if (!db.host || !db.user || !db.database) {
    throw new Error('Database configuration is incomplete');
  }

  pool = mariadb.createPool({
    host: db.host,
    user: db.user,
    password: db.password,
    database: db.database,
    port: db.port,
    connectionLimit: 5,
    acquireTimeout: 10_000,
    connectTimeout: 5_000,
  });

  return pool;
}

export async function executeQuery<T>(
  query: string,
  params?: readonly unknown[],
  event?: H3Event
): Promise<T> {
  let conn: PoolConnection | undefined;
  try {
    conn = await getPool(event).getConnection();
    const result = await conn.query(query, params ? [...params] : undefined);
    return result as T;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('Database query failed:', message);
    throw err;
  } finally {
    if (conn) {
      try {
        await conn.release();
      } catch (releaseErr) {
        const message =
          releaseErr instanceof Error ? releaseErr.message : 'Unknown error';
        console.error('Failed to release database connection:', message);
      }
    }
  }
}

export async function closePool(): Promise<void> {
  if (pool) {
    const activePool = pool;
    pool = null;
    await activePool.end();
  }
}
