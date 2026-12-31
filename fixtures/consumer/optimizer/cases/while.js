import { env } from 'build-gates/compile-time';

while (env('E3')) {
  console.log('CASE_WHILE');
  break;
}
