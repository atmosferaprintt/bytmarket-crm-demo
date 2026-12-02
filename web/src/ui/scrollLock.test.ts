import { afterEach, expect, it, vi } from 'vitest';
import { lockPageScroll } from './scrollLock';
function setup() {
  const values = new Map<string, string>([['padding-right', '8px']]);
  const style = { getPropertyValue: (k: string) => values.get(k) || '', getPropertyPriority: () => '', setProperty: (k: string, v: string) => values.set(k,v), removeProperty: (k: string) => values.delete(k) };
  const proxy = new Proxy(style, { set(obj, key, value) { values.set(String(key).replace(/[A-Z]/g, c => '-'+c.toLowerCase()),value); return true; } });
  const scrollTo = vi.fn();
  vi.stubGlobal('document',{body:{style:proxy},documentElement:{clientWidth:390}});
  vi.stubGlobal('window',{scrollX:0,scrollY:720,innerWidth:390,scrollTo});
  vi.stubGlobal('getComputedStyle',()=>({paddingRight:'8px'}));
  return {values,scrollTo};
}
afterEach(()=>vi.unstubAllGlobals());
it('keeps background locked when parent closes before child, restores exact position once',()=>{
  const {values,scrollTo}=setup();const parent=lockPageScroll(),child=lockPageScroll();
  parent();expect(values.get('position')).toBe('fixed');expect(scrollTo).not.toHaveBeenCalled();
  child();expect(values.has('position')).toBe(false);expect(values.get('padding-right')).toBe('8px');
  expect(scrollTo).toHaveBeenCalledWith({left:0,top:720,behavior:'instant'});
  parent();child();expect(scrollTo).toHaveBeenCalledTimes(1);
});
it('keeps parent locked after closing child and permits subsequent open/close cycles',()=>{
  const {values,scrollTo}=setup();const parent=lockPageScroll(),child=lockPageScroll();child();expect(values.get('overflow')).toBe('hidden');parent();
  const next=lockPageScroll();expect(values.get('top')).toBe('-720px');next();expect(values.has('overflow')).toBe(false);expect(scrollTo).toHaveBeenCalledTimes(2);
});
