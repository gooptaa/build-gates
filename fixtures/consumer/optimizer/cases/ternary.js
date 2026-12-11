import { env } from 'build-gates/compile-time';

console.log(env('E3') ? 'CASE_TERNARY' : 'ternary: other');
