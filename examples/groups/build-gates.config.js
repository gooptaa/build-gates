import { defineConfig } from 'build-gates/config';

// Two families of targets. A build is still for one environment; env() can
// name a group to mean all of its environments.
export default defineConfig({
  environments: ['DEV', 'QA', 'E3-A', 'E3-B'],
  groups: {
    TEST: ['DEV', 'QA'],
    E3: ['E3-A', 'E3-B'],
  },
});
