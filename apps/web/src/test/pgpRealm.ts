// OpenPGP.js checks `instanceof Uint8Array` against the global, and under jsdom the global one is not the one
// Node's TextEncoder and crypto return. Import this first in a test that runs OpenPGP.js to make them the same.
const NodeUint8Array = new TextEncoder().encode('').constructor as Uint8ArrayConstructor;
if (globalThis.Uint8Array !== NodeUint8Array) globalThis.Uint8Array = NodeUint8Array;
