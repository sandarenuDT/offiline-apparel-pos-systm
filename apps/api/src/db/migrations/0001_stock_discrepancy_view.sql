CREATE VIEW v_stock_discrepancies AS
  SELECT sl.store_id, sl.variant_id, v.sku, p.name, v.size, v.color, sl.qty_on_hand
  FROM stock_levels sl
  JOIN product_variants v ON v.id = sl.variant_id
  JOIN products p         ON p.id = v.product_id
  WHERE sl.qty_on_hand < 0;
