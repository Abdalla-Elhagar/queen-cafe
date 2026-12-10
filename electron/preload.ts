import { contextBridge, ipcRenderer } from 'electron';

// واجهة ضيقة: قناة واحدة فقط، والـ main process يتحقق من اسم الدالة والمدخلات والصلاحية.
// لا نكشف ipcRenderer ولا Node ولا أي وصول للملفات أو SQL (NFR-SEC-02 / NFR-SEC-06).
contextBridge.exposeInMainWorld('api', {
  invoke: (method: string, payload?: unknown) => ipcRenderer.invoke('rpc', method, payload),
});
