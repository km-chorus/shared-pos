/** Contact-detail checks shared by forms (settings). Reasonable, not strict: shops write numbers many ways. */

const PHONE = /^\+?[0-9][0-9 ()-]{5,18}[0-9]$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** Ghana Post GPS digital address, for example GA-123-4567. */
const GHANA_POST_GPS = /^[A-Z]{2}-\d{3,4}-\d{4}$/;

export function isValidPhone(value: string): boolean {
  const text = value.trim();
  return PHONE.test(text) && text.replace(/\D/g, '').length >= 7;
}

export function isValidEmail(value: string): boolean {
  return EMAIL.test(value.trim()) && value.trim().length <= 120;
}

export function isValidGhanaPostGps(value: string): boolean {
  return GHANA_POST_GPS.test(value.trim().toUpperCase());
}
