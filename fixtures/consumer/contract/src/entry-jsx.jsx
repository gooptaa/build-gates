/** @jsxRuntime classic */
/** @jsx h */
import { env } from 'build-gates/compile-time';

const h = (tag, props, ...children) => children.join('');

// Compiled modules must stay ES modules, which are strict. A host that treats
// the output as a script would call this with the global object as `this`.
(function () {
  if (this !== undefined) throw new Error('the compiled module lost strict mode');
})();

function checkout() {
  if (env('E3')) return 'new checkout';
  return 'classic checkout';
}

const release = env('E0', 'E1') ? (env('E0') ? 'E0' : 'E1') : env('E2') ? 'E2' : 'E3';

console.log(<p>{release}: {checkout()}</p>);
