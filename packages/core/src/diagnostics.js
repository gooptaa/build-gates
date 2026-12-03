/**
 * Stable diagnostic codes for configuration and target resolution.
 * Compiler codes (BG1xx) and integration codes (BG2xx, BG3xx) are added by
 * later work packages. See docs/adr/0002-config-and-target-resolution.md.
 */
export const codes = Object.freeze({
  MISSING_TARGET: 'BG001',
  UNKNOWN_TARGET: 'BG002',
  INVALID_CONFIG: 'BG003',
  CONFIG_NOT_FOUND: 'BG004',
  AMBIGUOUS_CONFIG: 'BG005',
  CONFIG_LOAD_FAILED: 'BG006',
});

/** An error a host must report as a failed build or test run. */
export class BuildGatesError extends Error {
  /**
   * @param {string} code One of `codes`.
   * @param {string} message What went wrong, without the code prefix.
   * @param {{ file?: string, hint?: string, cause?: unknown }} [details]
   */
  constructor(code, message, { file, hint, cause } = {}) {
    const location = file ? ` (${file})` : '';
    const remedy = hint ? `\n${hint}` : '';
    super(`[${code}] Build Gates: ${message}${location}${remedy}`, { cause });
    this.name = 'BuildGatesError';
    this.code = code;
    this.file = file;
    this.hint = hint;
  }
}
