export class AppError extends Error {
  constructor(public code: string, message: string, public status = 400, public candidates?: unknown[]) { super(message); }
}
export function conflict(message = 'El documento cambió. Actualiza y vuelve a intentarlo.'): never { throw new AppError('conflict', message, 409); }
