import { Request, Response, NextFunction } from 'express';
import { isAppError } from './AppError';
import { errorContext, logger } from './logger';

declare module 'express-serve-static-core' {
  interface Request {
    requestId?: string;
  }
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const requestId = req.requestId;
  const isProd = process.env.NODE_ENV === 'production';

  if (isAppError(err)) {
    res.status(err.statusCode).json({
      success: false,
      message: err.message,
      error: { code: err.code, message: err.message, requestId },
    });
    return;
  }

  // Unknown error — log full details, return generic message in prod
  logger.error('http.request.failed', { requestId, ...errorContext(err) });
  res.status(500).json({
    success: false,
    message: isProd ? 'Internal server error' : String(err instanceof Error ? err.message : err),
    error: {
      code: 'INTERNAL_ERROR',
      message: isProd ? 'Internal server error' : String(err instanceof Error ? err.message : err),
      requestId,
    },
  });
}
