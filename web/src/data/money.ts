/** Rubles in storage; normalize arithmetic at kopeck boundaries. */
export function roundMoney(value: number): number {
  const scaled = value * 100;
  const cents = Math.round(scaled + Math.sign(value) * Math.min(1e-7, Number.EPSILON * Math.abs(scaled)));
  if (!Number.isSafeInteger(cents)) throw new Error('Сумма выходит за безопасный диапазон');
  return cents / 100;
}
export function validMoney(value: unknown, allowZero = false): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) return false;
  const cents = Math.round(value * 100);
  return Number.isSafeInteger(cents) && (allowZero || cents > 0) && Math.abs(value - cents / 100) <= Math.min(1e-7, Number.EPSILON * Math.max(1, Math.abs(value)));
}
