import { app, BrowserWindow, dialog } from 'electron';
import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import { all, openDb, type DB } from './db/connection';
import { migrate } from './db/schema';
import { AppError, localDateStr } from './util';
import { audit } from './services/audit';
import { backupWithAudit, validateBackupFile } from './services/backup';
import { buildCsv, reportData } from './services/reports';
import { buildReceiptHtml } from './printing/receiptHtml';
import { getSettings } from './services/settings';
import { buildReportHtml, buildShiftSummaryHtml } from './printing/reportHtml';
import { shiftSummary } from './services/shifts';
import type { Native } from './ipc';
import type { Ctx, Session } from './services/ctx';
import type { ReportData, ReportKind, ServiceFilter } from '../shared/types';

/** يمسك اتصال قاعدة البيانات الحالي حتى نقدر نغلقه ونعيد فتحه عند الاستعادة (FR-BKP-02). */
export class DbHolder {
  db!: DB;
  constructor(public file: string, public backupsDir: string) {}
  open() { this.db = openDb(this.file); migrate(this.db); }
  close() { try { this.db.close(); } catch { /* ignore */ } }
  dropSidecars() { for (const s of ['-wal', '-shm']) fs.rmSync(this.file + s, { force: true }); }

  restoreFrom(src: string, userId: number | null) {
    fs.mkdirSync(this.backupsDir, { recursive: true });
    const pre = path.join(this.backupsDir, `pre-restore-${Date.now()}.db`);
    backupWithAudit(this.db, pre, userId, 'PRE_RESTORE'); // BR-15: نسخة قبل الاستبدال
    this.close();
    try {
      this.dropSidecars();
      fs.copyFileSync(src, this.file);
      this.open();
    } catch (e) { // فشل: نرجّع النسخة السابقة ونعيد الفتح
      this.close(); this.dropSidecars();
      fs.copyFileSync(pre, this.file);
      this.open();
      throw e;
    }
    return pre;
  }

  /** نسخة تلقائية مرة يوميًا، نحتفظ بآخر 7 فقط */
  autoBackup() {
    fs.mkdirSync(this.backupsDir, { recursive: true });
    const f = path.join(this.backupsDir, `auto-${localDateStr()}.db`);
    if (!fs.existsSync(f)) backupWithAudit(this.db, f, null, 'AUTO');
    const autos = fs.readdirSync(this.backupsDir).filter((n) => /^auto-.*\.db$/.test(n)).sort();
    for (const old of autos.slice(0, Math.max(0, autos.length - 7))) fs.rmSync(path.join(this.backupsDir, old), { force: true });
  }
}

export function createNative(holder: DbHolder, session: Session, getWin: () => BrowserWindow | null): Native {
  const parent = () => getWin() ?? undefined;
  const save = (opts: Electron.SaveDialogOptions) => { const w = parent(); return w ? dialog.showSaveDialog(w, opts) : dialog.showSaveDialog(opts); };
  const open = (opts: Electron.OpenDialogOptions) => { const w = parent(); return w ? dialog.showOpenDialog(w, opts) : dialog.showOpenDialog(opts); };
  const message = (opts: Electron.MessageBoxOptions) => { const w = parent(); return w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts); };
  const printReceiptData = async (_ctx: Ctx, receipt: import('../shared/types').ReceiptData) => {
    const configuredPrinter = getSettings(holder.db).printer_name?.trim();
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
    try {
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buildReceiptHtml(receipt)));
      let printerName: string | undefined;
      if (configuredPrinter) {
        try {
          const printers = await win.webContents.getPrintersAsync();
          printerName = printers.find((printer) => printer.name === configuredPrinter)?.name;
        } catch (e) {
          console.error('printer lookup failed', e);
        }
      }
      return await new Promise<{ ok: boolean; reason?: string }>((resolve) => {
        win.webContents.print({
          silent: !!printerName,
          deviceName: printerName,
          usePrinterDefaultPageSize: !!printerName,
          printBackground: false,
          margins: { marginType: 'none' },
          copies: 1,
        },
          (ok, reason) => resolve(ok ? { ok: true } : { ok: false, reason }));
      });
    } catch (e) { return { ok: false, reason: String((e as Error).message) }; }
    finally { win.destroy(); }
  };

  return {
    async printReceiptData(_ctx, receipt) {
      return await printReceiptData(_ctx, receipt);
    },

    async printShiftSummary(_ctx, shiftId) {
      const settings = getSettings(holder.db);
      const summary = shiftSummary(holder.db, shiftId);
      const expenses = all<{ category_name: string; amount_minor: number; count: number }>(holder.db,
        `SELECT c.name AS category_name, SUM(e.amount_minor) AS amount_minor, COUNT(*) AS count
         FROM expenses e JOIN expense_categories c ON c.id=e.category_id
         WHERE e.shift_id=? AND e.status='ACTIVE' GROUP BY c.id ORDER BY amount_minor DESC`, shiftId);
      const movements = all<{ type: 'CASH_IN' | 'CASH_OUT'; amount_minor: number; reason: string; created_at: string }>(holder.db,
        `SELECT type, amount_minor, reason, created_at FROM cash_transactions WHERE shift_id=? ORDER BY id`, shiftId);
      const paperWidthMm = Number.isFinite(Number(settings.paper_width_mm)) ? Number(settings.paper_width_mm) : 70;
      const html = buildShiftSummaryHtml(summary, expenses, movements, settings.currency, settings.cafe_name, paperWidthMm);
      const configuredPrinter = settings.printer_name?.trim();
      const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
      try {
        await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
        let printerName: string | undefined;
        if (configuredPrinter) {
          try {
            const printers = await win.webContents.getPrintersAsync();
            printerName = printers.find((printer) => printer.name === configuredPrinter)?.name;
          } catch (error) {
            console.error('printer lookup failed', error);
          }
        }
        return await new Promise<{ ok: boolean; reason?: string }>((resolve) => {
          win.webContents.print({
            silent: !!printerName,
            deviceName: printerName,
            usePrinterDefaultPageSize: !!printerName,
            printBackground: false,
            margins: { marginType: 'none' },
            copies: 1,
          }, (ok, reason) => resolve(ok ? { ok: true } : { ok: false, reason }));
        });
      } catch (error) {
        return { ok: false, reason: String((error as Error).message) };
      } finally {
        win.destroy();
      }
    },

    async exportCsv(ctx, i) {
      const { filename, content } = buildCsv(holder.db, i.kind, i.from, i.to, ctx.user.isTakeawayOnly, i.serviceFilter);
      const r = await save({ title: 'تصدير CSV', defaultPath: path.join(app.getPath('documents'), filename), filters: [{ name: 'CSV', extensions: ['csv'] }] });
      if (r.canceled || !r.filePath) return { saved: false };
      fs.writeFileSync(r.filePath, content, 'utf8');
      return { saved: true, path: r.filePath };
    },

    async exportReport(ctx, i) {
      const report = reportData(holder.db, i.kind, i.from, i.to, ctx.user.isTakeawayOnly, i.serviceFilter);
      const settings = getSettings(holder.db);
      const extension = i.format === 'xlsx' ? 'xlsx' : 'pdf';
      const r = await save({
        title: i.format === 'xlsx' ? 'تصدير تقرير Excel' : 'تصدير تقرير PDF',
        defaultPath: path.join(app.getPath('documents'), `${reportFilename(i.kind)}_${i.from}_${i.to}.${extension}`),
        filters: [{ name: i.format === 'xlsx' ? 'Excel Workbook' : 'PDF', extensions: [extension] }],
      });
      if (r.canceled || !r.filePath) return { saved: false };
      if (i.format === 'xlsx') {
        await writeReportWorkbook(report, r.filePath);
      } else {
        const paperWidthMm = Number.isFinite(Number(settings.paper_width_mm)) ? Number(settings.paper_width_mm) : 70;
        const pdf = await reportPdf(report, i.from, i.to, settings.currency, settings.cafe_name, paperWidthMm, i.kind === 'sales_summary');
        fs.writeFileSync(r.filePath, pdf);
      }
      return { saved: true, path: r.filePath };
    },

    async printReport(ctx, i) {
      const report = reportData(holder.db, i.kind, i.from, i.to, ctx.user.isTakeawayOnly, i.serviceFilter);
      const settings = getSettings(holder.db);
      const paperWidthMm = Number.isFinite(Number(settings.paper_width_mm)) ? Number(settings.paper_width_mm) : 70;
      const thermal = i.kind === 'sales_summary';
      const win = await reportWindow(report, i.from, i.to, settings.currency, settings.cafe_name, paperWidthMm, thermal);
      try {
        return await new Promise((resolve) => {
          win.webContents.print({ silent: false, printBackground: true }, (ok, reason) =>
            resolve(ok ? { ok: true } : { ok: false, reason }));
        });
      } finally { win.destroy(); }
    },

    async backupCreate(ctx) {
      const r = await save({ title: 'حفظ نسخة احتياطية', defaultPath: path.join(app.getPath('documents'), `cafe-pos-backup-${localDateStr()}.db`),
        filters: [{ name: 'Cafe POS Backup', extensions: ['db'] }] });
      if (r.canceled || !r.filePath) return { saved: false };
      if (path.resolve(r.filePath) === path.resolve(holder.file)) throw new AppError('BACKUP_INVALID', 'لا يمكن الحفظ فوق قاعدة البيانات الحالية');
      backupWithAudit(holder.db, r.filePath, ctx.user.id, 'MANUAL');
      return { saved: true, path: r.filePath };
    },

    async backupChooseDirectory() {
      const r = await open({ title: 'اختر مجلد النسخ الاحتياطي عند تسجيل الخروج', properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return { selected: false };
      return { selected: true, path: r.filePaths[0] };
    },

    async backupRestore(ctx) {
      const r = await open({ title: 'اختر نسخة احتياطية', properties: ['openFile'], filters: [{ name: 'Cafe POS Backup', extensions: ['db', 'bak', 'sqlite'] }] });
      if (r.canceled || !r.filePaths[0]) return { restored: false };
      const src = r.filePaths[0];
      validateBackupFile(src); // ملف تالف يُرفض بدون المساس بالبيانات الحالية (FR-BKP-03)
      const c = await message({ type: 'warning', buttons: ['استعادة', 'إلغاء'], defaultId: 1, cancelId: 1, title: 'تأكيد الاستعادة',
        message: 'سيتم استبدال كل بيانات البرنامج الحالية بمحتوى النسخة الاحتياطية.',
        detail: 'سيُحفظ نسخة من البيانات الحالية تلقائيًا قبل الاستبدال، وسيُطلب منك تسجيل الدخول من جديد.' });
      if (c.response !== 0) return { restored: false };
      const pre = holder.restoreFrom(src, ctx.user.id);
      audit(holder.db, null, 'BACKUP_RESTORED', 'backup', null, { from: src, preRestoreBackup: pre, by: ctx.user.username });
      session.user = null;
      getWin()?.webContents.reload();
      return { restored: true };
    },

    async systemInfo() { return { version: app.getVersion(), dbPath: holder.file, backupsDir: holder.backupsDir }; },
    async printers() {
      const w = getWin(); if (!w) return [];
      return (await w.webContents.getPrintersAsync()).map((p) => p.name);
    },
  };
}

const REPORT_FILENAMES: Record<ReportKind, string> = {
  orders: 'sales', products: 'products', users: 'users', cash: 'cash-movements', expenses: 'expenses', prints: 'print-history',
  sales_summary: 'sales-summary',
};
const reportFilename = (kind: ReportKind) => REPORT_FILENAMES[kind];

async function writeReportWorkbook(report: ReportData, filePath: string) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Cafe POS';
  const worksheet = workbook.addWorksheet(report.title.replace(/[\\/?*:[\]]/g, ' ').slice(0, 31), { views: [{ rightToLeft: true }] });
  const columnCount = Math.max(report.columns.length, 1);
  worksheet.mergeCells(1, 1, 1, columnCount);
  const title = worksheet.getCell(1, 1);
  title.value = report.title;
  title.font = { bold: true, size: 16, color: { argb: 'FF34190D' } };
  title.alignment = { horizontal: 'right' };
  worksheet.mergeCells(2, 1, 2, columnCount);
  worksheet.getCell(2, 1).value = `عدد السجلات: ${report.rows.length}`;

  const header = worksheet.addRow(report.columns.map((column) => column.label));
  header.font = { bold: true, color: { argb: 'FF34190D' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3EAD8' } };
  header.alignment = { horizontal: 'right', vertical: 'middle', wrapText: true };
  report.columns.forEach((column, index) => {
    worksheet.getColumn(index + 1).width = Math.min(36, Math.max(14, column.label.length + 4));
  });

  for (const record of report.rows) {
    const row = worksheet.addRow(report.columns.map((column) => {
      const value = record[column.key];
      return column.format === 'money' && typeof value === 'number' ? value / 100 : value;
    }));
    row.alignment = { horizontal: 'right', vertical: 'top', wrapText: true };
    report.columns.forEach((column, index) => {
      if (column.format === 'money') row.getCell(index + 1).numFmt = '#,##0.00';
      if (column.format === 'number') row.getCell(index + 1).numFmt = '#,##0.###';
    });
  }
  if (report.columns.length && report.rows.length)
    worksheet.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: report.columns.length } };
  await workbook.xlsx.writeFile(filePath);
}

async function reportWindow(report: ReportData, from: string, to: string, currency: string, cafeName: string, paperWidthMm = 70, thermal = false) {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
  try {
    const html = buildReportHtml(report, from, to, currency, cafeName, paperWidthMm, thermal);
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    return win;
  } catch (error) {
    win.destroy();
    throw error;
  }
}

async function reportPdf(report: ReportData, from: string, to: string, currency: string, cafeName: string, paperWidthMm = 70, thermal = false) {
  const win = await reportWindow(report, from, to, currency, cafeName, paperWidthMm, thermal);
  try {
    return await win.webContents.printToPDF({
      pageSize: thermal ? { width: paperWidthMm * 1000, height: 200000 } : 'A4',
      printBackground: true,
      landscape: !thermal && report.columns.length > 5,
    });
  } finally { win.destroy(); }
}
