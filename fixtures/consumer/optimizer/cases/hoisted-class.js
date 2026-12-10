import { env } from 'build-gates/compile-time';

class NewCheckout {
  render() {
    return 'CASE_HOISTED_CLASS';
  }
}
if (env('E3')) {
  console.log(new NewCheckout().render());
}
