import { useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Modal, SearchInput, type SelectOption } from '../../ui';

/** Long native select menus are difficult to scroll on tablets. Keep search fixed above a bounded list. */
export default function BrandFilter({ options, value, onChange }: { options: SelectOption[]; value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true })); };
  const normalized = query.trim().toLocaleLowerCase('ru').replace(/ё/g, 'е');
  const matches = options.filter(o => o.label.toLocaleLowerCase('ru').replace(/ё/g, 'е').includes(normalized));
  const choose = (next: string) => { onChange(next); close(); };
  return <>
    <button ref={trigger} type="button" className="select prd-brand-trigger" aria-label="Выбрать бренд" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setQuery(''); setOpen(true); }}>
      <span>{options.find(o => o.value === value)?.label ?? 'Все бренды'}</span><ChevronDown size={16} />
    </button>
    {open && <Modal title="Бренды товаров" sub="Только бренды товаров из вашего каталога" onClose={close}>
      <div className="prd-brand-picker">
        <SearchInput value={query} onChange={setQuery} placeholder="Найти бренд" autoFocus />
        <button type="button" className="prd-brand-option" onClick={() => choose('')} aria-pressed={!value}><span>Все бренды</span>{!value && <Check size={18} />}</button>
        <div className="prd-brand-scroll" tabIndex={0} aria-label="Список брендов">
          {matches.map(o => <button key={o.value} type="button" className="prd-brand-option" aria-pressed={value === o.value} onClick={() => choose(o.value)}><span>{o.label}</span>{value === o.value && <Check size={18} />}</button>)}
          {!matches.length && <p className="muted">Такого бренда в каталоге нет</p>}
        </div>
      </div>
    </Modal>}
  </>;
}
