import { env } from 'build-gates/compile-time';

if (!env('E3')) {
  console.log('negated-else: other');
} else {
  console.log('CASE_NEGATED_ELSE');
}
