import { env } from 'build-gates/compile-time';

switch (env('E3')) {
  case true:
    console.log('CASE_SWITCH');
    break;
  default:
    console.log('switch: other');
}
