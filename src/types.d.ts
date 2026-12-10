export {};
declare global {
  interface Window {
    api: { invoke(method: string, payload?: unknown): Promise<{ ok: true; data: unknown } | { ok: false; error: { code: string; message: string } }> };
  }
}
