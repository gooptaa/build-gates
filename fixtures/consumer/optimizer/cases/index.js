// Every removal case (issue #28). Each runs on import and prints a CASE_ marker
// only from code gated to E3; see ../check.mjs.
import './if.js';
import './ternary.js';
import './and.js';
import './negated-else.js';
import './several-names.js';
import './early-return.js';
import './callback.js';
import './switch.js';
import './while.js';
import './local-const.js';
import './exported-const.js';
import './function-wrapper.js';
import './object-property.js';
import './default-parameter.js';
import './hoisted-string.js';
import './hoisted-function.js';
import './hoisted-class.js';
import './named-import.js';
import './namespace-import.js';
import './barrel.js';
import './class-import.js';
import './side-effect-import.js';
import './side-effects-false.js';
import './lazy-import.js';
