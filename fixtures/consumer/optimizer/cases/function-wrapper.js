import { env } from 'build-gates/compile-time';

function isNewCheckout() {
  return env('E3');
}
if (isNewCheckout()) {
  console.log('CASE_FUNCTION_WRAPPER');
}
