import { env } from 'build-gates/compile-time';

if (env('E3')) {
  import('./lib/lazy.js').then(({ lazyFeature }) => console.log(lazyFeature()));
}
