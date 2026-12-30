export class AppError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class OpError extends Error {
  code: string;
  classification: 'conflict' | 'failed';
  serverRecord?: Record<string, any> | null;
  constructor(code: string, message: string, options?: { conflict?: boolean; serverRecord?: Record<string, any> | null }) {
    super(message);
    this.name = 'OpError';
    this.code = code;
    this.classification = options?.conflict ? 'conflict' : 'failed';
    this.serverRecord = options?.serverRecord ?? null;
  }
}

export const conflict = (code: string, message: string, serverRecord?: Record<string, any> | null) =>
  new OpError(code, message, { conflict: true, serverRecord });

export const failure = (code: string, message: string) => new OpError(code, message, { conflict: false });

export const CONFLICT_CODES = new Set([
  'VERSION_CONFLICT',
  'PRICE_CHANGED',
  'INSUFFICIENT_STOCK',
  'CREDIT_LIMIT_EXCEEDED',
  'OPEN_SESSION_EXISTS',
  'DUPLICATE_RECEIPT',
  'DUPLICATE_DOCUMENT',
  'ALREADY_PROCESSED',
  'SUPPLIER_BALANCE_EXCEEDED',
  'INSUFFICIENT_CASH'
]);
