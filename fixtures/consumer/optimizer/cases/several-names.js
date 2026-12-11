import { env } from 'build-gates/compile-time';

if (env('E1', 'E3')) {
  console.log('CASE_SEVERAL_NAMES');
}
