import { env } from 'build-gates/compile-time';

function label(enabled = env('E3')) {
  return enabled ? 'CASE_DEFAULT_PARAMETER' : 'default-parameter: other';
}
console.log(label());
