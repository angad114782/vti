import { NextFunction, Request, Response } from 'express';

type ErrorBody = {
  code?: string;
  message?: string;
  errors?: unknown;
  issues?: unknown;
  details?: unknown;
  error?: { code?: string; message?: string; details?: unknown; requestId?: string };
};

const defaultErrorCode = (statusCode: number): string => {
  if (statusCode === 400) return 'VALIDATION_ERROR';
  if (statusCode === 401) return 'UNAUTHORIZED';
  if (statusCode === 403) return 'FORBIDDEN';
  if (statusCode === 404) return 'NOT_FOUND';
  if (statusCode === 409) return 'CONFLICT';
  if (statusCode === 429) return 'RATE_LIMITED';
  return statusCode >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_FAILED';
};

export function successEnvelope(data: unknown, requestId?: string) {
  return { success: true, data, requestId };
}

export function errorEnvelope(statusCode: number, body: ErrorBody | undefined, requestId?: string) {
  const nested = body?.error;
  const message = nested?.message ?? body?.message ?? 'Request failed';
  const code = nested?.code ?? body?.code ?? defaultErrorCode(statusCode);
  const details = nested?.details ?? body?.details ?? body?.errors ?? body?.issues;

  return {
    success: false,
    // Kept temporarily so existing UI error renderers continue to display a useful message.
    message,
    error: {
      code,
      message,
      ...(details === undefined ? {} : { details }),
      requestId,
    },
  };
}

/**
 * Applies the v1 API envelope at the HTTP boundary. Controllers retain their
 * domain-focused payloads; JSON response formatting has one owner.
 */
export function apiResponseEnvelope(req: Request, res: Response, next: NextFunction): void {
  const originalJson = res.json.bind(res);

  res.json = ((body: unknown) => {
    if (!req.path.startsWith('/api/') || (body && typeof body === 'object' && 'success' in body)) {
      return originalJson(body);
    }

    return originalJson(
      res.statusCode >= 400
        ? errorEnvelope(res.statusCode, body as ErrorBody | undefined, req.requestId)
        : successEnvelope(body, req.requestId),
    );
  }) as Response['json'];

  next();
}
