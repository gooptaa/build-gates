import { defineConfig } from 'build-gates/config';

export default defineConfig({
  environments: ['DEV', 'QA', 'STAGING', 'PROD'],
});
