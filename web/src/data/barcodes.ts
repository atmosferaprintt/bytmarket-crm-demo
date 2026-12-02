import type { Pack, Product } from './types';

/** All manufacturer and internal codes, retaining the exact pack quantity. */
export function productBarcodes(p: Pick<Product, 'packs'>): { pack: Pack; code: string }[] {
  return p.packs.flatMap(pack => [...new Set([pack.barcode, ...(pack.barcodes ?? [])])].filter(Boolean).map(code => ({ pack, code })));
}
