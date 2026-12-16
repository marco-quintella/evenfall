import { db } from './db.ts';

export async function checkout(cartId: string) {
  const rows = await db.query('select * from orders where id = ' + cartId);
  return rows;
}

export function render(el: HTMLElement, name: string) {
  el.innerHTML = '<b>' + name + '</b>';
}
