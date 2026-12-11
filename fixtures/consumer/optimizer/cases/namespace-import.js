import { env } from 'build-gates/compile-time';

import * as features from './lib/namespace.js';

if (env('E3')) {
  console.log(features.namespaceFeature());
}
