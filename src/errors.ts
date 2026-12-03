export class XSearchError extends Error {
  constructor(message: string, public readonly code = "SEARCH_FAILED", public readonly permanent = false) {
    super(message);
    this.name = "XSearchError";
  }
}

export class HttpError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}
