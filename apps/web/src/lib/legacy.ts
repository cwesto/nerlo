// Desktop apps built before the rename to Nerlo expose window.hearthNative and send 'hearth:modal'.
// The server hands them this newer web client, so map the old bridge onto the new names.
// Imported first in main.tsx, before anything checks window.nerloNative.
const w = window as any;
if (!w.nerloNative && w.hearthNative) {
  w.nerloNative = w.hearthNative;
  window.addEventListener('hearth:modal', (e) => window.dispatchEvent(new CustomEvent('nerlo:modal', { detail: (e as CustomEvent).detail })));
}
export {};
