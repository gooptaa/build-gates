// The command's machine-readable output (issue #149): one JSON document, or
// GitHub Actions annotations. docs/guide/ci.md documents both, and the
// stability policy covers the JSON fields and the exit codes.
import { isAbsolute, relative, sep } from 'node:path';

export const formats = ['text', 'json', 'github'];

/** Nothing wrong, something wrong, and no answer: the command could not check. */
export const exitCodes = Object.freeze({ OK: 0, PROBLEMS: 1, NOT_RUN: 2 });

const slashes = path => (sep === '\\' ? path.replaceAll('\\', '/') : path);

/** A path relative to `base` when it is inside it, else as given. */
export function relativeTo(base, file) {
  const path = relative(base, file);
  return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path) ? file : path || '.';
}

/** A path as the JSON document writes it: from the working directory, with forward slashes on Windows too. */
export const dataPath = file => slashes(relativeTo(process.cwd(), file));

/** The problems a BuildGatesError reports, one per diagnostic. */
export const errorProblems = (error, extra = {}) => error.diagnostics.map(({ code, message, file, line, column }) =>
  ({ code, message, file, line, column, hint: error.hint, ...extra }));

const withPath = problem => (problem.file === undefined ? problem
  : { ...problem, file: dataPath(problem.file) });

/** The JSON document, without fields that have no value. */
export const toJson = ({ command, exitCode, problems = [], error, ...data }) => `${JSON.stringify({
  tool: 'build-gates', command, schemaVersion: 1, exitCode, ...data,
  problems: problems.map(withPath), error: error && withPath(error),
}, null, 2)}\n`;

// The escapes GitHub's runner undoes in a workflow command.
const escapeData = text => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
const escapeProperty = text => escapeData(text).replaceAll(':', '%3A').replaceAll(',', '%2C');

function annotation(level, { code, message, file, line, column, hint, targets }) {
  // GitHub places an annotation by its path from the repository root.
  const path = file && slashes(relativeTo(process.env.GITHUB_WORKSPACE || process.cwd(), file));
  const properties = Object.entries({ file: path, line, col: column, title: code ? `Build Gates ${code}` : 'Build Gates' })
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}=${escapeProperty(String(value))}`);
  const text = `${message}${targets ? ` (for ${targets.join(', ')})` : ''}${hint ? `\n${hint}` : ''}`;
  return `::${level} ${properties.join(',')}::${escapeData(text)}\n`;
}

/** One annotation per problem and warning, or for the error that stopped the command. */
export const toGithub = ({ problems = [], warnings = [], error }) => [
  ...[...problems, ...(error ? [error] : [])].map(problem => annotation('error', problem)),
  ...warnings.map(warning => annotation('warning', warning)),
].join('');
