import { env } from 'build-gates/compile-time';

type Release = 'E0' | 'E1' | 'E2' | 'E3';

// Compiled modules must stay ES modules, which are strict. A host that treats
// the output as a script would call this with the global object as `this`.
(function (this: unknown) {
  if (this !== undefined) throw new Error('the compiled module lost strict mode');
})();

function checkout(): string {
  if (env('E3')) return 'new checkout';
  return 'classic checkout';
}

const release: Release = env('E0', 'E1') ? (env('E0') ? 'E0' : 'E1') : env('E2') ? 'E2' : 'E3';

console.log(`${release}: ${checkout()}` satisfies string);
