import { app, BrowserWindow, dialog, ipcMain, session as electronSession } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createDispatcher } from './ipc';
import { DbHolder, createNative } from './native';
import { validateBackupFile } from './services/backup';
import { pauseTimer } from './services/license';
import type { Session } from './services/ctx';

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
let win: BrowserWindow | null = null;
const session: Session = { user: null }; // الجلسة في الذاكرة فقط (UC-01) — لا تُحفظ على القرص

if (!app.requestSingleInstanceLock()) app.quit(); // قاعدة واحدة = نسخة واحدة من البرنامج
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

/** يفتح القاعدة. لو الملف موجود ولا يُفتح/تالف: لا ننشئ قاعدة جديدة فوقه أبدًا (FR-APP-01 / NFR-REL-03). */
async function openDatabase(holder: DbHolder): Promise<boolean> {
  const existed = fs.existsSync(holder.file);
  try {
    holder.open();
    const check = holder.db.prepare('PRAGMA quick_check').all() as { quick_check: string }[];
    if (check.length !== 1 || check[0].quick_check !== 'ok') throw new Error('قاعدة البيانات تالفة');
    return true;
  } catch (e) {
    holder.close();
    if (!existed) { dialog.showErrorBox('تعذّر إنشاء قاعدة البيانات', String((e as Error).message)); return false; }
    const r = await dialog.showMessageBox({
      type: 'error', buttons: ['استعادة من نسخة احتياطية', 'خروج'], defaultId: 1, cancelId: 1, title: 'قاعدة البيانات',
      message: 'تعذّر فتح قاعدة البيانات.',
      detail: `الملف لم يُمس ولم يُنشأ بديل عنه:\n${holder.file}\n\n${(e as Error).message}\n\nيمكنك استعادة نسخة احتياطية أو إغلاق البرنامج والتواصل مع الدعم.`,
    });
    if (r.response !== 0) return false;
    const pick = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Cafe POS Backup', extensions: ['db', 'bak', 'sqlite'] }] });
    if (pick.canceled || !pick.filePaths[0]) return false;
    try {
      validateBackupFile(pick.filePaths[0]);
      const broken = `${holder.file}.broken-${Date.now()}`;
      fs.renameSync(holder.file, broken); // نحتفظ بالتالف للفحص بدل حذفه
      holder.dropSidecars();
      fs.copyFileSync(pick.filePaths[0], holder.file);
      holder.open();
      return true;
    } catch (err) { dialog.showErrorBox('فشلت الاستعادة', String((err as Error).message)); return false; }
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1366, height: 820, minWidth: 1100, minHeight: 680, autoHideMenuBar: true, backgroundColor: '#f2f2f2', title: 'Queen Café',
    icon: fs.existsSync(path.join(__dirname, '../../build/icon.png')) ? path.join(__dirname, '../../build/icon.png') : undefined,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  const appUrl = DEV_URL ?? 'file://';
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(appUrl)) e.preventDefault(); });
  if (DEV_URL) win.loadURL(DEV_URL); else win.loadFile(path.join(__dirname, '../../dist/index.html'));
  win.on('closed', () => { win = null; });
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  const holder = new DbHolder(path.join(userData, 'cafe-pos.db'), path.join(userData, 'backups'));
  if (!(await openDatabase(holder))) return app.quit();
  try { holder.autoBackup(); } catch (e) { console.error('auto-backup failed', e); }

  if (!DEV_URL) // CSP للنسخة المجمّعة
    electronSession.defaultSession.webRequest.onHeadersReceived((d, cb) => cb({ responseHeaders: { ...d.responseHeaders,
      'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'"] } }));

  const dispatch = createDispatcher(() => holder.db, session, createNative(holder, session, () => win));
  ipcMain.handle('rpc', (e, method: unknown, payload: unknown) => {
    if (!win || e.sender !== win.webContents || typeof method !== 'string') return { ok: false, error: { code: 'FORBIDDEN', message: 'غير مسموح' } };
    return dispatch(method, payload);
  });

  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  app.on('before-quit', () => { // إغلاق منظم: checkpoint ثم إغلاق (FR-APP-02)
    try { pauseTimer(holder.db); } catch (e) { console.error('license timer checkpoint failed', e); }
    try { holder.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
    holder.close();
  });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
