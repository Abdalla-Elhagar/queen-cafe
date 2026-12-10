import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { call, errMsg, money as fmtMoney } from './api';
import type { SessionUser, Settings, ShiftSummary } from '../../shared/types';

export type Screen = 'dashboard' | 'pos' | 'orders' | 'catalog' | 'promotions' | 'inventory' | 'warehouse' | 'shift' | 'expenses' | 'reports' | 'users' | 'settings' | 'license';
interface Toast { id: number; msg: string; kind: 'ok' | 'bad' | '' }

interface AppCtx {
  user: SessionUser; settings: Settings; shift: ShiftSummary | null; screen: Screen;
  go: (s: Screen) => void; toast: (msg: string, kind?: Toast['kind']) => void;
  refreshShift: () => Promise<void>; refreshSettings: () => Promise<void>; money: (m: number | null | undefined) => string; logout: () => Promise<void>;
  setUser: (u: SessionUser) => void;
}
const Ctx = createContext<AppCtx>(null as any);
export const useApp = () => useContext(Ctx);

export function AppProvider({ user, setUser, onLogout, children }: { user: SessionUser; setUser: (u: SessionUser) => void; onLogout: () => Promise<void>; children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>({ currency: 'EGP', cafe_name: '' });
  const [shift, setShift] = useState<ShiftSummary | null>(null);
  const [screen, go] = useState<Screen>('pos');
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((msg: string, kind: Toast['kind'] = '') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  const refreshSettings = useCallback(async () => { try { setSettings(await call('settings.get')); } catch (e) { toast(errMsg(e), 'bad'); } }, [toast]);
  const refreshShift = useCallback(async () => { try { setShift(await call('shifts.current')); } catch (e) { toast(errMsg(e), 'bad'); } }, [toast]);
  useEffect(() => { refreshSettings(); refreshShift(); }, [refreshSettings, refreshShift]);

  // قفل تلقائي بعد فترة خمول (FR-AUTH-06)
  const mins = parseInt(settings.inactivity_minutes ?? '0', 10);
  useEffect(() => {
    if (!mins) return;
    let t: ReturnType<typeof setTimeout>;
    const reset = () => {
      clearTimeout(t);
      t = setTimeout(() => { void onLogout().catch((e) => toast(errMsg(e), 'bad')); }, mins * 60_000);
    };
    const evs = ['pointerdown', 'keydown', 'mousemove'];
    evs.forEach((e) => window.addEventListener(e, reset)); reset();
    return () => { clearTimeout(t); evs.forEach((e) => window.removeEventListener(e, reset)); };
  }, [mins, onLogout, toast]);

  const value: AppCtx = { user, settings, shift, screen, go, toast, refreshShift, refreshSettings, setUser, logout: onLogout,
    money: (m) => fmtMoney(m, settings.currency) };
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>)}</div>
    </Ctx.Provider>
  );
}
