import type { DB } from '../web/src/data/types';
export { applyOp, ops, OpError } from '../web/src/data/ops';
export const OWNER_ID = 'owner';
/** Actual empty business, with neutral classification entries so the first product can be added. */
export function emptyBusiness(today: string): DB {
  return {
    meta: { seed: 0, today, startDate: today, version: 0 },
    employees: [{ id: OWNER_ID, name: 'Владелец', short: 'Владелец', roles: ['owner'], phone: '', active: true, hiredAt: today }],
    categories: [{ id: 'uncategorized', name: 'Без категории', parentId: null }],
    brands: [{ id: 'unbranded', name: 'Без бренда' }],
    groups: [], products: [], stock: [], batches: [], quarantine: [], movements: [], stockDocs: [], clients: [], promos: [], priceChanges: [], orders: [], shifts: [], receipts: [], payments: [], suppliers: [], purchases: [], returns: [], deliveries: [], visits: [], tasks: [], chats: [], plans: [], audit: [], counters: {},
    settings: {
      company: { name: 'БытМаркет', legalName: '', inn: '', address: '', phone: '', bank: '', account: '' },
      discountLimits: { owner: 100, seller: 0, manager: 0, rep: 0, accountant: 0, warehouse: 0, dispatcher: 0, courier: 0 },
      minMarginPct: 0, defaultDeferDays: 0, deliveryFee: 0, freeDeliveryFrom: 0,
      whatsapp: { connected: false, phone: '', since: null, auto: { confirmed: false, pickup_ready: false, on_way: false, delivered: false, payment: false, away: false }, hours: { from: '09:00', to: '18:00' } },
    },
  };
}
