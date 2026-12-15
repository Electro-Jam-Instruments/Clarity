// Inert stand-in for `import './Something.css'`.
//
// Vite handles CSS imports natively; jest does not, and a real .css file parses
// as JavaScript and throws. Without this, ANY test that renders a component
// importing its own stylesheet fails to load — which is why this repo had no
// component-render tests at all until 2026-08-11, and why the Ctrl+V
// copy-to-prompt shortcut could break without a single test noticing.
//
// Styles are irrelevant to the behaviour these tests assert (keyboard handling,
// ARIA wiring, callbacks), so an empty module is the whole fix.
export default {}
