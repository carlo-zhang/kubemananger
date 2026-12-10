/* v80: the login page theme switch is retired via CSS (login-light-v80.css
   sets display:none !important on .login-theme-toggle-v78).

   IMPORTANT: do NOT remove that button from JS. workload-column-v78.js has a
   MutationObserver that re-injects it whenever it is missing; a JS observer
   that removes it would fight with v78 forever and lock up the page. The CSS
   approach hides it without touching the DOM, so no observer loop occurs.

   Theme switching still works from the in-app header (#themeToggle). */
(() => {
  // Intentionally empty. Kept as a load point for historical references.
})();
