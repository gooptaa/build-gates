import { env } from 'build-gates/compile-time';

function newCheckoutLabel() {
  return 'CASE_HOISTED_FUNCTION';
}
if (env('E3')) {
  console.log(newCheckoutLabel());
}
