-- =====================================================================
-- Pricing integrity: a distributor's price comes from its own price book,
-- and changing one distributor's price book changes no other distributor's
-- price.
--
-- Invented records: one product (base rate 50), a standard distributor price
-- book (90), a book assigned to distributor A (100) and one assigned to
-- distributor B (80). Checked through resolve_price_for_distributor, the
-- function the app asks for a distributor's price, in both of its modes:
-- price books with a fallback to the product's rate, and "price book only"
-- ordering (feature flag price_book_only_ordering).
-- Runs in a transaction that is rolled back. Throwaway database only.
-- =====================================================================
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  p uuid; da uuid; db uuid; book_std uuid; book_a uuid; book_b uuid; entry_a uuid; entry_b uuid;
  strict_mode boolean; failures text[] := '{}'; mode text;
  got numeric;
BEGIN
  INSERT INTO public.products (sku, name, rate) VALUES ('QA-PRICE-1', 'QA Priced Product', 50) RETURNING id INTO p;
  INSERT INTO public.distributors (name, contact_person, phone) VALUES ('QA Pricing Alpha', 'Person A', '0000000011') RETURNING id INTO da;
  INSERT INTO public.distributors (name, contact_person, phone) VALUES ('QA Pricing Beta', 'Person B', '0000000012') RETURNING id INTO db;

  INSERT INTO public.price_books (name, target_type, is_standard, is_active)
    VALUES ('QA Standard distributor prices', 'distributor', true, true) RETURNING id INTO book_std;
  INSERT INTO public.price_books (name, target_type, is_standard, is_active)
    VALUES ('QA Prices for Alpha', 'distributor', false, true) RETURNING id INTO book_a;
  -- A second assigned book needs a target of its own to be allowed next to A's.
  INSERT INTO public.price_books (name, target_type, is_standard, is_active, distributor_category)
    VALUES ('QA Prices for Beta', 'distributor', false, true, 'qa-beta') RETURNING id INTO book_b;

  INSERT INTO public.price_book_entries (price_book_id, product_id, list_price, final_price) VALUES (book_std, p, 90, 90);
  INSERT INTO public.price_book_entries (price_book_id, product_id, list_price, final_price) VALUES (book_a, p, 100, 100) RETURNING id INTO entry_a;
  INSERT INTO public.price_book_entries (price_book_id, product_id, list_price, final_price) VALUES (book_b, p, 80, 80) RETURNING id INTO entry_b;
  INSERT INTO public.distributor_price_books (distributor_id, price_book_id, is_active) VALUES (da, book_a, true), (db, book_b, true);

  FOREACH strict_mode IN ARRAY ARRAY[false, true] LOOP
    mode := CASE WHEN strict_mode THEN 'price-book-only mode' ELSE 'normal mode' END;
    DELETE FROM public.feature_flags WHERE feature_key = 'price_book_only_ordering';
    INSERT INTO public.feature_flags (feature_key, feature_name, is_enabled)
      VALUES ('price_book_only_ordering', 'QA test', strict_mode);
    -- Start each mode from the same prices.
    UPDATE public.price_book_entries SET list_price = 100, final_price = 100 WHERE id = entry_a;
    UPDATE public.price_books SET effective_from = NULL WHERE id = book_a;
    UPDATE public.distributor_price_books SET is_active = true WHERE distributor_id = db;

    -- 1. Each distributor gets the price of its own book.
    got := (public.resolve_price_for_distributor(da, p)->>'price')::numeric;
    IF got IS DISTINCT FROM 100 THEN failures := failures || format('%s: distributor A got %s instead of its book price 100', mode, got); END IF;
    got := (public.resolve_price_for_distributor(db, p)->>'price')::numeric;
    IF got IS DISTINCT FROM 80 THEN failures := failures || format('%s: distributor B got %s instead of its book price 80', mode, got); END IF;

    -- 2. Changing A's price book changes A's price and nothing of B's.
    UPDATE public.price_book_entries SET list_price = 120, final_price = 120 WHERE id = entry_a;
    got := (public.resolve_price_for_distributor(da, p)->>'price')::numeric;
    IF got IS DISTINCT FROM 120 THEN failures := failures || format('%s: after the change distributor A got %s instead of 120', mode, got); END IF;
    got := (public.resolve_price_for_distributor(db, p)->>'price')::numeric;
    IF got IS DISTINCT FROM 80 THEN failures := failures || format('%s: changing A''s book changed distributor B''s price to %s', mode, got); END IF;
    IF (SELECT final_price FROM public.price_book_entries WHERE id = entry_b) IS DISTINCT FROM 80 THEN
      failures := failures || format('%s: changing A''s book changed B''s price book row', mode);
    END IF;

    -- 3. A book that starts tomorrow does not apply yet: A falls back to the standard book.
    UPDATE public.price_books SET effective_from = current_date + 1 WHERE id = book_a;
    got := (public.resolve_price_for_distributor(da, p)->>'price')::numeric;
    IF got IS DISTINCT FROM 90 THEN failures := failures || format('%s: a book starting tomorrow gave distributor A %s instead of the standard 90', mode, got); END IF;

    -- 4. Without its assignment, B gets the standard price.
    UPDATE public.distributor_price_books SET is_active = false WHERE distributor_id = db;
    got := (public.resolve_price_for_distributor(db, p)->>'price')::numeric;
    IF got IS DISTINCT FROM 90 THEN failures := failures || format('%s: without its book distributor B got %s instead of the standard 90', mode, got); END IF;

    IF cardinality(failures) = 0 THEN RAISE NOTICE 'ok: % - own book, change isolated, start date, fallback', mode; END IF;
  END LOOP;

  IF cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'Pricing integrity failed: %', array_to_string(failures, '; ');
  END IF;
END
$$;

ROLLBACK;
