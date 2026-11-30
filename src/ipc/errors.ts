/** Codes produced by AppError::code() / EngineError::code() in Rust. */
export type AppErrorCode =
  | 'IO'
  | 'DOCUMENT_NOT_FOUND'
  | 'FILE_TOO_LARGE'
  | 'INVALID_INPUT'
  | 'INTERNAL'
  | 'PDF_PARSE'
  | 'PDF_STRUCTURE'
  | 'ENCRYPTED'
  | 'INVALID_PRIMITIVE'
  | 'INVALID_PAGE_OP'
  | 'IMAGE'
  | 'UNSUPPORTED'
  | 'PDF_WRITE'
  | 'UNKNOWN';

export class IpcError extends Error {
  constructor(
    readonly code: AppErrorCode,
    message: string,
    readonly command: string,
  ) {
    super(message);
    this.name = 'IpcError';
  }

  static from(command: string, raw: unknown): IpcError {
    if (typeof raw === 'object' && raw !== null && 'code' in raw && 'message' in raw) {
      const { code, message } = raw as { code: unknown; message: unknown };
      return new IpcError(String(code) as AppErrorCode, String(message), command);
    }
    return new IpcError('UNKNOWN', raw instanceof Error ? raw.message : String(raw), command);
  }
}
