import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SaleRecord } from '../../inventory/types.js';
import type { ReceiptProfile } from '../../settings/settings.js';
import { Receipt, RECEIPT_CREDIT } from './Receipt.js';

const sale = {
  id: 's1', receiptNumber: 'DS-000001', soldAt: '2026-11-18T10:00:00.000Z', cashier: 'Ama',
  lines: [{ productId: 'p1', productName: 'Paracetamol 500mg', sku: 'PCM-500', packaging: null, quantity: 2, unitPrice: 12.5, lineTotal: 25 }],
  subtotal: 25, discount: 0, totalAmount: 25, paymentMethod: 'cash', paymentNote: null, paymentReference: null, amountReceived: 30, changeGiven: 5,
} as unknown as SaleRecord;

const profile = { name: 'MedStock Drug Store', address: null, phone: null, logoDataUrl: null, footer: 'Thank you.', showReference: true, showPaymentMethod: true, showAmountReceived: true, showChange: true } as unknown as ReceiptProfile;

describe('receipt', () => {
  it('ends with the software credit and phone number, after the shop footer', () => {
    for (const paper of ['58mm', '80mm'] as const) {
      const html = renderToStaticMarkup(createElement(Receipt, { sale, profile, paper }));
      expect(RECEIPT_CREDIT).toEqual({ line: 'Software powered by Chorvex', phone: '0556556080' });
      expect(html).toContain('Software powered by Chorvex<br/>0556556080');
      expect(html.indexOf('Thank you.')).toBeLessThan(html.indexOf('Software powered by Chorvex'));
    }
  });

  it('shows the credit even when the shop has no footer', () => {
    const html = renderToStaticMarkup(createElement(Receipt, { sale, profile: { ...profile, footer: '' }, paper: '80mm' }));
    expect(html).toContain('0556556080');
  });
});
