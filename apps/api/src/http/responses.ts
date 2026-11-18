import type { Response } from 'express';
import type { ApiSuccess } from '@pos/shared-types';

/** Sends the standard success envelope: { success: true, message, data }. */
export function sendSuccess<T>(response: Response, data: T, message = 'Operation completed successfully', status = 200): void {
  const body: ApiSuccess<T> = { success: true, message, data };
  response.status(status).json(body);
}
