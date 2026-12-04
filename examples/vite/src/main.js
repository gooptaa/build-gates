import { checkout, release } from './checkout.js';

document.querySelector('#app').textContent = `${release}: ${checkout()}`;
