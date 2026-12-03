// Ошибка приложения: HTTP-статус, машинный код и русское сообщение для пользователя.
// Её бросают все слои (домен, сценарии, API); в ответ сервера её превращает api/middleware/errors.ts.

/** Ошибка, которую можно показать пользователю: статус, машинный код и русское сообщение. */
export class AppError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown> | undefined;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
