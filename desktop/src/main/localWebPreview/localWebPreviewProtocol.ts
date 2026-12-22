import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PREVIEW_FILE_SCHEME, previewContentType, resolvePreviewFilePath } from './localWebPreviewLogic';

/** Each open static preview's folder, keyed by the random host its in-scheme URLs carry. */
export class PreviewFolderRegistry {
  private readonly folders = new Map<string, string>();

  register(directory: string): string {
    const host = randomBytes(16).toString('hex');
    this.folders.set(host, directory);
    return host;
  }

  release(host: string): void {
    this.folders.delete(host);
  }

  folderFor(host: string): string | undefined {
    return this.folders.get(host);
  }

  /** `LocalPreviewFileSchemeHandler.start`: a file inside the window's folder, or a failed load. */
  async respond(requestUrl: string): Promise<Response> {
    let url: URL;
    try {
      url = new URL(requestUrl);
    } catch {
      return new Response('Bad URL', { status: 400 });
    }
    const directory = this.folderFor(url.hostname);
    const filePath = directory ? resolvePreviewFilePath(directory, url.pathname) : null;
    if (!filePath) return new Response('Not found', { status: 404 });
    let data: Buffer;
    try {
      data = await readFile(filePath);
    } catch {
      return new Response('Not found', { status: 404 });
    }
    return new Response(new Uint8Array(data), {
      status: 200,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Content-Length': String(data.length),
        'Content-Type': previewContentType(filePath),
      },
    });
  }
}

export function installPreviewFileProtocolHandler(electronProtocol: Electron.Protocol, registry: PreviewFolderRegistry): void {
  electronProtocol.handle(PREVIEW_FILE_SCHEME, (request) => registry.respond(request.url));
}
