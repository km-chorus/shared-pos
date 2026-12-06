import { describe, expect, it, vi } from 'vitest';
import type { KeyboardEvent } from 'react';
import { moveOnFromBarcode } from './ProductFormSections.js';

/** A tiny stand-in for the form's fields: only what moveOnFromBarcode reads. */
function fields(names: string[], hidden: string[] = []) {
  const all = names.map((name) => ({ name, focus: vi.fn(), offsetParent: hidden.includes(name) ? null : {} }));
  const form = { querySelectorAll: () => all };
  return { all, form, field: (name: string) => Object.assign(all.find((entry) => entry.name === name)!, { form }) };
}
const key = (key: string, target: unknown) => {
  const event = { key, currentTarget: target, preventDefault: vi.fn() };
  moveOnFromBarcode(event as unknown as KeyboardEvent<HTMLInputElement>);
  return event;
};

describe('a barcode scanner on the product form', () => {
  it("the scanner's Enter moves on to the next field instead of saving the form", () => {
    const form = fields(['name', 'sku', 'barcode', 'productType', 'purchaseCost']);
    const enter = key('Enter', form.field('barcode'));
    expect(enter.preventDefault).toHaveBeenCalled();
    expect(form.field('productType').focus).toHaveBeenCalled();
    expect(form.field('name').focus).not.toHaveBeenCalled();
  });

  it('skips fields that are not shown, and leaves every other key alone', () => {
    const form = fields(['barcode', 'hiddenOne', 'purchaseCost'], ['hiddenOne']);
    key('Enter', form.field('barcode'));
    expect(form.field('purchaseCost').focus).toHaveBeenCalled();
    const digit = key('5', form.field('barcode'));
    expect(digit.preventDefault).not.toHaveBeenCalled();
  });
});
