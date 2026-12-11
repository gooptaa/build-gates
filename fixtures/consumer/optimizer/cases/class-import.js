import { env } from 'build-gates/compile-time';

import { Widget } from './lib/widget.js';

if (env('E3')) {
  console.log(new Widget().render());
}
