import { describe, expect, it } from 'vitest';
import { calculateTotals, salePaymentStatus, varianceLabel } from './calc';

describe('Sale totals calculation', () => {
  it('handles a discount without tax', () => {
    const t = calculateTotals([{ unit_price: 6500, quantity: 2 }], 500, { tax_enabled: false, tax_rate: 18, tax_inclusive: true });
    expect(t).toMatchObject({ subtotal: 13000, discount: 500, tax_amount: 0, total: 12500, base_after_discount: 12500 });
  });

  it('clamps discounts to the subtotal and never returns a negative total', () => {
    const t = calculateTotals([{ unit_price: 1000, quantity: 1 }], 5000, { tax_enabled: false, tax_rate: 0, tax_inclusive: true });
    expect(t.discount).toBe(1000);
    expect(t.total).toBe(0);
  });

  it('extracts inclusive tax from the discounted total', () => {
    const t = calculateTotals([{ unit_price: 1180, quantity: 1 }], 0, { tax_enabled: true, tax_rate: 18, tax_inclusive: true });
    expect(t.total).toBe(1180);
    expect(t.tax_amount).toBe(180);
    expect(t.base_after_discount).toBe(1180);
  });

  it('adds exclusive tax to the discounted subtotal', () => {
    const t = calculateTotals([{ unit_price: 1000, quantity: 2 }], 200, { tax_enabled: true, tax_rate: 18, tax_inclusive: false });
    expect(t.base_after_discount).toBe(1800);
    expect(t.tax_amount).toBe(324);
    expect(t.total).toBe(2124);
  });

  it('rounds fractional amounts to two decimals', () => {
    const t = calculateTotals([{ unit_price: 333.34, quantity: 3 }], 0, { tax_enabled: true, tax_rate: 18, tax_inclusive: false });
    expect(t.subtotal).toBe(1000.02);
    expect(t.tax_amount).toBe(180);
    expect(t.total).toBe(1180.02);
  });
});

describe('Small business helpers', () => {
  it('labels paid, partially credited and fully credited sales', () => {
    expect(salePaymentStatus(10000, 0)).toBe('paid');
    expect(salePaymentStatus(10000, 3000)).toBe('partial_credit');
    expect(salePaymentStatus(10000, 10000)).toBe('credit');
  });

  it('labels cash variances', () => {
    expect(varianceLabel(-500)).toBe('shortage');
    expect(varianceLabel(500)).toBe('surplus');
    expect(varianceLabel(0)).toBe('balanced');
  });
});
