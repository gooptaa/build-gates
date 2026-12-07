// No top-level side effects: a bundler may drop it when nothing calls it.
export function pureFeature() {
  return 'PURE_FEATURE_MARKER';
}
