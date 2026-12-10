/**
 * Upgrade U2 fix: a click on any link inside a menu closes the menu, including a link to the page
 * that is already open. The navbar also closes its menus when the pathname changes, but a link to
 * the current page does not change it, so without this the menu stayed open.
 * @param {(open: boolean) => void} setOpen
 * @returns {(event: { target: EventTarget | null }) => void} the menu container's onClick handler
 */
export function closeOnLinkClick(setOpen) {
  return (event) => {
    const target = /** @type {Element | null} */ (event.target);
    if (typeof target?.closest === "function" && target.closest("a")) setOpen(false);
  };
}
