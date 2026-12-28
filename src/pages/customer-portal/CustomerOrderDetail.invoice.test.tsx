// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ rows: {} as Record<string, unknown> }));
// A table without a row answers as the database does for the portal: an error and no data.
vi.mock('@/integrations/supabase/client', () => {
  const query = (table: string) => {
    const data = db.rows[table] ?? null;
    const answer = { data, error: data ? null : { code: '42501', message: `permission denied for table ${table}` } };
    const q: Record<string, unknown> = {};
    for (const step of ['select', 'eq', 'order', 'limit', 'in']) q[step] = () => q;
    q.single = q.maybeSingle = () => Promise.resolve(answer);
    q.then = (resolve: (a: typeof answer) => unknown) => Promise.resolve(answer).then(resolve);
    return q;
  };
  return { supabase: { from: query, rpc: () => Promise.resolve({ data: null, error: null }) } };
});
vi.mock('@/components/customer-portal/ZohoPayNow', () => ({ useOnlinePayments: () => ({ data: undefined }) }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
const pdf = vi.hoisted(() => ({ make: vi.fn() }));
vi.mock('@/utils/invoiceGenerator', () => ({ generateTemplate4Invoice: pdf.make }));
vi.mock('@/utils/invoiceWatermark', () => ({ applyInvoiceWatermark: (blob: Blob) => Promise.resolve(blob) }));
import InvoicePreview from '@/components/invoice/InvoicePreview';
import CustomerOrderDetail from './CustomerOrderDetail';

const shop = { id: 'shop-1', name: 'Test Shop', phone: '9000000001', address: '12 Test Road' };
const order = {
  id: 'order-1', retailer_id: 'shop-1', status: 'confirmed', invoice_number: 'INV-1', order_source: 'portal_order',
  created_at: '2026-12-20T10:00:00Z', order_date: '2026-12-20', total_amount: 100, subtotal: 100,
  order_items: [{ id: 'item-1', product_name: 'Test Tea', quantity: 1, rate: 100, total: 100, unit: 'Piece' }],
};
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  pdf.make.mockReset().mockResolvedValue(new Blob());
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

/** Opens the order in the portal, presses Download and returns the invoice the PDF is a picture of. */
async function downloadedInvoice(rows: Record<string, unknown>): Promise<string> {
  db.rows = rows;
  act(() => root.render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/order/order-1']}>
        <Routes>
          <Route element={<Outlet context={{ retailer: shop }} />}>
            <Route path="/order/:orderId" element={<CustomerOrderDetail />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ));
  const button = await vi.waitFor(() => {
    const found = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Download'));
    if (!found) throw new Error('no Download button yet');
    return found;
  });
  await act(async () => { button.click(); });
  await vi.waitFor(() => expect(pdf.make).toHaveBeenCalledTimes(1));
  const { company, retailer, cartItems } = pdf.make.mock.calls[0][0];
  return renderToStaticMarkup(<InvoicePreview company={company} retailer={retailer} cartItems={cartItems} templateStyle="template4" />);
}

it('prints the logged-in shop when the portal may not read the shop record', async () => {
  const text = await downloadedInvoice({ orders: order });
  expect(text).toContain('Test Shop');
  expect(text).toContain('12 Test Road');
  expect(text).toContain('9000000001');
  expect(text).not.toContain('Customer Name');
});

it('prints the shop record when it can be read', async () => {
  const text = await downloadedInvoice({
    orders: order,
    retailers: { name: 'Record Shop', address: '1 Record Road', phone: '9000000002', gst_number: 'TESTGST1' },
  });
  expect(text).toContain('Record Shop');
  expect(text).toContain('TESTGST1');
  expect(text).not.toContain('Test Shop');
});

it("never prints the logged-in shop on another shop's order", async () => {
  const text = await downloadedInvoice({ orders: { ...order, retailer_id: 'shop-2' } });
  expect(text).toContain('Customer Name');
  expect(text).not.toContain('Test Shop');
});
