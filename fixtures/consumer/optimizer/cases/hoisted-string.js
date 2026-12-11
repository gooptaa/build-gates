import { env } from 'build-gates/compile-time';

// Declared outside the gate, used only inside it.
const message = 'CASE_HOISTED_STRING';
if (env('E3')) {
  console.log(message);
}
