/**
 * Test pieces for the home server (vault): an in-memory local store and the native HTTP as Node's fetch (same shapes as
 * NativeHTTP.swift: lower-cased header names, base64 bodies both ways). Loopback only (tools/vault-mock.ts).
 */
import type { VaultHttpRequest, VaultHttpResponse, VaultStore } from '../../src/core/vault/client.ts';

export function memStore(): VaultStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    read: (p) => Promise.resolve(files.get(p) ?? null),
    write: (p, t) => {
      files.set(p, t);
      return Promise.resolve();
    },
    remove: (p) => void files.delete(p),
  };
}

export async function nodeHttp(req: VaultHttpRequest): Promise<VaultHttpResponse> {
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(req.url)) throw new Error('tests talk to the loopback mock only');
  const body = req.bodyBase64 !== undefined ? Buffer.from(req.bodyBase64, 'base64') : req.body;
  const r = await fetch(req.url, { method: req.method, headers: req.headers, ...(body !== undefined && req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}), signal: AbortSignal.timeout(req.timeoutMs) });
  const headers: Record<string, string> = {};
  r.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });
  if (req.responseType === 'base64') return { status: r.status, headers, base64: Buffer.from(await r.arrayBuffer()).toString('base64') };
  return { status: r.status, headers, body: await r.text() };
}
