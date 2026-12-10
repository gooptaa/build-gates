import { env } from 'build-gates/compile-time';

const features = { newCheckout: env('E3') };
if (features.newCheckout) {
  console.log('CASE_OBJECT_PROPERTY');
}
