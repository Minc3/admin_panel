import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const releaseMock = vi.fn();
const queryMock = vi.fn();
const endMock = vi.fn();
const getConnectionMock = vi.fn();

vi.mock('mariadb', () => ({
  default: {
    createPool: vi.fn(() => ({
      getConnection: getConnectionMock,
      end: endMock,
    })),
  },
}));

import { closePool, executeQuery } from '../server/utils/db';

describe('server/utils/db', () => {
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_USER = 'admin';
    process.env.DB_PASSWORD = 'secret';
    process.env.DB_DATABASE = 'admin_panel';
    process.env.DB_PORT = '3306';
    releaseMock.mockReset().mockResolvedValue(undefined);
    queryMock.mockReset();
    endMock.mockReset().mockResolvedValue(undefined);
    getConnectionMock
      .mockReset()
      .mockResolvedValue({ query: queryMock, release: releaseMock });
    await closePool();
  });

  afterEach(async () => {
    await closePool();
    process.env = { ...originalEnv };
  });

  it('executes parameterized query and always releases the connection', async () => {
    queryMock.mockResolvedValueOnce([{ password: 'hash' }]);
    const rows = await executeQuery('SELECT password FROM users WHERE id = ?', [
      1,
    ]);
    expect(rows).toEqual([{ password: 'hash' }]);
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it('releases the connection even when query fails and preserves original error if release fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    queryMock.mockRejectedValueOnce(new Error('query boom'));
    releaseMock.mockRejectedValueOnce(new Error('release boom'));

    await expect(executeQuery('SELECT 1')).rejects.toThrow('query boom');
    expect(releaseMock).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('closes the active pool via closePool()', async () => {
    queryMock.mockResolvedValueOnce([]);
    await executeQuery('SELECT 1');
    await closePool();
    expect(endMock).toHaveBeenCalledTimes(1);
  });
});
