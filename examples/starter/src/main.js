import { env } from 'build-gates/compile-time';
import { showDebugPanel } from './debug-panel.js';

if (env('qa')) {
  showDebugPanel();
}
