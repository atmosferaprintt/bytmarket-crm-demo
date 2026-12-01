import { describe, it, expect } from 'vitest';
import { roundMoney, validMoney } from './money';
import { money } from '../ui/format';
import { rub } from './text';

describe('рубли и копейки', () => {
  it('округляет вычисления, но не принимает лишние знаки во вводе', () => {
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
    expect(roundMoney(1.005)).toBe(1.01);
    expect(validMoney(123.45)).toBe(true);
    expect(validMoney(1.001)).toBe(false);
    expect(validMoney(Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(validMoney(Infinity)).toBe(false);
    expect(validMoney(0)).toBe(false);
    expect(validMoney(0, true)).toBe(true);
  });
  it('показывает одинаковые точные суммы в интерфейсе и журнале', () => {
    expect(money(1234.56)).toBe('1 234,56 ₽');
    expect(rub(1234.56)).toBe(money(1234.56));
    expect(money(100)).toBe('100 ₽');
  });
});
