// A top-level side effect runs whenever the module is imported, for every target.
console.log('side effect ran');

export function sideEffectFeature() {
  return 'SIDE_EFFECT_FEATURE_MARKER';
}
