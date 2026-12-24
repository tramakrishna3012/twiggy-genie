/** Typed application errors and the uniform error envelope (SYSTEM_DESIGN.md §3.5). */
import { ERROR_CATALOG, type ErrorCode, type ErrorEnvelope } from '@twiggy/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { z } from 'zod';

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly hint: string | undefined;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message?: string, details?: Record<string, unknown>) {
    const spec = ERROR_CATALOG[code] as { status: number; message: string; retryable: boolean; hint?: string };
    super(message ?? spec.message);
    this.name = 'AppError';
    this.code = code;
    this.status = spec.status;
    this.retryable = spec.retryable;
    this.hint = spec.hint;
    this.details = details;
  }

  toEnvelope(): ErrorEnvelope {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
        retryable: this.retryable,
        ...(this.hint ? { hint: this.hint } : {}),
      },
    };
  }
}

/** Validates input with a zod schema; throws VALIDATION_FAILED with the issue list. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    throw new AppError('VALIDATION_FAILED', undefined, {
      issues: result.error.issues.map((i) => ({ path: i.path.map(String).join('.'), code: i.code, message: i.message })),
    });
  }
  return result.data;
}

interface HttpishError {
  type?: string;
  code?: string;
  message?: string;
}

export function errorHandler(opts: { production: boolean }): ErrorRequestHandler {
  return (err: unknown, _req, res, _next) => {
    const e = (err ?? {}) as HttpishError;
    let appErr: AppError;
    if (err instanceof AppError) {
      appErr = err;
    } else if (e.type === 'entity.parse.failed') {
      appErr = new AppError('VALIDATION_FAILED', 'Malformed JSON body.');
    } else if (e.type === 'entity.too.large') {
      appErr = new AppError('VALIDATION_FAILED', 'Request body too large.');
    } else if (typeof e.code === 'string' && e.code.startsWith('SQLITE_CONSTRAINT')) {
      // The database rejected a write that slipped past application checks. Never a 500.
      appErr = new AppError('CONSTRAINT_VIOLATION', opts.production ? undefined : e.message, { sqlite_code: e.code });
    } else {
      console.error('[commerce-api] unhandled error', err);
      appErr = new AppError('INTERNAL');
    }
    if (res.headersSent) {
      res.end();
      return;
    }
    if (appErr.code === 'UNAUTHENTICATED') res.set('WWW-Authenticate', 'Bearer realm="twiggy"');
    res.status(appErr.status).json(appErr.toEnvelope());
  };
}

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError('NOT_FOUND', `No route for ${req.method} ${req.path}`));
};
