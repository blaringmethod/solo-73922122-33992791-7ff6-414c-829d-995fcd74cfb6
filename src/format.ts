/** 时间 / 数值格式化与小工具 */

export function clamp(v: number, min: number, max: number): number {
  if (Number.isNaN(v)) return min;
  return Math.min(max, Math.max(min, v));
}

/** 秒 -> `MM:SS.cs`（校样时间码，百分之一秒精度） */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const centis = Math.round(seconds * 100);
  const cs = centis % 100;
  const totalSeconds = Math.floor(centis / 100);
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60);
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/** 秒 -> `MM:SS`（列表里紧凑显示） */
export function formatClockShort(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.round(seconds);
  const ss = total % 60;
  const mm = Math.floor(total / 60);
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export function uid(prefix = 'shot'): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (g.crypto?.randomUUID) return `${prefix}-${g.crypto.randomUUID()}`;
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

/** 把任意输入解析为有限非负整数；失败返回 fallback */
export function parsePx(raw: string | number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number.parseFloat(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.round(n));
}
