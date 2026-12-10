import { env } from 'build-gates/compile-time';

[1].forEach(() => {
  if (env('E3')) console.log('CASE_CALLBACK');
});
