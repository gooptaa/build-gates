// A class with a static field, which some optimizers treat as a side effect.
export class Widget {
  static label = 'CASE_CLASS_IMPORT';

  render() {
    return Widget.label;
  }
}
