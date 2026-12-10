import { env } from 'build-gates/compile-time';

function checkout() {
  if (!env('E3')) return;
  console.log('CASE_EARLY_RETURN');
}
checkout();
