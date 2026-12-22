import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { findAvailableLoopbackPort } from './availablePort';

function occupy(port: number): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function release(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function freeBlockStart(size: number): Promise<number> {
  // Finds a start such that `size` consecutive ports are free, so the test does not depend on what the machine is running.
  for (let start = 41000; start < 60000; start += size + 1) {
    const held: net.Server[] = [];
    try {
      for (let offset = 0; offset < size; offset += 1) held.push(await occupy(start + offset));
      await Promise.all(held.map(release));
      return start;
    } catch {
      await Promise.all(held.map(release));
    }
  }
  throw new Error('No free block of ports for the test.');
}

describe('findAvailableLoopbackPort', () => {
  it('returns the first port when it is free', async () => {
    const start = await freeBlockStart(3);
    expect(await findAvailableLoopbackPort(start, 2)).toBe(start);
  });

  it('skips ports that are in use', async () => {
    const start = await freeBlockStart(3);
    const first = await occupy(start);
    const second = await occupy(start + 1);
    try {
      expect(await findAvailableLoopbackPort(start, 2)).toBe(start + 2);
    } finally {
      await Promise.all([release(first), release(second)]);
    }
  });

  it('falls back to a port the operating system picks when the whole range is taken', async () => {
    const start = await freeBlockStart(2);
    const held = [await occupy(start), await occupy(start + 1)];
    try {
      const port = await findAvailableLoopbackPort(start, 1);
      expect(port).toBeGreaterThan(0);
      expect([start, start + 1]).not.toContain(port);
    } finally {
      await Promise.all(held.map(release));
    }
  });
});
