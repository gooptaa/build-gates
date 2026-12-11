// A top-level side effect: it runs whenever the module is imported.
console.log('side-effect-import: module loaded');

export function effectFeature() {
  return 'CASE_SIDE_EFFECT_IMPORT';
}
