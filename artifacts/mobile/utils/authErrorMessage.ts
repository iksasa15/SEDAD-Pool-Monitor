/** Clerk may return plain API-error objects rather than throw Error instances. */
export function authErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    if ('errors' in error && Array.isArray(error.errors) && error.errors.length) {
      return authErrorMessage(error.errors[0], fallback);
    }
    const fields = error as Record<string, unknown>;
    for (const key of ['longMessage', 'message'] as const) {
      const value = fields[key];
      if (typeof value === 'string' && value.trim()) return value;
    }
  }
  return fallback;
}

export function checkAuthResult(result: { error?: unknown }): void {
  if (result.error) {
    throw new Error(authErrorMessage(result.error, 'Authentication could not be completed. Please try again.'));
  }
}
