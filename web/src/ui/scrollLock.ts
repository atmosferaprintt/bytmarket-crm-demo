/** A single lock shared by nested drawers, dialogs and phone menus. */
const locks = new Set<symbol>();
let restore: (() => void) | undefined;
export function lockPageScroll(): () => void {
  const token = Symbol();
  if (!locks.size) {
    const body = document.body;
    const style = body.style;
    const keys = ['position', 'top', 'left', 'width', 'overflow', 'padding-right'] as const;
    const saved = keys.map(key => [key, style.getPropertyValue(key), style.getPropertyPriority(key)] as const);
    const x = window.scrollX, y = window.scrollY;
    const gap = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
    const padding = parseFloat(getComputedStyle(body).paddingRight) || 0;
    style.position = 'fixed';
    style.top = `${-y}px`;
    style.left = `${-x}px`;
    style.width = '100%';
    style.overflow = 'hidden';
    if (gap) style.paddingRight = `${padding + gap}px`;
    restore = () => {
      for (const [key, value, priority] of saved) {
        if (value) style.setProperty(key, value, priority);
        else style.removeProperty(key);
      }
      window.scrollTo({ left: x, top: y, behavior: 'instant' });
    };
  }
  locks.add(token);
  return () => {
    if (!locks.delete(token) || locks.size) return;
    const release = restore;
    restore = undefined;
    release?.();
  };
}
