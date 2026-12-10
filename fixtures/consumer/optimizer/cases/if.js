import { env } from 'build-gates/compile-time';

if (env('E3')) {
  console.log('CASE_IF');
}
