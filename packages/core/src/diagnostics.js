/**
 * Stable diagnostic codes. Config and target codes are defined in
 * docs/adr/0002-config-and-target-resolution.md, compiler codes in
 * docs/adr/0003-compiler-transform.md, and integration codes in
 * docs/adr/0004-webpack-adapter.md.
 */
export const codes = Object.freeze({
  MISSING_TARGET: 'BG001',
  UNKNOWN_TARGET: 'BG002',
  INVALID_CONFIG: 'BG003',
  CONFIG_NOT_FOUND: 'BG004',
  AMBIGUOUS_CONFIG: 'BG005',
  CONFIG_LOAD_FAILED: 'BG006',
  // A warning, not an error: a lower target source named another target.
  TARGET_OVERRIDDEN: 'BG007',
  INVALID_ARGUMENT: 'BG101',
  UNKNOWN_ENVIRONMENT: 'BG102',
  UNSUPPORTED_USE: 'BG103',
  PARSE_FAILED: 'BG104',
  RESIDUAL_IMPORT: 'BG201',
  CONFLICTING_INTEGRATION: 'BG301',
  // Bundled output compiled ahead of time for another target or config (ADR 0016).
  MISMATCHED_OUTPUT: 'BG302',
});

/** The page that explains each code; `site/build.mjs` gives each its anchor. */
const docs = 'https://gooptaa.github.io/build-gates/errors.html';

function location({ file, line, column }) {
  if (!file) return '';
  return line === undefined ? ` (${file})` : ` (${file}:${line}:${column})`;
}

/**
 * A name for a message: JSON-quoted, and, unless it is printable ASCII, also
 * with every other character escaped, so a look-alike such as Cyrillic "а"
 * in "qа" can be told from "qa" (issue #80).
 */
export function quoteName(name) {
  const quoted = JSON.stringify(name);
  if (typeof name !== 'string' || /^[\x20-\x7e]*$/.test(quoted)) return quoted;
  const escaped = quoted.replace(/[^\x20-\x7e]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `${quoted} (${escaped})`;
}

/**
 * An error a host must report as a failed build or test run. A compiler error
 * carries every problem found in the module in `diagnostics`; the error's own
 * code, file, and position are those of the first.
 */
export class BuildGatesError extends Error {
  /**
   * @param {string} code One of `codes`.
   * @param {string} message What went wrong, without the code prefix.
   * @param {{ file?: string, line?: number, column?: number, hint?: string,
   *   cause?: unknown, diagnostics?: { code: string, message: string, file?: string,
   *   line?: number, column?: number }[] }} [details] `line` and `column` are 1-based.
   */
  constructor(code, message, { file, line, column, hint, cause, diagnostics } = {}) {
    const more = (diagnostics ?? []).slice(1)
      .map(item => `\n  [${item.code}] ${item.message}${location(item)}`).join('');
    const remedy = `${hint ? `\n${hint}` : ''}\n${docs}#${code.toLowerCase()}`;
    super(`[${code}] Build Gates: ${message}${location({ file, line, column })}${more}${remedy}`,
      { cause });
    this.name = 'BuildGatesError';
    this.code = code;
    this.file = file;
    this.line = line;
    this.column = column;
    this.hint = hint;
    this.diagnostics = diagnostics ?? [{ code, message, file, line, column }];
  }
}
