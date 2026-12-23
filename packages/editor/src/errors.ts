export class InvalidMarkdownError extends Error {
  readonly code = 'invalid_markdown';
  constructor(message: string) { super(message); this.name = 'InvalidMarkdownError'; }
}
