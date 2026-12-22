import net from 'node:net';

/** Whether something can listen on the loopback port right now. */
function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => {
      server.close(() => resolve(true));
    });
  });
}

/**
 * The loopback port the backend is started on: the first free one from `firstPort` through `firstPort + attempts`, as the Swift launcher searches 8000 through 8010, and when all of those are taken a port the operating system picks.
 */
export async function findAvailableLoopbackPort(firstPort = 8000, attempts = 10): Promise<number> {
  for (let offset = 0; offset <= attempts; offset += 1) {
    const candidate = firstPort + offset;
    if (await canListen(candidate)) return candidate;
  }
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('The operating system did not assign a port.'))));
    });
  });
}
