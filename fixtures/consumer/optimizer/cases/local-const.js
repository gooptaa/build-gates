import { env } from 'build-gates/compile-time';

const enabled = env('E3');
if (enabled) {
  console.log('CASE_LOCAL_CONST');
}
