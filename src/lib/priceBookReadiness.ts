/** Answer of the `price_book_readiness` database function. */
export interface PriceBookReadiness {
  strict: boolean;
  standard_book: { id: string; name: string; active: boolean; products: number } | null;
  active_products: number;
  incomplete: { id: string; name: string; sku: string | null; missing: string[] }[];
  not_in_any_book: { id: string; name: string; sku: string | null }[];
  shops_total: number;
  shops_without_territory: number;
  shops_by_book: { book_id: string | null; book: string | null; matched_on: string | null; customers: number; products: number }[];
  distributors: { id: string; name: string; book: string | null; matched_on: string | null; products: number; inactive: number }[];
  price_differences: { book: string; product: string; master_price: number | null; book_price: number }[];
  price_difference_count: number;
}

/** Customers who would see an empty product list with the rule on. */
export function readinessProblems(r: PriceBookReadiness) {
  return {
    shopsBlocked: r.shops_by_book.filter((g) => !g.book_id || g.products === 0).reduce((n, g) => n + g.customers, 0),
    distributorsBlocked: r.distributors.filter((d) => !d.book || d.products === 0).map((d) => d.name),
  };
}
